// La mise à jour du Hub par lui-même : versions, vérification, lancement,
// et la relève (réussie, puis ratée avec retour en arrière) contre un faux Docker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import { EventEmitter } from 'node:events';
import { MajHub, comparer, plusHaute, notesDe } from '../server/maj-hub.js';
import { ecrireTar } from '../server/construction.js';
import { clientDocker, corpsRecreation, demeler } from '../server/docker-api.js';

const reponse = (corps, status = 200) => new Response(typeof corps === 'string' || Buffer.isBuffer(corps) ? corps : JSON.stringify(corps), { status });
const attendre = async (vrai, delai = 5000) => { const fin = Date.now() + delai; while (!vrai()) { if (Date.now() > fin) throw new Error('délai dépassé'); await new Promise(r => setTimeout(r, 10)); } };

/** Un MajHub sans réseau ni Docker : ce que GitHub publie et ce que Docker répond sont donnés. */
function essai({ version = '1.0.0', tags = ['v1.0.0', 'v1.2.0', 'v1.10.0', 'essai'], archive = '1.10.0', github = 200, construire = async () => {}, docker = {} } = {}) {
  const reglages = new Map(), journal = [], appels = [];
  const db = { setting: (k, d) => reglages.get(k) ?? d, setSetting: (k, v) => reglages.set(k, v) };
  const sortie = async url => {
    if (url.includes('/tags?')) return reponse(tags.map(name => ({ name })), github);
    if (url.includes('nouveautes.json')) return reponse([{ version: '1.10.0', points: ['Un <b>', 'Deux'] }]);
    return reponse(zlib.gzipSync(ecrireTar([{ nom: 'Hub-x/Dockerfile', type: 'fichier', mode: 0o644, donnees: Buffer.from('FROM scratch') }, { nom: 'Hub-x/package.json', type: 'fichier', mode: 0o644, donnees: Buffer.from(JSON.stringify({ version: archive })) }])));
  };
  const api = async (methode, chemin, corps) => {
    appels.push({ methode, chemin, corps });
    const cle = `${methode} ${chemin.split('?')[0]}`;
    if (cle in docker) { if (docker[cle] instanceof Error) throw docker[cle]; return docker[cle]; }
    if (cle === 'GET /containers/hub/json') return { Id: 'abc123def4567890', Image: 'sha256:avant', Config: {}, NetworkSettings: { Networks: { hub_net: {}, hub_docker: {} } } };
    if (cle === 'GET /networks/hub_docker') return { Containers: { x: { Name: 'hub-docker-proxy' } } };
    if (cle.startsWith('GET /networks/')) return { Containers: {} };
    if (cle.startsWith('GET /images/')) return { Id: 'sha256:neuve' };
    if (cle === 'POST /containers/create') return { Id: 'releve1' };
    return null;
  };
  const bus = new EventEmitter();
  const maj = new MajHub({ db, bus, audit: { write: (...a) => journal.push(a) }, config: { version, depotHub: 'Nesaris/Hub', conteneurHub: 'hub' }, sortie, api, construire, nomMachine: 'abc123def456' });
  return { maj, bus, journal, appels };
}

test('versions : comparées comme des nombres, la plus haute publiée, les autres tags ignorés', () => {
  assert.ok(comparer('0.10.0', '0.9.9') > 0);
  assert.equal(comparer('v1.2.3', '1.2.3'), 0);
  assert.equal(plusHaute(['v0.9.0', 'v0.10.0', 'v1.0.0-rc1', 'latest', null]), '0.10.0');
  assert.equal(plusHaute([]), null);
  assert.deepEqual(notesDe([{ version: '1.0.0', points: ['a', 3, 'b'] }], '1.0.0'), ['a', 'b']);
  assert.deepEqual(notesDe({ pas: 'une liste' }, '1.0.0'), []);
});

test('vérifier : la version publiée et ses nouveautés ; une panne de GitHub se dit sans perdre l’état', async () => {
  const e = essai(), vus = [];
  e.bus.on('hub.maj', d => vus.push(d.etat));
  const etat = await e.maj.verifier();
  assert.equal(etat.derniere, '1.10.0');
  assert.equal(etat.disponible, true);
  assert.deepEqual(etat.notes, ['Un <b>', 'Deux']);
  assert.equal(vus.length, 1);
  e.maj.sortie = async () => reponse('', 403);
  const panne = await e.maj.verifier();
  assert.match(panne.erreur, /403/);
  assert.equal(panne.derniere, '1.10.0');
  assert.equal((await essai({ version: '1.10.0' }).maj.verifier()).disponible, false);
  assert.equal((await essai({ version: '2.0.0' }).maj.verifier()).disponible, false, 'jamais de retour à une version plus basse');
});

