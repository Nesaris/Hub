// Activation des déclencheurs : webhooks entrants, interrogations, flux, cron, sondes, événements.
import crypto from 'node:crypto';
import { NODE_DEFS } from './workflows/nodes.js';
import { parseCron, cronMatches } from './cron.js';
import { jsonPath } from './manifest/template.js';
import { config } from './config.js';
import { compare } from './workflows/nodes.js';
import { HttpError, id, log, parseDuration, safeEqual, sleep } from './util/common.js';
import { destinationTcp, sortir } from './sortie.js';
import { coupure, exigerOuvert } from './coupure.js';

// Secret d'un webhook : 192 bits, scellé au repos par le coffre du Hub, montré
// une seule fois, à sa création (nouveauSecret).
const secretNeuf = () => crypto.randomBytes(24).toString('base64url');

// A workflow that could not be armed is tried again after a minute, then less
// and less often, every half hour at most.
const RETRY_FIRST = 60000, RETRY_MAX = 30 * 60000;

export class Triggers {
  constructor({ db, bus, audit, store, engine, services, runtime, vault }) {
    Object.assign(this, { db, bus, audit, store, engine, services, runtime, vault });
    // Secrets d'avant le scellement : scellés une fois pour toutes.
    for (const s of db.all("SELECT id, secret FROM subscriptions WHERE secret NOT LIKE 'v1:%'")) db.run('UPDATE subscriptions SET secret=? WHERE id=?', vault.seal(s.secret), s.id);
    this.active = new Map(); // workflowId -> [cleanup fns]
    // Workflows switched on whose triggers could not be armed (a service still
    // starting after a reboot, for instance): tried again when that service
    // answers, and on a timer in the meantime.
    this.waiting = new Map(); // workflowId -> { nodeId, instanceId, error, next, delay }
    this.queues = new Map(); // workflowId -> last change under way
    this.cronJobs = new Map(); // key -> {fields, fire}
    this.listeners = new Map(); // key -> {event, fn}
    this.probeState = new Map();
    this.cronTimer = setInterval(() => this.cronTick(), 15000);
    this.cronTimer.unref();
    this.lastMinute = -1;
    this.webhookHits = new Map();
    bus.on('probe', s => this.onProbe(s));
    bus.on('execution.finished', e => this.emitTo('workflow', e));
    bus.on('hub.event', e => this.emitTo('hub', e));
    bus.on('instance', e => { if (e.status === 'online') this.rearm({ instanceId: e.id }); });
  }

  /** One change at a time for a workflow: armed twice at once, it would run twice. */
  inTurn(workflowId, fn) {
    const turn = (this.queues.get(workflowId) || Promise.resolve()).catch(() => {}).then(fn);
    const done = () => { if (this.queues.get(workflowId) === turn) this.queues.delete(workflowId); };
    this.queues.set(workflowId, turn);
    turn.then(done, done);
    return turn;
  }

  async activateAll() {
    for (const w of this.db.all('SELECT id, name FROM workflows WHERE enabled=1')) {
      try { await this.activate(w.id); } catch (e) { log.warn('activation', w.name, e.message); }
    }
  }

  fire(workflowId, nodeId, data) {
    return this.engine.start(workflowId, nodeId, data).catch(e => log.error('déclenchement', workflowId, e.message));
  }

  activate(workflowId) { return this.inTurn(workflowId, () => this.arm(workflowId)); }

  async arm(workflowId) {
    const before = this.waiting.get(workflowId);
    // First time since the Hub started: what a poll had already seen is kept,
    // so that what happened while the Hub was stopped is not lost.
    await this.disarm(workflowId, { keep: !this.active.has(workflowId) });
    const w = this.store.get(workflowId, { reveal: true });
    const cleanups = [];
    for (const n of w.graph.nodes) {
      if (!NODE_DEFS[n.type]?.trigger) continue;
      try { await this.armNode(workflowId, n, cleanups); }
      catch (e) {
        // All or nothing: with half of its triggers armed, a workflow would run
        // while it is shown as off.
        await this.undo(cleanups);
        if (!w.enabled) this.forget(workflowId);
        else {
          const delay = Math.min(before ? before.delay * 2 : RETRY_FIRST, RETRY_MAX);
          this.waiting.set(workflowId, { nodeId: n.id, instanceId: n.instanceId || null, error: e.message, delay, next: Date.now() + delay });
        }
        throw e;
      }
    }
    this.active.set(workflowId, cleanups);
  }

