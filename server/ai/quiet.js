/**
 * The hours of workflows that exist already: « ne me préviens plus la nuit »,
 * « désactive « X » le week-end », « préviens-moi aussi la nuit ». A « Plage
 * horaire » block goes into their graph, changes, or comes out of it; nothing
 * else they do is touched. Graphs come in and graphs go out: no sentence is
 * read here, and the names of the blocks come from the caller (`words`).
 */
import { parseCron } from '../cron.js';
import { adjust, allow, apart, lets, settings, stricter, windowOf } from './window.js';

const WEEK = [0, 1, 2, 3, 4, 5, 6], CHANNELS = ['out.telegram', 'out.discord', 'out.slack', 'out.ntfy'];
const isTrigger = n => n.type.startsWith('trigger.'), isMessage = n => CHANNELS.includes(n.type);
const hoursOf = n => { try { return n.type === 'logic.hours' ? windowOf(n.params) : null; } catch { return null; } };
const node = (graph, id) => graph.nodes.find(n => n.id === id);
const free = (graph, key, base, sep = '') => { let x = base; for (let i = 2; graph.nodes.some(n => n[key] === x); i++) x = `${base}${sep}${i}`; return x; };
const called = (graph, name) => free(graph, 'name', name.replace(/["\\]/g, '').slice(0, 54).trim(), ' ');

/** One block more, under an id and a name nobody has in this graph. */
function insert(graph, type, name, params) {
  const n = { id: free(graph, 'id', type.split('.')[1]), type, name: called(graph, name), params };
  graph.nodes.push(n);
  return n;
}
/** A block right behind a trigger: all that follows it goes through there. */
export function behind(graph, start, type, name, params) {
  const n = insert(graph, type, name, params);
  for (const e of graph.edges) if (e.from === start.id) e.from = n.id;
  graph.edges.push({ from: start.id, port: 'main', to: n.id });
}
const sameWindow = (a, b) => stricter(a, b) && stricter(b, a);
/** Every block one gets to from these, themselves included, without going through what `stops`. */
function reached(graph, from, stops = () => false) {
  const seen = new Set(from.map(n => n.id));
  for (const id of seen) for (const e of graph.edges) if (e.from === id && node(graph, e.to) && !stops(node(graph, e.to))) seen.add(e.to);
  return [...seen].map(id => node(graph, id));
}
const before = (graph, n) => graph.nodes.filter(x => x !== n && reached(graph, [x]).includes(n));
/** Nothing but messages comes of this block: changing when it goes on changes nothing else. */
const onlyTells = (graph, n) => reached(graph, [n]).every(x => x === n || isMessage(x) || /^(?:out\.log|data\.hub|logic\.(?:filter|if|hours|wait|stop))$/.test(x.type));

/** The minutes of the week a schedule goes off, as `test` wants them; null when it cannot be read. */
function schedule(n, test) {
  try {
    const [minutes, hours, date, , days] = parseCron(String(n.params?.expr ?? '')), on = date.any ? [...days.set] : WEEK;
    return test(f => on.some(d => [...hours.set].some(h => [...minutes.set].some(m => f(d, h * 60 + m)))));
  } catch { return null; }
}
/** Can it go off while the window is shut? Only a schedule can tell that it never does; nobody presses a button without looking. */
const goesOff = (n, window) => n.type !== 'trigger.manual' && (n.type !== 'trigger.cron' || (schedule(n, some => some((d, m) => !lets(window, d, m))) ?? true));
const starts = (graph, window) => graph.nodes.filter(n => isTrigger(n) && goesOff(n, window));
/** Does everything it does happen while the window is shut? It has nothing left to do then. */
export function idle(graph, window) {
  const own = graph.nodes.filter(n => isTrigger(n) && n.type !== 'trigger.manual');
  return own.length > 0 && own.every(n => n.type === 'trigger.cron' && schedule(n, some => !some((d, m) => lets(window, d, m))));
}

/** Does an expression of this block call that one by its name? */
const named = (n, other) => JSON.stringify(n.params || {}).includes(`$node[\\"${other.name}\\"]`);
/** Other hours for a block that is there; its name follows, unless an expression calls it by that name. */
function change(graph, n, window, words) {
  if (!graph.nodes.some(x => named(x, n))) { n.name = ''; n.name = called(graph, words.hours(window)); }
  n.params = { ...Object.fromEntries(Object.entries(n.params || {}).filter(([k]) => k.startsWith('_'))), ...settings(window) };
}
/**
 * Fits the hours of a block that is there to these: both together, or these
 * alone when nothing would get through the two. Null when they do not hold in
 * one block. What becomes of the rest stays as it was chosen.
 */
function fit(graph, n, window, words) {
  const old = hoursOf(n), next = apart(old, window) ? window : adjust(old, window);
  if (!next || (next !== window && !(stricter(next, old) && stricter(next, window)))) return null;
  change(graph, n, { ...next, wait: old.wait }, words);
  return next;
}

const CLOCK = { maintenant: ' | date("DD/MM/YYYY HH:mm")', heure: ' | date("HH:mm")', date: ' | date("DD/MM/YYYY")', now: '' };
/** A message told later still gives the time of what happened. */
const dated = v => (typeof v === 'string' ? v.replace(/\{\{[^}]*\}\}/g, x => x.replace(/\$(maintenant|heure|date|now)(?![\w.])/g, (_, k) => `$execution.started${CLOCK[k]}`)) : v);
const date = n => { n.params = Object.fromEntries(Object.entries(n.params || {}).map(([k, v]) => [k, dated(v)])); };
const isOutage = n => n.type === 'trigger.hub' && n.params?.event === 'service.unreachable';
// The two blocks that ask again: the state of the service, then « is it the same outage? ».
const INSTANCE = '{{ $trigger.instanceId }}', SINCE = '{{ $trigger.since }}', DOWN = '{{ $json.downSince }}';
const isCheck = n => n.type === 'data.hub' && n.params?.instance === INSTANCE, isStill = n => n.type === 'logic.filter' && n.params?.value === DOWN && n.params?.compare === SINCE;
const readsInput = n => /\$(?:json|input)\b/.test(JSON.stringify(n.params || {}));
/** The only block that follows this one, when nothing else leads to it. */
function next(graph, n) {
  const out = n ? graph.edges.filter(e => e.from === n.id) : [];
  return out.length === 1 && graph.edges.filter(e => e.to === out[0].to).length === 1 ? node(graph, out[0].to) : null;
}
/** A block, with the two that ask again when they come right behind it. */
function withCheck(graph, n) {
  const check = next(graph, n), still = check && isCheck(check) ? next(graph, check) : null;
  return still && isStill(still) ? [n, check, still] : [n];
}
/** Was anything kept waiting since the trigger, or since the state was last asked? */
function late(graph, n, seen = new Set()) {
  seen.add(n.id);
  return graph.edges.filter(e => e.to === n.id && !seen.has(e.from)).map(e => node(graph, e.from)).some(x => x && !isCheck(x) && (/^logic\.(?:wait|approval)$/.test(x.type) || !!hoursOf(x)?.wait || late(graph, x, seen)));
}

/** The messages that can still leave while the window is shut, on this kind of channel or on any. */
function loud(graph, window, only) {
  return reached(graph, starts(graph, window), n => !!hoursOf(n) && stricter(hoursOf(n), window)).filter(n => isMessage(n) && (!only || n.type === only));
}

/** Right behind a block that waits: is it still the same outage? */
function askAgain(graph, n, words) {
  behind(graph, n, 'logic.filter', words.still, { value: DOWN, op: '=', compare: SINCE });
  behind(graph, n, 'data.hub', words.check, { instance: INSTANCE, lang: words.lang });
}
/** Only outages lead to this block, and what follows says nothing of what it receives: it can be asked again there. */
const onOutage = (graph, n) => before(graph, n).filter(isTrigger).every(isOutage) && !reached(graph, [n]).some(x => x !== n && readsInput(x));
/** Which of its messages ask again, once the window opens, whether the outage is still the same: « all », « some » or none. */
export function asksAgain(graph, window, only = '') {
  const told = reached(graph, starts(graph, window)).filter(x => isMessage(x) && (!only || x.type === only));
  const sure = told.filter(x => { const first = before(graph, x); return first.some(isStill) && first.filter(isTrigger).every(isOutage) && !late(graph, x); });
  return !sure.length ? '' : sure.length === told.length ? 'all' : 'some';
}

/**
 * Its messages keep to a window from now on: what happens at another hour waits
 * for it, or is dropped, as `window.wait` says. An outage that waited is told
 * only if it is still going on. `{ same }`: nothing leaves at those hours.
 * `{ tied }`: something else depends on these messages, it is left alone.
 * Otherwise `{ graph, merged }`: do hours set before still count with these?
 */
export function hush(graph, window, words, only = '') {
  const g = structuredClone(graph);
  let merged = false;
  if (!loud(g, window, only).length) return { same: true };
  if (!only) for (const n of reached(g, starts(g, window))) if (hoursOf(n) && !stricter(hoursOf(n), window) && onlyTells(g, n)) { const now = fit(g, n, window, words); merged ||= !!now && !sameWindow(now, window); }
  for (let i = 0; i < 40; i++) {
    const left = loud(g, window, only), n = left.find(x => !before(g, x).some(y => left.includes(y)));
    if (!n) return left.length ? { tied: true } : { graph: g, merged };
    // The messages that leave from the same place wait behind the same block.
    const into = x => g.edges.filter(e => e.to === x.id), from = x => into(x).map(e => `${e.from}>${e.port || 'main'}`).sort().join(), group = left.filter(x => from(x) === from(n));
    if (!group.every(x => onlyTells(g, x))) return { tied: true };
    // When they ask already whether the outage goes on, the wait comes before that.
    const [door] = into(n), still = from(n) === `${door.from}>main` && isStill(node(g, door.from)) && g.edges.every(e => e.from !== door.from || group.some(x => x.id === e.to)) ? node(g, door.from) : null;
    const check = still && g.nodes.find(x => isCheck(x) && next(g, x) === still), held = check ? [check] : group, doors = into(held[0]);
    const hours = insert(g, 'logic.hours', words.hours(window), settings(window));
    g.edges = [...g.edges.filter(e => !held.some(x => x.id === e.to)), ...doors.map(e => ({ ...e, to: hours.id })), ...held.map(x => ({ from: hours.id, port: 'main', to: x.id }))];
    if (!window.wait) continue;
    group.forEach(date);
    if (!check && onOutage(g, hours)) askAgain(g, hours, words);
  }
  return { tied: true };
}

/**
 * The hours of one kind of channel, on their own: when a block also holds back
 * messages that leave elsewhere, theirs go behind a copy of it. The block to
 * change, « none » when it holds nothing of that kind, null when the two kinds
 * follow one another.
 */
function apartFrom(graph, n, only) {
  if (!only) return n;
  const own = withCheck(graph, n), out = graph.edges.filter(e => e.from === own.at(-1).id), kinds = e => reached(graph, [node(graph, e.to)]).filter(isMessage).map(x => x.type === only);
  const mine = out.filter(e => kinds(e).length && kinds(e).every(Boolean)), rest = out.filter(e => !mine.includes(e));
  if (rest.some(e => kinds(e).some(Boolean))) return null;
  if (!mine.length || !rest.length) return mine.length ? n : 'none';
  const into = graph.edges.filter(e => e.to === n.id), copies = own.map(x => insert(graph, x.type, x.name, structuredClone(x.params || {})));
  graph.edges.push(...into.map(e => ({ ...e, to: copies[0].id })), ...copies.slice(1).map((c, i) => ({ from: copies[i].id, port: 'main', to: c.id })));
  for (const e of mine) e.from = copies.at(-1).id;
  return copies[0];
}

/** What its messages missed becomes ignored, or told later: the choice made for the hours just set. */
export function keepRest(graph, window, words, only = '') {
  const g = structuredClone(graph), wanted = window.wait ? 'wait' : 'skip', mine = g.nodes.filter(n => hoursOf(n) && stricter(hoursOf(n), window) && onlyTells(g, n) && reached(g, [n]).some(isMessage) && (n.params.else || 'skip') !== wanted);
  let done = false;
  for (const all of mine) {
    const n = apartFrom(g, all, only);
    if (!n || n === 'none') continue;
    n.params.else = wanted;
    done = true;
    if (!window.wait) continue;
    reached(g, [n]).filter(isMessage).forEach(date);
    if (!reached(g, [n]).some(isStill) && onOutage(g, n)) askAgain(g, n, words);
  }
  return done ? { graph: g } : { same: true };
}

/** Other hours for the blocks whose own `test` accepts: « plutôt de 23 h à 8 h ». */
export function swap(graph, test, window, words, only = '') {
  const g = structuredClone(graph), mine = g.nodes.filter(n => hoursOf(n) && test(hoursOf(n)) && !sameWindow(hoursOf(n), window)).map(n => apartFrom(g, n, only)).filter(n => n && n !== 'none');
  for (const n of mine) change(g, n, { ...window, wait: hoursOf(n).wait }, words);
  return mine.length ? { graph: g } : { same: true };
}

/** The whole workflow keeps to a window: whatever sets it off at another hour is ignored. */
export function pause(graph, window, words) {
  const g = structuredClone(graph);
  let done = false, merged = false;
  for (const start of starts(g, window)) {
    const there = next(g, start), old = there && hoursOf(there);
    if (old && stricter(old, window)) continue;
    const now = old && fit(g, there, window, words);
    if (now) merged ||= !sameWindow(now, window); else behind(g, start, 'logic.hours', words.hours(window), settings(window));
    done = true;
  }
  return done ? { graph: g, merged } : { same: true };
}

/**
 * « préviens-moi aussi la nuit »: these times count again for its messages, or
 * all of them (`times` null), and a block with nothing left to hold back goes
 * away, with the check that only the wait made useful. `whole`: for everything
 * the workflow does, not its messages alone; `only`: for one kind of channel.
 */
export function lift(graph, times, words, { whole = false, only = '' } = {}) {
  const g = structuredClone(graph);
  let done = false;
  for (const all of g.nodes.filter(x => hoursOf(x) && (whole || (onlyTells(g, x) && reached(g, [x]).some(isMessage))))) {
    const old = hoursOf(all), w = times ? times.reduce((x, t) => { const r = x && allow(x, t); return !x || r?.same ? x : r ? r.window : undefined; }, old) : null;
    if (w === old) continue;
    const n = apartFrom(g, all, only);
    if (n === 'none') continue;
    if (!n || w === undefined) return { tied: true };
    done = true;
    if (w) { change(g, n, w, words); continue; }
    const own = withCheck(g, n), [, check, still] = own, read = still && (reached(g, [still]).some(x => x !== still && readsInput(x)) || g.nodes.some(x => [check, still].some(y => named(x, y))));
    const gone = read || late(g, n) ? [n] : own, last = gone.at(-1);
    const into = g.edges.filter(e => e.to === n.id), out = g.edges.filter(e => e.from === last.id);
    g.edges = [...g.edges.filter(e => !gone.some(x => x.id === e.to || x.id === e.from)), ...into.flatMap(a => out.map(b => ({ from: a.from, port: a.port || 'main', to: b.to })))];
    g.nodes = g.nodes.filter(x => !gone.includes(x));
  }
  return done ? { graph: g } : { same: true };
}
