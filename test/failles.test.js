import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Failles, FLUX_PUBLIC, MOTIF_FLUX, lireFlux } from '../server/failles.js';
import { serviceUpdates } from '../server/service-updates.js';

const FLUX = 'https://security.example.org/advisories.json';
const cve = (n, plus = {}) => ({ id: `CVE-2026-${n}`, service: 'demo', severity: 'high', score: 7.5, fixed: null, ...plus });
function banc(reponse) {
  const reglages = new Map(), etat = { reponse, annonces: 0 };
  const db = { setting: (k, d) => (reglages.has(k) ? JSON.parse(reglages.get(k)) : d), setSetting: (k, v) => reglages.set(k, JSON.stringify(v)) };
  const bus = new EventEmitter();
  bus.on('failles', () => etat.annonces++);
  const failles = new Failles({ db, bus, audit: { write() {} }, sortie: async url => { (etat.lues ||= []).push(url); if (etat.reponse instanceof Error) throw etat.reponse; return new Response(JSON.stringify(etat.reponse)); } });
  return { failles, etat };
}

test('A feed is read entry by entry: a malformed one is skipped, a foreign document refused', () => {
  const { liste, ignorees } = lireFlux({ version: 1, advisories: [cve(10001), cve(10001), cve(10002, { id: '<img>' }), cve(10003, { severity: 'awful' }), cve(10004, { fixed: 'soon' }), null, cve(10005, { score: 99 })] });
  assert.deepEqual(liste.map(a => a.id), ['CVE-2026-10001', 'CVE-2026-10005']);
  assert.equal(liste[1].score, null);
  assert.equal(ignorees, 4);
  assert.throws(() => lireFlux({ advisories: [] }));
  assert.throws(() => lireFlux([]));
});

test('Only the versions concerned have the flaw, worst first, with or without a fix', async () => {
  const { failles } = banc({ version: 1, advisories: [
    cve(10001, { severity: 'low', score: 2 }), cve(10002, { severity: 'critical', fixed: '1.2.0' }),
    cve(10003, { introduced: '2.0.0' }), cve(10004, { service: 'other' })] });
  await failles.poser(FLUX, 'admin');
  assert.deepEqual(failles.pour('demo', '1.1.0').map(a => [a.id, a.fixed]), [['CVE-2026-10002', false], ['CVE-2026-10001', false]]);
  assert.equal(failles.pour('demo', '1.1.0', '1.2.0')[0].fixed, true);
  assert.equal(failles.pour('demo', '1.1.0', '1.1.5')[0].fixed, false);
  assert.deepEqual(failles.pour('demo', '1.2.0').map(a => a.id), ['CVE-2026-10001']);
  assert.deepEqual(failles.pour('demo', '2.0.0').map(a => a.id), ['CVE-2026-10003', 'CVE-2026-10001']);
});

test('A service held on an older image is judged on the image that runs', async () => {
  const { failles } = banc({ version: 1, advisories: [cve(10001, { fixed: '1.2.0' })] });
  await failles.poser(FLUX, 'admin');
  const inst = tag => ({ ext_id: 'demo', mode: 'compose', version: '1.2.0', config: { IMAGE_TAG: tag } });
  assert.deepEqual(failles.pourInstance(inst('1.1.0')).map(a => a.fixed), [true]);
  assert.equal(failles.pourInstance(inst('1.2.0')).length, 0);
  assert.equal(failles.pourInstance(inst('latest')).length, 0);
  assert.equal(failles.pourInstance({ ...inst('1.1.0'), mode: 'remote' }).length, 0);
});

test('A feed that no longer answers keeps the known flaws; another address forgets them', async () => {
  const { failles, etat } = banc({ version: 1, advisories: [cve(10001)] });
  await assert.rejects(failles.poser('javascript:alert(1)', 'admin'), { status: 400 });
  await failles.poser(FLUX, 'admin');
  const annonces = etat.annonces;
  await failles.relever();
  assert.equal(etat.annonces, annonces, 'nothing new, nothing announced');
  etat.reponse = new Error('unreachable');
  assert.equal((await failles.relever()).erreur, 'unreachable');
  assert.equal(failles.pour('demo', '1.0.0').length, 1);
  await failles.poser('', 'admin');
  assert.equal(failles.pour('demo', '1.0.0').length, 0);
});

test('A service that shows flaws gets them even without an update, the others never do', async () => {
  const { failles, etat } = banc({ version: 1, advisories: [cve(10001)] });
  await failles.poser(FLUX, 'admin');
  const instance = accepts => ({ id: 'i_demo', name: 'demo', ext_id: 'demo', mode: 'compose', status: 'online', version: '1.0.0', config: { ADMIN: 'x' },
    manifest: { accounts: { list: { path: '/api/compte/hub/comptes' }, tokenKey: 'ADMIN' }, capabilities: { accepts } } });
  const envoyer = (i, disponible = null) => {
    const recus = [];
    const n = serviceUpdates({ failles, runtime: { request: async (_, r) => recus.push(r.body) }, config: { publicUrl: 'https://hub.example.org' }, env: {},
      services: { list: () => [i], versionDisponible: () => disponible, remplacePar: () => null } });
    return { n, recus };
  };
  const ancien = envoyer(instance(['hub.updates']));
  await ancien.n();
  assert.deepEqual(ancien.recus, []);
  const { n, recus } = envoyer(instance(['hub.updates', 'hub.advisories']));
  await n();
  assert.deepEqual(recus, [{ hub: 'https://hub.example.org', instance: 'i_demo', advisories: [{ id: 'CVE-2026-10001', severity: 'high', score: 7.5, fixed: false }] }]);
  etat.reponse = { version: 1, advisories: [] };
  await failles.relever();
  await n(); await n();
  assert.deepEqual(recus.slice(1), [{ clear: true }]);
});

test('Every Hub reads the public feed with nothing to set; cut or changed, it stays so', async () => {
  assert.match(FLUX_PUBLIC, MOTIF_FLUX);
  const { failles, etat } = banc({ version: 1, advisories: [cve(10001)] });
  const vue = await failles.relever();
  assert.deepEqual([vue.url, vue.origine, vue.nombre, etat.lues], [FLUX_PUBLIC, FLUX_PUBLIC, 1, [FLUX_PUBLIC]]);
  assert.equal(failles.pour('demo', '1.0.0').length, 1);
  await failles.poser('', 'admin');
  assert.equal((await failles.relever()).url, '');
  assert.equal(etat.lues.length, 1, 'cut: nothing is read any more');
  await failles.poser(FLUX, 'admin');
  assert.equal(etat.lues.at(-1), FLUX);
  await failles.poser(FLUX_PUBLIC, 'admin');
  assert.equal((await failles.relever()).nombre, 1);
});

test('Hubs do not all read the feed at the same moment', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const lectures = (hasard, ms) => {
    const { failles } = banc({}); let n = 0;
    failles.relever = async () => { n++; };
    failles.demarrer(() => hasard);
    t.mock.timers.tick(ms);
    return n;
  };
  assert.equal(lectures(0, 10000), 1);
  assert.equal(lectures(1, 69999), 0);
  assert.equal(lectures(1, 70000), 1);
  assert.equal(lectures(0, 300000), 2);
});
