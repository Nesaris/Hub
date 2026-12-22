// The state of the Hub in a few lines, and the automations that wait for an
// outage to last: built from a sentence, then run by the real engine.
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
const { FILTERS, fuseau, poserFuseau, render } = await import('../server/manifest/template.js');
const { hubReport } = await import('../server/workflows/report.js');
const { automate } = await import('../server/ai/automations.js');

const flush = async (n = 30) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
const MIN = 60000, HOUR = 60 * MIN;
const probes = [
  { id: 'reachable', name: 'Joignable', kind: 'state', interval: '1m' },
  { id: 'cpu', name: 'CPU', kind: 'gauge', unit: '%', interval: '1m' },
  { id: 'score', name: 'Score', kind: 'gauge', unit: '/100', interval: '1h' },
  { id: 'jobs', name: 'Tâches', kind: 'gauge', interval: '1m' },
  { id: 'disk', name: 'Disque', kind: 'gauge', unit: '%', interval: '1m' },
];

/** A Hub reduced to what a report reads: two services, their samples, the workflows. */
function hub(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-')), db = openDb(path.join(dir, 'h.db'));
  const service = (id, name, more = {}) => ({ id, name, ext_id: id, mode: 'remote', url: 'http://192.0.2.10', status: 'online', status_detail: '', status_since: Date.now() - HOUR, manifest: { id, name, install: {}, triggers: [], actions: [], probes }, ...more });
  const all = [service('i_map', 'MapMyLAN'), service('i_vig', 'VIGIE')], byId = id => all.find(s => s.id === id);
  const services = { list: () => all, get: id => byId(id) || assert.fail(`unknown service ${id}`), configOf: () => ({}) };
  const journal = [], audit = { write: (actor, action, target, detail) => journal.push({ action, target, detail }) }, bus = new EventEmitter();
  const vault = { seal: v => 'v1:' + v, open: v => String(v).replace(/^v1:/, ''), sealFields: c => c };
  const store = new WorkflowStore({ db, vault, audit, bus, services });
  const engine = new Engine({ db, audit, bus, store, services, runtime: { context: () => ({ service: {} }) }, ai: {}, vault });
  const triggers = new Triggers({ db, bus, audit, store, engine, services, runtime: {}, vault });
  store.attach({ triggers });
  const h = {
    db, all, byId, store, engine, triggers, bus,
    sample: (id, probe, { num = null, txt = null, level = 'ok', labels = '', ago = 0 }) => db.run('INSERT INTO probe_samples(instance_id, probe_id, labels, num, txt, level, ts) VALUES(?,?,?,?,?,?,?)', id, probe, labels && JSON.stringify(labels), num, txt, level, Date.now() - ago),
    report: wanted => hubReport({ db, services, store }, wanted),
    said: () => journal.filter(l => /^journal\./.test(l.action)).map(l => l.detail.message),
  };
  return (async () => { try { await run(h); } finally { await triggers.stopAll(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); } })();
}

test('figures ready to be read: rounded, and seconds as a duration', () => {
  const at = (v, f) => render(`{{ $json.v | ${f} }}`, { $json: { v } });
  assert.deepEqual([at(41.666, 'round'), at(41.666, 'round(1)'), at('12.5', 'round'), at(null, 'round'), at('n/a', 'round')], [42, 41.7, 13, null, 'n/a']);
  assert.deepEqual([40, 90, 3600, 5400, 3900, 86400, 3 * 86400 + 600].map(FILTERS.duration), ['40 s', '2 min', '1 h', '1 h 30 min', '1 h 05 min', '24 h', '72 h']);
  assert.deepEqual([FILTERS.duration(''), FILTERS.duration(null), FILTERS.duration('soon')], ['', '', '']);
  assert.equal(render('Back after {{ $json.v | duration }}.', { $json: { v: 125 } }), 'Back after 2 min.');
});

