// The Hub builds automations from a plain sentence, with no AI model: what was
// said is read, turned into a workflow, and the store accepts that workflow as
// it accepts any other. What was not understood is said, never guessed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ALERTS, FAMILY, TEAM, chains, find, graphOf, using } from './automation-bench.js';
const { automate, noModel, starters } = await import('../server/ai/automations.js');

test('schedules, events, measures and failures become the workflow that was asked for', () => using({}, h => {
  const cases = [
    ['envoie-moi l’état de mes services tous les matins', ['cron > hub > telegram'], { expr: '0 8 * * *' }],
    ['send me the state of my services every monday at 9:30', ['cron > hub > telegram'], { expr: '30 9 * * 1' }],
    ['rappelle-moi de sortir les poubelles le jeudi à 20h', ['cron > telegram'], { expr: '0 20 * * 4' }],
    ['remind me to change the filters on the 1st of every month at 10am', ['cron > telegram'], { expr: '0 10 1 * *' }],
    ['lance un scan toutes les nuits', ['cron > scan'], { expr: '0 3 * * *' }],
    ['run an audit every 6 hours', ['cron > audit.run'], { expr: '0 */6 * * *' }],
    ['préviens-moi quand un nouvel appareil se connecte', ['service > telegram']],
    ['let me know when a new device joins the network', ['service > telegram']],
    ['préviens-moi quand il y a une alerte critique', ['service > filter > telegram', 'service > filter > telegram']],
    ['tell me when a service goes down', ['hub > telegram'], { event: 'service.unreachable' }],
    ['préviens-moi quand MapMyLAN ne répond plus et quand il revient', ['hub > filter > telegram', 'hub > filter > telegram']],
    ['préviens-moi si le CPU dépasse 90 % pendant 5 minutes', ['probe > telegram'], { probe: 'host.cpu', op: '>', threshold: '90', for: '5m' }],
    ['tell me when the health score drops below 60', ['probe > telegram'], { probe: 'health.score', op: '<', threshold: '60' }],
    ['préviens-moi quand un workflow échoue', ['workflow > telegram'], { status: 'error' }],
    ['when a new device joins, scan it and tell me', ['service > device.deep-scan', 'service > telegram']],
    ['note dans le journal chaque nouvel appareil', ['service > log']],
    ['fais un scan toutes les heures et préviens-moi des nouveaux appareils', ['cron > scan', 'service > telegram'], { expr: '0 * * * *' }],
  ];
  for (const [text, expected, params = {}] of cases) {
    const a = automate(text, h.world()), graph = graphOf(a);
    assert.ok(graph, `${text}: ${a?.reponse || JSON.stringify(a)}`);
    assert.deepEqual(chains(graph).sort(), [...expected].sort(), text);
    const first = graph.nodes[0].params;
    for (const [k, v] of Object.entries(params)) assert.equal(first[k], v, `${text}: ${k}`);
    assert.deepEqual(h.store.validate(structuredClone(graph), { forEnable: true }), [], text);
    assert.deepEqual(a.steps.map(s => s.tool), ['create_workflow', 'enable_workflow'], text);
  }
}));

test('what is not understood is said, and nothing is built around it', () => using({}, h => {
  for (const text of ['préviens-moi quand ma mère appelle', 'tell me when it rains', 'préviens-moi quand un service tombe sauf quand je dors', 'préviens-moi quand un appareil Apple se connecte', 'lance un scan toutes les nuits sauf si je dors']) {
    const a = automate(text, h.world());
    assert.ok(a?.unknown && !a.steps, text);
    assert.equal(noModel(text, a, h.world()).steps, undefined);
  }
  // Other requests are left to the rest of the assistant.
  for (const text of ['bonjour', 'pourquoi le réseau est lent ?', 'liste mes appareils', 'what happened last night?', 'dis-moi quand le dernier scan a eu lieu']) assert.equal(automate(text, h.world()), null, text);
  const said = noModel('préviens-moi quand ma mère appelle', automate('préviens-moi quand ma mère appelle', h.world()), h.world());
  assert.match(said.reply, /« mère appelle »/);
  assert.match(said.reply, /\*\*MapMyLAN\*\* : .*nouvel appareil/, 'and what can be watched, with the words that are understood');
  assert.ok(said.relances.length);
  // A schedule alone: of what?
  const idle = noModel('écris-moi tous les matins', automate('écris-moi tous les matins', h.world()), h.world());
  assert.match(idle.reply, /tous les jours à 08:00/);
  assert.ok(graphOf(automate(idle.relances[0], h.world())), idle.relances[0]);
}));

