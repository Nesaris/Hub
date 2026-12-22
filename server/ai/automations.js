/**
 * Automations built without any AI model: the request read by `sentence.js`
 * becomes a workflow, with the answer that goes with it. Whatever the model
 * plugged into the Hub, or with none at all, « préviens-moi sur Telegram quand
 * un nouvel appareil arrive » gives the same correct workflow, in an instant.
 *
 * Nothing runs from here: the result is a plan like any other, checked by the
 * same rules and waiting for the same click. What is not understood entirely is
 * never guessed, it is handed over (`unknown`).
 */
import { readRequest, readChange, readRest, servicesIn, timesIn, languageOf, DEFAULT_HOUR, flat } from './sentence.js';
import { parseDuration } from '../util/common.js';
import { adjust, combine, instead, limit, settings, workday } from './window.js';
import { asksAgain, behind, hush, idle, keepRest, lift, pause, swap } from './quiet.js';
import { parseCron } from '../cron.js';
import { TEXTS, FIELDS, CHANNEL_TYPES, eventWords, orderWords, measureWords, scheduleLabel, spanLabel, listOf, windowLabel, restLabel, openingLabel, barring } from './automation-words.js';

const FINISHED = { scan: 'scan.complete', 'audit.run': 'audit.done' };
const TITLES = ['titre', 'title', 'subject'], BODIES = ['message', 'texte', 'text'], LEVELS = ['severity', 'gravite', 'urgency'];
const SERIOUS = 'critical critique crit high haute eleve';
const cap = s => s.replace(/^(\*\*)?(.)/, (_, b, c) => (b || '') + c.toUpperCase());
const uniq = list => [...new Set(list)];
// Words quoted by the user are text, never an expression to evaluate.
const literal = t => String(t).replace(/\{\{/g, '{ {');
const see = (path, filters = '') => `{{ $trigger.${path}${filters} }}`;
const NOW = '{{ $maintenant }}', STAMP = ' | date("DD/MM/YYYY HH:mm")', THEN = `{{ $execution.started${STAMP} }}`; // THEN: when it happened, for what may be told later
const LONGEST_NAME = 76; // what the Hub keeps of a name
const ENDINGS = { error: 'workflow', success: 'ended', any: 'done' }; // the names of the workflow events in TEXTS.name
const SPIKY = ['host.cpu', 'host.mem']; // a second above the limit means nothing for these
const seconds = span => parseDuration(span) / 1000;

/** A graph under construction. A « spot » is where the next block plugs in: a block and one of its outputs. */
class Graph {
  nodes = [];
  edges = [];
  add(type, name, params = {}, more = {}) {
    const base = String(name).replace(/["\\]/g, '').slice(0, 54).trim();
    let free = base;
    for (let i = 2; this.nodes.some(n => n.name === free); i++) free = `${base} ${i}`;
    const node = { id: `n${this.nodes.length + 1}`, type, name: free, params, ...more };
    this.nodes.push(node);
    return { node, port: 'main' };
  }
  /** Adds a block after one or several spots. */
  after(spots, ...block) {
    const next = this.add(...block);
    for (const s of [spots].flat()) this.edges.push({ from: s.node.id, to: next.node.id, port: s.port });
    return next;
  }
}

/** Everything one request needs, so that each step below stays short. */
class Builder {
  constructor(request, world) {
    this.q = structuredClone(request);
    this.world = world;
    this.lang = this.q.lang === 'en' ? 'en' : 'fr';
    this.T = TEXTS[this.lang];
    this.graph = new Graph();
    this.notes = new Set();
    this.to = [];
    this.when = this.q.when;
  }
  service(id) { return this.world.services.find(x => x.id === id); }
  trigger(w) { return this.service(w.instanceId)?.manifest.triggers?.find(t => t.id === w.ref); }
  action(a) { return this.service(a.instanceId)?.manifest.actions?.find(x => x.id === a.ref); }
  words(w) {
    if (w.k === 'hub') return eventWords([w.event], w.event, this.lang);
    const t = this.trigger(w);
    return eventWords([w.equals, w.ref], t?.name || w.ref, this.lang);
  }

  /** « … ne répond plus, et quand il revient »: the two halves of one outage, about the same services. */
  other(w, list = this.q.when) {
    const half = { 'service.back': 'service.unreachable', 'service.unreachable': 'service.back' }[w.event];
    return half && list.find(x => x.event === half && [x.services, x.except].join() === [w.services, w.except].join());
  }

  /** What was left unsaid: « à 8 h » when no hour was given (at night for orders, in the morning for messages), two minutes before a busy processor is worth a message. */
  settle() {
    const { q, T } = this, message = q.report || q.text || !q.actions.length;
    for (const w of q.when) {
      if (w.k === 'probe' && w.for === '0s' && SPIKY.includes(w.probe)) { w.for = '2m'; this.notes.add(T.spike(spanLabel(w.for, this.lang))); }
      if (w.k !== 'cron') continue;
      if (w.hours === null) {
        w.hours = [w.part === 'night' && message ? 21 : w.part ? DEFAULT_HOUR[w.part] : message ? 8 : 3];
        if (!w.part) { this.defaulted = w.hours[0]; this.notes.add(T.hour(this.lang === 'en' ? `${w.hours[0]}:00` : `${w.hours[0]} h`)); }
      }
      if (typeof w.dom === 'number' && w.dom > 28) this.notes.add(T.shortMonths(w.dom));
    }
    if (q.limits) { // « toutes les heures, sauf la nuit »: in the schedule itself, or in a block when it cannot say it
      const kept = limit(q.when.filter(isTimed), q.limits), left = [...kept.list];
      this.when = q.when.map(w => (isTimed(w) ? left.shift() : w));
      this.slot = kept.window;
    }
  }
  /** Lets through only what happens at the hours asked for; `window.wait` keeps the rest until then. */
  gate(spots, window) { return this.graph.after(spots, 'logic.hours', cap(windowLabel(window, this.lang, true)), settings(window)); }

  /**
   * Where to write. One account said, or one ready, or the usual one: that is
   * it. Several and nothing to tell them apart: `ask`. None: `refuse`, and what
   * to `fill` in Keys & API for the next time.
   */
  destination(where) {
    const { channels, fallback } = this.world, T = this.T;
    if (where?.journal) return { log: true };
    if (where?.none) return { refuse: T.noSuch(where.none) };
    const ready = channels.filter(c => c.pret && (!where?.type || c.noeud.type === where.type));
    const missing = c => ({ refuse: T.notReady(c.canal, String(c.manque || '').replace(/^.*:\s*/, '')), fill: c.service });
    const none = type => ({ refuse: type ? T.noneOf(CHANNEL_TYPES[type]) : T.noChannel, fill: (type || 'out.telegram').slice(4) });
    if (where?.canal) {
      const c = channels.find(x => x.canal === where.canal);
      return !c ? none() : c.pret ? { channel: c } : missing(c);
    }
    if (ready.length === 1) return { channel: ready[0] };
    if (!ready.length) {
      const begun = where?.type && channels.find(c => c.noeud.type === where.type);
      return begun ? missing(begun) : none(where?.type);
    }
    const usual = ready.find(c => c.canal === fallback);
    if (usual) { this.notes.add(T.usual(usual.canal)); return { channel: usual }; }
    return { ask: ready, type: where?.type || '' };
  }
  /** One sending block per destination, after `spot`. */
  send(spot, title, message) {
    for (const d of this.to) {
      if (d.log) this.graph.after(spot, 'out.log', `${cap(this.T.name.log)}${this.T.colon} ${title}`, { level: 'info', message });
      else this.graph.after(spot, d.channel.noeud.type, `${CHANNEL_TYPES[d.channel.noeud.type]}${this.T.colon} ${title}`, { ...d.channel.noeud.params, message });
    }
  }

  /** What an event says, with the fields its service really sends (its sample). */
  announce(w, extra = '') {
    const { T, lang } = this, { colon } = T, lines = [];
    let at = this.q.window ? THEN : NOW;
    if (w.k === 'hub') {
      const { emoji, title } = this.words(w);
      if (w.event === 'service.unreachable' && this.q.window?.wait) { lines.push(`${emoji} ${see('name')} ${T.msg.down}`, see('detail', ' | truncate(300)')); at = `${T.msg.from}${colon} ${see('since', STAMP)}`; }
      else if (w.event === 'service.unreachable') lines.push(`${emoji} ${see('name')} ${w.for ? T.msg.downFor(spanLabel(w.for, lang)) : T.msg.down}`, see('detail', ' | truncate(300)'));
      else if (w.event === 'service.back') lines.push(`${emoji} ${see('name')} ${T.msg.up}`, `${T.msg.away}${colon} ${see('downFor', ' | duration | default("?")')}`);
      else lines.push(`${emoji} ${title}${colon} ${see('name', ' | default("—")')}`, see('detail', ' | truncate(300)'));
    } else if (w.k === 'workflow') {
      const said = { error: ['⚠️', T.msg.failed], success: ['✅', T.msg.succeeded], any: ['ℹ️', `${T.msg.ended} (${see('status')})`] }[w.status];
      lines.push(`${said[0]} Workflow « ${see('workflowName')} » ${said[1]}`);
      if (w.status !== 'success') lines.push(see('error', ' | truncate(400)'));
    } else {
      const inst = this.service(w.instanceId), sample = this.trigger(w)?.sample || {}, { emoji, title } = this.words(w), first = keys => keys.find(k => k in sample);
      lines.push(`${emoji} ${title} — ${literal(inst.name)}`);
      if (first(TITLES)) lines.push(see(first(TITLES), ' | truncate(200)'));
      if (first(BODIES)) lines.push(see(first(BODIES), ' | truncate(600)'));
      const labels = new Set();
      for (const [key, label] of Object.entries(FIELDS[lang])) {
        if (!(key in sample) || (sample[key] && typeof sample[key] === 'object') || labels.has(label) || labels.size === 5) continue;
        labels.add(label);
        lines.push(`${label}${colon} ${see(key, ' | default("—")')}`);
      }
    }
    return [...lines, extra, at].filter(Boolean).join('\n');
  }

  /** The trigger of an event, with the filters that keep only what was asked, and the hours it is kept to. */
  start(w, window = null) {
    const { graph, T } = this, kept = spot => (window ? this.gate(spot, window) : spot);
    if (w.k === 'cron') return graph.add('trigger.cron', cap(scheduleLabel(w, this.lang)), { expr: [w.minute, [w.hours].flat().join(','), w.dom, '*', [w.days].flat().join(',')].join(' ') });
    if (w.k === 'interval') return graph.add('trigger.interval', cap(scheduleLabel(w, this.lang)), { every: w.every });
    if (w.k === 'workflow') return kept(graph.add('trigger.workflow', T.name[ENDINGS[w.status]], { workflow: w.workflow, status: w.status }));
    if (w.k === 'probe') {
      const { name, limit } = this.measure(w);
      const spot = kept(graph.add('trigger.probe', `${name} ${limit}`, { instance: w.instanceId, probe: w.probe, op: w.op, threshold: String(w.threshold), for: w.for, recover: !!w.recover }));
      if (!w.recover) return spot;
      const still = graph.after(spot, 'logic.if', T.node.state, { value: see('state'), op: '=', compare: 'alerte' });
      return { ...still, port: 'true', back: { ...still, port: 'false' } };
    }
    if (w.k === 'hub') {
      let spot = graph.add('trigger.hub', this.words(w).title, { event: w.event });
      const only = w.services.length > 0, ids = only ? w.services : w.except || [], names = `${only ? '' : `${T.node.except} `}${ids.map(id => this.service(id)?.name).join(', ')}`;
      if (ids.length === 1) spot = graph.after(spot, 'logic.filter', names, { value: see('instanceId'), op: only ? '=' : '!=', compare: ids[0] });
      else if (ids.length) spot = graph.after(spot, 'logic.filter', names, { value: ids.join(' '), op: only ? 'contient' : 'ne contient pas', compare: see('instanceId') });
      const late = w.event === 'service.unreachable' && window?.wait;
      if (w.for) spot = graph.after(spot, 'logic.wait', T.node.wait(spanLabel(w.for, this.lang)), { duration: w.for });
      if (late) spot = kept(spot);
      if (w.for || late) { // still away once the delay or the night is over, and since then: a service that came and went starts again
        spot = graph.after(spot, 'data.hub', T.node.check, { instance: see('instanceId'), lang: this.lang });
        spot = graph.after(spot, 'logic.filter', T.node.still, late ? { value: '{{ $json.downSince }}', op: '=', compare: see('since') } : { value: '{{ $json.downFor }}', op: '>=', compare: String(seconds(w.for)) });
        return late ? spot : kept(spot);
      }
      const said = w.event === 'service.back' && this.other(w)?.for; // « back » only answers an outage that was told
      return kept(said ? graph.after(spot, 'logic.filter', T.node.long(spanLabel(said, this.lang)), { value: see('downFor'), op: '>=', compare: String(seconds(said)) }) : spot);
    }
    const inst = this.service(w.instanceId), sample = this.trigger(w)?.sample || {};
    let spot = graph.add('trigger.service', `${this.words(w).title} — ${inst.name}`, {}, { instanceId: w.instanceId, ref: w.ref });
    if (w.field) spot = graph.after(spot, 'logic.filter', T.node.filter, { value: see(w.field), op: '=', compare: w.equals });
    const level = w.severity && LEVELS.find(k => k in sample);
    if (level) spot = graph.after(spot, 'logic.filter', T.node.gravity, w.severity === 'critical' ? { value: see(level), op: 'contient', compare: 'crit' } : { value: SERIOUS, op: 'contient', compare: see(level) });
    return kept(spot);
  }
  measure(w) {
    const inst = this.service(w.instanceId);
    return { inst, ...measureWords(inst.manifest.probes.find(p => p.id === w.probe), this.lang, w) };
  }

  /**
   * What to give to an action, taken from the event that asks for it. Only
   * values whose meaning is certain are used; a required one that the event
   * does not carry makes the whole request impossible, and it says so.
   */
  inputs(a, w) {
    const { T } = this, action = this.action(a), inst = this.service(a.instanceId);
    const from = w?.k === 'service' ? this.service(w.instanceId) : null, sample = (from && this.trigger(w)?.sample) || {};
    const firstOf = keys => keys.find(k => k in sample);
    const device = from?.ext_id !== 'mapmylan' ? '' : w.ref === 'device.new' ? 'id' : 'deviceId' in sample ? 'deviceId' : '';
    const known = {
      deviceId: () => device && see(device),
      appareil: () => device && see(device), // VIGIE names devices by MapMyLAN's identifiers
      id: () => (from === inst && { 'alert.ack': 'alert.new', 'ticket.status': 'ticket.created' }[action.id] === w.ref ? see('id') : ''),
      reason: () => T.reason, motif: () => T.reason,
      ...(action.id === 'ticket.create' ? {
        subject: () => (w ? (firstOf(TITLES) || firstOf(BODIES) ? see(firstOf(TITLES) || firstOf(BODIES), ' | truncate(150)') : `${this.happened(w)}${this.about(w)}`) : literal(this.q.text)),
        service: () => (w?.k === 'hub' ? see('name') : from?.name || 'Hub'),
        host: () => { const k = firstOf(['hostname', 'host', 'target', 'node', 'sujet', 'deviceIp']); return k ? see(k) : ''; },
        urgency: () => ({ critical: 'crit', important: 'haute' }[w?.severity] || ''),
      } : {}),
    };
    const params = {};
    for (const p of action.params || []) {
      const value = known[p.key]?.();
      if (value) params[p.key] = value;
      else if (p.required && p.default === undefined) {
        const why = p.key === 'ip' && action.id === 'ip.block' && w ? T.privateOnly(action.name, inst.name) : T.missing(action.name, p.label || p.key, inst.name);
        throw new Refusal(why, w ? [T.chip.tell] : []);
      }
    }
    return { params, needs: device === 'deviceId' && Object.values(params).includes(see('deviceId')) ? see('deviceId') : '' };
  }
  /** An event in a few words: « Nouvelle alerte VIGIE (critique) », « CPU > 90 % (MapMyLAN) ». */
  happened(w, names = '') {
    const { T } = this;
    if (w.k === 'workflow') return T.name[ENDINGS[w.status]];
    if (w.k === 'probe') { const { inst, name, limit, some } = this.measure(w); return `${name}${some ? '' : ` ${limit}`} (${inst.name})`; }
    const { title } = this.words(w);
    if (w.k === 'hub' && names) return `${names}${T.colon} ${title.toLowerCase()}${w.for ? ` (${spanLabel(w.for, this.lang)})` : ''}`;
    return `${title}${names && ` ${names}`}${w.severity ? ` (${T.level[w.severity]})` : w.for ? ` (${spanLabel(w.for, this.lang)})` : ''}`;
  }
  /** « — Imprimante (192.0.2.7) »: what the event is about, in one line. */
  about(w) {
    if (w?.k === 'hub') return ` — ${see('name')}`;
    const sample = (w?.k === 'service' && this.trigger(w)?.sample) || {}, first = keys => keys.find(k => k in sample);
    const name = first(['hostname', 'sujet', 'target', 'host']), ip = first(['ip', 'deviceIp']);
    return name || ip ? ` — ${[name && see(name, ip ? '' : ' | default("?")'), ip && see(ip)].filter(Boolean).join(' ')}` : '';
  }

  /** An order after `spot`: what cannot be undone asks first. Returns the spot that follows. */
  order(spot, a, w) {
    const { graph, T } = this, action = this.action(a), inst = this.service(a.instanceId), { title } = orderWords(action, this.lang);
    const { params, needs } = this.inputs(a, w);
    if (needs) spot = graph.after(spot, 'logic.filter', T.node.fields, { value: needs, op: 'existe', compare: '' });
    if (action.risk === 'destructive') {
      const ask = graph.after(spot, 'logic.approval', T.node.approval, { message: T.ask(`${title}${this.about(w)}`), timeout: '24h' });
      spot = { ...ask, port: 'approved' };
      this.notes.add(T.approval(title));
      this.guarded = true;
    }
    if (a.guess) this.notes.add(T.chosen(inst.name));
    return graph.after(spot, 'service.action', `${title} — ${inst.name}`, params, { instanceId: a.instanceId, ref: a.ref });
  }
  /** The line that tells a validation is waiting, in the message of the same event. */
  waiting() {
    const asked = this.q.actions.filter(a => this.action(a).risk === 'destructive').map(a => orderWords(this.action(a), this.lang).title);
    return asked.length ? `👉 ${this.T.msg.waits(asked.join(', '))}` : '';
  }

  /** One event in a sentence: its text, the services it comes from, and what follows them. */
  phrase(w) {
    const { T } = this, name = id => this.service(id)?.name;
    if (w.k === 'cron' || w.k === 'interval') return { text: this.timetable(w) };
    if (w.k === 'workflow') return { text: T.workflow(w.workflow && this.world.workflows.find(x => x.id === w.workflow)?.name, w.status) };
    if (w.k === 'hub') return { text: this.words(w).when(w.except?.length ? T.other(listOf(w.except.map(name), T.or)) : listOf(w.services.map(name), T.or)) + (w.for ? T.since(spanLabel(w.for, this.lang)) : '') };
    if (w.k === 'probe') { const span = spanLabel(w.for, this.lang); return { text: `${this.measure(w).when}${span && T.during(span)}`, names: [name(w.instanceId)], tail: w.recover ? T.back : '' }; }
    const { when } = this.words(w);
    return { text: typeof when === 'function' ? when('') : when, names: [name(w.instanceId)], tail: w.severity ? `, ${T.only[w.severity]}` : '' };
  }
  /** « toutes les heures de 07:00 à 21:00 », with what the schedule itself cannot say. */
  timetable(w) { return scheduleLabel(w, this.lang) + (this.slot ? `, ${windowLabel(this.slot, this.lang)}` : ''); }
  /** Everything that sets it off: the same event from several services, or several from the same one, are said once. */
  moments(list = this.when) {
    const { T } = this, parts = [], groups = [];
    for (const w of list) {
      if (w.event === 'service.back' && this.other(w, list)) continue;
      const p = this.phrase(w), same = p.names && parts.find(x => x.text === p.text && x.tail === p.tail);
      if (w.event === 'service.unreachable' && this.other(w, list)) p.text += T.upAgain;
      if (same) same.names = uniq([...same.names, ...p.names]); else if (!parts.some(x => x.text === p.text && !p.names)) parts.push(p);
    }
    for (const p of parts) {
      const g = p.names && groups.find(x => x.names?.join() === p.names.join() && x.tail === p.tail);
      if (g) g.texts.push(p.text); else groups.push({ ...p, texts: [p.text] });
    }
    const said = listOf(groups.map(g => `${listOf(g.texts, T.and)}${g.names ? ` (${listOf(g.names, T.and)})` : ''}${g.tail || ''}`), T.and);
    return this.q.window && !list.every(isTimed) ? `${said}, ${windowLabel(this.q.window, this.lang)}` : said;
  }
  /** What becomes of what happens at the other hours. */
  rest() {
    const { q, T, lang } = this, { window } = q, events = q.when.filter(w => !isTimed(w)), when = cap(restLabel(window, lang)), until = openingLabel(window, lang);
    if (!window.wait) return (q.actions.length && !q.split ? T.rest.idle : T.rest.silent)(when);
    if (!events.some(w => w.event === 'service.unreachable')) return T.rest.wait(when, until);
    return [T.rest.outage(when, until, events.some(w => w.event === 'service.back')), events.every(w => HUB_PAIR.includes(w.event)) ? '' : T.rest.others].filter(Boolean).join(' ');
  }
  /** What is written, and where: « je t’écris sur **Telegram** ». Nothing says where before an account is chosen. */
  writing() {
    const { q, T } = this, names = this.to.filter(d => d.channel).map(d => `**${d.channel.canal}**`), journal = this.to.some(d => d.log), only = journal && !names.length;
    const where = [names.length ? T.at(listOf(names, T.and)) : '', journal ? T.inLog : ''].filter(Boolean).join(` ${T.and}`);
    if (q.report) return T.report(listOf(q.report.services.map(id => this.service(id)?.name), T.and), where, only);
    if (q.text) return (q.reminder ? T.remind : T.send)(q.text, where, only);
    if (q.after) return T.then(where, only);
    return only ? T.writeLog : T.write(where);
  }
  doing() { return this.q.actions.map(a => `${orderWords(this.action(a), this.lang).doing} (${this.service(a.instanceId).name})`); }

  /** The sentence that says what was built: one part for the schedule, one for the events. */
  summary() {
    const { q, T } = this, timed = this.when.filter(isTimed), events = this.when.filter(w => !isTimed(w));
    const part = (list, does) => (list.length ? `**${cap(this.moments(list))}**, ${listOf(does, T.and)}.` : '');
    const says = this.to.length ? [this.writing()] : [];
    if (q.split) return `${part(timed, this.doing())} ${part(events, says)}`;
    return part(this.when, [...this.doing(), ...says]);
  }

  /** A name one recognises in the list of workflows. When it is too long, where it writes goes first, then the hours. */
  title() {
    const names = [this.called(), this.called(false), this.called(false, false)];
    return names.find(x => x.length <= LONGEST_NAME) || names.at(-1);
  }
  called(whole = true, timely = true) {
    const { q, T, lang } = this, timed = this.when.find(isTimed), events = this.when.filter(w => !isTimed(w)), hours = w => (w && timely ? `, ${windowLabel(w, lang, true)}` : ''), schedule = timed && `${scheduleLabel(timed, lang)}${hours(this.slot)}`;
    if (q.name) return q.name;
    // One or two names say something; a longer list does not.
    const few = ids => { const names = uniq(ids).map(id => this.service(id)?.name).filter(Boolean); return names.length < 3 ? names.join(', ') : ''; };
    const to = !this.to.length || !whole ? '' : ` → ${this.to.map(d => (d.log ? T.name.log : CHANNEL_TYPES[d.channel.noeud.type])).join(', ')}`;
    const kind = w => w.event || w.ref || w.probe || w.k, kinds = uniq(events.map(kind)).filter((k, i, all) => k !== 'service.back' || !all.includes('service.unreachable'));
    const what = kinds.slice(0, 2).map((k, i) => {
      const mine = events.filter(w => kind(w) === k), label = this.happened(mine[0], few(mine.flatMap(w => (w.k === 'hub' ? w.services : w.k === 'service' ? [w.instanceId] : []))));
      return i ? label[0].toLowerCase() + label.slice(1) : label;
    }).join(` ${T.and} `), said = what && what + hours(q.window);
    const when = said || cap(schedule), order = q.actions.map(a => orderWords(this.action(a), this.lang).title).join(', ');
    if (q.report) return `${T.name.report} ${few(q.report.services) || T.name.everything} — ${said || schedule}`;
    if (q.reminder) return `${T.name.reminder}${T.colon} ${q.text.slice(0, 44)}`;
    if (q.split) return `${order} + ${said[0].toLowerCase()}${said.slice(1)}${to}`; // two things that do not depend on each other
    if (order) return said ? `${when} → ${order}` : `${order} — ${schedule}`;
    return q.text ? `${T.name.message} — ${said || schedule}` : `${when}${to}`;
  }

  /** Over the limit, then back to normal: [the first message, the second]. */
  measured(w, extra) {
    const { T } = this, { inst, name, value, limit, some } = this.measure(w), now = value(see('value', ' | round(1)')), at = this.q.window ? THEN : NOW;
    return [[`🟠 ${name}${T.colon} ${now} — ${literal(inst.name)}`, some ? '' : `${cap(T.msg.limit)}${T.colon} ${limit}`, extra, at].filter(Boolean).join('\n'),
      `🟢 ${name} ${T.msg.normal}${T.colon} ${now} — ${literal(inst.name)}\n${at}`];
  }

  /** The message of one branch: `spot` is what it follows, `done` the orders already given there. */
  say(spot, done, w) {
    const { q, T, lang, graph } = this;
    if (q.report) { // one block per service asked for, read one after the other
      const read = (q.report.services.length ? q.report.services : ['']).map(id => (spot = graph.after(spot, 'data.hub', id ? `${T.node.report} ${this.service(id).name}` : T.node.report, { ...(id ? { instance: id } : {}), lang })).node.name);
      this.send(spot, T.node.report, `${read.length === 1 ? '{{ $json.text }}' : read.map(name => `{{ $node["${name}"].json.text }}`).join('\n\n')}\n\n${NOW}`);
    } else if (q.after) {
      q.actions.forEach((a, i) => {
        const inst = this.service(a.instanceId), end = { k: 'service', instanceId: a.instanceId, ref: FINISHED[a.ref] };
        if (!this.trigger(end)) this.send(done[i], orderWords(this.action(a), lang).title, q.text ? literal(q.text) : `✅ ${orderWords(this.action(a), lang).done} — ${literal(inst.name)}\n${NOW}`);
        else if (!this.ends?.has(a.instanceId + end.ref)) { // the service says itself when it has finished
          (this.ends ||= new Set()).add(a.instanceId + end.ref);
          this.send(this.start(end, q.window && { ...q.window, wait: true }), this.words(end).title, q.text ? literal(q.text) : this.announce(end));
          this.notes.add(T.everyEnd);
        }
      });
    } else if (q.text) {
      this.send(spot, q.reminder ? T.node.reminder : T.node.message, [q.reminder ? `⏰ ${T.msg.reminder}${T.colon} ${literal(q.text)}` : literal(q.text), this.waiting()].filter(Boolean).join('\n'));
    } else if (!w) {
      if (this.waiting()) this.send(spot, orderWords(this.action(q.actions[0]), lang).title, `${this.waiting()}\n${NOW}`);
    } else if (w.k === 'probe') {
      const [over, back] = this.measured(w, this.waiting());
      this.send(spot, this.measure(w).name, over);
      if (spot.back) this.send(spot.back, T.node.back, back);
    } else this.send(spot, w.k === 'workflow' ? T.name[ENDINGS[w.status]] : this.words(w).title, this.announce(w, this.waiting()));
  }

  /** The blocks, in the order things happen: the schedules share one chain, each event has its own. */
  assemble() {
    const { q } = this, timed = this.when.filter(isTimed);
    if (timed.length) {
      const all = timed.map(w => this.start(w)), starts = this.slot ? [this.gate(all, this.slot)] : all, done = q.actions.map(a => this.order(starts, a, null));
      if (this.to.length && !q.split) this.say(starts, done, null);
    }
    for (const w of this.when.filter(x => !isTimed(x))) {
      const spot = this.start(w, q.window), done = q.split ? [] : q.actions.map(a => this.order(spot, a, w));
      if (this.to.length) this.say(spot, done, w);
    }
    if (q.when.some(w => w.onlyNew)) this.notes.add(this.T.onlyNew);
    const absent = uniq([...q.when, ...q.actions].map(x => x.instanceId).filter(Boolean)).map(id => this.service(id)).filter(x => x.status !== 'online');
    if (absent.length) this.notes.add(this.T.offline(listOf(absent.map(x => `**${x.name}**`), this.T.and)));
    return this.graph;
  }

  /** Corrections one tap away: only sentences that `readChange` understands. */
  chips() {
    const { q, T } = this, events = q.when.filter(w => !isTimed(w)), orders = q.actions.length && !q.split, out = [];
    if (q.window?.wait) out.push(T.chip.skip); else if (q.window && !orders) out.push(T.chip.later);
    if (events.some(w => w.k === 'service' && !w.severity && !w.field && LEVELS.some(k => k in (this.trigger(w)?.sample || {})))) out.push(T.chip.critical);
    if (!q.actions.length && events.length && events.every(w => w.event === 'service.unreachable')) out.push(T.chip.back);
    if (!q.actions.length && events.length && events.every(w => w.k === 'probe' && !w.recover)) out.push(T.chip.normal);
    if (this.defaulted) out.push(T.chip.at(this.defaulted === 21 ? 22 : this.defaulted + 1));
    const other = this.world.channels.find(c => c.pret && this.to.length && !this.to.some(d => d.channel?.noeud.type === c.noeud.type));
    if (other) out.push(T.chip.on(CHANNEL_TYPES[other.noeud.type]));
    if (this.to.length && this.when.every(w => w.k === 'cron' && w.days === '*' && w.dom === '*' && Array.isArray(w.hours))) out.push(T.chip.week);
    if (events.length && !q.window && !orders && this.to.some(d => d.channel)) out.push(T.chip.nights);
    return out.slice(0, 3);
  }
}
const isTimed = w => w.k === 'cron' || w.k === 'interval';
const settled = (request, world) => { const b = new Builder(request, world); b.settle(); return b; };
/** Why the request cannot be done, said to the person who asked. */
class Refusal extends Error {
  constructor(text, chips = []) { super(text); this.chips = chips; }
}

/* ── Is it already there? ── */

// What makes two workflows do the same thing. Names and messages do not count.
const SAME = {
  'trigger.cron': ['expr'], 'trigger.interval': ['every'], 'trigger.hub': ['event'], 'trigger.workflow': ['workflow', 'status'], 'trigger.probe': ['instance', 'probe', 'op', 'threshold', 'for', 'recover'],
  'logic.if': ['value', 'op', 'compare'], 'logic.filter': ['value', 'op', 'compare'], 'logic.wait': ['duration'], 'logic.hours': ['days', 'from', 'to', 'pass', 'else'], 'data.hub': ['instance'], 'out.telegram': ['chat'], 'out.ntfy': ['topic'],
};
const print = n => [n.type, n.instanceId || '', n.ref || '', ...(n.type === 'service.action' ? [JSON.stringify(Object.entries(n.params || {}).sort())] : (SAME[n.type] || []).map(k => String(n.params?.[k] ?? '')))].join('|');
function signature(graph) {
  const at = new Map(graph.nodes.map(n => [n.id, print(n)]));
  return JSON.stringify([[...at.values()].sort(), (graph.edges || []).map(e => `${at.get(e.from)}>${e.port || 'main'}>${at.get(e.to)}`).sort()]);
}
/** The workflow that already does it: same blocks, same account (its key is compared by name, never read), same text if one was given. */
function twin(b) {
  const sign = signature(b.graph), said = b.q.text && literal(b.q.text);
  const keys = g => g.nodes.filter(n => n.type.startsWith('out.')).map(n => String(n.params?.webhook || n.params?.token || '')).sort().join('\n');
  return b.world.workflows.find(w => {
    if (!w.graph?.nodes?.length || signature(w.graph) !== sign) return false;
    if (said && !w.graph.nodes.some(n => String(n.params?.message || '').includes(said))) return false;
    try { return keys(b.world.raw(w.id)) === keys(b.graph); } catch { return false; }
  });
}
/** Alerts the Hub already sends by itself (Settings → Alerts). */
const builtInTells = (w, on) => (w.k === 'hub' && ['service.unreachable', 'service.back'].includes(w.event) && on.service) || (w.k === 'workflow' && w.status === 'error' && on.workflow);

/* ── The answer ── */

/** Where the interface goes to show what an answer speaks of. A question stays where it is asked. */
const KEYS = service => (service ? { page: 'secrets', ref: service } : null), ALERTS = { page: 'settings', ref: 'alertes' };
const THESE = workflows => ({ page: 'wf', ref: workflows.slice(0, 20).map(f => f.name) });

const CAN_RENAME = name => !/\d\s*$|\((?:copie|bis)\)/i.test(name); // « Alertes 2 »: the Hub refuses numbered copies as new names

function build(b, text, previous) {
  const { q, T, world } = b, on = world.builtIn, kept = previous?.workflow ? world.workflows.find(w => w.name === previous.workflow) : null;
  const memory = more => ({ ...q, ...(b.to.length && !q.where ? { where: b.to[0].log ? { journal: true } : { canal: b.to[0].channel.canal } } : {}), ...(kept ? { workflow: kept.name, title: previous.title } : {}), ...more });
  const understood = () => T.understood(b.moments(), listOf([...b.doing(), ...(q.notify || q.where ? [b.writing()] : [])], T.and));
  const refuse = (why, chips = [], fill) => ({ reponse: `${understood()}\n\n${why}`, relances: chips, view: KEYS(fill), automatisation: memory() });
  b.settle();
  // Where to write: asked, or useful because an order will wait for an approval.
  if (q.notify || q.where) {
    for (const where of [q.where, ...(q.also || [])]) {
      const d = b.destination(where);
      if (d.ask) return ask(b, d, text, understood(), memory());
      if (d.refuse) {
        const others = uniq(world.channels.filter(c => c.pret && c.noeud.type !== where?.type && c.canal !== where?.canal).map(c => CHANNEL_TYPES[c.noeud.type]));
        return refuse(d.refuse, [...others.slice(0, 2).map(T.chip.on), T.chip.log], d.fill);
      }
      if (!b.to.some(x => x.log === d.log && x.channel === d.channel)) b.to.push(d);
    }
  } else if (q.actions.some(a => b.action(a).risk === 'destructive')) {
    const d = b.destination(null);
    if (d.channel) b.to.push(d);
  }
  // Told already by the Hub's own alerts.
  const told = on?.canal && !q.actions.length && !q.report && !q.text ? q.when.filter(w => builtInTells(w, on.types)) : [];
  if (told.length === q.when.length && !told.some(w => w.for) && !q.window && !kept && (!q.where || b.to.every(d => d.channel?.canal === on.canal))) return { reponse: T.builtIn(on.canal), view: ALERTS, automatisation: memory() };
  if (told.length && b.to.some(d => d.channel)) b.notes.add((q.window ? T.anytime : T.doubled)(on.canal));
  if (q.window) b.notes = new Set([b.rest(), ...b.notes]);

  let graph;
  try { graph = b.assemble(); } catch (e) { if (!(e instanceof Refusal)) throw e; return refuse(e.message, e.chips); }
  const same = twin(b);
  if (same) return same.enabled ? { reponse: T.already(same.name), view: THESE([same]), automatisation: memory({ workflow: same.name, title: previous?.title || '' }) }
    : { reply: T.asleep(same.name), steps: [{ tool: 'enable_workflow', args: { workflow: same.name } }], relances: [], automatisation: memory({ workflow: same.name, title: previous?.title || '' }) };

  const others = kept ? [] : alreadyTelling(b);
  if (others.length) b.notes.add(T.overlap(listOf(others.map(f => T.quoted(f.name)), T.and), others.length > 1));
  const title = b.title(), said = [b.summary().trim(), [...b.notes].join(' ')].filter(Boolean).join('\n\n');
  if (kept) {
    // The name follows what the workflow does, unless its owner chose it.
    const fresh = q.name && q.name !== previous.name ? q.name : previous.title && kept.name.startsWith(previous.title) && title !== previous.title ? title : '';
    const name = fresh && fresh !== kept.name ? world.freeName(fresh) : '', renamed = name && CAN_RENAME(name) ? name : '';
    return { reply: `${T.changed(kept.name)}\n\n${said}`, steps: [{ tool: 'update_workflow', args: { workflow: kept.name, graph, ...(renamed ? { name: renamed } : {}) } }, ...(kept.enabled ? [] : [{ tool: 'enable_workflow', args: { workflow: renamed || kept.name } }])],
      relances: b.chips(), automatisation: memory({ workflow: renamed || kept.name, title: renamed ? title : previous.title }) };
  }
  const name = world.freeName(title);
  return { reply: said, steps: [{ tool: 'create_workflow', args: { name, graph } }, { tool: 'enable_workflow', args: { workflow: name } }], relances: [...others.slice(0, 1).map(f => T.chip.replace(f.name)), ...b.chips()], automatisation: memory({ workflow: name, title }) };
}
/** Workflows that already write on the same occasion, another way: « à 95 % » when one does it at 90. */
function alreadyTelling({ q, to, graph, world }) {
  if (q.actions.length || q.report || q.text || !to.some(d => d.channel)) return [];
  const starts = graph.nodes.filter(n => n.type.startsWith('trigger.') && n.type !== 'trigger.cron'), mine = hears({ graph }, world);
  return world.workflows.filter(f => f.enabled && sends(f) && f.graph.nodes.some(n => starts.some(s => sameOccasion(s, n, {})))
    && (!starts.every(s => s.type === 'trigger.hub') || hears(f, world).some(id => mine.includes(id)))).slice(0, 3);
}

/** Several accounts fit: the person chooses, and the answer carries the request on. */
function ask({ T, world }, { ask: options, type }, text, understood, automatisation) {
  const choix = world.advise(options, text).map(c => ({ ...c, usage: 'message' })), best = choix.find(c => c.recommande), names = choix.map(c => c.canal);
  return { reponse: `${understood}\n\n${type ? T.which(CHANNEL_TYPES[type], names) : T.whichAny(names)}${best ? T.advise(best.canal, best.pourquoi) : ''}${T.whichOne}`,
    choix, relances: names.slice(0, 3).map(T.on), automatisation };
}

/** « Lance un scan »: orders to run once, now. What they need and was not said is for the model. */
function runNow(b) {
  const { q, T, world } = b;
  if (!q.actions.length) {
    const said = q.report ? (q.report.services.length ? q.report.services : ['']).map(instance => world.report({ instance, lang: b.lang }).text).join('\n\n') : literal(q.text);
    if (!q.where) return { reponse: said, relances: [T.chip.mornings], view: !q.report ? null : q.report.services.length ? { page: 'ext', ref: q.report.services } : { page: 'dash' } };
    const d = b.destination(q.where);
    if (d.ask) return { reponse: `${T.whichAny(d.ask.map(c => c.canal))}${T.whichOne}`, choix: d.ask.map(c => ({ ...c, usage: 'message' })), relances: d.ask.slice(0, 3).map(c => T.on(c.canal)) };
    if (d.log) return { unknown: [] };
    if (d.refuse) return { reponse: d.refuse, relances: [], view: KEYS(d.fill) };
    b.to.push(d);
    return { reply: `${cap(b.writing())}.`, steps: [{ tool: 'envoyer_message', args: { canal: d.channel.canal, type: d.channel.noeud.type, params: { ...d.channel.noeud.params, message: said } } }], relances: [] };
  }
  try {
    const steps = q.actions.map(a => ({ tool: 'run_action', args: { instance: b.service(a.instanceId).name, action: a.ref, params: b.inputs(a, null).params } }));
    return { reply: q.actions.map(a => cap(T.running(orderWords(b.action(a), b.lang).doing, b.service(a.instanceId).name))).join('\n'), steps, relances: [] };
  } catch (e) { if (e instanceof Refusal) return { unknown: [] }; throw e; }
}

/* ── « Désactive « X » », « supprime-le » ── */

/** What people say before the order itself: « bon finalement, supprime-le ». */
const LEAD = "^(?:(?:ok|okay|d'accord|bon|alors|stp|svp|please|non|no|finalement|en faite?|du coup|maintenant|et|puis|actually|now|and|then|well|hey)[\\s,.!:]+){0,3}";
const ASKED = LEAD + "(?:(?:est[- ]ce que )?(?:tu peux|peux[- ]tu|tu pourrais|pourrais[- ]tu)|can you|could you|je veux|je voudrais|i want to)?\\s*";
const COMMANDS = Object.entries({
  rename: 'renomme[rz]?|rename',
  enable: "(?:n')?(?:re)?active[rz]?|rallume[rz]?|remets? en (?:marche|route)|remets?|reprends?|resume|enable|(?:re)?activate|turn (?:back )?on|switch (?:back )?on|(?:ne |n')(?:lance[rz]?|execute[rz]?|fais tourner)(?=.* que )|only (?:run|start|execute)",
  disable: "desactive[rz]?|coupe[rz]?|eteins|eteindre|arrete[rz]?|stoppe[rz]?|mets? en pause|suspends?|disable|deactivate|turn off|switch off|stop(?: running| starting)?|pause|(?:ne |n')(?:lance[rz]?|execute[rz]?|fais) (?:plus|pas|jamais)(?: tourner)?|(?:don't|do not|never) (?:run|start|execute)",
  delete: 'supprime[rz]?|efface[rz]?|delete|remove',
  test: 'teste[rz]?|essaie|essaye[rz]?|lance[rz]?|execute[rz]?|fais tourner|test|try|run|execute|start',
}).map(([what, verbs]) => [what, new RegExp(`${ASKED}(?:${verbs})(?![a-z0-9])`)]);
const KIND = '(?:workflow|automatisation|automation|regle|rule)';
const THIS_ONE = new RegExp(`^[- ]*(?:le|la|ca|cela|it|that|this|(?:ce|cet|cette|this|that|the|le|la|l') ?${KIND})(?=$| (?:en|to|as) )`);
const TOOLS = { enable: 'enable_workflow', disable: 'disable_workflow', delete: 'delete_workflow', test: 'test_workflow' };
// « toutes mes automatisations », « les » (the ones just spoken of), « mes alertes ».
const ALL = `(?:(?:tou(?:te)?s|all|every)(?: (?:les|mes|nos|the|my|our|of (?:the|my)))?|mes|les|my|the)`;
const THEM = /^[- ]*(?:les|them|those|these)(?: (?:tou(?:te)?s(?: les \w+)?|all|both))?$/, ALL_FLOWS = new RegExp(`^ ?(?:${ALL} ${KIND}s|every ${KIND})(?: (?:actifs?|actives?|active|enabled|running))?$`);
const ALL_ALERTS = new RegExp(`^ ?${ALL} (?:alertes?|alerts?|notifications?|notifs?|messages?)$`);
const AT_ONCE = 100, QUOTED = /[«"“]\s*([^«»"“”]+?)\s*[»"”]/g;
// What can go with a name and changes nothing to the order.
const FILLER = new RegExp(`(?<![a-z0-9'])(?:${KIND}s?|l[ae]s?|mon|ma|mes|ce|cet|cette|the|my|this|that|une fois|once|pour (?:moi|voir|de bon)|tout de suite|immediatement|definitivement|completement|totalement|right (?:now|away)|for (?:me|good)|completely|permanently|again|(?:a|de) nouveau|maintenant|now|et|and)(?![a-z0-9'])|l'|[^a-z0-9]+`, 'g');
/** « A », « B », « C » et 14 autres. */
const few = (list, T) => (list.length > 5 ? listOf([...list.slice(0, 4).map(f => T.quoted(f.name)), T.others(list.length - 4)], T.and) : listOf(list.map(f => T.quoted(f.name)), T.and));
/** What « réactive-les » and « réactive-le » will mean in the next sentence. */
const memoryOf = list => (list.length > 1 ? { automatisation: { those: list.slice(0, AT_ONCE).map(f => f.name) } } : list.length ? { automatisation: { workflow: list[0].name } } : {});
/** The same order for several workflows: only the ones it changes, and why the others stay as they are. */
function inOneGo(what, list, world, lang) {
  const T = TEXTS[lang], C = T.command, S = T.stop, change = list.filter(f => what === 'delete' || f.enabled === (what === 'disable'));
  if (!list.length) return { reponse: C.none };
  if (!change.length) return { reponse: list.length > 1 ? (what === 'enable' ? C.allOn : S.off)(few(list, T)) : C[what === 'enable' ? 'on' : 'off'](list[0].name), view: THESE(list), ...memoryOf(list) };
  const stuck = what === 'enable' ? change.filter(f => !world.ready(f.graph)) : [], can = change.filter(f => !stuck.includes(f)).slice(0, AT_ONCE);
  if (!can.length) return { reponse: C.stuck(few(stuck, T), stuck.length > 1), view: THESE(stuck) };
  const names = few(can, T), said = can.length === 1 ? C[what](can[0].name) : what === 'enable' ? C.enableAll(names) : what === 'delete' ? S.deletes(names) : S.several(names);
  const notes = [stuck.length ? C.stuck(few(stuck, T), stuck.length > 1) : '', what === 'disable' && list === world.workflows && world.builtIn?.canal ? S.hubToo(world.builtIn.canal) : ''].filter(Boolean).join(' ');
  return { reply: [said, notes].filter(Boolean).join('\n\n'), steps: can.map(f => ({ tool: TOOLS[what], args: { workflow: f.name } })), relances: [], ...(what === 'delete' ? {} : memoryOf(can)) };
}

const straight = t => String(t).normalize('NFC').replace(/[‘’ʼ´`]/g, "'"), plain = t => flat(straight(t)).trim();

// « turn it off », « turn “X” back on », « mets « X » en pause la nuit »: the verb in one piece.
const SPLIT = [['(turn|switch)\\s+(?!on\\b|off\\b|back\\b)', '(back on|on|off)'], ['(mets?|remets?)\\s+(?!en\\s)', '(en (?:pause|marche|route))']]
  .flatMap(([verb, way]) => ['([\\s.!?]*)$', '(?![\\w-])(.+)$'].map(end => new RegExp(`^(\\W*(?:please\\s+)?)${verb}(.+?)\\s+${way}${end}`, 'i')));
// « « X » ne doit pas tourner la nuit », « je ne veux plus que « X » tourne le week-end »: turned off at those hours.
const RUNS = "(?:tourner?|se\\s+(?:lancer?|d[ée]clencher?)|s'ex[ée]cuter?|d[ée]marrer?|partir|parte|(?:to\\s+)?(?:run|start))(?![\\p{L}])";
const MUST_NOT = [`^\\s*(.{2,90}?)\\s+(?:ne\\s+(?:doit|devrait)\\s+(?:pas|plus|jamais)|(?:must|should)(?:\\s+not|n't)(?:\\s+ever)?)\\s+${RUNS}(.*)$`, `^\\s*(?:je\\s+(?:ne\\s+)?veux\\s+(?:pas|plus)\\s+que|i\\s+(?:don't|do\\s+not)\\s+want)\\s+(.{2,90}?)\\s+${RUNS}(.*)$`].map(x => new RegExp(x, 'iu'));
// « rappelle-moi que « X » ne doit pas tourner »: a reminder, not an order about « X ».
const NOT_A_NAME = /(?<![a-z0-9])(?:qu[e']|quand|lorsqu[e']|si|when(?:ever)?|if|that|[a-z]+[- ]moi|remind|tell|notify)(?![a-z0-9])/;
function inOnePiece(text) {
  const not = MUST_NOT.map(re => re.exec(text)).find(m => m && !NOT_A_NAME.test(flat(m[1].replace(QUOTED, ' '))));
  if (not) return `${languageOf(text) === 'en' ? 'disable' : 'désactive'} ${not[1]}${not[2]}`;
  const m = SPLIT.map(re => re.exec(text)).find(x => x && (!/\w/.test(x[5]) || timesIn(x[5])?.alone));
  return m ? `${m[1]}${m[2]} ${m[4]} ${m[3]}${m[5]}` : text;
}
// « active-le aussi le samedi », « turn it off on weekends too »: orders add up anyway, the word goes (names are left alone).
const AS_WELL = /([«"“][^«»"“”]*[»"”])|(?:^|\s+)(?:aussi|[ée]galement|also|too|as\s+well)(?![\p{L}\d'-])/giu;
/** The workflow a name stands for: this very name, else the only one that has it in its own. */
function byName(name, world, loose = true) {
  const wanted = plain(name || '');
  if (wanted.length < 2) return { several: [] };
  const near = loose && wanted.length > 5 ? world.workflows.filter(w => plain(w.name).includes(wanted)) : [], first = near.filter(w => plain(w.name).startsWith(wanted));
  return { w: world.workflows.find(w => plain(w.name) === wanted) || (near.length === 1 ? near[0] : first.length === 1 ? first[0] : null), several: first.length ? first : near };
}
// « désactive-le la nuit »: « le » is the workflow, not the article of what follows.
const PRONOUN = /^(?:-(?:les?|la)(?=\s)|\s+(?:les?|la)(?=\s+(?:l[ae]s?\s|l'|en\s|pendant|durant|du\s|de\s|entre|apres|avant|sauf|seulement|uniquement|pas\s|meme|a\s|tou|chaque)))/;
function orderTimes(raw) {
  const own = PRONOUN.exec(flat(raw))?.[0] || '', when = timesIn(neither(raw.slice(own.length)));
  return own && when ? { ...when, words: own + when.words, times: when.times.map(p => ({ ...p, at: p.at + own.length, end: p.end + own.length })) } : when;
}
/** An order about a workflow that exists, said by its name (or « le », just after having built it). */
function command(text, world, previous) {
  if (text.length > 160) return null;
  text = inOnePiece(straight(text).replace(AS_WELL, (_, name) => name || '').trim());
  const said = flat(text), found = COMMANDS.map(([what, re]) => [what, re.exec(said)]).find(([, m]) => m);
  if (!found) return null;
  const lang = languageOf(text), W = TEXTS[lang], T = W.command, { 0: head } = found[1];
  let [what] = found;
  const rest = said.slice(head.length).replace(/[\s,]+(?:stp|svp|s'il te plait|please|maintenant|now)?[\s.!?]*$/, ''), raw = text.slice(head.length, head.length + rest.length);
  const quotes = [...raw.matchAll(QUOTED)].map(m => m[1]), list = names => world.workflows.filter(f => names.includes(f.name));
  // « désactive « X » la nuit »: its hours change, the workflow itself stays as it is.
  const when = what === 'rename' ? null : orderTimes(raw), short = when && flat(when.words).replace(/\s+/g, ' ').trimEnd();
  if (what === 'test' && when?.times.length && !when.times.some(p => p.bare)) what = 'enable'; // « lance « X » seulement la nuit »
  if (when) when.back = /reactiv|rallume|remet|reprend|resume|back on/.test(head);
  if (TOOLS[what] && what !== 'test') {
    const group = words => (ALL_FLOWS.test(words) ? world.workflows : THEM.test(words) && previous?.those ? list(previous.those) : THEM.test(words) && previous?.workflow ? list([previous.workflow]) : null);
    const all = group(rest), some = !all && when && group(short);
    if (all) return inOneGo(what, all, world, lang);
    if (some) return atTimes(what, some, when, raw, world, lang);
    if (ALL_ALERTS.test(rest) && what === 'enable') return world.workflows.some(sends) ? inOneGo(what, world.workflows.filter(sends), world, lang) : null;
    if (ALL_ALERTS.test(rest)) return silence(what === 'disable' ? W.stop.nothing : W.stop.nothingLeft, world, previous);
    if (when && ALL_ALERTS.test(short)) return alertsAt(what, when, raw, world, lang);
  }
  const several = found => ({ reponse: T.several(listOf(found.slice(0, 6).map(f => W.quoted(f.name)), W.or)), relances: T.verbs[what] ? found.slice(0, 3).map(f => `${T.verbs[what]} ${W.quoted(f.name)}`) : [], view: THESE(found) });
  /** The words said besides the name: a time of the week, or something this order does not cover. */
  const besides = text => (flat(text).replace(FILLER, '') ? text.replace(/\s+/g, ' ').trim() : ''), outside = (text, name = '') => text.replace(QUOTED, ' ').replace(name, ' ');
  const act = (them, words, timed) => {
    const left = besides(words);
    if (left) return { unknown: [left], why: T.more(left, listOf(them.map(f => W.quoted(f.name)), W.and)) };
    if (timed) return atTimes(what, them, when, raw, world, lang);
    return what === 'test' ? { reply: them.map(f => T.test(f.name)).join('\n'), steps: them.map(f => ({ tool: TOOLS.test, args: { workflow: f.name } })), relances: [], ...memoryOf(them) } : inOneGo(what, them, world, lang);
  };
  if (quotes.length > 1 && what !== 'rename') { // « active « X » et « Y » »
    const all = quotes.slice(0, 20).map(q => ({ q, ...byName(q, world) })), lost = all.find(x => !x.w);
    if (lost) return lost.several.length ? several(lost.several) : { unknown: [], why: T.missing(lost.q) };
    return act(uniq(all.map(x => x.w)), outside(when ? when.words : raw), when);
  }
  let name, to = '', words = '', timed = false, loose = true;
  // « renomme-le « CPU chaud » »: the quote is the new name, not the workflow.
  const it = [rest, short].map(x => (x ? THIS_ONE.exec(x) : null)), renamed = what === 'rename' && quotes.length === 1 && /^[- ]*(?:le|la|ca|cela|it|that|this)\s*[«"“]/.test(rest);
  if (it[0] || it[1] || renamed) {
    if (!previous?.workflow) return whichOne(world, lang, what);
    name = previous.workflow; to = quotes[0] || ''; timed = !!it[1] && !!when;
    if (what !== 'rename') words = timed ? short.slice(it[1][0].length) : raw.slice(it[0][0].length);
  } else {
    const cut = what === 'rename' ? / (?:en|to|as) /.exec(rest) : null, own = x => x.trim().replace(new RegExp(`^(?:(?:le|la|les|mon|ma|the|my)\\s+|l['’])?(?:${KIND}\\s+)?`, 'i'), '');
    // « lance le scan du réseau » runs the scan itself, not the workflow that also does it.
    if (what === 'test' && !quotes.length && !new RegExp(KIND).test(rest)) loose = false;
    if (quotes[0] && raw.indexOf(quotes[0]) < (cut?.index ?? Infinity)) { name = quotes[0]; timed = !!when; if (what !== 'rename') words = outside(when ? when.words : raw); }
    else name = own(cut ? raw.slice(0, cut.index) : raw);
    to = cut ? quotes.find(x => raw.indexOf(x) > cut.index) || raw.slice(cut.index + cut[0].length).trim() : '';
  }
  if (plain(name || '').length < 2 || (what === 'rename' && !to)) return null;
  let match = byName(name, world, loose);
  // « désactive Sauvegarde NAS la nuit »: a name of its own comes first, then a time.
  if (!match.w && when && !quotes.length) { const other = byName(when.words.trim().replace(/^(?:(?:le|la|les|mon|ma|the|my)\s+|l['’])/i, ''), world, loose); if (other.w || other.several.length) { match = other; timed = true; } }
  const { w } = match;
  if (!w) return match.several.length ? several(match.several) : new RegExp(KIND).test(rest) || quotes.length ? { unknown: [], why: T.missing(name) } : null;
  if (what !== 'rename' && (timed || besides(words))) return act([w], words, timed);
  const memory = { automatisation: previous?.workflow === w.name ? previous : { workflow: w.name } };
  if (what === 'rename') {
    const taken = world.workflows.find(x => x !== w && plain(x.name) === plain(to));
    if (taken) return { reponse: T.taken(to), view: THESE([taken]), ...memory };
    return { reply: T.rename(w.name, to), steps: [{ tool: 'update_workflow', args: { workflow: w.name, name: to } }], relances: [], automatisation: { ...memory.automatisation, workflow: to, name: to } };
  }
  if (what === 'enable' && w.enabled) return { reponse: T.on(w.name), view: THESE([w]), ...memory };
  if (what === 'disable' && !w.enabled) return { reponse: T.off(w.name), view: THESE([w]), ...memory };
  return { reply: T[what](w.name), steps: [{ tool: TOOLS[what], args: { workflow: w.name } }], relances: [], ...(what === 'delete' ? {} : memory) };
}

/* ── « Ne me préviens plus quand… » ── */

const sends = f => (f.graph?.nodes || []).some(n => n.type.startsWith('out.') && n.type !== 'out.log');
/** « désactive-le », « arrête de m'écrire », with nothing to tell which one: the ones it may be, to pick from. */
function whichOne(world, lang, what = 'disable') {
  const T = TEXTS[lang], C = T.command, on = world.workflows.filter(f => f.enabled && sends(f));
  if (what !== 'disable') {
    const any = world.workflows.filter(f => what !== 'enable' || !f.enabled);
    return { reponse: any.length ? C.several(listOf(any.slice(0, 6).map(f => T.quoted(f.name)), T.or)) : T.whose, relances: C.verbs[what] ? any.slice(0, 3).map(f => `${C.verbs[what]} ${T.quoted(f.name)}`) : [], view: any.length ? THESE(any) : null };
  }
  return { reponse: on.length ? T.stop.which(listOf(on.slice(0, 6).map(f => T.quoted(f.name)), T.and)) : T.whose, relances: on.slice(0, 3).map(f => T.stop.chip(f.name)), view: on.length ? THESE(on) : null };
}
const HUB_PAIR = ['service.unreachable', 'service.back'], INSTANCE = see('instanceId');
/** The services a workflow about the state of services really speaks of, its filters considered. */
const hears = (f, world) => world.services.map(x => x.id).filter(id => f.graph.nodes.every(({ type, params: p }) => {
  if (type !== 'logic.filter' || ![p?.value, p?.compare].includes(INSTANCE)) return true;
  const [a, b] = [p.value, p.compare].map(x => (x === INSTANCE ? id : String(x ?? '')));
  return { '=': a === b, '!=': a !== b, contient: a.includes(b), 'ne contient pas': !a.includes(b) }[p.op] ?? true;
}));
/** The same graph, deaf to these services from now on: a filter right behind its triggers. */
function without(f, ids, name) {
  const graph = structuredClone(f.graph), params = ids.length > 1 ? { value: ids.join(' '), op: 'ne contient pas', compare: INSTANCE } : { value: INSTANCE, op: '!=', compare: ids[0] };
  for (const start of graph.nodes.filter(n => n.type === 'trigger.hub' && HUB_PAIR.includes(n.params?.event))) behind(graph, start, 'logic.filter', name, params);
  return graph;
}

/* ── « Ne me préviens plus la nuit », « désactive « X » le week-end » ── */

const MANY = 30; // graphs one sentence can change
const writes = f => (f.graph?.nodes || []).some(n => CHANNEL_TYPES[n.type]);
const labels = lang => ({ lang, hours: w => cap(windowLabel(w, lang, true)), check: TEXTS[lang].node.check, still: TEXTS[lang].node.still });
const updates = done => done.map(r => ({ tool: 'update_workflow', args: { workflow: r.f.name, graph: r.graph } }));
/** The window an order leaves: « plus la nuit » keeps everything but the night. */
const flip = w => w && combine([{ days: w.days, hours: w.hours, not: !w.not }]);
/** After « ne … plus », « ni la nuit ni le week-end » adds a time as « et » does. */
const neither = text => text.replace(/(?<![\p{L}\d'])(ni|nor)(?![\p{L}\d'])/giu, x => (x.length === 2 ? 'et' : 'and'));
/** « sur Telegram »: the only kind of channel the sentence is about. */
const channelIn = text => { const m = /(?<![a-z])(telegram|discord|slack|ntfy)(?![a-z])/.exec(flat(text)); return m ? `out.${m[1]}` : ''; };
const onChannel = (only, lang) => (only ? ` ${lang === 'en' ? 'on' : 'sur'} ${CHANNEL_TYPES[only]}` : '');
const sameHours = (a, b) => a.not === b.not && String(a.days) === String(b.days) && String(a.hours) === String(b.hours);

/** The messages of these workflows keep to a window. `wider`: those that also speak of something else; `instead`: the window it takes the place of. */
function quiet(list, window, lang, { only = '', wider = [], note = '', instead = null } = {}) {
  const T = TEXTS[lang], H = T.hours, all = list.map(f => {
    const from = (instead && swap(f.graph, w => sameHours(w, instead), window, labels(lang), only).graph) || f.graph, kept = hush(from, window, labels(lang), only);
    const rest = kept.tied ? {} : keepRest(kept.graph || from, window, labels(lang), only), graph = kept.tied ? null : rest.graph || kept.graph || (from === f.graph ? null : from);
    return { f, ...kept, graph, asks: graph && window.wait ? asksAgain(graph, window, only) : '' };
  });
  const done = all.filter(r => r.graph).slice(0, MANY), tied = all.filter(r => r.tied).map(r => r.f), names = l => few(l, T), said = windowLabel(window, lang) + onChannel(only, lang), but = barring(window), rest = cap(restLabel(window, lang)), until = openingLabel(window, lang);
  const notes = [tied.length ? H.tied(names(tied), tied.length > 1) : '', note].filter(Boolean).join(' '), memory = l => ({ automatisation: { ...memoryOf(l).automatisation, quiet: window, ...(only ? { only } : {}) } });
  if (!done.length) return { reponse: [tied.length ? '' : H.calm(said, but), notes].filter(Boolean).join(' '), view: THESE(list), ...memory(list) };
  const mine = done.map(r => r.f), also = mine.filter(f => wider.includes(f)), merged = done.some(r => r.merged), next = merged ? H.next : until, never = window.wait ? [] : mine.filter(f => idle(f.graph, window));
  const waits = !window.wait ? T.rest.silent(rest) : done.every(r => r.asks === 'all') ? T.rest.outage(rest, next) : [T.rest.wait(rest, next), done.some(r => r.asks) ? T.rest.checked : ''].filter(Boolean).join(' ');
  const reply = [H.keeps(names(mine), mine.length > 1, said, but), waits, merged ? H.merged : '', never.length ? H.unheard(names(never), never.length > 1) : '', also.length ? H.wider(names(also), also.length > 1) : ''].filter(Boolean).join(' ');
  return { reply: [reply, notes].filter(Boolean).join('\n\n'), steps: updates(done), relances: [window.wait ? T.chip.skip : T.chip.later], ...memory(mine) };
}
/** The same for every active workflow that writes to the person. */
function everywhere(window, text, world, lang) {
  if (!window) return { unknown: [text.trim().replace(/[\s.!]+$/, '')] };
  const T = TEXTS[lang], only = channelIn(text), hub = world.builtIn?.canal, list = world.workflows.filter(f => f.enabled && writes(f));
  const note = hub && (!only || world.channels.find(c => c.canal === hub)?.noeud.type === only) ? T.hours.hub(hub) : '';
  return list.length ? quiet(list, window, lang, { only, note }) : { reponse: [T.stop.nobody, note].filter(Boolean).join(' '), view: note ? ALERTS : null };
}
/** « préviens-moi aussi la nuit »: these times count again, all of them with « à toute heure ». Null when nothing held them back. */
function again(list, { times, open }, lang, { whole = false, only = '' } = {}) {
  const T = TEXTS[lang], done = list.map(f => ({ f, ...lift(f.graph, open ? null : times, labels(lang), { whole, only }) })).filter(r => r.graph).slice(0, MANY), mine = done.map(r => r.f);
  const when = open ? T.hours.always : listOf(times.map(({ days, hours: h }) => windowLabel({ days, hours: h }, lang, true)), T.and);
  return done.length ? { reply: T.hours[whole ? 'back' : 'again'](few(mine, T), mine.length > 1, when + onChannel(only, lang)), steps: updates(done), relances: [], ...memoryOf(mine) } : null;
}
/** Whole workflows kept to a window, « désactive « X » la nuit »; `on`: turned on as well. */
function rested(list, window, lang, on = false) {
  const T = TEXTS[lang], H = T.hours, kept = { ...window, wait: false }, done = list.map(f => ({ f, ...pause(f.graph, kept, labels(lang)) })).filter(r => r.graph).slice(0, MANY), asleep = on ? list.filter(f => !f.enabled).slice(0, MANY) : [];
  const mine = list.filter(f => asleep.includes(f) || done.some(r => r.f === f)), never = mine.filter(f => idle(f.graph, kept)), memory = l => ({ automatisation: { ...memoryOf(l).automatisation, quiet: kept, whole: true } });
  if (!mine.length) return { reponse: list.length === 1 && !on ? H.never(list[0].name) : T.same, view: THESE(list), ...memoryOf(list) };
  return { reply: `${H.runs(few(mine, T), mine.length > 1, windowLabel(kept, lang), barring(kept))} ${T.rest.idle(cap(restLabel(kept, lang)))}${done.some(r => r.merged) ? ` ${H.merged}` : ''}${never.length ? ` ${H.dead(few(never, T), never.length > 1)}` : ''}`,
    steps: [...updates(done), ...asleep.map(f => ({ tool: 'enable_workflow', args: { workflow: f.name } }))], relances: [], ...memory(mine) };
}
/** An order with a time of the week. Nothing is deleted for that, and nothing turned off but what only runs at those hours. */
function atTimes(what, list, when, raw, world, lang) {
  const T = TEXTS[lang], { times, open } = when, on = list.filter(f => f.enabled), window = !open && times.length ? combine(times) : null;
  const lost = () => { const words = listOf(times.map(p => raw.slice(p.at, p.end).trim()), T.and); return { unknown: [words], why: T.command.more(words, few(list, T)) }; };
  if (!list.length) return { reponse: T.command.none };
  if (what === 'enable') {
    const back = (open || times.every(p => p.bare || p.even)) && again(on, when, lang, { whole: true });
    // « réactive-le la nuit », and it never stopped at night.
    if (!back && when.back && !open && on.length === list.length) return { reponse: T.same, view: THESE(list), ...memoryOf(list) };
    return back || (open ? inOneGo('enable', list, world, lang) : window ? rested(list, window, lang, true) : lost());
  }
  if (what !== 'disable' || !window) return lost();
  if (!on.length) return inOneGo('disable', list, world, lang);
  const left = flip(window), over = on.filter(f => idle(f.graph, left)), stay = on.filter(f => !over.includes(f)), off = over.length ? inOneGo('disable', over, world, lang) : null;
  if (off) off.reply = `${T.hours.over(few(over, T), over.length > 1)} ${off.reply}`;
  if (!stay.length) return off;
  const kept = rested(stay, left, lang);
  return off ? { ...off, ...memoryOf(on), reply: [kept.reply, off.reply].filter(Boolean).join('\n\n'), steps: [...(kept.steps || []), ...off.steps] } : kept;
}
/** « coupe mes alertes la nuit », « réactive les notifications le week-end ». */
function alertsAt(what, when, raw, world, lang) {
  const window = !when.open && when.times.length ? combine(when.times) : null;
  if (what === 'disable') return everywhere(flip(window), raw, world, lang);
  if (what !== 'enable') return { unknown: when.times.map(p => raw.slice(p.at, p.end).trim()) };
  if (!when.open && !when.times.every(p => p.bare || p.even)) return everywhere(window, raw, world, lang);
  return again(world.workflows.filter(f => f.enabled && writes(f)), when, lang, { only: channelIn(raw) }) || { reponse: TEXTS[lang].same };
}

const TELL_ME = new RegExp(`${LEAD}(?:(?<only>only|just|seulement|uniquement) |ne (?=.{2,60} qu))?(?:(?:me |m')(?:previens|avertis|alerte|notifie|ecris|reveille|derange|dis|envoie)(?: rien)?(?= qu)|(?:previens|prevenez|avertis|alerte|notifie|ecris|reveille|derange)[- ]moi|tu (?:peux|pourras) (?:me |m')(?:prevenir|avertir|alerter|notifier|ecrire|reveiller|deranger)|(?:you (?:can|may) )?(?:tell|notify|alert|warn|message|write to|wake|disturb) me(?: up)?)(?![a-z])(?:\\s*(?:de nouveau|a nouveau|encore|again))*`);
/** Does this request write to the person? « pas la nuit » is then said of its messages. */
const tells = q => !!q?.when && !q.where?.journal && !!(q.notify || q.report || q.text);
const ABOUT_ME = /alert|message|notif|previen|derang|reveil|averti|ecri|envoi|envoy|embet|tell|disturb|bother|wake|ping|text|writ|warn/;
const ALSO = /(?<![a-z])(?:aussi|egalement|non plus|also|too|as well|either)(?![a-z])/, RATHER = /(?<![a-z])(?:plutot|finalement|instead|rather|actually)(?![a-z])/;
/** « pas d'alerte la nuit », « préviens-moi aussi le week-end », with nothing built just before: the hours of all the messages. */
function hours(text, world, previous) {
  const said = straight(text), low = flat(said), lang = languageOf(text), old = previous?.quiet, mine = old ? world.workflows.filter(f => (previous.those || [previous.workflow]).includes(f.name)) : [];
  const change = window => ({ ...(previous.whole ? rested(mine, window, lang) : quiet(mine, window, lang, { instead: old, only: previous.only })), corrects: true });
  const rest = mine.length && !previous.whole && readRest(said);
  if (rest) return change({ ...old, wait: rest === 'wait' });
  const asked = TELL_ME.exec(low), head = asked?.[0] || '', only = !!asked?.groups.only, when = timesIn(said.slice(head.length));
  if (!when?.alone) return null;
  const { times, open } = when, bare = p => (p.bare || p.even) && !p.not, plainly = times.length > 0 && times.every(bare), window = times.length ? combine(times) : null;
  if (!head && mine.length && plainly && window && (ALSO.test(low) || RATHER.test(low))) {
    // « et le week-end aussi », « plutôt de 23 h à 8 h », after « ne me préviens plus la nuit ».
    const shut = !old.not && !workday(old), next = ALSO.test(low) ? adjust(old, shut ? window : flip(window), shut) : instead(old, window, true) || adjust(old, window);
    return next ? change({ ...next, wait: old.wait }) : { unknown: [said] };
  }
  if (times.length && (only || !plainly)) return head || (when.quiet && ABOUT_ME.test(low)) ? everywhere(times.some(bare) && !only ? null : window, said, world, lang) : null;
  if (!head) return null;
  const on = world.workflows.filter(f => f.enabled && writes(f)), T = TEXTS[lang];
  // « préviens-moi à toute heure », and nothing was left out.
  return again(on, when, lang, { only: channelIn(said) }) || (open || ALSO.test(low) ? { reponse: on.length ? T.same : T.stop.nobody, view: on.length ? THESE(on) : null } : null);
}

const TO_ME = "(?:me |m'|nous )", THE_ONES = "(?:le |la |l'|les |mon |ma |mes |ce |cette |the |my |this )?(?:workflow|automatisation|automation|alerte|alert|regle|rule|notification)s?";
const NO_MORE = new RegExp(`${LEAD}(?:${[
  `(?:ne |n')?${TO_ME}(?:previen[st]|prevenez|avertis|avertissez|alerte[zs]?|notifie[zs]?|ecri[st]|ecrivez|envoie[zs]?|envoyez|dis|rappelle[zs]?) plus`,
  `arrete[rz]? de ${TO_ME}(?:prevenir|avertir|alerter|notifier|ecrire|envoyer|dire|rappeler)`,
  `je (?:ne )?(?:veux|souhaite) plus (?:etre (?:prevenu|averti|alerte|notifie)(?:\\(?e\\)?)?|que tu ${TO_ME}(?:previennes|avertisses|alertes|notifies|ecrives|envoies|rappelles))`,
  `(?:supprime|efface|desactive|coupe|arrete|stoppe|enleve|retire)[rz]? ${THE_ONES} qui ${TO_ME}(?:previen(?:nen)?t|averti(?:ssen)?t|alerte(?:nt)?|notifie(?:nt)?|ecri(?:ven)?t|envoie(?:nt)?|di(?:sen)?t|rappelle(?:nt)?)`,
  `stop (?:telling|notifying|alerting|warning|messaging|writing to|sending|reminding) me`, `(?:don't|do not) (?:tell|notify|alert|warn|message|write to|send|remind) me(?: any ?more| any longer| again)?`,
  `(?:delete|remove|disable|turn off|switch off|stop) ${THE_ONES} (?:that|which) (?:tells?|notif(?:y|ies)|alerts?|warns?|messages?|writes? to|sends?|reminds?) me`,
].join('|')})(?![a-z])`);
const facing = p => (/^(?:>|>=)$/.test(p?.op) ? 'over' : /^(?:<|<=)$/.test(p?.op) ? 'under' : p?.op);
/** The same occasion, whatever the threshold or the delay chosen that day. */
const sameOccasion = (a, b, w) => a.type === b.type && (
  a.type === 'trigger.probe' ? a.params.instance === b.params?.instance && a.params.probe === b.params?.probe && facing(a.params) === facing(b.params)
    : a.type === 'trigger.service' ? a.instanceId === b.instanceId && a.ref === b.ref
      : a.type === 'trigger.workflow' ? a.params.status === b.params?.status && (!a.params.workflow || a.params.workflow === b.params?.workflow)
        : a.type === 'trigger.cron' && w.hours === null ? w.dom === '*' || String(b.params?.expr).split(/\s+/)[2] === String(w.dom) : print(a) === print(b));
// « le rapport du matin »: when it can have left.
const PART_OF_DAY = { morning: [4 * 60, 12 * 60], noon: [11 * 60, 14 * 60], afternoon: [12 * 60, 19 * 60], evening: [17 * 60, 0], night: [20 * 60, 7 * 60] };
/** The hours to leave out for « ne m'envoie plus le rapport du lundi »; null when it means every one of them. */
const leftOut = w => { const days = w.days === '*' ? null : w.days, hours = PART_OF_DAY[w.part] || null; return w.k === 'cron' && w.hours === null && (days || hours) ? { days, hours, not: true, wait: false } : null; };

// « le rapport du matin », « the Monday report »: named by the time it leaves.
const REPORTS = "(?:rapport|bilan|etat|point|recap|resume|synthese|compte[- ]rendu|report|summar|status|digest)[a-z]*(?![a-z])";
const TIMES = "(?:matin|midi|apres-midi|soir|nuit|week-?end|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|morning|evening|night|monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?(?![a-z])";
const REPORT_OF = new RegExp(`((?<![a-z])${REPORTS}.{0,60}?\\s)(?:du|de la|de l'|des)\\s*(?=${TIMES}(?!\\s+(?:au|a)\\s))`), TIMED_REPORT = new RegExp(`(?<![a-z])(${TIMES})\\s+(${REPORTS})`);
function everyReport(text) {
  const low = flat(text), of = REPORT_OF.exec(low), timed = !of && TIMED_REPORT.exec(low), cut = (m, x) => text.slice(0, m.index) + x + text.slice(m.index + m[0].length);
  return of ? cut(of, `${text.slice(of.index, of.index + of[1].length)}chaque `) : timed ? cut(timed, `${timed[2]} every ${timed[1]}`) : text;
}
/** « le rapport hebdomadaire »: how often it leaves, whatever the day. */
const OFTEN = [['day', /(?<![a-z])(?:quotidien|journalier|daily)/], ['week', /(?<![a-z])(?:hebdo|weekly)/], ['month', /(?<![a-z])(?:mensuel|monthly)/]];
const often = n => {
  if (n.type !== 'trigger.cron') return '';
  let fields; try { fields = parseCron(n.params?.expr); } catch { return ''; }
  const [, hour, dom, , dow] = fields;
  return hour.set.size > 3 ? '' : !dom.any ? 'month' : dow.any || dow.set.size > 4 ? 'day' : dow.set.size === 1 ? 'week' : '';
};
/** Does this workflow send, on a schedule, the report asked for? */
const reports = (f, services, every = '') => { const nodes = f.graph?.nodes || []; return nodes.some(n => n.type.startsWith('out.')) && nodes.some(n => n.type === 'data.hub' && (!services.length || services.includes(n.params?.instance))) && nodes.some(n => (every ? often(n) === every : /^trigger\.(?:cron|interval)$/.test(n.type))); };

/** « ne me préviens plus pour MapMyLAN »: the services among these that a workflow speaks of. `whole`: it speaks of nothing else; `part`: a filter is enough to leave them out. */
function speaksOf(f, ids, world) {
  const nodes = f.graph?.nodes || [], reported = nodes.filter(n => n.type === 'data.hub').map(n => n.params?.instance), starts = nodes.filter(n => n.type.startsWith('trigger.') && n.type !== 'trigger.manual'), pair = n => n.type === 'trigger.hub' && HUB_PAIR.includes(n.params?.event);
  const all = starts.flatMap(n => (pair(n) ? hears(f, world) : n.type === 'trigger.probe' ? n.params?.instance : n.type === 'trigger.service' ? n.instanceId : /^trigger\.(?:cron|interval)$/.test(n.type) && reported.length ? reported : null));
  const mine = uniq(all.filter(id => ids.includes(id)));
  return { mine, whole: mine.length > 0 && all.every(id => ids.includes(id)), part: starts.every(pair) };
}

/**
 * Puts every workflow that sends what a request describes where it belongs:
 * `exact` when it sends nothing else, `wider` when it does, `cut` with the
 * services to leave out of it, `partly` with the hours to leave out.
 */
function senders(q, every, world, { exact, wider, cut, partly }) {
  const b = new Builder(q, world);
  if (q.report && (every || !q.when.length)) for (const f of world.workflows) if (reports(f, q.report.services, every)) exact.add(f);
  for (const w of every ? [] : q.when) {
    b.graph = new Graph();
    if (w.k === 'cron' && w.hours === null) b.start({ ...w, hours: [0] }); else b.start({ ...w, for: w.k === 'hub' ? undefined : w.for });
    const start = b.graph.nodes[0], mine = b.graph.nodes.filter(n => n.type === 'logic.filter').map(print), out = leftOut(w);
    for (const f of world.workflows) {
      const nodes = f.graph?.nodes || [], filters = nodes.filter(n => n.type === 'logic.filter').map(print);
      if (!nodes.some(n => n.type.startsWith('out.')) || !nodes.some(n => sameOccasion(start, n, w))) continue;
      if (q.report && !reports(f, q.report.services)) continue;
      if (q.text && !nodes.some(n => String(n.params?.message || '').includes(literal(q.text)))) continue;
      if (out && !idle(f.graph, out)) { // « le rapport du lundi », and it leaves every day
        if (f.enabled && !pause(f.graph, out, labels(q.lang)).same) partly.set(f, out);
        continue;
      }
      if (w.k === 'hub' && HUB_PAIR.includes(w.event)) {
        const heard = hears(f, world), asked = heard.filter(id => (w.services.length ? w.services.includes(id) : !w.except?.includes(id)));
        if (asked.length && asked.length === heard.length) exact.add(f); else if (asked.length) cut.set(f, uniq([...(cut.get(f) || []), ...asked]));
      } else if (mine.every(x => filters.includes(x))) exact.add(f); else if (filters.every(x => mine.includes(x))) wider.add(f);
    }
  }
}

const EVERYTHING = /^(?:(?:de|d'|des|les|l'|a|any|all|the|of|me|about|for|pour|with|avec|par|on|sur|tou(?:te)?s)\s*)*(?:rien|quoi que ce soit|tout|messages?|mp|notifications?|notifs?|alertes?|alerts?|anything|everything|nothing|stuff|trucs?|choses?|telegram|discord|slack)$/;
/**
 * Finds the workflows that send what is no longer wanted, and turns them off (or
 * deletes them, when that is the word used). With a time of the week, « ne me
 * préviens plus la nuit », they only keep to the other hours.
 */
function silence(text, world, previous) {
  const said = flat(straight(text)), head = NO_MORE.exec(said)?.[0];
  if (!head) return null;
  const lang = languageOf(text), T = TEXTS[lang], S = T.stop, remove = /^\W*(?:supprime|efface|delete|remove)/.test(head);
  const rest = straight(text).slice(head.length).replace(/[\s,]*(?:any ?more|any longer|again|stp|please|s'il te pla[iî]t)?[\s.!?]*$/i, '');
  if (rest.trim().length < 3) {
    const w = previous?.workflow && world.workflows.find(x => x.name === previous.workflow && (remove || x.enabled));
    if (!w) return world.workflows.some(f => f.enabled && sends(f)) ? whichOne(world, lang) : { reponse: S.nobody };
    return { reply: T.command[remove ? 'delete' : 'disable'](w.name), steps: [{ tool: remove ? 'delete_workflow' : 'disable_workflow', args: { workflow: w.name } }], relances: [], ...(remove ? {} : { automatisation: previous }) };
  }
  const when = timesIn(neither(rest));
  if (when?.alone && when.times.length && !when.open) {
    // Said of what was just proposed; once that is in place, « ne … plus » means every message.
    if (tells(previous) && !world.workflows.some(f => f.name === previous.workflow)) return null;
    const { times } = when; // « ne … plus que la nuit »: then, and only then
    if (/^\s*qu/i.test(rest) && !times.some(p => p.not)) return everywhere(combine(times), rest, world, lang);
    return everywhere(times.some(p => p.bare || p.not) ? flip(combine(times.map(p => ({ ...p, not: !!p.but })))) : null, rest, world, lang);
  }
  const names = list => few(list, T), hub = world.builtIn, words = flat(rest).trim();
  const exact = new Set(), wider = new Set(), cut = new Map(), all = EVERYTHING.test(words), partly = new Map();
  let window = null, tell = '';
  let told = all && !!hub?.canal;
  if (all) for (const f of world.workflows) if (f.enabled && sends(f)) exact.add(f);
  if (all && !exact.size && !told) return { reponse: S.nobody };
  // « ne me rappelle plus de sortir les poubelles »: found by what it says.
  const reminder = /rappel|remind/.test(head) && words.replace(/^(?:(?:de|que|qu'|d'|to|that|about|of|pour|for|il faut)\s*)+/, '');
  if (reminder?.length > 2) for (const f of world.workflows) if ((f.graph?.nodes || []).some(n => n.type.startsWith('out.') && flat(String(n.params?.message || '')).includes(reminder))) exact.add(f);
  if (!exact.size && !all) {
    const verb = /envo|send/.test(head) ? ['envoie-moi', 'send me'] : /rappel|remind/.test(head) ? ['rappelle-moi', 'remind me'] : ['préviens-moi', 'tell me'];
    const q = readRequest(`${verb[lang === 'en' ? 1 : 0]}${rest.startsWith(' ') ? '' : ' '}${everyReport(rest)}`, world), every = q?.report && OFTEN.find(([, re]) => re.test(words))?.[0];
    const about = q?.when || reminder ? null : servicesIn(rest, world);
    if (!q?.when && !about) return reminder ? { reponse: S.none } : { ...q, unknown: q?.unknown || [] };
    if (about) {
      told = !!hub?.canal && !!hub.types?.service;
      for (const f of world.workflows.filter(sends)) { const { mine, whole, part } = speaksOf(f, about, world); if (whole) exact.add(f); else if (mine.length && part) cut.set(f, mine); else if (mine.length) wider.add(f); }
    } else {
      if (q.window) { // « … la nuit quand un service tombe »
        if (!(window = flip(q.window))) return { unknown: [rest.trim()] };
        tell = T.hours.tell(settled({ ...q, window: null }, world).moments(), windowLabel(window, lang, true));
      }
      told = !!hub?.canal && q.when.some(w => builtInTells(w, hub.types));
      senders(q, every, world, { exact, wider, cut, partly });
    }
  }
  if (window) { // the hours change, for all that speaks of it
    const some = exact.size ? [...exact, ...cut.keys()] : [...cut.keys(), ...wider], on = some.filter(f => f.enabled && writes(f)), loose = [...cut.keys(), ...(exact.size ? [] : wider)];
    if (on.length) return quiet(on, window, lang, { wider: loose, note: told ? S.still(hub.canal) : '' });
    if (some.length) return inOneGo('disable', some, world, lang);
    return told ? { reponse: S.builtIn(hub.canal), relances: [tell], view: ALERTS } : { reponse: S.none };
  }
  if (partly.size && !exact.size) return { ...quiet([...partly.keys()], [...partly.values()][0], lang), relances: [] };
  for (const f of exact) { cut.delete(f); wider.delete(f); }
  const close = exact.size || cut.size, found = [...(close ? exact : wider), ...cut.keys()], on = found.filter(f => f.enabled || (remove && !cut.has(f))), off = on.filter(f => !cut.has(f)), less = on.filter(f => cut.has(f));
  if (!found.length) return told ? { reponse: S.builtIn(hub.canal), view: ALERTS } : { reponse: S.none };
  if (!on.length) return { view: THESE(found), reponse: [found.length > 1 ? S.off(names(found)) : T.command.off(found[0].name), told ? S.still(hub.canal) : ''].filter(Boolean).join(' ') };
  const left = [...wider].filter(f => f.enabled && !cut.has(f));
  const notes = [close ? '' : S.wider(names(off), off.length > 1), close && left.length ? S.left(names(left), left.length > 1) : '', ...off.map(f => {
    const orders = uniq((f.graph.nodes || []).filter(n => n.type === 'service.action').map(n => n.name)).slice(0, 4);
    return orders.length ? S.acts(f.name, orders.join(', ')) : '';
  }), told ? S.still(hub.canal) : ''].filter(Boolean);
  const silent = f => listOf(cut.get(f).map(id => world.services.find(x => x.id === id)?.name || id), T.and);
  const lines = [!off.length ? '' : remove ? (off.length > 1 ? S.deletes(names(off)) : T.command.delete(off[0].name)) : off.length > 1 ? S.several(names(off)) : T.command.disable(off[0].name), ...less.map(f => S.except(f.name, silent(f)))];
  return { reply: [lines.filter(Boolean).join('\n'), notes.join(' ')].filter(Boolean).join('\n\n'), relances: [], ...(remove ? {} : memoryOf(off)),
    steps: [...off.slice(0, AT_ONCE).map(f => ({ tool: remove ? 'delete_workflow' : 'disable_workflow', args: { workflow: f.name } })), ...less.slice(0, 4).map(f => ({ tool: 'update_workflow', args: { workflow: f.name, graph: without(f, cut.get(f), `${T.node.except} ${silent(f)}`) } }))] };
}

const REPLACE = /^\W*(?:remplace[rz]?|replace)\s+(?:(?:le|la|the)\s+)?(?:workflow\s+|automatisation\s+|automation\s+)?[«"“]\s*(.+?)\s*[»"”]\W*$/i;
const CORRECTS = /\b(?:plutot|finalement|aussi|egalement|instead|rather|also|too|as well|actually)\b/;
// A pasted page or a log is not a request: it goes to the model as it is.
const LONGEST = 2000;

/**
 * The answer to one request, or null when it asks for something else.
 *
 *   `world`     services with their manifests, the channels and the usual one,
 *               the workflows, and what the store knows (`freeName`, `raw`…).
 *   `previous`  what was built in the exchange just before, for « plutôt à 9 h ».
 *
 * Returns { reply, steps } to approve, { reponse } (with `choix` when an account
 * has to be chosen), or { unknown: [words] } when a part was not understood.
 */
export function automate(text, world, previous = null) {
  const said = String(text || '').trim();
  if (!said || said.length > LONGEST) return null;
  const order = silence(said, world, previous) || command(said, world, previous) || (tells(previous) ? null : hours(said, world, previous));
  if (order) return order;
  // « ne me préviens pas la nuit », and what was just built never writes at night: all the others, then.
  const others = () => (previous?.when ? silence(said, world) || hours(said, world) : null);
  // « Remplace « X » »: what was just asked goes into the workflow that did it another way.
  const other = previous?.when && REPLACE.exec(straight(said)), old = other && world.workflows.find(f => plain(f.name) === plain(other[1]));
  if (old) return { ...build(new Builder(previous, world), said, { ...previous, workflow: old.name, title: old.name.includes(' → ') ? old.name : '' }), corrects: true };
  if (previous?.when && Object.values(TEXTS).some(T => flat(T.chip.tell) === flat(said))) return build(new Builder({ ...previous, actions: [], notify: true, after: false, split: false }, world), said, previous);
  const fresh = readRequest(said, world), whole = !!fresh?.when;
  const read = previous?.when && (!whole || CORRECTS.test(flat(said))) ? readChange(said, world, previous) : null, change = read?.same ? null : read;
  if (read?.same && !whole) { const all = others(); return all?.steps ? all : { reponse: TEXTS[languageOf(said)].same, automatisation: previous }; }
  if (!change && !whole) return others() || fresh;
  const b = new Builder(change || fresh, world);
  return b.q.now ? runNow(b) : { ...build(b, said, change ? previous : null), ...(change ? { corrects: true } : {}) };
}

const STARTERS = {
  fr: ['Préviens-moi quand un nouvel appareil arrive sur le réseau', 'Envoie-moi l’état de mes services tous les matins', 'Préviens-moi quand un service ne répond plus', 'Préviens-moi quand il y a une alerte critique',
    'Lance un scan du réseau chaque nuit', 'Préviens-moi quand un workflow échoue', 'Note dans le journal chaque nouvel appareil', 'Écris l’état de mes services dans le journal tous les matins'],
  en: ['Tell me when a new device joins the network', 'Send me the state of my services every morning', 'Tell me when a service stops answering', 'Tell me when there is a critical alert',
    'Run a network scan every night', 'Tell me when a workflow fails', 'Write every new device in the journal', 'Write the state of my services in the journal every morning'],
};
/** Requests worth suggesting: only ones this Hub can build as it is, and has not built yet. */
export function starters(world, lang = 'fr', max = 3) {
  const out = [];
  for (const text of STARTERS[lang === 'en' ? 'en' : 'fr']) {
    if (out.length === max) break;
    try { const a = automate(text, world); if (a?.steps || a?.choix) out.push(text); } catch { /* not this one */ }
  }
  return out;
}
/** What can be watched here, one line per service, with the very words that are understood. */
function watchable(world, lang) {
  const T = TEXTS[lang], low = t => (/^[A-Z]{2}/.test(t) ? t : t[0].toLowerCase() + t.slice(1)), line = (name, things) => `- **${name}**${T.colon} ${uniq(things).slice(0, 7).map(low).join(', ')}`;
  const own = world.services.map(({ name, manifest }) => [name, [...(manifest.triggers || []).map(t => eventWords([t.id], t.name, lang).title),
    ...(manifest.probes || []).filter(p => p.kind !== 'state').map(p => measureWords(p, lang, { op: '>', threshold: 0 }).name)]]).filter(([, things]) => things.length);
  return [line(T.any, T.states), ...own.slice(0, 8).map(x => line(...x)), line(T.flows, [T.fails, T.succeeds])].join('\n');
}
/** The answer when nothing was understood and no model is connected. `read` says what was not, when it clearly was an automation. */
export function noModel(text, read, world) {
  const lang = languageOf(String(text || '')), T = TEXTS[lang], said = flat(String(text || ''));
  if (read?.why) return { reply: read.why, relances: [] };
  if (read?.idle) return { reply: T.idle(settled({ lang, when: read.idle, report: { services: [] }, actions: [] }, world).moments()), relances: [T.chip.report(String(text).trim().replace(/[\s.!…]+$/, ''))] };
  // Words that follow each other are said together: « se connecte ».
  const words = (read?.unknown || []).map(w => String(w).replace(/^«\s*|\s*»$/g, '')).reduce((out, w) => (out.length && said.includes(flat(`${out.at(-1)} ${w}`)) ? [...out.slice(0, -1), `${out.at(-1)} ${w}`] : [...out, w]), []).slice(0, 4);
  const why = words.length ? T.lost(words) : read?.impossible ? T.nobody : '';
  return { reply: [why, read ? T.watch(watchable(world, lang)) : T.noModel].filter(Boolean).join(' '), relances: starters(world, lang) };
}
