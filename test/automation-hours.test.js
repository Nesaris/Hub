// « pas la nuit », « seulement en semaine »: the hours of an automation, asked
// for with it, corrected afterwards, or given to workflows that exist already.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ALERTS, TEAM, chains, find, graphOf, using } from './automation-bench.js';
const { covers, readHours } = await import('../server/hours.js');
const { adjust, allow, apart, combine, instead, lets, limit, settings, stricter, windowOf } = await import('../server/ai/window.js');
const { asksAgain, hush, idle, keepRest, lift, pause, swap } = await import('../server/ai/quiet.js');

const NIGHT = [1320, 420], DAY = [420, 1320], WORK = [1, 2, 3, 4, 5], REST = [0, 6];
const w = (days, hours, not = false, wait = false) => ({ days, hours, not, wait });
/** A window as the block holds it: « 1-5 · 08:00–20:00 · outside · wait ». */
const said = n => n && [n.params.days, n.params.from && `${n.params.from}–${n.params.to}`, n.params.pass, n.params.else].filter(Boolean).join(' · ');
const hoursOf = graph => graph.nodes.filter(n => n.type === 'logic.hours').map(said);

test('parts of the week come together as one says them', () => {
  const night = { hours: NIGHT }, weekend = { days: REST }, week = { days: WORK }, no = p => ({ ...p, not: true });
  for (const [name, parts, wanted] of [
    ['not at night', [no(night)], w(null, NIGHT, true, true)],
    ['at night', [night], w(null, NIGHT)],
    ['only on weekdays', [week], w(WORK, null, false, true)],
    ['neither at night nor on weekends', [no(night), no(weekend)], w(WORK, DAY, false, true)],
    ['at night and on weekends', [night, weekend], w(WORK, DAY, true)],
    ['on weekdays, but not at night', [week, no(night)], w(WORK, DAY, false, true)],
    ['not at night, except on weekends', [no(night), { ...weekend, but: true, not: true }], w(WORK, NIGHT, true, true)],
    ['any day', [week, weekend], null],
    ['never', [week, no(week)], null],
    ['outside office hours', [{ days: WORK, hours: [540, 1080], not: true, loose: true }], w(WORK, [540, 1080], true)],
  ]) assert.deepEqual(combine(parts), wanted, name);
});

test('a window reads the week as its block does, and survives its settings', () => {
  // Midnight UTC of a Sunday, then every quarter of an hour of a week.
  const sunday = Date.UTC(2026, 10, 1);
  for (const x of [w(null, NIGHT), w(null, NIGHT, true, true), w(WORK, null), w([5, 6], NIGHT, false, true), w(WORK, DAY, true), w([0], [0, 360]), w(null, [1080, 0], true)]) {
    const block = settings(x), read = readHours(block), name = JSON.stringify(block);
    assert.deepEqual(windowOf(block), x, name);
    for (let q = 0; q < 7 * 96; q++) assert.equal(lets(x, Math.floor(q / 96), (q % 96) * 15), covers(read, new Date(sunday + q * 900000), 'UTC') !== x.not, `${name} · day ${Math.floor(q / 96)} · ${(q % 96) * 15} min`);
  }
  assert.equal(windowOf({}), null, 'nothing set leaves nothing out');
});