  /** The workflows still waiting: those of a service that has just come back, or those whose time has come. */
  async rearm({ instanceId = null, now = Date.now() } = {}) {
    for (const [wid, w] of [...this.waiting]) {
      if (instanceId ? w.instanceId !== instanceId : w.next > now) continue;
      await this.inTurn(wid, async () => {
        if (!this.waiting.has(wid)) return; // switched off, removed or armed since
        const row = this.db.get('SELECT name, enabled FROM workflows WHERE id=?', wid);
        if (!row?.enabled) { this.waiting.delete(wid); return; }
        await this.arm(wid);
        log.info('activation', `${row.name} : déclencheurs armés, le service répond`);
      }).catch(e => log.debug('activation', wid, e.message));
    }
  }

  async armNode(workflowId, n, cleanups) {
    const key = `${workflowId}:${n.id}`;
    const p = n.params || {};
    switch (n.type) {
      case 'trigger.manual': break;
      case 'trigger.webhook': {
        const sub = this.ensureSubscription(workflowId, n.id, 'webhook');
        cleanups.push(() => {});
        log.debug('webhook prêt', sub.id);
        break;
      }
      case 'trigger.cron': {
        const fields = parseCron(p.expr || '*/5 * * * *');
        this.cronJobs.set(key, { fields, fire: () => this.fire(workflowId, n.id, { at: new Date().toISOString(), expr: p.expr }) });
        cleanups.push(() => this.cronJobs.delete(key));
        break;
      }
      case 'trigger.interval': {
        cleanups.push(this.startInterval(workflowId, n, Math.max(10000, parseDuration(p.every, 600000))));
        break;
      }
      case 'trigger.poll': cleanups.push(this.startPoll(workflowId, n, { url: p.url, headers: p.headers, every: p.every, items: p.items, dedupe: p.dedupe })); break;
      case 'trigger.probe': {
        this.listeners.set(key, { event: 'probe', fn: s => this.checkProbe(workflowId, n, s) });
        cleanups.push(() => { this.listeners.delete(key); this.probeState.delete(key); });
        break;
      }
      case 'trigger.workflow':
        this.listeners.set(key, { event: 'workflow', fn: e => {
          if (e.workflowId === workflowId) return;
          if (p.workflow && p.workflow !== e.workflowId) return;
          if (p.status && p.status !== 'any' && p.status !== e.status) return;
          this.fire(workflowId, n.id, e);
        } });
        cleanups.push(() => this.listeners.delete(key));
        break;
      case 'trigger.hub':
        this.listeners.set(key, { event: 'hub', fn: e => { if (e.event === p.event) this.fire(workflowId, n.id, e); } });
        cleanups.push(() => this.listeners.delete(key));
        break;
      case 'trigger.service': cleanups.push(await this.startServiceTrigger(workflowId, n)); break;
    }
  }

  async undo(cleanups, local = false) {
    for (const c of cleanups) { try { await c(local); } catch (e) { log.warn('désactivation', e.message); } }
  }

  deactivate(workflowId, opts) { return this.inTurn(workflowId, () => this.disarm(workflowId, opts)); }

  async disarm(workflowId, { local = false, keep = false } = {}) {
    await this.undo(this.active.get(workflowId) || [], local);
    this.active.delete(workflowId);
    this.waiting.delete(workflowId);
    if (!local) this.forget(workflowId, keep);
  }

  /** Drops what the triggers of a workflow remember. A free webhook keeps its
   *  address as long as its block exists. */
  forget(workflowId, keep = false) {
    const w = this.db.get('SELECT graph FROM workflows WHERE id=?', workflowId);
    const ids = new Set(w ? JSON.parse(w.graph).nodes.map(n => n.id) : []);
    for (const s of this.db.all('SELECT id, node_id, kind FROM subscriptions WHERE workflow_id=?', workflowId))
      if (!ids.has(s.node_id) || !(keep || s.kind === 'webhook')) this.db.run('DELETE FROM subscriptions WHERE id=?', s.id);
  }

  emitTo(event, payload) {
    for (const l of this.listeners.values()) if (l.event === event) { try { l.fn(payload); } catch (e) { log.warn(e.message); } }
  }

