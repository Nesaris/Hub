import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LIBELLES } from '../server/acces-hub.js';
import { FIELDS, destinations, searchWord, selectRows } from '../web/pilot.js';

const services = [
  { id: 'one', name: 'MapMyLAN', status: 'offline', mode: 'compose' },
  { id: 'two', name: 'Vox', status: 'online', mode: 'remote' },
  { id: 'three', name: 'Oracle', status: 'installing', mode: 'compose' },
];
test('filter current inventory by deployment, status and name', () => {
  const rows = request => selectRows(services, destinations({ request })[0]).map(r => r.id);
  assert.deepEqual(rows('conteneurs hors ligne'), ['one']);
  assert.deepEqual(rows('services distants'), ['two']);
  assert.deepEqual(rows('services Docker'), ['one', 'three']);
  assert.deepEqual(rows('état du service MapMyLAN'), ['one']);
  assert.deepEqual(rows('service Vox hors ligne'), []);
  assert.equal(destinations({ request: 'Logs de MapMyLAN' }, ['MapMyLAN'])[0].page, 'ext');
  assert.deepEqual(destinations({ request: 'vocal' }, ['cal']), []);
});
test('plan destinations use validated IDs, ignore arbitrary selectors and group steps', () => {
  const routes = destinations({ steps: [
    { tool: 'hub', args: { action: 'POST /api/instances/two/redeploy' } },
    { tool: 'run_action', args: { instance: 'missing' } },
    { tool: 'disable_workflow', args: { workflow: 'Daily' } },
    { tool: 'hub', args: { action: 'POST /api/unknown', selector: '#logout' } },
  ] });
  assert.deepEqual(routes.map(x => x.page), ['ext', 'wf']);
  assert.deepEqual(selectRows(services, routes[0]), [services[1]]);
  assert.deepEqual(selectRows([{ name: 'Other' }], routes[1]), []);
});
test('workflow state, SMTP settings and unrelated chat', () => {
  const list = [{ enabled: false }, { enabled: true }];
  for (const [q, i] of [['workflows désactivés', 0], ['workflows actifs', 1]])
    assert.deepEqual(selectRows(list, destinations({ request: q })[0]), [list[i]]);
  assert.equal(destinations({ request: 'Mes réglages SMTP' })[0].page, 'settings');
  assert.deepEqual(destinations({ request: 'Bonjour' }), []);
});
test('an answer the Hub wrote says what to show, whatever the words of the request', () => {
  const request = 'préviens-moi sur Telegram quand un service ne répond plus';
  assert.equal(destinations({ request })[0].page, 'settings');
  // A question, or nothing to go and see: the page stays where it is.
  assert.deepEqual(destinations({ request, steps: [], view: null }), []);
  assert.deepEqual(destinations({ request, steps: [], choix: [{ canal: 'Telegram' }] }), []);
  // Workflows, exactly these; the key to fill in; never a page or a target of its own.
  const [d] = destinations({ request, steps: [], view: { page: 'wf', ref: ['Alerte réseau', 'CPU chaud'] } });
  assert.deepEqual(selectRows([{ name: 'CPU chaud' }, { name: 'Autre' }, { name: 'Alerte réseau' }], d).map(r => r.name), ['CPU chaud', 'Alerte réseau']);
  assert.deepEqual(destinations({ request, view: { page: 'secrets', ref: 'discord' } }).map(x => [x.page, x.refs]), [['secrets', ['discord']]]);
  assert.deepEqual(destinations({ request, view: { page: 'dash' } }).map(x => [x.page, x.refs]), [['dash', []]]);
  assert.deepEqual(destinations({ request, view: { page: '"] a, #logout', ref: '#logout' } }), []);
  // With steps, the steps decide.
  assert.equal(destinations({ request, view: null, steps: [{ tool: 'create_workflow', args: { name: 'X' } }] })[0].page, 'wf');
});