test('what is said next narrows, widens or replaces the window', () => {
  const night = w(null, NIGHT, true, true), week = w(WORK, null, false, true);
  assert.deepEqual(adjust(null, night), night);
  assert.deepEqual(adjust(week, night), w(WORK, DAY, false, true), 'both together');
  assert.deepEqual(adjust(night, w(null, [480, 1320])), w(null, [480, 1320]), 'other hours take their place');
  assert.deepEqual(adjust(w(WORK, DAY), w(null, [480, 1080])), w(WORK, [480, 1080]), 'the days stay');
  assert.deepEqual(adjust(w(null, NIGHT), w(REST, null), true), w(WORK, DAY, true), 'one or the other');
  assert.equal(adjust(week, w(WORK, null, true)), null, 'nothing would be left');

  // « (plutôt) de 23 h à 8 h », after « pas la nuit »: another night to leave out, not the hours to keep.
  const late = { hours: [1380, 480] }, workday = w(WORK, DAY, false, true);
  assert.deepEqual(instead(night, late), { ...night, ...late });
  assert.deepEqual(instead(night, { hours: [480, 1320] }), { hours: [480, 1320], wait: true });
  assert.deepEqual(instead(workday, late), w(WORK, [480, 1380], false, true), 'and on weekends as before');
  assert.deepEqual(instead(w(REST, null, true, true), { days: [0] }), w([0], null, true, true));
  assert.equal(instead(night, { days: REST }), null, 'said on its own, the weekend is one more condition');
  assert.deepEqual(instead(night, { days: REST }, true), { days: REST, not: true, wait: true }, 'with « plutôt », it takes the place of the night');
  assert.equal(instead(night, { hours: NIGHT }), null, 'the very same hours: the opposite is meant');
  assert.equal(instead(w(null, DAY), late), null, 'nothing was left out');

  assert.deepEqual(allow(night, { hours: NIGHT }), { window: null }, 'nothing is left out any more');
  assert.deepEqual(allow(night, { hours: [360, 420] }), { window: w(null, [360, 1320], false, true) });
  assert.deepEqual(allow(night, { hours: [600, 720] }), { same: true });
  assert.deepEqual(allow({ ...night, ...late }, { hours: NIGHT }), { window: null }, '« même la nuit »: the night as it was said just before');
  assert.deepEqual(allow(w(WORK, DAY, false, true), { days: [6] }), { window: w([1, 2, 3, 4, 5, 6], DAY, false, true) });
  assert.equal(allow(night, { days: [6], hours: NIGHT }), null, 'one block does not hold « on Saturday nights »');

  assert.ok(stricter(w(WORK, DAY), night) && !stricter(night, w(WORK, DAY)));
  assert.ok(stricter(night, w(null, DAY)) && stricter(w(null, DAY), night), 'two ways to say the same hours');
  assert.ok(apart(night, w(null, NIGHT)) && apart(week, w(REST, null)) && !apart(night, week));
});

test('a schedule holds as much of its window as it can', () => {
  const cron = (minute, hours, days = '*') => ({ k: 'cron', minute, hours, dom: '*', days });
  // The schedules left, then what a block still has to hold.
  const read = (list, window) => { const r = limit(list, window); return r && [r.list.map(x => (x.k === 'cron' ? `${x.minute} ${x.hours} * * ${x.days}` : x.every)).join(' | '), r.window ? said({ params: settings(r.window) }) : '']; };
  const every15 = { k: 'interval', every: '15m' }, day = w(null, DAY, false, true);
  assert.deepEqual(read([cron(0, '*')], w(null, NIGHT, true, true)), ['0 7-21 * * *', ''], 'every hour, but not at night');
  assert.deepEqual(read([cron(0, '*')], day), ['0 7-22 * * *', ''], 'every hour from 7 to 22');
  assert.deepEqual(read([every15], w(WORK, [480, 1200])), ['*/15 8-19 * * 1,2,3,4,5', '']);
  assert.deepEqual(read([cron(0, [3])], w(REST, null, true, true)), ['0 3 * * 1,2,3,4,5', '']);
  assert.deepEqual(read([cron(0, [8, 23])], day), ['0 8 * * *', ''], 'only the times inside');
  assert.equal(read([cron(0, [3])], day), null, 'nothing is left of it');
  assert.equal(read([cron(0, [8], [6])], w(WORK, null)), null);
  assert.deepEqual(read([{ k: 'interval', every: '7m' }], w(null, NIGHT, true, true)), ['7m', '22:00–07:00 · outside · skip'], 'a block does the rest, and nothing is kept for later');
  assert.deepEqual(read([cron(0, '*')], w(null, [510, 1110])), ['0 * * * *', '08:30–18:30 · inside · skip']);
});

const ready = (h, graph, text) => assert.deepEqual(h.store.validate(graph, { forEnable: true }), [], text);
const OUTAGE = 'hub > hours > hub > filter > telegram';