  /** An interval picks up where it was after a restart of the Hub, and may be
   *  longer than the 24 days a single timer can hold. */
  startInterval(workflowId, n, ms) {
    const key = `interval:${workflowId}:${n.id}`, { kv } = this.engine;
    let kept = null, timer;
    try { kept = JSON.parse(kv.get(key)); } catch { /* starts from now */ }
    const now = Date.now();
    // Due while the Hub was stopped: once, after leaving the services time to start.
    let next = kept?.ms === ms && kept.next <= now + ms ? Math.max(kept.next, now + Math.min(ms, 60000)) : now + ms;
    const plan = () => { kv.set(key, JSON.stringify({ ms, next })); wait(); };
    const wait = () => { timer = setTimeout(tick, Math.min(Math.max(next - Date.now(), 0), 2 ** 31 - 1)); };
    const tick = () => {
      if (Date.now() < next) { wait(); return; }
      next = Math.max(next + ms, Date.now() + ms / 2);
      plan();
      this.fire(workflowId, n.id, { at: new Date().toISOString() });
    };
    plan();
    return local => { clearTimeout(timer); if (!local) kv.del(key); };
  }

  cronTick(now = Date.now()) {
    const minute = Math.floor(now / 60000);
    if (minute === this.lastMinute) return;
    if (this.waiting.size) this.rearm({ now });
    // A minute missed while the machine was busy or asleep is caught up, five
    // at most, and a schedule runs once for all of them.
    const from = this.lastMinute < 0 ? minute : Math.max(this.lastMinute + 1, minute - 4);
    this.lastMinute = minute;
    for (const j of this.cronJobs.values())
      for (let m = from; m <= minute; m++) if (cronMatches(j.fields, new Date(m * 60000))) { j.fire(); break; }
  }

  ensureSubscription(workflowId, nodeId, kind) {
    let s = this.db.get('SELECT * FROM subscriptions WHERE workflow_id=? AND node_id=? AND kind=?', workflowId, nodeId, kind);
    if (!s) {
      const sid = id('h_');
      this.db.run('INSERT INTO subscriptions(id,workflow_id,node_id,kind,secret,state,created) VALUES(?,?,?,?,?,?,?)', sid, workflowId, nodeId, kind, this.vault.seal(secretNeuf()), '{}', Date.now());
      s = this.db.get('SELECT * FROM subscriptions WHERE id=?', sid);
    }
    return { ...s, state: JSON.parse(s.state) };
  }
  saveState(subId, state) { this.db.run('UPDATE subscriptions SET state=? WHERE id=?', JSON.stringify(state), subId); }
  secretDe(s) { return this.vault.open(s.secret); }

  /** L'adresse d'un webhook libre, jamais son secret. */
  webhookInfo(workflowId, nodeId) {
    const s = this.ensureSubscription(workflowId, nodeId, 'webhook');
    return { url: `${config.publicUrl}/hooks/${s.id}` };
  }

  /** Un secret neuf pour un déclencheur par webhook, montré cette fois seulement ;
   *  l'ancien cesse aussitôt de valider les envois. */
  async nouveauSecret(workflowId, nodeId, actor) {
    const w = this.store.get(workflowId);
    const n = w.graph.nodes.find(x => x.id === nodeId);
    if (!n || !['trigger.webhook', 'trigger.service'].includes(n.type)) throw new HttpError(404, 'Déclencheur par webhook introuvable');
    const kind = n.type === 'trigger.webhook' ? 'webhook' : 'service';
    if (kind === 'service' && !this.db.get('SELECT 1 FROM subscriptions WHERE workflow_id=? AND node_id=? AND kind=?', workflowId, nodeId, kind)) throw new HttpError(409, 'Active d’abord le workflow : le service n’est pas encore abonné.');
    const s = this.ensureSubscription(workflowId, nodeId, kind);
    const secret = secretNeuf();
    this.db.run('UPDATE subscriptions SET secret=? WHERE id=?', this.vault.seal(secret), s.id);
    this.audit.write(actor, 'webhook.secret_renouvelé', w.name, { nœud: n.name });
    // Un service abonné reçoit le nouveau secret en se réabonnant.
    if (kind === 'service' && this.active.has(workflowId)) await this.activate(workflowId);
    return { url: `${config.publicUrl}/hooks/${s.id}`, ...(kind === 'webhook' ? { secret } : {}) };
  }

