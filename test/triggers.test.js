// Triggers and executions hold on when things go wrong: a service still
// starting, a restart of the Hub, a burst of events, a changed manifest.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.HUB_LOG_LEVEL = 'error';
const { openDb } = await import('../server/db/index.js');
const { WorkflowStore } = await import('../server/workflows/store.js');
const { Engine } = await import('../server/workflows/engine.js');
const { Triggers } = await import('../server/triggers.js');
const { Services } = await import('../server/services.js');
const { Probes } = await import('../server/probes.js');

const flush = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
const vault = { seal: v => 'v1:' + v, open: v => String(v).replace(/^v1:/, ''), sealFields: c => c };

// A Hub reduced to its workflows; `boot()` gives a second one on the same data, as after a restart.
function banc(delivery) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'triggers-'));
  const db = openDb(path.join(dir, 'h.db'));
  const service = {
    id: 'i_demo', name: 'demo', url: 'http://192.0.2.10', mode: 'remote', status: 'online',
    manifest: { id: 'demo', name: 'Demo', install: {}, triggers: [{ id: 'evt', name: 'Event', delivery }], actions: [], probes: [] },
  };
  const services = { get: id => { if (id !== service.id) throw new Error('unknown service'); return service; }, list: () => [service], configOf: () => ({}) };
  const net = { up: true, items: [], calls: [], hooks: new Set() };
  const runtime = {
    context: () => ({ service: { token: '' } }),
    async request(inst, req) {
      net.calls.push(`${inst.url}${req.path}`);
      if (!net.up) throw new Error('demo unreachable');
      if (req.path === '/subscribe') { const id = 'h' + net.calls.length; net.hooks.add(id); return { id }; }
      if (req.path === '/unsubscribe') { net.hooks.clear(); return {}; }
      return structuredClone(net.items);
    },
  };
  const journal = [];
  const audit = { write: (actor, action, target, detail) => journal.push({ action, target, detail }) };
  const boot = () => {
    const bus = new EventEmitter();
    const store = new WorkflowStore({ db, vault, audit, bus, services });
    const engine = new Engine({ db, audit, bus, store, services, runtime, ai: {}, vault });
    const triggers = new Triggers({ db, bus, audit, store, engine, services, runtime, vault });
    store.attach({ triggers });
    return { bus, store, engine, triggers };
  };
  return { db, service, net, journal, boot, fin: () => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
const node = (id, type, params = {}, more = {}) => ({ id, type, name: id, params, ...more });
const journalNode = node('log', 'out.log', { message: '{{ $trigger.id | default("x") }}' });
const said = b => b.journal.filter(l => l.action === 'journal.info').map(l => l.detail.message);
const abonnement = { type: 'webhook', subscribe: { method: 'POST', path: '/subscribe' }, unsubscribe: { method: 'POST', path: '/unsubscribe' }, signature: { header: 'x-sig' } };
const lecture = { type: 'poll', interval: '1m', request: { method: 'GET', path: '/events' }, items: '$', dedupeKey: '$.id' };

test('a workflow is armed entirely or not at all, and by itself once its service answers', async () => {
  const b = banc(abonnement);
  const { bus, store, triggers } = b.boot();
  const graph = { nodes: [node('cron', 'trigger.cron', { expr: '0 8 * * *' }), node('evt', 'trigger.service', {}, { instanceId: 'i_demo', ref: 'evt' }), journalNode], edges: [{ from: 'cron', to: 'log' }, { from: 'evt', to: 'log' }] };
  const { workflow } = store.create({ name: 'Two triggers', graph }, 'test');
  const subs = () => b.db.all('SELECT kind FROM subscriptions').map(s => s.kind);

  b.net.up = false;
  await assert.rejects(store.setEnabled(workflow.id, true, 'test'), /unreachable/);
  assert.equal(store.get(workflow.id).enabled, false);
  assert.equal(triggers.cronJobs.size, 0, 'shown as off: its schedule must not run');
  assert.equal(triggers.waiting.size, 0);
  assert.deepEqual(subs(), []);

  // On, then the machine reboots and the service is slower than the Hub.
  b.net.up = true;
  await store.setEnabled(workflow.id, true, 'test');
  await triggers.stopAll();
  b.net.up = false;
  const hub = b.boot();
  await hub.triggers.activateAll();
  assert.equal(hub.triggers.cronJobs.size, 0);
  const [waiting] = hub.triggers.status(workflow.id);
  assert.deepEqual([waiting.kind, waiting.nodeId], ['waiting', 'evt'], 'the block that holds everything back says so');
  assert.match(waiting.error, /unreachable/);
  assert.ok(waiting.retry > Date.now() + 50000);

  // Another service coming back changes nothing; its own does, even announced twice.
  b.net.up = true;
  hub.bus.emit('instance', { id: 'i_other', status: 'online' });
  await flush();
  assert.equal(hub.triggers.waiting.size, 1);
  hub.bus.emit('instance', { id: 'i_demo', status: 'online' });
  hub.bus.emit('instance', { id: 'i_demo', status: 'online' });
  await flush();
  assert.equal(hub.triggers.waiting.size, 0);
  assert.equal(hub.triggers.cronJobs.size, 1);
  assert.equal(b.net.hooks.size, 1, 'one subscription, the one left before the reboot replaced');
  assert.deepEqual(subs(), ['service']);
  assert.ok(!hub.triggers.status(workflow.id).some(s => s.kind === 'waiting'));

  // Without that announcement, the clock tries again, less and less often.
  await hub.triggers.stopAll();
  b.net.up = false;
  const late = b.boot();
  await late.triggers.activateAll();
  late.triggers.cronTick(Date.now() + 61000);
  await flush();
  assert.equal(late.triggers.waiting.get(workflow.id).delay, 120000);
  // Switched off meanwhile: it stays off.
  await store.setEnabled.call(late.store, workflow.id, false, 'test');
  b.net.up = true;
  late.triggers.cronTick(Date.now() + 3600e3);
  late.bus.emit('instance', { id: 'i_demo', status: 'online' });
  await flush();
  assert.equal(late.triggers.active.size, 0);
  assert.equal(late.triggers.cronJobs.size, 0);
  await late.triggers.stopAll();
  b.fin();
});

test('saving a running workflow while its service is down keeps the change and arms it later', async () => {
  const b = banc(abonnement);
  const { bus, store, triggers } = b.boot();
  const graph = { nodes: [node('evt', 'trigger.service', {}, { instanceId: 'i_demo', ref: 'evt' }), journalNode], edges: [{ from: 'evt', to: 'log' }] };
  const { workflow } = store.create({ name: 'Edited', graph }, 'test');
  await store.setEnabled(workflow.id, true, 'test');
  b.net.up = false;
  const next = structuredClone(store.get(workflow.id).graph);
  next.nodes.find(n => n.id === 'log').params.message = 'changed';
  const r = await store.update(workflow.id, { graph: next }, 'test');
  assert.equal(r.workflow.version, 2);
  assert.equal(triggers.waiting.size, 1);
  b.net.up = true;
  bus.emit('instance', { id: 'i_demo', status: 'online' });
  await flush();
  assert.equal(triggers.waiting.size, 0);
  assert.equal(triggers.active.size, 1);
  await triggers.stopAll();
  b.fin();
});

test('events that happen while the Hub restarts are not lost, and an updated service is read as it is now', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.UTC(2026, 0, 5, 10) });
  const b = banc(lecture);
  const hub = b.boot();
  const { workflow } = hub.store.create({ name: 'Events', graph: { nodes: [node('evt', 'trigger.service', {}, { instanceId: 'i_demo', ref: 'evt' }), journalNode], edges: [{ from: 'evt', to: 'log' }] } }, 'test');
  b.net.items = [{ id: 'old' }];
  await hub.store.setEnabled(workflow.id, true, 'test');
  t.mock.timers.tick(3000); await flush();
  assert.deepEqual(said(b), [], 'what was there before is not news');

  // The service moves and changes its manifest: the next round follows.
  b.service.url = 'http://192.0.2.20';
  b.service.manifest = { ...b.service.manifest, triggers: [{ id: 'evt', name: 'Event', delivery: { ...lecture, request: { method: 'GET', path: '/v2/events' } } }] };
  t.mock.timers.tick(60000); await flush();
  assert.equal(b.net.calls.at(-1), 'http://192.0.2.20/v2/events');

  await hub.triggers.stopAll();
  b.net.items = [{ id: 'old' }, { id: 'during the restart' }];
  t.mock.timers.tick(120000);
  const after = b.boot();
  await after.triggers.activateAll();
  t.mock.timers.tick(3000); await flush();
  assert.deepEqual(said(b), ['during the restart']);

  // After a stop of several days, what piled up is taken note of, not announced.
  await after.triggers.stopAll();
  b.net.items = [...b.net.items, { id: 'last week' }];
  t.mock.timers.tick(5 * 864e5);
  const later = b.boot();
  await later.triggers.activateAll();
  t.mock.timers.tick(3000); await flush();
  assert.equal(said(b).length, 1);
  b.net.items = [...b.net.items, { id: 'now' }];
  t.mock.timers.tick(60000); await flush();
  assert.deepEqual(said(b), ['during the restart', 'now']);

  // Switched off then on again: starts afresh.
  await later.store.setEnabled(workflow.id, false, 'test');
  assert.deepEqual(b.db.all('SELECT * FROM subscriptions'), []);
  await later.triggers.stopAll();
  b.fin();
});