test('hours asked for with the automation', async () => {
  for (const [text, chain, hours, title, reply] of [
    ['préviens-moi quand un service tombe mais pas la nuit', OUTAGE, '22:00–07:00 · outside · wait', 'Service hors ligne, sauf la nuit → Telegram', /une panne attend 07:00 : je te la signale seulement si elle dure encore/],
    ['tell me when a service goes down, but only on weekdays', OUTAGE, '1-5 · inside · wait', 'Service offline, on weekdays → Telegram', /an outage waits until Monday 08:00/],
    ['préviens-moi à chaque nouvel appareil sauf le week-end et la nuit', 'service > hours > telegram', '1-5 · 07:00–22:00 · inside · wait', 'Nouvel appareil MapMyLAN, sauf la nuit et le week-end → Telegram', /les messages attendent la prochaine plage, à 07:00/],
    ['écris dans le journal quand un service tombe, sauf la nuit', 'hub > hours > hub > filter > log', '22:00–07:00 · outside · wait', 'Service hors ligne, sauf la nuit → journal', /je l’écris dans le journal/],
    ['toutes les heures, lance un scan entre 8 h et 20 h', 'cron > scan', null, 'Scan du réseau — toutes les heures de 08:00 à 20:00', /^\*\*Toutes les heures de 08:00 à 20:00\*\*/],
  ]) await using({}, h => {
    const a = h.ask(text), graph = graphOf(a);
    assert.deepEqual([chains(graph), hoursOf(graph), a.steps[0].args.name], [[chain], hours ? [hours] : [], title], text);
    assert.match(a.reply, reply, text);
    ready(h, graph, text);
    // The name stays short enough for the lists, and the chips are sentences the Hub understands.
    assert.ok(a.steps[0].args.name.length <= 76, a.steps[0].args.name);
    for (const chip of a.relances) { const b = h.ask(chip); assert.ok(b && !b.unknown, `${text} → ${chip}`); h.last = a; }
  });
});

test('a short sentence corrects the hours', async () => {
  // First the request, then each correction with the window it leaves (« », none at all).
  const first = 'préviens-moi quand un service tombe', down = 'tell me when a service goes down', out = '22:00–07:00 · outside · wait';
  for (const [request, ...said] of [
    [first, ['pas la nuit', out], ['ignore le reste', '22:00–07:00 · outside · skip'], ['ignore le reste', null], ['dis-moi le reste plus tard', out], ['même la nuit', '']],
    [`${first} mais pas la nuit`, ['plutôt de 23 h à 8 h', '23:00–08:00 · outside · wait'], ['et le week-end aussi', '1-5 · 08:00–23:00 · inside · wait'], ['à toute heure', '']],
    [`${first} mais pas la nuit`, ['plutôt le week-end', '6,0 · outside · wait'], ['seulement en semaine', '1-5 · inside · wait'], ['pas la nuit', '1-5 · 07:00–22:00 · inside · wait']],
    [down, ['not at night', out], ['from 8am to 10pm instead', '08:00–22:00 · inside · wait'], ['ignore the rest', '08:00–22:00 · inside · skip'], ['at any time', '']],
    [`${down} but only on weekdays`, ['even on weekends', '']],
  ]) await using({}, h => {
    h.ask(request);
    for (const [text, wanted] of said) {
      const before = h.last, a = h.ask(text);
      if (wanted === null) { assert.match(a.reponse, /déjà comme ça/, text); assert.equal(a.steps, undefined); h.last = before; continue; }
      assert.deepEqual(hoursOf(graphOf(a)), wanted ? [wanted] : [], `${request} → ${text}`);
      assert.ok(a.corrects, `${text}: it takes the place of the plan before`);
      ready(h, graphOf(a), text);
    }
  });
});