test('lancer : refusé à jour, déjà en cours, ou hors de son conteneur', async () => {
  const jour = essai({ version: '1.10.0' });
  await jour.maj.verifier();
  await assert.rejects(jour.maj.lancer('admin'), { status: 409 });
  const ailleurs = essai({ docker: { 'GET /containers/hub/json': { Id: 'fff', Config: { Hostname: 'autre' }, NetworkSettings: { Networks: {} } } } });
  await ailleurs.maj.verifier();
  await assert.rejects(ailleurs.maj.lancer('admin'), /n’est pas celui où tourne ce Hub/);
  let finir;
  const cours = essai({ construire: () => new Promise(r => { finir = r; }) });
  await cours.maj.verifier();
  await cours.maj.lancer('admin');
  await assert.rejects(cours.maj.lancer('admin'), /déjà en cours/);
  await attendre(() => finir); finir();
});

test('lancer : image construite puis relève créée, sans droit ni volume', async () => {
  const construites = [];
  const e = essai({ construire: async (ref, contexte, cible) => { construites.push([ref, cible]); assert.ok(contexte.length); } });
  await e.maj.verifier();
  assert.equal((await e.maj.lancer('admin')).enCours.version, '1.10.0');
  await attendre(() => e.appels.some(a => a.chemin === '/containers/releve1/start'));
  assert.deepEqual(construites, [['hub:1.10.0', 'hub']]);
  const { corps } = e.appels.find(a => a.chemin.startsWith('/containers/create'));
  assert.equal(corps.Image, 'sha256:avant', 'la relève tourne sur l’image déjà en place');
  assert.equal(corps.HostConfig.NetworkMode, 'hub_docker');
  assert.deepEqual(corps.HostConfig.CapDrop, ['ALL']);
  assert.equal(corps.HostConfig.Binds, undefined);
  assert.ok(corps.Env.includes('RELEVE_IMAGE=sha256:neuve'));
  assert.ok(e.journal.some(l => l[1] === 'hub.mise_à_jour'));
});

test('une archive qui n’annonce pas la version de son tag est refusée, rien n’est construit', async () => {
  let construit = false;
  const e = essai({ archive: '9.9.9', construire: async () => { construit = true; } });
  await e.maj.verifier();
  await e.maj.lancer('admin');
  await attendre(() => e.maj.etat().enCours.fini);
  assert.match(e.maj.etat().resultat.message, /annonce la version 9\.9\.9/);
  assert.equal(construit, false);
  assert.ok(e.journal.some(l => l[1] === 'hub.mise_à_jour_échec'));
});

test('recréer un conteneur : ses réglages repris, ceux de l’ancienne image laissés à la nouvelle', () => {
  const ancien = {
    Id: 'a'.repeat(64),
    Config: { Env: ['PATH=/bin', 'HUB_PORT=8100'], Cmd: ['node', 'server/entree.js'], Labels: { 'com.docker.compose.project': 'hub', interne: '1' } },
    HostConfig: { NetworkMode: 'hub_net', ReadonlyRootfs: true, Binds: ['donnees:/data'] },
    NetworkSettings: { Networks: { hub_docker: { Aliases: ['a'.repeat(12)] }, hub_net: { Aliases: ['hub', 'a'.repeat(12)] } } },
  };
  const { corps, autresReseaux } = corpsRecreation(ancien, { Config: { Env: ['PATH=/bin'], Cmd: ['node', 'server/entree.js'], Labels: { interne: '1', 'com.docker.compose.project': 'hub' } } }, 'sha256:n');
  assert.deepEqual(corps.Env, ['HUB_PORT=8100']);
  assert.equal('Cmd' in corps, false);
  assert.deepEqual(corps.Labels, { 'com.docker.compose.project': 'hub' });
  assert.deepEqual(corps.HostConfig, ancien.HostConfig);
  assert.deepEqual(corps.NetworkingConfig.EndpointsConfig, { hub_net: { Aliases: ['hub'] } });
  assert.deepEqual(autresReseaux, [['hub_docker', { Aliases: [] }]]);
});