test('an interval goes on after a restart, runs once for the time missed, and may last more than 24 days', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.UTC(2026, 0, 5, 10) });
  const b = banc(lecture);
  const hub = b.boot();
  const every = async (hub, d) => {
    const { workflow } = hub.store.create({ name: 'Every ' + d, graph: { nodes: [node('i', 'trigger.interval', { every: d }), node('log', 'out.log', { message: d })], edges: [{ from: 'i', to: 'log' }] } }, 'test');
    await hub.store.setEnabled(workflow.id, true, 'test');
    return workflow.id;
  };
  await every(hub, '6h');
  const long = await every(hub, '30d');
  t.mock.timers.tick(5 * 3600e3); await flush();
  assert.deepEqual(said(b), [], 'neither at once nor continuously');
  await hub.triggers.stopAll();
  t.mock.timers.tick(20 * 3600e3);
  const after = b.boot();
  await after.triggers.activateAll();
  t.mock.timers.tick(59000); await flush();
  assert.deepEqual(said(b), [], 'the services get a minute to start');
  t.mock.timers.tick(1000); await flush();
  assert.deepEqual(said(b), ['6h'], 'once, not once per interval missed');
  t.mock.timers.tick(6 * 3600e3); await flush();
  assert.deepEqual(said(b), ['6h', '6h']);
  b.journal.length = 0;
  for (let d = 0; d < 32; d++) { t.mock.timers.tick(864e5); await flush(); }
  assert.equal(said(b).filter(m => m === '30d').length, 1);
  await after.store.setEnabled(long, false, 'test');
  assert.equal(b.db.all("SELECT key FROM kv WHERE key LIKE 'interval:%'").length, 1, 'nothing left of the one switched off');
  await after.triggers.stopAll();
  b.fin();
});