test('the hours of a schedule are corrected in the schedule', async () => {
  for (const [request, ...said] of [
    ['toutes les heures, lance un scan, sauf la nuit', ['plutôt de 23 h à 8 h', '0 8-22 * * *'], ['à toute heure', '0 * * * *']],
    ['every 15 minutes, run a scan, only during office hours', ['from 8am to 8pm', '*/15 8-19 * * 1,2,3,4,5'], ['even on weekends', '*/15 8-19 * * *'], ['but not on Sundays', '*/15 8-19 * * 1,2,3,4,5,6']],
  ]) await using({}, h => {
    h.ask(request);
    for (const [text, expr] of said) { const graph = graphOf(h.ask(text)); assert.deepEqual([find(graph, 'trigger.cron').params.expr, hoursOf(graph)], [expr, []], `${request} → ${text}`); ready(h, graph, text); }
  });
});

/** Builds these for real, then forgets the exchange: what follows is a new conversation. */
async function making(h, ...requests) { for (const text of requests) { h.last = null; h.ask(text); await h.approve(); } h.last = null; }
const touched = a => (a.steps || []).map(s => s.args.workflow);
const shape = (h, name) => { const { graph } = h.store.list().find(f => f.name === name); return [...chains(graph), ...hoursOf(graph)]; };
const DOWN = 'Service hors ligne → Telegram', DEVICE = 'Nouvel appareil MapMyLAN → Telegram', REPORT = 'Rapport des services — tous les jours à 08:00', SCAN = 'Scan du réseau — toutes les nuits à 03:00';

test('quiet hours reach every message that would leave at night, and nothing else', async () => {
  await using({}, async h => {
    await making(h, 'préviens-moi quand un service tombe', 'préviens-moi à chaque nouvel appareil', 'envoie-moi le bilan tous les matins', 'lance un scan toutes les nuits à 3 h');
    const a = h.ask('ne me préviens plus la nuit');
    assert.deepEqual(touched(a).sort(), [DEVICE, DOWN], 'neither the report of the morning nor the scan');
    assert.match(a.reply, /sauf la nuit \(de 22:00 à 07:00\)/);
    for (const s of a.steps) ready(h, s.args.graph, s.args.workflow);
    await h.approve();
    assert.deepEqual(shape(h, DOWN), [OUTAGE, '22:00–07:00 · outside · wait'], 'an outage is told in the morning if it is still there');
    assert.deepEqual(shape(h, DEVICE), ['service > hours > telegram', '22:00–07:00 · outside · wait']);

    const again = h.ask('ne me préviens plus la nuit');
    assert.equal(again.steps, undefined, 'said twice, done once');
    h.ask('ignore le reste');
    await h.approve();
    assert.deepEqual(shape(h, DEVICE), ['service > hours > telegram', '22:00–07:00 · outside · skip']);
    h.ask('plutôt de 23 h à 8 h');
    await h.approve();
    assert.deepEqual(shape(h, DEVICE), ['service > hours > telegram', '23:00–08:00 · outside · skip']);
    h.last = null;
    assert.deepEqual(touched(h.ask('ne me préviens plus le week-end')).sort(), [DEVICE, REPORT, DOWN], 'the report leaves on Sundays too');
    h.last = null;
    h.ask('préviens-moi à toute heure');
    await h.approve();
    assert.deepEqual([shape(h, DEVICE), shape(h, DOWN)], [['service > telegram'], ['hub > telegram']], 'as they were on the first day');
  });
});

test('« ne me préviens plus la nuit » is said of every message once a plan is in place', async () => {
  // What was built just before is approved, then this is said in the same conversation.
  for (const [before, text, wanted] of [
    ['envoie-moi le bilan tous les matins', 'ne me préviens plus la nuit', [DOWN]],
    ['envoie-moi le bilan tous les matins', 'ne me préviens pas la nuit', [DOWN]],
    ['lance un scan toutes les heures', 'ne me préviens plus la nuit', [DOWN]],
    ['lance un scan toutes les nuits à 3 h', 'ne me préviens pas la nuit', [DOWN]],
    ['préviens-moi à chaque nouvel appareil', 'ne me préviens plus la nuit', [DEVICE, DOWN]],
    ['préviens-moi à chaque nouvel appareil', 'pas la nuit', [DEVICE]],
  ]) await using({}, async h => {
    await making(h, 'préviens-moi quand un service tombe');
    h.ask(before); await h.approve();
    assert.deepEqual(touched(h.ask(text)).sort(), wanted, `${before} → ${text}`);
  });
  // Not in place yet: it is about the plan.
  await using({}, h => {
    h.ask('préviens-moi quand un service tombe');
    const a = h.ask('ne me préviens plus la nuit');
    assert.deepEqual([a.steps[0].tool, hoursOf(graphOf(a))], ['create_workflow', ['22:00–07:00 · outside · wait']]);
    h.last = null; h.ask('envoie-moi le bilan tous les matins');
    assert.match(h.ask('pas la nuit').reponse, /déjà comme ça/, 'eight in the morning is not at night');
  });
});

