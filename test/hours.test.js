// Hours and days when something is let through: the reading of the window, then
// what the engine does with what comes outside of it.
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
const { poserFuseau } = await import('../server/manifest/template.js');
const { readHours, covers, isAlways, opening } = await import('../server/hours.js');

const ZONE = 'Europe/Berlin';
poserFuseau(ZONE);
const at = iso => new Date(iso); // with its offset, so that a test reads like a clock
const flush = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };
const wall = d => d && new Intl.DateTimeFormat('en-GB', { timeZone: ZONE, weekday: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(d).replace(',', '');

test('a window is read as it is written, and refused when it means nothing', () => {
  const said = p => { const h = readHours(p); return [[...h.days].sort().join(''), h.from, h.to]; };
  assert.deepEqual(said({ days: '1-5', from: '08:00', to: '22:00' }), ['12345', 480, 1320]);
  assert.deepEqual(said({ days: '6, 7', from: '8', to: '18h30' }), ['06', 480, 1110]);
  assert.deepEqual(said({ from: '22h', to: '24:00' }), ['0123456', 1320, 1440]);
  assert.deepEqual(said({}), ['0123456', null, null]);
  for (const p of [{ from: '25:00' }, { from: '24:00' }, { to: '24:01' }, { from: '8:75' }, { from: 'soon' }]) assert.throws(() => readHours(p), /Heure invalide/, JSON.stringify(p));
  for (const days of ['8', 'someday', '1-', '*/0']) assert.throws(() => readHours({ days }), /Jours invalides/, days);
  for (const p of [{}, { days: '*' }, { days: '0-6' }, { from: '00:00', to: '24:00' }, { from: '9:00', to: '9:00' }]) assert.equal(isAlways(readHours(p)), true, JSON.stringify(p));
  for (const p of [{ days: '1-5' }, { from: '8:00' }, { to: '22:00' }]) assert.equal(isAlways(readHours(p)), false, JSON.stringify(p));
});

test('a window that passes midnight belongs to the day it starts on', () => {
  const day = readHours({ from: '08:00', to: '22:00' }), friday = readHours({ days: '5', from: '22:00', to: '07:00' }), week = readHours({ days: '1-5' });
  // 2026-03-06 is a Friday.
  for (const [h, when, inside] of [
    [day, '2026-03-06T07:59+01:00', false], [day, '2026-03-06T08:00+01:00', true], [day, '2026-03-06T21:59+01:00', true], [day, '2026-03-06T22:00+01:00', false],
    [friday, '2026-03-06T21:59+01:00', false], [friday, '2026-03-06T22:00+01:00', true], [friday, '2026-03-07T06:59+01:00', true], [friday, '2026-03-07T07:00+01:00', false],
    [friday, '2026-03-06T03:00+01:00', false], [friday, '2026-03-07T23:00+01:00', false],
    [week, '2026-03-06T23:59+01:00', true], [week, '2026-03-07T00:00+01:00', false], [week, '2026-03-08T23:59+01:00', false], [week, '2026-03-09T00:00+01:00', true],
  ]) assert.equal(covers(h, at(when), ZONE), inside, when);
});

test('what is held comes out when the window opens, on the clock of the user', () => {
  const next = (p, after, outside = false) => wall(opening(readHours(p), { outside, after: at(after), tz: ZONE }));
  assert.equal(next({ from: '08:00', to: '22:00' }, '2026-03-06T23:10+01:00'), 'Sat 07 08:00');
  assert.equal(next({ from: '22:00', to: '07:00' }, '2026-03-06T23:10+01:00', true), 'Sat 07 07:00');
  assert.equal(next({ days: '1-5', from: '08:00', to: '20:00' }, '2026-03-06T20:00+01:00'), 'Mon 09 08:00');
  // Days alone: in the morning, not at midnight.
  assert.equal(next({ days: '1-5' }, '2026-03-07T12:00+01:00'), 'Mon 09 08:00');
  assert.equal(next({ days: '6,0' }, '2026-03-07T12:00+01:00', true), 'Mon 09 08:00');
  assert.equal(next({ from: '18:00' }, '2026-03-06T09:00+01:00'), 'Fri 06 18:00');
  assert.equal(next({ from: '18:00' }, '2026-03-06T19:00+01:00', true), 'Sat 07 00:00');
  // Clocks go forward in the night of March 28 to 29, back in that of October 24 to 25.
  assert.equal(next({ from: '02:30', to: '05:00' }, '2026-03-28T23:00+01:00'), 'Sun 29 03:00');
  assert.equal(next({ from: '22:00', to: '07:00' }, '2026-03-28T23:00+01:00', true), 'Sun 29 07:00');
  assert.equal(next({ from: '22:00', to: '07:00' }, '2026-10-24T23:00+02:00', true), 'Sun 25 07:00');
  assert.equal(opening(readHours({}), { outside: true, after: at('2026-03-06T12:00+01:00'), tz: ZONE }), null, 'never outside of all day long');
});

const vault = { seal: v => 'v1:' + v, open: v => String(v).replace(/^v1:/, ''), sealFields: c => c };
/** A Hub reduced to its workflows, whose clock says what the test tells it. */
function hub(t, now) {
  t.mock.timers.enable({ apis: ['Date'], now: at(now) });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hours-')), db = openDb(path.join(dir, 'h.db')), journal = [];
  const audit = { write: (actor, action, target, detail) => journal.push({ action, target, detail }) };
  const services = { get: () => { throw new Error('unknown service'); }, list: () => [] };
  const boot = () => {
    const bus = new EventEmitter(), store = new WorkflowStore({ db, vault, audit, bus, services });
    const engine = new Engine({ db, audit, bus, store, services, runtime: {}, ai: {}, vault });
    store.attach({ triggers: { async refresh() {}, async sync() {}, async arm() {}, async disarm() {}, async disarmAll() {} } });
    return { store, engine };
  };
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { db, boot, ...boot(), clock: iso => t.mock.timers.setTime(at(iso).getTime()), said: () => journal.filter(l => l.action === 'journal.info').map(l => l.detail.message) };
}
const node = (id, type, params = {}) => ({ id, type, name: id, params });
const graph = (hours, more = {}) => ({
  nodes: [node('go', 'trigger.manual'), node('hours', 'logic.hours', hours), node('log', 'out.log', { message: '{{ $trigger.id }} · {{ $execution.started | date("HH:mm") }}' }), ...(more.nodes || [])],
  edges: [{ from: 'go', to: 'hours' }, { from: 'hours', to: 'log' }, ...(more.edges || [])],
});
const live = (h, name, hours, more) => { const { workflow } = h.store.create({ name, graph: graph(hours, more) }, 'test'); h.db.run('UPDATE workflows SET enabled=1 WHERE id=?', workflow.id); return workflow.id; };
const fire = (h, wid, id, mode = 'live') => h.engine.start(wid, 'go', { id }, { wait: true, mode });

test('inside the hours it goes through; outside, it is ignored or kept until they open', async t => {
  const h = hub(t, '2026-03-06T12:00+01:00'), day = { from: '08:00', to: '22:00' };
  const skip = live(h, 'Skip', day), keep = live(h, 'Keep', { ...day, else: 'wait' }), night = live(h, 'Night', { ...day, pass: 'outside' });
  for (const w of [skip, keep, night]) assert.equal((await fire(h, w, `${w === skip ? 'skip' : w === keep ? 'keep' : 'night'} noon`)).status, 'success');
  assert.deepEqual(h.said(), ['skip noon · 12:00', 'keep noon · 12:00']);

  h.clock('2026-03-06T23:30+01:00');
  assert.equal((await fire(h, skip, 'skip late')).status, 'success');
  assert.equal((await fire(h, night, 'night late')).status, 'success');
  const { id, status } = await fire(h, keep, 'keep late');
  assert.equal(status, 'waiting');
  assert.deepEqual(h.said().slice(2), ['night late · 23:30']);

  h.clock('2026-03-07T07:59+01:00');
  await h.engine.tick(); await flush();
  assert.equal(h.engine.get(id).status, 'waiting');
  h.clock('2026-03-07T08:00+01:00');
  await h.engine.tick(); await flush();
  assert.equal(h.engine.get(id).status, 'success');
  assert.deepEqual(h.said().slice(3), ['keep late · 23:30'], 'the message gives the time it happened');

  // Tried by hand: the answer comes at once, whatever the time.
  h.clock('2026-03-07T03:00+01:00');
  assert.equal((await fire(h, keep, 'tried', 'test')).status, 'success');
  assert.deepEqual(h.said().slice(4), ['tried · 03:00']);
});

test('a Hub that was stopped when the hours opened reads the clock again', async t => {
  const h = hub(t, '2026-03-06T23:00+01:00'), w = live(h, 'Keep', { days: '1-5', from: '08:00', to: '10:00', else: 'wait' });
  const { id } = await fire(h, w, 'held');
  // Started again on Monday at noon: too late for that day.
  h.clock('2026-03-09T12:00+01:00');
  await h.engine.tick(); await flush();
  assert.equal(h.engine.get(id).status, 'waiting');
  assert.deepEqual(h.said(), []);
  h.clock('2026-03-10T09:00+01:00');
  const again = h.boot();
  await again.engine.tick(); await flush();
  assert.equal(again.engine.get(id).status, 'success');
  assert.deepEqual(h.said(), ['held · 23:00']);
});

test('switched off, a workflow lets nothing out of what it had kept', async t => {
  const h = hub(t, '2026-03-06T23:00+01:00'), w = live(h, 'Keep', { from: '08:00', to: '22:00', else: 'wait' });
  const { id } = await fire(h, w, 'held');
  h.db.run('UPDATE workflows SET enabled=0 WHERE id=?', w);
  h.clock('2026-03-07T08:01+01:00');
  await h.engine.tick(); await flush();
  assert.deepEqual([h.engine.get(id).status, h.said()], ['success', []]);
});

test('a night full of events comes out one after the other, a hundred at most', async t => {
  const h = hub(t, '2026-03-06T23:00+01:00'), w = live(h, 'Keep', { from: '08:00', to: '22:00', else: 'wait' });
  for (let i = 0; i < 103; i++) await fire(h, w, `e${i}`);
  assert.equal(h.engine.held(w), 100);
  h.clock('2026-03-07T08:00:14+01:00');
  await h.engine.tick(); await flush();
  assert.deepEqual(h.said().map(x => x.split(' ')[0]).sort(), ['e0', 'e1', 'e2', 'e3', 'e4']);
  h.clock('2026-03-07T08:06+01:00');
  await h.engine.tick(); await flush(400);
  assert.equal(h.said().length, 100);
  assert.equal(h.engine.held(w), 0);
});

test('hours that mean nothing are refused when the workflow is switched on', async t => {
  const h = hub(t, '2026-03-06T12:00+01:00');
  const wrong = (nodes, edges = []) => h.store.validate({ nodes, edges }, { forEnable: true }).map(p => p.message);
  const hours = p => wrong([node('go', 'trigger.interval', { every: '5m' }), node('hours', 'logic.hours', p), node('log', 'out.log', { message: 'x' })], [{ from: 'go', to: 'hours' }, { from: 'hours', to: 'log' }]);
  assert.deepEqual(hours({ from: '08:00', to: '22:00' }), []);
  assert.match(hours({ from: '28:00' }).join(), /hours : Heure invalide : 28:00/);
  assert.match(hours({ days: 'someday' }).join(), /hours : Jours invalides/);
  assert.match(hours({}).join(), /hours : choisis des heures ou des jours/);
  assert.deepEqual(hours({ from: '{{ $vars.OPENS }}' }), [], 'known only when it runs');
  const cron = expr => wrong([node('go', 'trigger.cron', { expr }), node('log', 'out.log', { message: 'x' })], [{ from: 'go', to: 'log' }]).join();
  assert.equal(cron('0 8 * * 1-5'), '');
  assert.match(cron('0 8 * *'), /go : .*5 champs/);
  assert.match(cron('0 28 * * *'), /go : Hors limites/);
});