test('a burst of events is worked through, five at a time, none dropped; beyond a hundred waiting it is said', async () => {
  const b = banc(lecture);
  const { store, engine, triggers } = b.boot();
  const { workflow } = store.create({ name: 'Burst', graph: { nodes: [node('m', 'trigger.manual'), node('w', 'logic.wait', { duration: '5ms' }), node('log', 'out.log', { message: '{{ $trigger.n }}' })], edges: [{ from: 'm', to: 'w' }, { from: 'w', to: 'log' }] } }, 'test');
  let most = 0;
  const count = setInterval(() => { most = Math.max(most, engine.concurrency.get(workflow.id) || 0); }, 1);
  const started = [];
  for (let n = 0; n < 12; n++) started.push(await engine.start(workflow.id, 'm', { n }));
  assert.ok(started.every(s => s?.id), 'each one is recorded at once');
  const last = await engine.start(workflow.id, 'm', { n: 12 }, { wait: true });
  assert.equal(last.status, 'success', 'a caller that waits gets its result');
  while (engine.running.size) await Promise.allSettled([...engine.running.values()]);
  clearInterval(count);
  assert.deepEqual(said(b).map(Number).sort((x, y) => x - y), [...Array(13).keys()]);
  assert.ok(most <= 5, `${most} at once`);

  // Full: said once in the journal, not once per event.
  for (let n = 0; n < 130; n++) await engine.start(workflow.id, 'm', { n });
  assert.equal(b.journal.filter(l => l.action === 'workflow.débordement').length, 1);
  // Stopped in the middle: what waited is still recorded, and taken up at the next start.
  await triggers.stopAll();
  while (engine.running.size) await Promise.allSettled([...engine.running.values()]);
  const left = b.db.get("SELECT COUNT(*) n FROM executions WHERE status='running'").n;
  assert.ok(left >= 90, `${left} left`);
  const after = b.boot();
  after.engine.resume();
  while (after.engine.running.size) await Promise.allSettled([...after.engine.running.values()]);
  assert.equal(b.db.get("SELECT COUNT(*) n FROM executions WHERE status='running'").n, 0);
  assert.equal(said(b).length, 13 + 105);
  await after.triggers.stopAll();
  b.fin();
});

