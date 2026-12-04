// « Signaler un problème » : la page Sécurité renvoie au formulaire de support
// posé par le Hub (SOCLE_SUPPORT), avec le nom et la version du service ; une
// adresse qui n'est pas en https://, ou qui porte déjà une requête, est refusée.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { monterBanc } from './banc.js';
import { adminComplet } from '../essai/inscription.js';
import { lireConfig, SPEC_SOCLE } from '../src/index.js';

const s = await monterBanc({ env: { SOCLE_SUPPORT: 'https://support.exemple.org' }, version: '1.2.3', nouveautes: [{ version: '1.2.3', points: ['Essai.'] }] });
const sans = await monterBanc();
after(() => { s.fermer(); sans.fermer(); });

test('la page Sécurité donne le lien prérempli ; sans formulaire, aucun lien', async () => {
  const c = s.client();
  await adminComplet(c, { jeton: s.jeton, maintenant: () => s.horloge.t });
  const d = (await c.get('/api/compte/securite')).json;
  assert.equal(d.signaler, 'https://support.exemple.org?service=essai&version=1.2.3');
  const c2 = sans.client();
  await adminComplet(c2, { jeton: sans.jeton, maintenant: () => sans.horloge.t });
  assert.equal((await c2.get('/api/compte/securite')).json.signaler, null);
});

test('SOCLE_SUPPORT : https:// seulement, sans requête ni fragment', () => {
  assert.equal(lireConfig(SPEC_SOCLE, { SOCLE_SUPPORT: 'https://support.exemple.org/aide' }).support, 'https://support.exemple.org/aide');
  for (const v of ['http://support.exemple.org', 'javascript:alert(1)', 'https://x.org/?a=1', 'https://x.org/#f', 'https://x.org/"><b>'])
    assert.throws(() => lireConfig(SPEC_SOCLE, { SOCLE_SUPPORT: v }), /SOCLE_SUPPORT/, v);
});

test('codes d’erreur : un code stable par lieu, une référence pour l’interne, le lien de signalement prérempli', async () => {
  const { codeErreur, empreinteLieu } = await import('../src/codes.js');
  const { execFileSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const ligne = motif => fs.readFileSync(new URL('./banc.js', import.meta.url), 'utf8').split('\n').findIndex(l => l.includes(motif)) + 1;
  // Le lieu est relatif au dossier d'où le service est lancé (le socle seul, ou le service qui l'embarque).
  const { default: path } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const banc = path.relative(process.cwd(), fileURLToPath(new URL('./banc.js', import.meta.url))).split(path.sep).join('/');
  // Un processus, un service : le dernier socle monté pose le préfixe et le formulaire.
  const avec = await monterBanc({ env: { SOCLE_SUPPORT: 'https://support.exemple.org' }, version: '1.2.3', nouveautes: [{ version: '1.2.3', points: ['Essai.'] }] });
  after(() => avec.fermer());
  // Refus du socle appelé par le service : le lieu est la ligne du service qui l'a demandé.
  const r = await avec.client().get('/api/lecture');
  assert.equal(r.status, 401);
  assert.equal(r.json.code, codeErreur('ESSA', 401, `${banc}:${ligne("'/api/lecture'")}`));
  assert.match(r.json.code, /^ESSA-401-[A-Z2-9]{5}$/);
  assert.equal(r.json.ref, undefined, 'un refus ordinaire n’a pas de référence');
  assert.equal((await avec.client().get('/api/lecture')).json.code, r.json.code, 'même lieu, même code');
  const u = new URL(r.json.signaler);
  assert.equal(u.origin + u.pathname, 'https://support.exemple.org/');
  assert.deepEqual([u.searchParams.get('service'), u.searchParams.get('version'), u.searchParams.get('code')], ['essai', '1.2.3', r.json.code]);
  // Erreur interne : message générique, code, référence ; ni pile ni lieu dans la réponse.
  const c = avec.client();
  await adminComplet(c, { jeton: avec.jeton, maintenant: () => avec.horloge.t });
  const p = await c.get('/api/panne');
  assert.equal(p.status, 500);
  {
    assert.match(p.json.error, /^Erreur interne \(réf\. [\w-]+\)\.$/);
    assert.equal(p.json.code, codeErreur('ESSA', 500, `${banc}:${ligne("throw new Error('panne simulée')")}`));
    assert.ok(p.json.ref && new URL(p.json.signaler).searchParams.get('ref') === p.json.ref);
    assert.doesNotMatch(JSON.stringify(p.json), /banc\.js|at |panne simulée/);
  }
  // Sans formulaire de support : le code, sans lien.
  const nu = await monterBanc();
  after(() => nu.fermer());
  const sansLien = await nu.client().get('/api/lecture');
  assert.match(sansLien.json.code, /^ESSA-401-/);
  assert.equal(sansLien.json.signaler, undefined);
  // L'outil retrouve la ligne depuis le dépôt.
  const sortie = execFileSync(process.execPath, [fileURLToPath(new URL('../outils/code-erreur.mjs', import.meta.url)), r.json.code], { encoding: 'utf8' });
  assert.ok(sortie.includes(`${banc}:${ligne("'/api/lecture'")}`), sortie);
  assert.equal(empreinteLieu('a.js:1').length, 5);
});
