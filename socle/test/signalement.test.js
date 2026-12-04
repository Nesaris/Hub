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