test('the report says what answers, what was measured last, what failed and what waits, in the language asked', () => hub(async h => {
  h.sample('i_map', 'reachable', { num: 1 });
  h.sample('i_map', 'cpu', { num: 12.34, ago: 5 * MIN }); h.sample('i_map', 'cpu', { num: 41.66 });
  h.sample('i_map', 'score', { num: 87, ago: 2 * HOUR });
  h.sample('i_map', 'jobs', { num: 3, ago: HOUR });
  h.sample('i_map', 'disk', { num: 91, level: 'crit', labels: { disk: 'sda' } }); h.sample('i_map', 'disk', { num: 40, labels: { disk: 'sdb' } });

  const map = h.report({ instance: 'i_map' });
  assert.deepEqual(map.text.split('\n'), ['🟢 MapMyLAN est en ligne', '', '🔴 Disque (sda) : 91 %', '• CPU : 41,7 %', '• Score : 87/100', '• Disque (sdb) : 40 %'], 'the last value of each, the worst first; an old reading of a fast probe is not news');
  assert.equal(h.report({ instance: 'MapMyLAN', lang: 'en' }).text.split('\n')[3], '• CPU: 41.7%', 'a name does as well as an id');
  assert.deepEqual([map.ok, map.online, map.total, map.downFor, map.downSince], [false, 1, 1, 0, null]);
  assert.equal(h.report({ instance: 'i_vig' }).text, '🟢 VIGIE est en ligne\n\nAucune mesure récente.');

  h.db.run("DELETE FROM probe_samples WHERE level='crit'");
  assert.deepEqual(h.report({ lang: 'en' }).text.split('\n'), ['✅ All good: your 2 services are online', '', '🟢 MapMyLAN — CPU: 41.7% · Score: 87/100 · Disque (sdb): 40%', '🟢 VIGIE is online']);
  assert.equal(h.report().ok, true);

  // One of them stops answering, a workflow failed and a question is waiting.
  Object.assign(h.byId('i_vig'), { status: 'offline', status_since: Date.now() - 95 * MIN, status_detail: 'connect  ECONNREFUSED\n192.0.2.10' });
  const { workflow } = h.store.create({ name: 'Nightly backup', graph: { nodes: [{ id: 'm', type: 'trigger.manual', name: 'm', params: {} }, { id: 'ask', type: 'logic.approval', name: 'ask', params: { message: 'Go?', timeout: '1h' } }], edges: [{ from: 'm', to: 'ask' }] } }, 'test');
  await h.store.setEnabled(workflow.id, true, 'test');
  await h.engine.start(workflow.id, 'm', {}, { wait: true });
  h.db.run("INSERT INTO executions(id, workflow_id, version, status, mode, started, state) VALUES('x_old', ?, 1, 'error', 'live', ?, '{}')", workflow.id, Date.now() + 1000);
  const bad = h.report();
  assert.deepEqual(bad.text.split('\n'), ['⚠️ 2 points à regarder · 1 service sur 2 en ligne', '', '🔴 VIGIE ne répond pas depuis 1 h 35 min (connect ECONNREFUSED 192.0.2.10)', '🟢 MapMyLAN — CPU : 41,7 % · Score : 87/100 · Disque (sdb) : 40 %', '', '⚙️ Workflow en échec : Nightly backup', '⏳ Une validation t’attend dans le Hub']);
  assert.deepEqual([bad.ok, bad.online, bad.offline, bad.failing, bad.approvals], [false, 1, 1, ['Nightly backup'], 1]);
  assert.ok(Math.abs(bad.downFor - 95 * 60) <= 1);
  assert.equal(bad.downSince, h.byId('i_vig').status_since);
  assert.deepEqual([h.report({ instance: 'i_map' }).failing, h.report({ instance: 'i_map' }).approvals], [[], 0], 'about one service, only that service');

  h.all.length = 0;
  assert.equal(h.report({ lang: 'en' }).text.split('\n')[0], 'No service installed on the Hub.');
}));