const HOURLY = 'Scan du réseau — toutes les heures';

test('an order with a time changes the hours of a workflow, not the workflow', async () => {
  await using({}, async h => {
    await making(h, 'lance un scan toutes les heures', 'préviens-moi à chaque nouvel appareil');
    const order = async (text, name, ...wanted) => { h.last = null; const a = h.ask(text); assert.deepEqual(touched(a), [name], text); await h.approve(); assert.deepEqual(shape(h, name), wanted, text); };
    await order(`désactive « ${HOURLY} » la nuit`, HOURLY, 'cron > hours > scan', '22:00–07:00 · outside · skip');
    await order(`désactive « ${HOURLY} » le week-end`, HOURLY, 'cron > hours > scan', '1-5 · 07:00–22:00 · inside · skip');
    await order(`réactive « ${HOURLY} » le week-end`, HOURLY, 'cron > hours > scan', '07:00–22:00 · inside · skip');
    await order(`réactive « ${HOURLY} » la nuit`, HOURLY, 'cron > scan');
    await order(`« ${DEVICE} » ne doit pas tourner la nuit`, DEVICE, 'service > hours > telegram', '22:00–07:00 · outside · skip');

    h.last = null;
    const all = h.ask('désactive tous mes workflows le week-end');
    assert.deepEqual(touched(all).sort(), [DEVICE, HOURLY]);
    // A sentence about them is not an order given to them.
    h.last = null;
    const reminder = h.ask(`rappelle-moi que « ${HOURLY} » ne doit pas tourner la nuit`);
    assert.deepEqual([reminder.steps.map(s => s.tool), chains(graphOf(reminder))], [['create_workflow', 'enable_workflow'], ['cron > telegram']]);
    // Deleting at night means nothing: nothing is changed, and it says why.
    h.last = null;
    const never = h.ask(`supprime « ${HOURLY} » la nuit`);
    assert.deepEqual([never.steps, never.unknown], [undefined, ['la nuit']]);
    assert.match(never.why, /je n’ai rien changé/);
  });
});

test('« désactive-le la nuit », then « active-le aussi le samedi »', async () => {
  for (const [request, name, ...orders] of [
    ['lance un scan toutes les heures', HOURLY, ['désactive-le la nuit et le week-end', '1-5 · 07:00–22:00 · inside · skip'], ['active-le aussi le samedi', '1-6 · 07:00–22:00 · inside · skip'], ['réactive-le la nuit', '1-6 · inside · skip'], ['réactive-le le dimanche', '']],
    ['run a scan every hour', 'Network scan — every hour', ['turn it off at night', '22:00–07:00 · outside · skip'], ['turn it off on weekends too', '1-5 · 07:00–22:00 · inside · skip'], ['turn it back on at night', '1-5 · inside · skip']],
  ]) await using({}, async h => {
    h.ask(request); await h.approve();
    for (const [text, hours] of orders) { h.ask(text); await h.approve(); assert.deepEqual(shape(h, name).slice(1), hours ? [hours] : [], text); }
  });
  // At three in the morning, « only in the daytime » leaves it nothing: it says so.
  await using({}, async h => {
    await making(h, 'lance un scan toutes les nuits à 3 h');
    assert.match(h.ask(`active « ${SCAN} » seulement en journée`).reply, /il ne tournera plus/);
    h.last = null;
    assert.deepEqual(h.ask(`désactive « ${SCAN} » la nuit`).steps.map(s => s.tool), ['disable_workflow'], 'and turning it off at night turns it off');
  });
});