test('a service that goes down, then comes back, is announced by its name, with since when and how long it was away', t => {
  const b = banc(lecture);
  const seen = [];
  b.db.run("INSERT INTO instances(id,ext_id,name,version,mode,url,status,config,manifest,created) VALUES('i_demo','demo','demo','1.0.0','remote','http://192.0.2.10','online','{}','{}',0)");
  const s = Object.assign(Object.create(Services.prototype), { db: b.db, bus: { emit: (ev, d) => ev === 'hub.event' && seen.push(d) } });
  t.mock.timers.enable({ apis: ['Date'], now: 1000 });
  s.setStatus('i_demo', 'offline', 'ECONNREFUSED');
  t.mock.timers.setTime(61_000);
  s.setStatus('i_demo', 'offline', 'ETIMEDOUT');
  t.mock.timers.setTime(7_501_000);
  s.setStatus('i_demo', 'online');
  assert.deepEqual(seen, [
    { event: 'service.unreachable', instanceId: 'i_demo', name: 'demo', detail: 'ECONNREFUSED', since: 1000 },
    { event: 'service.back', instanceId: 'i_demo', name: 'demo', downFor: 7500 },
  ]);
  assert.equal(b.db.get("SELECT status_since FROM instances WHERE id='i_demo'").status_since, 7_501_000);
  b.fin();
});

test('after an update of the service, its probes are read as its new manifest says', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const b = banc(lecture);
  const read = [];
  const probes = new Probes({ db: b.db, bus: new EventEmitter(), services: b.boot().store.services, runtime: { request: async (i, req) => { read.push(req.path); return { v: 1 }; } } });
  const probe = p => ({ id: 'p', name: 'P', kind: 'gauge', value: '$.v', interval: '1m', request: { method: 'GET', path: p } });
  b.service.manifest = { ...b.service.manifest, probes: [probe('/v1')] };
  probes.sync();
  t.mock.timers.tick(7000); await flush();
  b.service.manifest = { ...b.service.manifest, probes: [probe('/v2')] };
  t.mock.timers.tick(66000); await flush();
  assert.deepEqual(read, ['/v1', '/v2']);
  b.service.manifest = { ...b.service.manifest, probes: [] };
  t.mock.timers.tick(66000); await flush();
  assert.equal(probes.timers.size, 0, 'a probe that no longer exists is left alone');
  probes.stop();
  b.fin();
});

test('an approval given the next day, or a long wait, resumes the workflow instead of timing it out', async () => {
  const b = banc(abonnement);
  const { store, engine } = b.boot();
  const graph = { nodes: [node('m', 'trigger.manual'), node('wait', 'logic.wait', { duration: '1h' }), node('ok', 'logic.approval', { message: 'Go?', timeout: '48h' }), node('log', 'out.log', { message: 'done' })],
    edges: [{ from: 'm', to: 'wait' }, { from: 'wait', to: 'ok' }, { from: 'ok', to: 'log', port: 'approved' }] };
  const { workflow } = store.create({ name: 'Slow', graph }, 'test');
  const { id } = await engine.start(workflow.id, 'm', {}, { wait: true });
  assert.equal(engine.get(id).status, 'waiting');
  // An hour goes by.
  const { state } = b.db.get('SELECT state FROM executions WHERE id=?', id), st = JSON.parse(state);
  st.nodes.wait.until = Date.now() - 1;
  b.db.run('UPDATE executions SET state=?, started=started-3600000 WHERE id=?', JSON.stringify(st), id);
  await engine.tick(); await flush();
  const [ask] = engine.pendingApprovals();
  assert.equal(ask?.message, 'Go?');
  // Then a night.
  b.db.run('UPDATE executions SET started=started-36000000 WHERE id=?', id);
  await engine.decide(ask.id, true, 'test'); await flush();
  const end = engine.get(id);
  assert.deepEqual([end.status, end.error], ['success', null]);
  assert.deepEqual(said(b), ['done']);
  b.fin();
});

test('an approval still expected is not cleared with the history of a busy workflow', async () => {
  const b = banc(abonnement);
  const { store, engine } = b.boot();
  const graph = { nodes: [node('m', 'trigger.manual'), node('if', 'logic.if', { value: '{{ $trigger.ask }}', op: '=', compare: 'yes' }), node('ok', 'logic.approval', { message: 'Go?', timeout: '48h' }), node('log', 'out.log', { message: 'done' })],
    edges: [{ from: 'm', to: 'if' }, { from: 'if', to: 'ok', port: 'true' }, { from: 'ok', to: 'log', port: 'approved' }] };
  const { workflow } = store.create({ name: 'Busy', graph }, 'test');
  const { id } = await engine.start(workflow.id, 'm', { ask: 'yes' }, { wait: true });
  b.db.run('UPDATE executions SET started=started-86400000 WHERE id=?', id);
  for (let i = 0; i < 202; i++) await engine.start(workflow.id, 'm', { ask: 'no' }, { wait: true });
  assert.ok(b.db.get('SELECT COUNT(*) n FROM executions').n <= 201, 'the history itself stays short');
  const [ask] = engine.pendingApprovals();
  await engine.decide(ask.id, true, 'test'); await flush();
  assert.equal(engine.get(id).status, 'success');
  assert.deepEqual(said(b), ['done']);
  b.fin();
});
