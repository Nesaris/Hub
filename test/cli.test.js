import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'server', 'cli.js');
const lancer = (args, entree) => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-cli-'));
  try {
    return spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', CLI, ...args], {
      input: entree, encoding: 'utf8', timeout: 60000,
      env: { ...process.env, HUB_DATA: data, HUB_LOG_LEVEL: 'error' },
    });
  } finally { fs.rmSync(data, { recursive: true, force: true }); }
};

test('ligne de commande : installer lit ses réglages sur l’entrée standard, jamais en argument, et les refuse mal formés', () => {
  for (const [entree, attendu] of [
    ['pas du json', /JSON invalide/],
    ['[1,2]', /objet JSON/],
    ['{"A":{"x":1}}', /Réglage A : un texte, un nombre ou un booléen/],
  ]) {
    const r = lancer(['installer', 'relay'], entree);
    assert.equal(r.status, 1, entree);
    assert.match(r.stderr, attendu);
    assert.equal(r.stdout, '', 'rien sur la sortie standard en cas d’échec');
  }
});

test('ligne de commande : installer passe par le chemin du bouton (catalogue, contrôles) et rend la main', () => {
  const r = lancer(['installer', 'inexistante'], '{}');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Extension inconnue : inexistante/, 'la même erreur que l’interface');
  assert.equal(r.signal, null, 'le processus se termine seul (pas de minuterie qui le retient)');
});

test('ligne de commande : sans extension, l’usage cite installer', () => {
  const r = lancer(['installer'], '{}');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /installer <extension> \[nom\] \[--accepter-permissions\] < reglages\.json/);
});