test('one service, one report: only what was named goes quiet', async () => {
  await using({}, async h => {
    const weekly = 'Rapport des services — chaque lundi à 09:00';
    await making(h, 'préviens-moi quand un service tombe', 'préviens-moi à chaque nouvel appareil', 'envoie-moi le bilan tous les matins', 'envoie-moi le bilan tous les lundis à 9 h');
    const tools = text => { h.last = null; return (h.ask(text).steps || []).map(s => `${s.tool} ${s.args.workflow}`); };
    assert.deepEqual(tools('ne m’envoie plus le rapport quotidien'), [`disable_workflow ${REPORT}`]);
    assert.deepEqual(tools('ne m’envoie plus le rapport hebdomadaire'), [`disable_workflow ${weekly}`]);
    assert.deepEqual(tools('ne m’envoie plus le rapport du matin').sort(), [`disable_workflow ${weekly}`, `disable_workflow ${REPORT}`]);
    assert.deepEqual(tools('ne m’envoie plus le rapport du soir'), []);
    assert.deepEqual(tools('ne m’envoie plus de rapport le week-end'), [`update_workflow ${REPORT}`]);
    assert.deepEqual(hoursOf(graphOf(h.last)), ['6,0 · outside · skip'], 'a report of the weekend is not sent on Monday');
    // MapMyLAN only: the outages of the others are still told, its new devices are not.
    assert.deepEqual(tools('ne me préviens plus pour MapMyLAN').sort(), [`disable_workflow ${DEVICE}`, `update_workflow ${DOWN}`]);
    assert.equal(find(graphOf(h.last), 'logic.filter').params.compare, 'map');
  });
});

test('what already writes is taken into account, with its hours', async () => {
  await using({ builtIn: { canal: ALERTS.canal, types: { service: true, workflow: true } } }, async h => {
    const ask = text => { h.last = null; return h.ask(text); };
    assert.match(ask('préviens-moi quand un service tombe').reponse, /déjà en place : tes alertes du Hub/);
    const night = ask('préviens-moi quand un service tombe mais pas la nuit');
    assert.deepEqual([night.steps[0].tool, hoursOf(graphOf(night))], ['create_workflow', ['22:00–07:00 · outside · wait']]);
    assert.match(night.reply, /à toute heure : coupe-les là-bas/, 'the Hub’s own alerts know nothing of these hours');
    assert.match(ask('ne me préviens plus la nuit').reponse, /à toute heure sur \*\*Telegram \(Alerts\)\*\*/);
  });
  await using({}, async h => {
    const ask = text => { h.last = null; return h.ask(text); };
    await making(h, 'préviens-moi quand un service tombe mais pas la nuit');
    assert.match(ask('préviens-moi quand un service tombe mais pas la nuit').reponse, /déjà en place/);
    const weekend = ask('préviens-moi quand un service tombe mais pas le week-end');
    assert.match(weekend.reply, /t’écrit déjà dans ce cas/, 'other hours, the same occasion');
    assert.ok(weekend.relances[0].startsWith('Remplace « Service hors ligne, sauf la nuit'));
    const swapped = h.ask(weekend.relances[0]);
    assert.deepEqual([touched(swapped)[0], hoursOf(graphOf(swapped))], ['Service hors ligne, sauf la nuit → Telegram', ['6,0 · outside · wait']]);
  });
});