test('relève : la nouvelle version remplace l’ancienne ; malade, l’ancienne revient sous son nom', async t => {
  let conteneurs, sante;
  const recu = [];
  const serveur = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://docker'), [, genre, id, geste] = u.pathname.split('/').map(decodeURIComponent);
    const dire = (statut, corps) => { res.writeHead(statut, { 'content-type': 'application/json' }); res.end(corps === undefined ? '' : JSON.stringify(corps)); };
    recu.push(`${req.method} ${u.pathname}${u.search}`);
    if (genre === 'images') return geste === 'tag' ? dire(201) : dire(200, { Id: id, Config: {} });
    if (id === 'create') {
      let texte = '';
      req.on('data', d => { texte += d; }).on('end', () => {
        const { Image, Labels } = JSON.parse(texte);
        conteneurs.neuf = { nom: u.searchParams.get('name'), marche: false, config: { Image, Labels } };
        dire(201, { Id: 'neuf' });
      });
      return;
    }
    req.resume();
    const c = conteneurs[id];
    if (!c) return dire(404, { message: 'inconnu' });
    if (req.method === 'DELETE') { delete conteneurs[id]; return dire(204); }
    if (geste === 'json') return dire(200, { Id: id, Name: `/${c.nom}`, Image: 'sha256:avant', State: { Running: c.marche, Health: { Status: sante } }, Config: c.config || { Image: 'hub:local' }, HostConfig: {}, NetworkSettings: { Networks: {} } });
    if (geste === 'rename') c.nom = u.searchParams.get('name');
    if (geste === 'stop') c.marche = false;
    if (geste === 'start') c.marche = true;
    dire(204);
  }).listen(0, '127.0.0.1');
  await new Promise(r => serveur.once('listening', r));
  t.after(() => serveur.close());
  const avant = process.env.DOCKER_HOST;
  process.env.DOCKER_HOST = `tcp://127.0.0.1:${serveur.address().port}`;
  t.after(() => { if (avant === undefined) delete process.env.DOCKER_HOST; else process.env.DOCKER_HOST = avant; });
  const { releve } = await import('../server/releve.js');
  const demande = { cible: 'vieux', image: 'sha256:neuve', avant: '1.0.0' };

  conteneurs = { vieux: { nom: 'hub', marche: true } }; sante = 'healthy';
  assert.equal(await releve(demande), true);
  const etiquettes = () => recu.splice(0).filter(x => x.includes('/tag?')).map(x => decodeURIComponent(x.replace('POST /images/', '')));
  assert.deepEqual(Object.keys(conteneurs), ['neuf']);
  assert.equal(conteneurs.neuf.nom, 'hub'); assert.equal(conteneurs.neuf.marche, true);
  assert.deepEqual(etiquettes(), ['sha256:avant/tag?repo=hub&tag=1.0.0', 'sha256:neuve/tag?repo=hub&tag=local'], 'l’ancienne image garde sa version, la nouvelle prend l’étiquette de Compose');

  // La mise à jour d'après part d'un conteneur créé par l'identifiant de son image.
  assert.equal(conteneurs.neuf.config.Image, 'sha256:neuve');
  conteneurs = { vieux: conteneurs.neuf };
  assert.equal(await releve({ cible: 'vieux', image: 'sha256:suivante', avant: '1.1.0' }), true);
  assert.deepEqual(etiquettes(), ['sha256:avant/tag?repo=hub&tag=1.1.0', 'sha256:suivante/tag?repo=hub&tag=local'], 'l’étiquette de Compose suit encore à la deuxième mise à jour');

  conteneurs = { vieux: { nom: 'hub', marche: true } }; sante = 'unhealthy';
  assert.equal(await releve(demande), false);
  assert.deepEqual(conteneurs, { vieux: { nom: 'hub', marche: true } });
});

test('client Docker : une erreur du démon garde son message ; journaux démêlés', async t => {
  const s = http.createServer((req, res) => { res.writeHead(409); res.end('{"message":"nom déjà pris"}'); }).listen(0, '127.0.0.1');
  await new Promise(r => s.once('listening', r));
  t.after(() => s.close());
  await assert.rejects(clientDocker(`tcp://127.0.0.1:${s.address().port}`)('POST', '/containers/create'), e => e.statut === 409 && /nom déjà pris/.test(e.message));
  const trame = x => { const b = Buffer.alloc(8); b[0] = 1; b.writeUInt32BE(Buffer.byteLength(x), 4); return Buffer.concat([b, Buffer.from(x)]); };
  assert.equal(demeler(Buffer.concat([trame('un\n'), trame('deux\n')])), 'un\ndeux\n');
});
