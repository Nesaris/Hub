// L'image du Hub : ce que donne « docker build » sans cible, et ce que chaque
// conteneur embarque. Le CI construit sans cible et passe le résultat au
// crible : si la dernière étape n'est plus le Hub, il juge autre chose.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const lire = f => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
/** Les étapes du Dockerfile, dans l'ordre : { base, nom, corps }, lignes coupées recollées, sans commentaires. */
function etapes(texte) {
  const lignes = texte.split('\n').filter(l => !/^\s*#/.test(l)).join('\n').replace(/\\\n/g, ' ').split('\n');
  const liste = [];
  for (const l of lignes) {
    const m = /^FROM\s+(\S+)(?:\s+AS\s+(\S+))?\s*$/i.exec(l);
    if (m) liste.push({ base: m[1], nom: m[2] || null, corps: '' });
    else if (liste.length) liste.at(-1).corps += l + '\n';
  }
  return liste;
}
const E = etapes(lire('Dockerfile'));
const etape = nom => E.find(e => e.nom === nom);
/** Tout ce qui s'exécute pour obtenir une étape, étapes de base comprises. */
const lignee = e => (etape(e.base) ? lignee(etape(e.base)) : '') + e.corps;
const cibles = [...lire('compose.yml').matchAll(/target:\s*([\w-]+)/g)].map(m => m[1]);

test('image : sans cible, la construction donne le Hub, rien de plus', () => {
  const derniere = E.at(-1);
  assert.equal(derniere.nom === 'hub' || derniere.base === 'hub', true, `la dernière étape est « ${derniere.nom || derniere.base} »`);
  if (derniere.nom !== 'hub') assert.equal(derniere.corps.trim(), '', 'l’étape par défaut n’ajoute rien au Hub');
});

test('image : la mise à jour depuis l’interface ne construit pas les outils d’abonnement', () => {
  // Le constructeur classique construit toutes les étapes qui précèdent sa cible.
  const rang = nom => E.findIndex(e => e.nom === nom);
  assert.ok(rang('hub') >= 0 && rang('outils-ia') > rang('hub'));
});

test('image : chaque conteneur a ses paquets à jour et ne garde pas npm', () => {
  assert.deepEqual([...cibles].sort(), ['certificat', 'hub', 'mesure', 'outils-ia']);
  for (const nom of cibles) {
    assert.ok(etape(nom), `étape « ${nom} » présente`);
    const tout = lignee(etape(nom));
    assert.match(tout, /apk upgrade --no-cache/, `${nom} : paquets du système à jour`);
    const retrait = tout.lastIndexOf('rm -rf /usr/local/lib/node_modules/npm ');
    assert.ok(retrait > 0, `${nom} : npm retiré`);
    assert.equal(/\bnpm (install|i|ci|exec)\b/.test(tout.slice(retrait)), false, `${nom} : rien ne se sert de npm après son retrait`);
  }
});

test('image : toutes les bases sont épinglées par empreinte', () => {
  const args = [...lire('Dockerfile').matchAll(/^ARG (\w+_IMAGE)=(\S+)$/gm)];
  assert.ok(args.length >= 2);
  for (const [, nom, ref] of args) assert.match(ref, /@sha256:[0-9a-f]{64}$/, nom);
  for (const e of E) assert.ok(etape(e.base) || /^\$\{\w+_IMAGE\}$/.test(e.base), `« FROM ${e.base} » : ni une étape, ni une image épinglée`);
});

test('compose.yml : chaque conteneur borne ses journaux', () => {
  const services = lire('compose.yml').split(/^services:\n/m)[1].split(/^\S/m)[0].split(/^(?= {2}[\w-]+:\n)/m).filter(b => /^ {2}[\w-]+:\n/.test(b));
  assert.equal(services.length, 5);
  for (const b of services) {
    const nom = b.trim().split(':')[0];
    assert.match(b, /^ {4}logging:\n {6}driver: json-file\n {6}options:[^#]*max-size: "\d+m"[^#]*max-file: "\d+"/m, `${nom} : max-size et max-file`);
  }
});