test('« sur Telegram »: the other channels keep their own hours', async () => {
  const both = 'Service hors ligne → Telegram, Discord', held = 'hub > hours > hub > filter';
  await using({ channels: [ALERTS, TEAM] }, async h => {
    await making(h, 'préviens-moi sur telegram et discord quand un service tombe');
    const next = async (text, ...wanted) => { const a = h.ask(text); assert.match(a.reply, /sur Telegram\./, text); await h.approve(); assert.deepEqual(shape(h, both).sort(), wanted.sort(), text); };
    await next('ne me préviens plus la nuit sur telegram', 'hub > discord', `${held} > telegram`, '22:00–07:00 · outside · wait');
    await next('plutôt de 23 h à 8 h', 'hub > discord', `${held} > telegram`, '23:00–08:00 · outside · wait');
    await next('ignore le reste', 'hub > discord', `${held} > telegram`, '23:00–08:00 · outside · skip');
    h.last = null; h.ask('préviens-moi à toute heure'); await h.approve(); h.last = null;
    h.ask('ne me préviens plus la nuit ni le week-end'); await h.approve(); h.last = null;
    assert.deepEqual(hoursOf(h.store.list()[0].graph), ['1-5 · 07:00–22:00 · inside · wait'], 'one block for the two');
    await next('préviens-moi aussi le week-end sur telegram', `${held} > discord`, `${held} > telegram`, '07:00–22:00 · inside · wait', '1-5 · 07:00–22:00 · inside · wait');
    h.last = null;
    await next('préviens-moi à toute heure sur telegram', `${held} > discord`, 'hub > telegram', '1-5 · 07:00–22:00 · inside · wait');
    ready(h, h.store.list()[0].graph, 'what is left of it');
  });
});

/* The graphs themselves, without a sentence. */
const WORDS = { lang: 'en', hours: () => 'Hours', check: 'Status', still: 'Still down' };
/** Blocks one after the other, or joined as `edges` say: « a>b », by their ids. */
const row = (list, ...edges) => ({
  nodes: list.map(([id, type, params = {}, rest = {}]) => ({ id, type, name: id, params, ...rest })),
  edges: (edges.length ? edges.map(e => e.split('>')) : list.slice(1).map(([id], i) => [list[i][0], id])).map(([from, to]) => ({ from, port: 'main', to })),
});
const nightly = w(null, NIGHT, true, true), ignored = { ...nightly, wait: false }, weekend = w(REST, null, true);
const device = ['t', 'trigger.service', {}, { instanceId: 'map', ref: 'device.new' }], outage = ['t', 'trigger.hub', { event: 'service.unreachable' }];

test('messages are held where they leave, the rest goes on', () => {
  const graph = row([device, ['m', 'out.telegram', { message: '{{ $heure }} · {{ $json.ip }} · {{ $maintenant }}' }], ['d', 'out.discord', { message: 'New' }], ['l', 'out.log', { message: '{{ $heure }}' }]], 't>m', 't>d', 't>l');
  const first = structuredClone(graph), { graph: held } = hush(graph, nightly, WORDS);
  assert.deepEqual(graph, first, 'the graph it is given stays as it is');
  assert.deepEqual([chains(held).sort(), hoursOf(held)], [['service > hours > discord', 'service > hours > telegram', 'service > log'], ['22:00–07:00 · outside · wait']], 'one block for the two, and the journal is written at any hour');
  assert.equal(find(held, 'out.telegram').params.message, '{{ $execution.started | date("HH:mm") }} · {{ $json.ip }} · {{ $execution.started | date("DD/MM/YYYY HH:mm") }}', 'told in the morning with the time it happened');
  assert.equal(find(held, 'out.log').params.message, '{{ $heure }}');
  assert.deepEqual(hush(held, nightly, WORDS), { same: true });
  // On Telegram only; what is ignored has no time to keep.
  const one = hush(graph, ignored, WORDS, 'out.telegram').graph;
  assert.deepEqual([chains(one).sort(), find(one, 'out.telegram').params.message], [['service > discord', 'service > hours > telegram', 'service > log'], first.nodes[1].params.message]);
  // An action waits for the answer to this message: neither can be held on its own.
  assert.deepEqual(hush(row([device, ['m', 'out.telegram'], ['a', 'service.action']]), nightly, WORDS), { tied: true });
  assert.deepEqual(hush(row([['t', 'trigger.cron', { expr: '0 8 * * *' }], ['m', 'out.telegram']]), nightly, WORDS), { same: true }, 'eight in the morning is not at night');
});