  // ---- réception d'un webhook (libre ou de service) ----
  async receive(subId, ctx) {
    const s = this.db.get('SELECT * FROM subscriptions WHERE id=?', subId);
    if (!s) throw new HttpError(404, 'Webhook inconnu');
    const nowT = Date.now();
    const hits = (this.webhookHits.get(subId) || []).filter(t => nowT - t < 60000);
    if (hits.length >= 120) throw new HttpError(429, 'Trop de requêtes');
    hits.push(nowT); this.webhookHits.set(subId, hits);
    exigerOuvert(this.db, 'workflows');
    const w = this.db.get('SELECT enabled, graph FROM workflows WHERE id=?', s.workflow_id);
    if (!w?.enabled) throw new HttpError(409, 'Workflow désactivé');
    const node = JSON.parse(w.graph).nodes.find(n => n.id === s.node_id);
    if (!node) throw new HttpError(404, 'Webhook inconnu');
    const raw = ctx.rawBody || Buffer.alloc(0);
    const h = ctx.req.headers;
    // Aucun webhook n'entre sans preuve : jeton en en-tête si le workflow le
    // demande, signature HMAC du corps brut sinon — y compris pour un ancien
    // nœud réglé sur « aucune vérification », option retirée.
    const secret = this.secretDe(s);
    if (s.kind === 'webhook') {
      if (node.params?.auth === 'token') { if (!safeEqual(h['x-hub-token'] || '', secret)) throw new HttpError(401, 'Jeton invalide'); }
      else checkSig(h['x-hub-signature'], raw, secret, 'sha256=');
    } else {
      const inst = this.services.get(node.instanceId);
      const def = inst.manifest.triggers.find(t => t.id === node.ref);
      const sig = def?.delivery?.signature;
      if (!sig) throw new HttpError(401, 'Webhook de service non signé : le manifeste doit déclarer « delivery.signature ».');
      checkSig(h[sig.header.toLowerCase()], raw, secret, sig.prefix || '');
      const ts = Number(h['x-hub-timestamp'] || h['x-timestamp'] || 0);
      if (ts && Math.abs(Date.now() - (ts < 1e12 ? ts * 1000 : ts)) > 5 * 60e3) throw new HttpError(401, 'Requête trop ancienne');
    }
    // Une livraison déjà reçue (même identifiant) ne relance rien : l'expéditeur
    // qui réessaie, ou un envoi rejoué, n'a qu'un seul effet. La clé est posée
    // avant l'exécution, pas après.
    const livraison = ['x-hub-delivery', 'x-github-delivery', 'x-delivery-id', 'idempotency-key'].map(k => h[k]).find(Boolean);
    if (livraison && this.db.run('INSERT INTO livraisons(cle, t) VALUES(?, ?) ON CONFLICT(cle) DO NOTHING', `${subId}:${String(livraison).slice(0, 200)}`, Date.now()).changes === 0) {
      return { ok: true, doublon: true };
    }
    let data = ctx.body;
    if (data === undefined || (typeof data === 'object' && !Object.keys(data).length && raw.length)) data = { raw: raw.toString('utf8').slice(0, 100000) };
    if (s.kind === 'service') {
      const inst = this.services.get(node.instanceId);
      const def = inst.manifest.triggers.find(t => t.id === node.ref);
      if (def?.delivery?.select) data = jsonPath(data, def.delivery.select);
    }
    const r = await this.engine.start(s.workflow_id, s.node_id, { ...(typeof data === 'object' && !Array.isArray(data) ? data : { data }), _headers: pickHeaders(h) });
    return { ok: true, execution: r?.id };
  }

  // ---- déclencheurs de service ----
  /** Read again each time it is used: the address, the token or the manifest
   *  of a service may change while a workflow is on. */
  serviceTrigger(n) {
    const inst = this.services.get(n.instanceId);
    const def = inst.manifest.triggers.find(t => t.id === n.ref);
    if (!def) throw new HttpError(400, `Déclencheur ${n.ref} absent de ${inst.name}`);
    return { inst, d: def.delivery };
  }