const step = (action, corps) => ({ steps: [{ tool: 'hub', args: { action, corps } }] });
const seen = p => destinations(p).map(d => [d.page, d.spot, d.refs, d.catalog]);
test('every change the assistant can make through the Hub is shown on a page', () => {
  // The browser reports its own time zone: no field of the interface holds it.
  const nowhere = ['PUT /api/fuseau'];
  const lost = Object.keys(LIBELLES).filter(route => {
    const [d, ...more] = destinations(step(route.replace(/:\w+/g, 'x1'), {}));
    return !d || more.length || d.spot && !Object.hasOwn(FIELDS[d.page], d.spot);
  });
  assert.deepEqual(lost, nowhere);
});
test('every field the cursor may point at exists in the interface', () => {
  const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8');
  const parts = Object.values(FIELDS).flatMap(Object.values).flat().flatMap(s => s.split(', ')).filter(Boolean);
  const absent = parts.filter(s => {
    const [, id] = s.match(/^#([\w-]+)$/) || [], [, data] = s.match(/^\[(data-[\w-]+)\]$/) || [];
    return !(id ? source.includes(`id="${id}"`) : data ? source.includes(`${data}=`) : s.split(/[.[\]:]/).filter(Boolean).every(w => source.includes(w.replace('checked', 'checked='))));
  });
  assert.deepEqual(absent, []);
  assert.ok(parts.length > 40);
});
test('a plan leads to the field it changes, with the names it brings and nothing else', () => {
  assert.deepEqual(seen(step('PUT /api/theme', { commun: 'lavande', parService: { one: 'studio', two: null } })),
    [['theme', 'gamme', ['lavande'], false], ['theme', 'gammeDe', ['one|studio', 'two|'], false]]);
  assert.deepEqual(seen(step('PUT /api/alertes', { types: { panne: true } })), [['settings', 'alertes', ['panne'], false]]);
  assert.deepEqual(seen(step('PUT /api/courriel', { defaut: 'a@example.org' })), [['settings', 'defaut', [], false]]);
  assert.deepEqual(seen(step('PUT /api/connexions/services/one', { sousDomaine: 'x' })), [['conn', '', ['one'], false]]);
  assert.deepEqual(seen(step('POST /api/connexions/routes', { hote: 'nas.example.org' })), [['conn', 'route', ['nas.example.org'], false]]);
  assert.deepEqual(seen(step('POST /api/probes/one/cpu/read')), [['probes', '', ['one|cpu'], false]]);
  assert.deepEqual(seen(step('POST /api/instances', { extId: 'vigie' })), [['ext', '', ['vigie'], true]]);
  assert.deepEqual(seen({ ...step('POST /api/instances', { extId: 'vigie' }), status: 'done' }), [['ext', '', ['vigie'], false]]);
  // Trying the address of a remote service installs nothing: it is still in the catalogue.
  assert.deepEqual(seen({ ...step('POST /api/catalog/vigie/test-remote', {}), status: 'done' }), [['ext', '', ['vigie'], true]]);
  // Folders are not workflows, and a tidy-up names the workflows it moves.
  assert.deepEqual(seen(step('POST /api/workflows/dossiers', { chemin: 'Réseau / Alertes' })), [['wf', 'dossier', ['reseau / alertes'], false]]);
  assert.deepEqual(seen(step('POST /api/workflows/ranger', { affectations: [{ id: 'w1', dossier: 'A' }, { id: 'w2' }] })), [['wf', '', ['w1', 'w2'], false]]);
  assert.deepEqual(seen({ steps: [{ tool: 'ajouter_envoi', args: { cibles: ['Daily'], canal: 'Telegram' } }, { tool: 'envoyer_message', args: { canal: 'Telegram' } }] }),
    [['wf', '', ['daily'], false], ['secrets', '', ['telegram'], false]]);
  // Two settings of one page are two stops.
  assert.deepEqual(destinations({ steps: [...step('PUT /api/support', {}).steps, ...step('POST /api/hub/maj/verifier').steps] }).map(d => d.spot), ['support', 'maj']);
  // Malformed bodies, unknown routes and fields taken from the prototype lead nowhere they should not.
  for (const corps of [null, 'x', [], { parService: 'x', types: 3, affectations: {}, bots: [null] }])
    for (const route of ['PUT /api/theme', 'PUT /api/alertes', 'POST /api/workflows/ranger', 'PUT /api/bots-ia']) assert.equal(destinations(step(route, corps)).length, 1);
  assert.deepEqual(seen(step('PUT /api/connexions/constructor', {})), [['conn', '', [], false]]);
  assert.deepEqual(seen(step('PUT /api/constructor', {})), []);
});
test('the words of a request lead to the page and the field, when there is no plan', () => {
  const where = (request, names = []) => { const [d] = destinations({ request }, names); return d ? [d.page, d.spot] : null; };
  for (const [request, page, spot] of [
    ['Mes réglages SMTP', 'settings', 'courriel'], ['où est la coupure d’urgence ?', 'settings', 'coupure'], ['montre les jetons d’accès', 'settings', 'jetons'],
    ['Y a-t-il une mise à jour du Hub ?', 'settings', 'maj'], ['change le thème', 'theme', ''], ['mets le menu en bas', 'theme', 'menu'],
    ['par où passe le tunnel ?', 'conn', 'tunnel'], ['mes domaines', 'conn', 'domaines'], ['où mettre ma clé API ?', 'secrets', ''],
    ['qui a supprimé le workflow de sauvegarde ?', 'journal', ''], ['journal des connexions', 'journal', ''], ['comptes du service Vox', 'users', ''],
  ]) assert.deepEqual(where(request), [page, spot], request);
  for (const [request, page, spot] of [
    ['who deleted that workflow?', 'journal', ''], ['where do I put my API key?', 'secrets', ''], ['show the probes', 'probes', ''], ['move the menu to the left', 'theme', 'menu'],
    ['is there an update of the Hub?', 'settings', 'maj'], ['update the Hub', 'settings', 'maj'], ['links between services', 'liens', ''], ['which services are down?', 'ext', ''],
    ['the kill switch', 'settings', 'coupure'], ['service accounts', 'users', ''], ['access tokens', 'settings', 'jetons'], ['open the dashboard', 'dash', ''],
  ]) assert.deepEqual(where(request), [page, spot], request);
  assert.deepEqual(where('les comptes de Vox', ['Vox']), ['users', '']);
  assert.deepEqual(where('the accounts of Vox', ['Vox']), ['users', '']);
  assert.deepEqual(where('le thème de Vox', ['Vox']), ['theme', 'service']);
  assert.deepEqual(where('les mises à jour'), ['ext', '']);
  assert.deepEqual(destinations({ request: 'x', view: { page: 'settings', ref: 'alertes' } }).map(d => [d.page, d.spot]), [['settings', 'alertes']]);
});
test('probes and service accounts keep only what the request names', () => {
  const probes = [
    { id: 'cpu', name: 'Processeur', instance: 'Docker', instanceId: 'd1', series: [{ level: 'ok' }] },
    { id: 'cpu', name: 'Processeur', instance: 'Vox', instanceId: 'v1', series: [{ level: 'crit' }] },
    { id: 'ram', name: 'Mémoire', instance: 'Vox', instanceId: 'v1', series: [] },
  ];
  const kept = p => selectRows(probes, destinations(p, ['Docker', 'Vox'])[0]).map(r => `${r.instanceId}|${r.id}`);
  assert.deepEqual(kept({ request: 'les sondes de Vox' }), ['v1|cpu', 'v1|ram']);
  assert.deepEqual(kept({ request: 'quelles sondes sont en alerte ?' }), ['v1|cpu']);
  assert.deepEqual(kept(step('POST /api/probes/v1/ram/read')), ['v1|ram']);
  const accounts = [{ id: 'a', name: 'Docker', ext: 'Docker', gestion: 'hub', status: 'online' }, { id: 'b', name: 'Vox', ext: 'Vox', gestion: 'mise-a-jour', status: 'offline' }];
  const users = request => selectRows(accounts, { page: 'users', spot: '', q: request, refs: [] }).map(r => r.id);
  assert.deepEqual(users('comptes de docker'), ['a']);
  assert.deepEqual(users('comptes des services hors ligne'), ['b']);
  assert.deepEqual(users('comptes des services docker distants'), ['a']);
  // A field of the page, not some of its rows: the list stays whole.
  assert.equal(selectRows(accounts, { page: 'wf', spot: 'dossier', q: '', refs: ['x'] }).length, 2);
});
test('the journal opens on the word of the request that says the most', () => {
  const lines = ['hub Workflow activé Sauvegarde', 'admin Workflow supprimé Sauvegarde', 'admin Connexion réussie', 'admin Connexion réussie'];
  assert.equal(searchWord('Qui a supprimé le workflow de sauvegarde ?', lines), 'supprime');
  assert.equal(searchWord('journal des connexions', lines), 'connexion');
  assert.equal(searchWord('who deleted that workflow?', lines), 'workflow');
  for (const request of ['ouvre le journal', 'montre les dernières actions', 'introuvable', '']) assert.equal(searchWord(request, lines), '');
});