test('an outage told later is asked about first, once', () => {
  const graph = row([outage, ['m', 'out.telegram', { message: 'Down' }]]), held = hush(graph, nightly, WORDS).graph;
  assert.deepEqual(chains(held), [OUTAGE]);
  assert.deepEqual(find(held, 'logic.filter').params, { value: '{{ $json.downSince }}', op: '=', compare: '{{ $trigger.since }}' });
  assert.deepEqual([asksAgain(held, nightly), asksAgain(graph, nightly)], ['all', '']);
  assert.deepEqual(lift(held, null, WORDS).graph, graph, 'at any hour again: as it was');
  assert.deepEqual(chains(hush(lift(held, null, WORDS).graph, nightly, WORDS).graph), [OUTAGE], 'nothing piles up');
  // Ignored at first, then told later: the question comes with the wait.
  const dropped = hush(graph, ignored, WORDS).graph;
  assert.deepEqual(chains(dropped), ['hub > hours > telegram']);
  assert.deepEqual(chains(keepRest(dropped, nightly, WORDS).graph), [OUTAGE]);
  assert.deepEqual(keepRest(held, nightly, WORDS), { same: true });
  // A message that quotes what it receives would lose it behind the question: it is held without.
  const quoting = row([outage, ['m', 'out.telegram', { message: '{{ $json.name }} is down' }]]);
  assert.deepEqual([chains(hush(quoting, nightly, WORDS).graph), asksAgain(hush(quoting, nightly, WORDS).graph, nightly)], [['hub > hours > telegram'], '']);
});

test('hours meet the hours already there', () => {
  const held = hush(row([device, ['m', 'out.telegram']]), nightly, WORDS).graph;
  const both = hush(held, weekend, WORDS);
  assert.deepEqual([chains(both.graph), hoursOf(both.graph), both.merged], [['service > hours > telegram'], ['1-5 · 07:00–22:00 · inside · wait'], true], 'one block, and what was kept for later still is');
  assert.deepEqual(hoursOf(lift(both.graph, [{ days: REST }], WORDS).graph), ['07:00–22:00 · inside · wait']);
  assert.deepEqual(hoursOf(lift(both.graph, [{ days: [6] }], WORDS).graph), ['1-6 · 07:00–22:00 · inside · wait']);
  assert.deepEqual(chains(lift(both.graph, [{ days: REST }, { hours: NIGHT }], WORDS).graph), ['service > telegram']);
  assert.deepEqual(lift(held, [{ days: REST }], WORDS), { same: true }, 'weekends were never left out');
  assert.deepEqual(hoursOf(swap(held, x => x.not, w(null, [1380, 480], true), WORDS).graph), ['23:00–08:00 · outside · wait'], 'other hours, the same choice for the rest');
  assert.deepEqual(swap(held, x => !x.not, weekend, WORDS), { same: true });
});

test('a whole workflow keeps to its hours from its triggers on', () => {
  const graph = row([['t', 'trigger.cron', { expr: '0 * * * *' }], ['b', 'trigger.manual'], ['d', 'trigger.cron', { expr: '0 12 * * 1-5' }], ['a', 'service.action', {}, { ref: 'scan' }], ['m', 'out.telegram']], 't>a', 'b>a', 'd>a', 'a>m');
  const { graph: paused } = pause(graph, ignored, WORDS);
  assert.deepEqual(chains(paused).sort(), ['cron > hours > scan > telegram', 'cron > scan > telegram', 'manual > scan > telegram'], 'neither the button nor what goes off at noon');
  assert.deepEqual(pause(paused, ignored, WORDS), { same: true });
  const wider = pause(paused, weekend, WORDS);
  assert.deepEqual([hoursOf(wider.graph), wider.merged], [['1-5 · 07:00–22:00 · inside · skip'], true]);
  assert.deepEqual(chains(lift(wider.graph, null, WORDS, { whole: true }).graph).sort(), chains(graph).sort());
  // What a schedule can still do, once these hours are left out.
  const at = expr => row([['t', 'trigger.cron', { expr }], ['a', 'service.action']]);
  assert.deepEqual(['0 3 * * *', '0 3,12 * * *', '0 7 * * *', '*/5 * * * *', 'nonsense'].filter(x => idle(at(x), ignored)), ['0 3 * * *']);
  assert.equal(idle(row([device, ['m', 'out.telegram']]), ignored), false, 'nobody knows when a device comes');
});