  async startServiceTrigger(workflowId, n) {
    const { inst, d } = this.serviceTrigger(n);
    const params = n.params || {};
    if (d.type === 'poll') {
      return this.startPoll(workflowId, n, { every: d.interval, params, service: () => {
        const { inst, d } = this.serviceTrigger(n);
        return { inst, request: d.request, items: d.items, dedupe: d.dedupeKey, cursor: d.cursor };
      } });
    }
    if (d.type === 'webhook') {
      const sub = this.ensureSubscription(workflowId, n.id, 'service');
      const hub = { webhookUrl: `${config.publicUrl}/hooks/${sub.id}`, webhookSecret: this.secretDe(sub) };
      // abonnement laissé par un arrêt du Hub : on le remplace pour éviter les doublons
      if (sub.state.subscriptionId != null && d.unsubscribe) {
        await this.runtime.request(inst, d.unsubscribe, { params, hub, state: sub.state, timeout: 10000 }).catch(e => log.debug('ancien abonnement', inst.name, e.message));
      }
      const res = await this.runtime.request(inst, d.subscribe, { params, hub, state: sub.state, timeout: 15000 });
      const state = { ...sub.state, subscriptionId: typeof res === 'object' ? (res?.id ?? res) : res };
      this.saveState(sub.id, state);
      return async local => {
        if (local) return;
        if (d.unsubscribe) {
          try { await this.runtime.request(inst, d.unsubscribe, { params, hub, state, timeout: 10000 }); }
          catch (e) { log.warn('désabonnement', inst.name, e.message); }
        }
        this.db.run('DELETE FROM subscriptions WHERE id=?', sub.id);
      };
    }
    if (d.type === 'sse' || d.type === 'websocket') return this.startStream(workflowId, n);
    throw new HttpError(400, `Livraison non gérée : ${d.type}`);
  }

  startPoll(workflowId, n, opts) {
    const sub = this.ensureSubscription(workflowId, n.id, 'poll');
    let state = sub.state, stopped = false, timer;
    const every = Math.max(10000, parseDuration(opts.every, 60000));
    const tick = async () => {
      if (stopped) return;
      if (coupure(this.db).workflows) { timer = setTimeout(tick, every); return; }
      try {
        const o = opts.service ? opts.service() : opts;
        let data;
        if (o.inst) data = await this.runtime.request(o.inst, o.request, { params: opts.params, state, timeout: 20000 });
        else {
          const res = await sortir(String(o.url), { headers: o.headers || {}, signal: AbortSignal.timeout(20000) });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          data = await res.json();
        }
        let items = jsonPath(data, o.items || '$');
        if (!Array.isArray(items)) items = items == null ? [] : [items];
        const seen = new Set(state.seen || []);
        const fresh = [];
        for (const it of items) {
          const k = JSON.stringify(o.dedupe ? jsonPath(it, o.dedupe) : it);
          if (!seen.has(k)) { seen.add(k); fresh.push(it); }
        }
        // Nothing to compare with yet, or a stop of more than a day: taken note
        // of, not announced as news.
        const first = !state.initialized || Date.now() - (state.lastPoll || 0) > 864e5;
        state = { ...state, initialized: true, seen: [...seen].slice(-2000), lastPoll: Date.now(), error: null };
        if (o.cursor) { const c = jsonPath(data, o.cursor); if (c != null) state.cursor = c; }
        this.saveState(sub.id, state);
        if (!first) for (const it of fresh.slice(0, 50)) await this.fire(workflowId, n.id, it);
      } catch (e) {
        state = { ...state, error: e.message, lastPoll: Date.now() };
        this.saveState(sub.id, state);
        log.warn('interrogation', n.name, e.message);
      }
      if (!stopped) timer = setTimeout(tick, every);
    };
    timer = setTimeout(tick, 1000 + Math.random() * 2000);
    return () => { stopped = true; clearTimeout(timer); };
  }

