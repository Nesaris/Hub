#!/usr/bin/env node
// Retrouve la ligne d'un code d'erreur, lancé à la racine du service :
//   node socle/outils/code-erreur.mjs NEXA-404-K2F9Q            (le dépôt tel qu'il est)
//   node socle/outils/code-erreur.mjs NEXA-404-K2F9Q v2.10.1    (le dépôt à cette étiquette, via git)
// Chaque ligne de chaque fichier .js est essayée (empreinte de « chemin:ligne »).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { empreinteLieu } from '../src/codes.js';

const code = String(process.argv[2] || '').trim().toUpperCase();
const m = /^([A-Z0-9]{1,4})-(\d{3})-([A-Z0-9]{5})$/.exec(code);
if (!m) { console.error('Usage : node socle/outils/code-erreur.mjs SERV-404-XXXXX (à la racine du service)'); process.exit(2); }
const [, , status, empreinte] = m;
const etiquette = process.argv[3] ? String(process.argv[3]) : null;
if (etiquette && !/^\w[\w.+-]{0,59}$/.test(etiquette)) { console.error('Étiquette illisible.'); process.exit(2); }
const racine = process.cwd();
const ecartes = new Set(['node_modules', '.git', 'vendor', 'data', 'medias']);
const garder = rel => /\.m?js$/.test(rel) && !rel.split('/').some(p => p.startsWith('.') || ecartes.has(p));
const trouves = [];
const essayer = (rel, contenu) => contenu.split('\n').forEach((texte, i) => {
  if (empreinteLieu(`${rel}:${i + 1}`) === empreinte) trouves.push({ lieu: `${rel}:${i + 1}`, texte: texte.trim().slice(0, 160) });
});
if (etiquette) {
  const git = (...a) => execFileSync('git', a, { cwd: racine, encoding: 'utf8', maxBuffer: 64 << 20 });
  for (const rel of git('ls-tree', '-r', '--name-only', etiquette).split('\n').filter(garder)) essayer(rel, git('show', `${etiquette}:${rel}`));
} else (function parcourir(dossier) {
  for (const n of fs.readdirSync(dossier, { withFileTypes: true })) {
    const p = path.join(dossier, n.name);
    const rel = path.relative(racine, p).split(path.sep).join('/');
    if (n.isDirectory()) { if (!n.name.startsWith('.') && !ecartes.has(n.name)) parcourir(p); }
    else if (garder(rel)) essayer(rel, fs.readFileSync(p, 'utf8'));
  }
})(racine);
if (!trouves.length) { console.log(`Aucune ligne pour ${code} : ${etiquette ? `rien à ${etiquette}` : 'donne l’étiquette de la version signalée (v…) en second argument'}.`); process.exit(1); }
// Les lignes qui refusent vraiment d'abord : celles qui lèvent une erreur, ou citent le statut.
const note = t => (/throw|Erreur|Error/.test(t.texte) ? 2 : 0) + (t.texte.includes(status) ? 1 : 0);
for (const t of trouves.sort((a, b) => note(b) - note(a))) console.log(`${t.lieu}\n    ${t.texte}`);