test('an outage asked for « after five minutes »: short ones stay silent, long ones are told, and their end too', () => hub(async h => {
  const world = { services: h.all, channels: [], workflows: [], freeName: n => n, raw: () => null, advise: () => [], report: () => h.report().text, builtIn: null };
  const plan = automate('écris dans le journal quand un service est hors ligne depuis plus de 5 minutes, et quand il revient', world);
  assert.equal(plan.steps[0].tool, 'create_workflow');
  const { workflow } = h.store.create({ name: plan.steps[0].args.name, graph: plan.steps[0].args.graph }, 'test');
  await h.store.setEnabled(workflow.id, true, 'test');

  const down = (id, ago = 0) => { Object.assign(h.byId(id), { status: 'offline', status_since: Date.now() - ago }); };
  const announce = (event, id, more = {}) => { h.bus.emit('hub.event', { event, instanceId: id, name: h.byId(id).name, detail: 'unreachable', ...more }); return flush(); };
  // The five minutes go by for every workflow that sleeps.
  const later = async () => {
    for (const x of h.db.all("SELECT id, state FROM executions WHERE status='waiting'")) {
      const st = JSON.parse(x.state);
      for (const n of Object.values(st.nodes)) if (n.until) n.until = Date.now() - 1;
      h.db.run('UPDATE executions SET state=? WHERE id=?', JSON.stringify(st), x.id);
    }
    await h.engine.tick(); await flush();
  };
  const statuses = () => h.db.all('SELECT status FROM executions ORDER BY started').map(x => x.status);

  down('i_vig'); await announce('service.unreachable', 'i_vig');
  assert.deepEqual([statuses(), h.said()], [['waiting'], []], 'nothing is said at once');
  // Back after a minute: neither the outage nor its end is worth a message.
  Object.assign(h.byId('i_vig'), { status: 'online', status_since: Date.now() });
  await announce('service.back', 'i_vig', { downFor: 60 });
  await later();
  assert.deepEqual(h.said(), []);

  // Down again, for good this time; the other service answers all along.
  down('i_vig', 6 * MIN); await announce('service.unreachable', 'i_vig');
  await later();
  assert.equal(h.said().length, 1);
  assert.match(h.said()[0], /VIGIE/); assert.doesNotMatch(h.said()[0], /MapMyLAN|\{\{|undefined|null/);
  Object.assign(h.byId('i_vig'), { status: 'online', status_since: Date.now() });
  await announce('service.back', 'i_vig', { downFor: 42 * 60 });
  assert.equal(h.said().length, 2);
  assert.match(h.said()[1], /VIGIE.*42 min/s);
  assert.ok(statuses().every(s => s === 'success'), statuses().join());
}));

test('« mais pas la nuit »: in the morning, only the outages that are still there, with the time they began', t => hub(async h => {
  const zone = fuseau(), at = time => new Date(`2026-03-${time}+01:00`).getTime();
  poserFuseau('Europe/Berlin'); t.after(() => poserFuseau(zone));
  t.mock.timers.enable({ apis: ['Date'], now: at('06T21:30') });
  const world = { services: h.all, channels: [], workflows: [], freeName: n => n, raw: () => null, advise: () => [], report: () => h.report().text, builtIn: null };
  const plan = automate('écris dans le journal quand un service est hors ligne mais pas la nuit', world);
  const { workflow } = h.store.create({ name: plan.steps[0].args.name, graph: plan.steps[0].args.graph }, 'test');
  await h.store.setEnabled(workflow.id, true, 'test');

  const clock = async time => { t.mock.timers.setTime(at(time)); await h.engine.tick(); await flush(); };
  const down = async (id, time) => { await clock(time); Object.assign(h.byId(id), { status: 'offline', status_since: Date.now() }); h.bus.emit('hub.event', { event: 'service.unreachable', instanceId: id, name: h.byId(id).name, detail: 'unreachable', since: Date.now() }); await flush(); };
  const back = async (id, time) => { await clock(time); Object.assign(h.byId(id), { status: 'online', status_since: Date.now() }); };

  await down('i_map', '06T21:40');
  assert.equal(h.said().length, 1, 'before the night, at once');
  await back('i_map', '06T21:50');
  await down('i_vig', '06T23:10'); await back('i_vig', '07T01:00');
  await down('i_vig', '07T05:20');
  await down('i_map', '07T06:30'); await back('i_map', '07T06:45');
  await clock('07T06:59');
  assert.equal(h.said().length, 1, 'nobody is woken up');
  await clock('07T07:01');
  assert.equal(h.said().length, 2, 'neither the outage that ended, nor the first of the two');
  assert.match(h.said()[1], /VIGIE/); assert.match(h.said()[1], /05:20/); assert.doesNotMatch(h.said()[1], /07:0|23:10|\{\{|undefined|null/);
  await down('i_map', '07T07:30');
  assert.equal(h.said().length, 3, 'in the daytime, at once again');
  const left = h.db.all('SELECT status FROM executions').map(x => x.status);
  assert.ok(left.length === 5 && left.every(s => s === 'success'), left.join());
}));