  startStream(workflowId, n) {
    let stopped = false, ws = null, ctrl = null, delay = 1000;
    const handle = (msg, d) => {
      let data = msg; try { data = JSON.parse(msg); } catch { data = { message: msg }; }
      if (d.filter && typeof data === 'object') {
        const m = /^\s*([$\w.[\]'"]+)\s*(==|!=)\s*['"]?([^'"]*)['"]?\s*$/.exec(d.filter);
        if (m) { const v = String(jsonPath(data, m[1].startsWith('$') ? m[1] : '$.' + m[1])); if ((m[2] === '==') !== (v === m[3])) return; }
      }
      this.fire(workflowId, n.id, data);
    };
    const connect = async () => {
      while (!stopped) {
        try {
          const { inst, d } = this.serviceTrigger(n);
          const url = inst.url.replace(/\/$/, '') + d.path;
          const token = this.runtime.context(inst).service.token;
          if (d.type === 'websocket') {
            // WebSocket n'accepte pas d'adresse épinglée : l'hôte, celui du
            // service connecté par un administrateur, est au moins contrôlé.
            await destinationTcp(new URL(url).hostname.replace(/^\[|\]$/g, ''));
            await new Promise((resolve, reject) => {
              ws = new WebSocket(url.replace(/^http/, 'ws') + (token ? (url.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(token) : ''));
              ws.onopen = () => { delay = 1000; };
              ws.onmessage = ev => handle(typeof ev.data === 'string' ? ev.data : '', d);
              ws.onclose = resolve; ws.onerror = () => reject(new Error('websocket'));
            });
          } else {
            ctrl = new AbortController();
            // Un flux ne finit pas : ni délai global, ni plafond de taille cumulée.
            const res = await sortir(url, { headers: { Accept: 'text/event-stream', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, signal: ctrl.signal }, { taille: Infinity });
            if (!res.ok) throw new Error('HTTP ' + res.status);
            delay = 1000;
            const dec = new TextDecoder(); let buf = '';
            for await (const chunk of res.body) {
              buf += dec.decode(chunk, { stream: true });
              let i;
              while ((i = buf.indexOf('\n\n')) >= 0) {
                const block = buf.slice(0, i); buf = buf.slice(i + 2);
                let ev = 'message'; const lines = [];
                for (const l of block.split('\n')) { if (l.startsWith('event:')) ev = l.slice(6).trim(); else if (l.startsWith('data:')) lines.push(l.slice(5).trimStart()); }
                if (lines.length && (!d.event || d.event === ev)) handle(lines.join('\n'), d);
              }
            }
          }
        } catch (e) { if (!stopped) log.debug('flux', n.name, e.message); }
        if (stopped) break;
        await sleep(delay); delay = Math.min(delay * 2, 60000);
      }
    };
    connect();
    return () => { stopped = true; try { ws?.close(); } catch { /* */ } ctrl?.abort(); };
  }

  // ---- sondes ----
  onProbe(sample) { this.emitTo('probe', sample); }
  checkProbe(workflowId, n, s) {
    const p = n.params || {};
    if (s.instanceId !== p.instance || s.probeId !== p.probe) return;
    if (p.labels) {
      const want = Object.fromEntries(String(p.labels).split(',').map(x => x.split('=').map(y => y.trim())));
      if (Object.entries(want).some(([k, v]) => String(s.labels?.[k]) !== v)) return;
    }
    const key = `${workflowId}:${n.id}:${JSON.stringify(s.labels || {})}`;
    const st = this.probeState.get(key) || { since: null, fired: false };
    const hit = p.op === 'niveau warn' ? s.level !== 'ok' : p.op === 'niveau crit' ? s.level === 'crit' : compare(s.value, p.op || '>', p.threshold);
    const hold = parseDuration(p.for, 0);
    if (hit) {
      st.since ??= Date.now();
      if (!st.fired && Date.now() - st.since >= hold) { st.fired = true; this.fire(workflowId, n.id, { ...s, state: 'alerte', threshold: p.threshold, op: p.op }); }
    } else {
      if (st.fired && p.recover) this.fire(workflowId, n.id, { ...s, state: 'rétabli' });
      st.since = null; st.fired = false;
    }
    this.probeState.set(key, st);
  }

  status(workflowId) {
    const rows = this.db.all('SELECT id, node_id, kind, state, created FROM subscriptions WHERE workflow_id=?', workflowId).map(s => {
      const st = JSON.parse(s.state);
      return { id: s.id, nodeId: s.node_id, kind: s.kind, lastPoll: st.lastPoll, error: st.error, url: s.kind === 'webhook' ? `${config.publicUrl}/hooks/${s.id}` : undefined };
    });
    // Not armed yet: said on the block that holds everything back.
    const w = this.waiting.get(workflowId);
    if (w) rows.unshift({ id: null, nodeId: w.nodeId, kind: 'waiting', error: w.error, retry: w.next });
    return rows;
  }

  async stopAll() {
    clearInterval(this.cronTimer);
    this.waiting.clear();
    for (const wid of [...this.active.keys()]) await this.deactivate(wid, { local: true });
    this.engine.stop();
  }
}

function checkSig(header, raw, secret, prefix) {
  const expected = prefix + crypto.createHmac('sha256', secret).update(raw).digest('hex');
  if (!header || !safeEqual(header, expected)) throw new HttpError(401, 'Signature invalide');
}
const pickHeaders = h => Object.fromEntries(Object.entries(h).filter(([k]) => /^(content-type|user-agent|x-github-event|x-event|x-request-id)$/.test(k)));