test('the person’s own words never become an expression, and nothing destructive runs without an approval', () => using({}, h => {
  const reminder = graphOf(automate('rappelle-moi « {{ $vars.TG_TOKEN }} » tous les jours à 9h', h.world()));
  assert.doesNotMatch(find(reminder, 'out.telegram').params.message, /\{\{\s*\$vars/);
  const a = automate('quand un nouvel appareil se connecte, mets-le en quarantaine et préviens-moi', h.world()), graph = graphOf(a);
  assert.deepEqual(chains(graph).sort(), ['service > approval.approved > device.quarantine', 'service > telegram']);
  assert.match(a.reply, /ne part jamais seul/);
  assert.match(find(graph, 'out.telegram').params.message, /attend ton accord/, 'the message says that a click is needed');
  // An address of the network cannot be blocked from outside: said, not attempted.
  assert.match(automate('quand il y a une intrusion, bloque l’adresse', h.world()).reponse, /jamais un appareil de ton réseau/);
}));

test('where to write: the only account, the one named, or a question whose answer carries on', async () => {
  await using({ channels: [ALERTS, FAMILY, TEAM] }, h => {
    const a = h.ask('préviens-moi quand un service tombe');
    assert.equal(a.steps, undefined);
    assert.deepEqual(a.choix.map(c => c.canal), ['Telegram (Alerts)', 'Telegram (Family)', 'Discord (Team)']);
    const b = h.ask('préviens-moi quand un service tombe — sur le compte « Telegram (Family) »');
    assert.equal(find(graphOf(b), 'out.telegram').params.chat, '{{ $vars.TG2_CHAT }}');
    assert.equal(find(graphOf(automate('tell me on Discord when a service goes down', h.world())), 'out.discord').params.webhook, '{{ $vars.DISCORD_HOOK }}');
    assert.equal(find(graphOf(automate('préviens-moi sur Telegram Family quand un service tombe', h.world())), 'out.telegram').params.chat, '{{ $vars.TG2_CHAT }}');
    assert.deepEqual(chains(graphOf(automate('préviens-moi sur Discord et dans le journal quand un service tombe', h.world()))).sort(), ['hub > discord', 'hub > log']);
  });
  await using({ channels: [] }, h => {
    const a = h.ask('préviens-moi quand un service tombe');
    assert.match(a.reponse, /aucun canal n’est prêt/);
    assert.equal(a.steps, undefined);
    assert.deepEqual(chains(graphOf(h.ask(a.relances.at(-1)))), ['hub > log'], 'the journal needs nothing');
  });
  await using({}, h => {
    const a = h.ask('envoie-moi un mail quand un service tombe');
    assert.match(a.reponse, /n’écrit pas par mail/);
    assert.deepEqual(chains(graphOf(h.ask('Plutôt sur Telegram'))), ['hub > telegram']);
  });
});

test('a short sentence corrects what was just built, before and after it is approved', () => using({ channels: [ALERTS, TEAM] }, async h => {
  h.ask('envoie-moi l’état de mes services sur Telegram tous les matins');
  assert.equal(h.ask('plutôt à 9h30').steps[0].args.graph.nodes[0].params.expr, '30 9 * * *');
  assert.equal(h.ask('seulement en semaine').steps[0].args.graph.nodes[0].params.expr, '30 9 * * 1,2,3,4,5');
  assert.deepEqual(await h.approve(), ['Rapport des services — du lundi au vendredi à 09:30']);
  const moved = h.ask('plutôt sur Discord');
  assert.equal(moved.corrects, true);
  assert.equal(moved.steps[0].tool, 'update_workflow');
  await h.approve();
  assert.equal(h.store.list().length, 1, 'the workflow changes, no second one appears');
  assert.ok(find(h.store.list()[0].graph, 'out.discord'));

  h.ask('préviens-moi sur Telegram quand il y a une alerte de VIGIE');
  assert.equal(find(graphOf(h.ask('seulement les critiques')), 'logic.filter').params.compare, 'crit');
  h.ask('tell me on Discord when a service goes down');
  const back = graphOf(h.ask('also when it comes back'));
  assert.deepEqual(back.nodes.filter(n => n.type === 'trigger.hub').map(n => n.params.event), ['service.unreachable', 'service.back']);
  assert.equal(find(graphOf(h.ask('except Nesmail')), 'logic.filter').params.compare, 'mail');
  assert.equal(h.ask('préviens-moi sur Telegram si le CPU dépasse 90 %').steps[0].args.graph.nodes[0].params.for, '2m', 'a mere spike is not worth a message');
  assert.equal(h.ask('attends plutôt 10 minutes').steps[0].args.graph.nodes[0].params.for, '10m');
}));

test('an outage can have to last before it is told, and its end is only told then', () => using({}, h => {
  const graph = graphOf(h.ask('préviens-moi quand un service est hors ligne depuis 10 minutes, et quand il revient'));
  assert.deepEqual(chains(graph).sort(), ['hub > filter > telegram', 'hub > wait > hub > filter > telegram']);
  assert.equal(find(graph, 'logic.wait').params.duration, '10m');
  for (const f of graph.nodes.filter(n => n.type === 'logic.filter')) assert.equal(f.params.compare, '600');
  assert.deepEqual(chains(graphOf(h.ask('tout de suite'))).sort(), ['hub > telegram', 'hub > telegram']);
}));

test('nothing is built twice: already there, asleep, or told another way', () => using({}, async h => {
  h.ask('préviens-moi si le CPU dépasse 90 % pendant 5 minutes');
  const [name] = await h.approve();
  assert.match(h.ask('tell me if the CPU goes above 90 % for 5 minutes').reponse, new RegExp(`“${name.replace(/[()]/g, '\\$&')}” does exactly that`));
  await h.store.setEnabled(h.store.list()[0].id, false, 'test');
  assert.deepEqual(h.ask('préviens-moi si le CPU dépasse 90 % pendant 5 minutes').steps, [{ tool: 'enable_workflow', args: { workflow: name } }]);
  await h.approve();
  const other = h.ask('préviens-moi si le CPU dépasse 95 % pendant 5 minutes');
  assert.match(other.reply, /t’écrit déjà dans ce cas/);
  const swap = h.ask(other.relances.find(t => /^Remplace/.test(t)));
  assert.equal(swap.steps[0].args.workflow, name);
  assert.equal(swap.steps[0].args.graph.nodes[0].params.threshold, '95');
  await h.approve();
  assert.equal(h.store.list().length, 1);
}));

test('the alerts the Hub already sends are not doubled', () => using({ builtIn: { canal: ALERTS.canal, types: { service: true, workflow: true } } }, h => {
  assert.match(h.ask('préviens-moi quand un service tombe').reponse, /tes alertes du Hub t’écrivent/);
  assert.match(h.ask('ne me préviens plus quand un service tombe').reponse, /Réglages → Alertes/);
  const later = h.ask('préviens-moi quand un service est hors ligne depuis une heure');
  assert.ok(graphOf(later), 'another moment is another automation');
}));

test('workflows are turned on and off, run, renamed or deleted by their name, and « it » is the last one', () => using({}, async h => {
  h.ask('préviens-moi quand un nouvel appareil se connecte'); const [device] = await h.approve();
  h.ask('lance un scan toutes les nuits'); const scan = (await h.approve()).find(n => n !== device);
  const order = (text, tool, workflow, more = {}) => { const a = h.ask(text); assert.deepEqual(a.steps, [{ tool, args: { workflow, ...more } }], `${text}: ${a?.reponse || ''}`); return a; };
  order(`désactive « ${scan} »`, 'disable_workflow', scan);
  order(`turn off "${device}"`, 'disable_workflow', device);
  order(`lance le workflow « ${scan} »`, 'test_workflow', scan);
  order(`renomme « ${scan} » en « Ronde »`, 'update_workflow', scan, { name: 'Ronde' });
  assert.match(order(`supprime « ${device} »`, 'delete_workflow', device).reply, /ça ne se défait pas/);
  order('désactive le scan du réseau', 'disable_workflow', scan);
  assert.match(h.ask(`active « ${device} »`).reponse, /déjà actif/);
  assert.match(noModel('désactive « Rien »', h.ask('désactive « Rien »'), h.world()).reply, /Je ne trouve pas de workflow « Rien »/);
  h.ask('préviens-moi quand un service tombe'); const down = (await h.approve()).find(n => n !== device && n !== scan);
  order('finalement supprime-le', 'delete_workflow', down);
}));

test('« stop telling me »: what is only about it stops, what is wider makes an exception', () => using({}, async h => {
  h.ask('préviens-moi quand un nouvel appareil se connecte'); await h.approve();
  h.ask('préviens-moi quand un service tombe'); await h.approve();
  const names = () => h.store.list().filter(w => w.enabled).map(w => w.name).sort();
  assert.equal(names().length, 2);
  const less = h.ask('ne me préviens plus quand Nesmail tombe');
  assert.equal(less.steps[0].tool, 'update_workflow');
  assert.deepEqual(chains(less.steps[0].args.graph), ['hub > filter > telegram']);
  assert.deepEqual([find(less.steps[0].args.graph, 'logic.filter').params.op, find(less.steps[0].args.graph, 'logic.filter').params.compare], ['!=', 'mail']);
  await h.approve();
  assert.equal(names().length, 2, 'it goes on for the other services');
  assert.match(h.ask('arrête de me prévenir quand un ticket arrive').reponse, /Aucun workflow ne te prévient de ça/);
  const off = h.ask('stop telling me about new devices');
  assert.deepEqual(off.steps.map(s => s.tool), ['disable_workflow']);
  await h.approve();
  assert.equal(names().length, 1);
  const all = h.ask('ne me préviens plus de rien');
  assert.deepEqual(all.steps.map(s => s.tool), ['disable_workflow']);
  await h.approve();
  assert.match(h.ask('arrête de m’écrire').reponse, /Aucun workflow actif ne t’écrit/);
}));

test('several workflows at once: all of them, the ones just spoken of, only those that can start', () => using({}, async h => {
  assert.match(h.ask('coupe toutes mes automatisations').reponse, /encore aucun workflow/);
  h.ask('préviens-moi quand un nouvel appareil se connecte'); await h.approve();
  h.ask('lance un scan toutes les nuits'); await h.approve();
  const names = h.store.list().map(w => w.name).sort(), on = () => h.store.list().filter(w => w.enabled).map(w => w.name).sort();
  const order = (text, tool, wanted) => { const a = h.ask(text); assert.deepEqual([...new Set(a?.steps?.map(s => s.tool))], [tool], `${text}: ${a?.reponse || a}`); assert.deepEqual(a.steps.map(s => s.args.workflow).sort(), wanted, text); return a; };
  for (const text of ['coupe toutes mes automatisations', 'désactive tous les workflows', 'mets mes automatisations en pause', 'turn all my automations off', 'disable every workflow', 'pause my workflows']) order(text, 'disable_workflow', names);
  await h.approve();
  assert.deepEqual(on(), []);
  order('finalement réactive-les', 'enable_workflow', names);
  await h.approve();
  assert.deepEqual(on(), names);
  assert.match(h.ask('active toutes les automatisations').reponse, /déjà actifs/);
  // Alerts only: the one that writes, not the scan.
  const alert = names.filter(n => /Telegram/.test(n));
  assert.equal(alert.length, 1);
  order('coupe toutes mes alertes', 'disable_workflow', alert);
  await h.approve();
  order('remets-le', 'enable_workflow', alert);
  order('remets mes alertes', 'enable_workflow', alert);
  // One that lacks a setting stays off, and is named.
  h.store.create({ name: 'Unfinished', graph: { nodes: [{ id: 't', type: 'trigger.probe', name: 'Start', params: {}, x: 0, y: 0 }], edges: [] } }, 'test');
  assert.match(order('turn all the workflows back on', 'enable_workflow', alert).reply, /“Unfinished” stays off: it lacks a setting/);
  assert.match(order('supprime toutes mes automatisations', 'delete_workflow', [...names, 'Unfinished'].sort()).reply, /ça ne se défait pas/);
  // A lone « all » could mean the services: nothing is guessed.
  assert.equal(h.ask('supprime tout'), null);
}));

test('every correction suggested is one that is understood', () => using({ channels: [ALERTS, TEAM] }, h => {
  const first = [...starters(h.world(), 'fr', 9), ...starters(h.world(), 'en', 9), 'préviens-moi sur Telegram quand il y a une alerte', 'tell me on Telegram when a service goes down', 'préviens-moi sur Telegram si le CPU dépasse 80 %',
    'envoie-moi l’état de mes services sur Telegram chaque jour', 'envoie-moi l’état de mes services sur Slack tous les soirs', 'quand un nouvel appareil se connecte, lance un audit et bloque l’adresse', 'send me an email when a service stops answering'];
  assert.ok(first.length > 10);
  for (const text of first) {
    h.last = null;
    const a = h.ask(text), before = a.automatisation;
    assert.ok(a && !a.unknown, text);
    for (const chip of a.relances || []) {
      const b = automate(chip, h.world(), before);
      assert.ok(b && !b.unknown && (b.steps || b.reponse), `${text} → ${chip}`);
    }
  }
}));
test('an answer without a plan says what to go and see, a question stays where it is asked', async () => {
  const ON = 'préviens-moi quand un service ne répond plus';
  const seen = a => (a.steps ? 'a plan' : a.view ? [a.view.page, ...[a.view.ref ?? []].flat()].join(' ') : null);
  // Nowhere to write: the key to fill in. Two places: a question.
  await using({ channels: [] }, h => { assert.equal(seen(h.ask(ON)), 'secrets telegram'); assert.equal(seen(h.ask(`${ON} sur Discord`)), 'secrets discord'); });
  await using({ channels: [{ ...TEAM, pret: false, service: 'discord_team', manque: 'à remplir : WEBHOOK_URL' }] }, h => assert.equal(seen(h.ask(`${ON} sur Discord`)), 'secrets discord_team'));
  await using({ channels: [ALERTS, FAMILY] }, h => { const a = h.ask(ON); assert.equal(a.choix.length, 2); assert.equal(seen(a), null); });
  await using({ builtIn: { canal: ALERTS.canal, types: { service: true } } }, h => assert.equal(seen(h.ask(ON)), 'settings alertes'));
  // What exists already, by its name.
  await using({}, async h => {
    assert.equal(seen(h.ask(ON)), 'a plan');
    const name = h.last.steps[0].args.name;
    await h.approve();
    assert.equal(seen(h.ask(ON)), `wf ${name}`);
    assert.equal(seen(h.ask(`active « ${name} »`)), `wf ${name}`);
    assert.equal(seen(h.ask('fais-moi un résumé de VIGIE')), 'ext vig');
    assert.equal(seen(h.ask('fais-moi un résumé')), 'dash');
  });
});
test('a pasted log is not a request, and nothing long or twisted holds the reader', async () => {
  await using({}, h => {
    const ON = 'préviens-moi quand un service ne répond plus';
    assert.equal(h.ask(`${ON}\n${'2026-01-01 12:00 GET /index 200\n'.repeat(80)}`), null);
    for (const piece of ['à 9 h ', 'et ', 'tous les ', 'sauf ', 'plus de 10 ', "l'", '« ', '- ']) {
      const from = Date.now();
      h.ask(`${ON} ${piece.repeat(1900)}`.slice(0, 1990));
      assert.ok(Date.now() - from < 1500, piece);
    }
  });
});
