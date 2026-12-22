// La mise à jour du Hub par lui-même, depuis son interface.
//
//   - Vérifier : les versions publiées du dépôt (tags vX.Y.Z de HUB_DEPOT,
//     Nesaris/Hub par défaut), au démarrage puis toutes les six heures ; la
//     plus haute, si elle dépasse celle qui tourne, et ses nouveautés.
//   - Mettre à jour (administrateur, renfort) : l'archive du tag, par la garde
//     de sortie, réempaquetée comme celle d'une extension ; sa version doit
//     être celle du tag. L'image est construite par le proxy de socket (BUILD,
//     constructeur classique), puis la relève (server/releve.js) remplace le
//     conteneur et revient en arrière s'il ne démarre pas sain.
//   - Au démarrage suivant : la version qui tourne dit si la relève a réussi.
//
// Seul le conteneur du Hub change. Un changement de compose.yml (un nouveau
// conteneur, un réglage de plus) reste à faire à la main : les nouveautés de
// la version le disent.
import os from 'node:os';
import { sortir } from './sortie.js';
import { archiveGithub, reempaqueter, lireTar } from './construction.js';
import { docker } from './docker.js';
import { clientDocker, demeler } from './docker-api.js';
import { HttpError, log } from './util/common.js';

const VERSION = /^v?(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/;
export const comparer = (a, b) => {
  const x = VERSION.exec(a), y = VERSION.exec(b);
  if (!x || !y) return 0;
  for (let i = 1; i <= 3; i++) if (Number(x[i]) !== Number(y[i])) return Number(x[i]) - Number(y[i]);
  return 0;
};
/** La plus haute version publiée parmi des noms de tags. */
export function plusHaute(tags) {
  return tags.map(t => String(t || '')).filter(t => VERSION.test(t)).map(t => t.replace(/^v/, '')).sort(comparer).at(-1) || null;
}
/** Les nouveautés d'une version, depuis un nouveautes.json : quelques lignes courtes, texte seul. */
export function notesDe(nouveautes, version) {
  const e = Array.isArray(nouveautes) ? nouveautes.find(x => x?.version === version) : null;
  return (Array.isArray(e?.points) ? e.points : []).filter(p => typeof p === 'string').slice(0, 6).map(p => p.slice(0, 400));
}

const RELEVE = 'hub-releve';
const SIX_HEURES = 6 * 3600e3;

export class MajHub {
  constructor({ db, bus, audit, config, sortie = sortir, api = clientDocker(), construire = docker.construire, nomMachine = os.hostname() }) {
    Object.assign(this, { db, bus, audit, config, sortie, api, construire, nomMachine });
    this.enCours = null;   // { version, etapes: [{ step, state }], fini, erreur }
    this.minuteur = null;
  }

  lire() { try { return JSON.parse(this.db.setting('maj_hub', '') || '{}'); } catch { return {}; } }
  ecrire(v) { this.db.setSetting('maj_hub', JSON.stringify(v)); }

  /** Ce que l'interface montre : la version, la plus récente, ses nouveautés, l'état d'une mise à jour. */
  etat() {
    const m = this.lire();
    const derniere = m.derniere || null;
    return {
      version: this.config.version,
      derniere,
      disponible: !!derniere && comparer(derniere, this.config.version) > 0,
      notes: derniere === m.notesDe ? m.notes || [] : [],
      verifieLe: m.verifieLe || null,
      erreur: m.erreur || null,
      depot: this.config.depotHub,
      enCours: this.enCours,
      resultat: m.resultat || null,
    };
  }

  async verifier() {
    const depot = this.config.depotHub;
    const m = this.lire();
    try {
      const res = await this.sortie(`https://api.github.com/repos/${depot}/tags?per_page=100`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'hub' } }, { confiance: 'publique', taille: 1048576, delai: 20000 });
      if (!res.ok) throw new Error(`github.com/${depot} : ${res.status}`);
      const tags = await res.json();
      const derniere = plusHaute(Array.isArray(tags) ? tags.map(t => t?.name) : []);
      let { notes = [], notesDe: pour = null } = m;
      if (derniere && derniere !== pour) {
        notes = []; pour = derniere;
        try {
          const n = await this.sortie(`https://raw.githubusercontent.com/${depot}/v${derniere}/nouveautes.json`, { headers: { 'user-agent': 'hub' } }, { confiance: 'publique', taille: 1048576, delai: 20000 });
          if (n.ok) notes = notesDe(await n.json(), derniere);
        } catch { /* les nouveautés sont un plus */ }
      }
      this.ecrire({ ...m, derniere, notes, notesDe: pour, verifieLe: Date.now(), erreur: null });
    } catch (e) {
      this.ecrire({ ...m, verifieLe: Date.now(), erreur: e.message.slice(0, 200) });
      log.warn('mise à jour du Hub', e.message);
    }
    const etat = this.etat();
    this.bus.emit('hub.maj', { etat });
    return etat;
  }

  etape(step, state = 'run') {
    if (!this.enCours) return;
    this.enCours.etapes.push({ step, state });
    this.bus.emit('hub.maj', { etat: this.etat() });
  }

  /** Le conteneur où tourne ce processus, et le réseau du proxy de socket. */
  async ouSuisJe() {
    let moi;
    try { moi = await this.api('GET', `/containers/${encodeURIComponent(this.config.conteneurHub)}/json`); }
    catch (e) { throw new HttpError(409, `Le conteneur « ${this.config.conteneurHub} » est introuvable (${e.message}) : ce Hub ne tourne pas dans Docker, ou sous un autre nom (HUB_CONTENEUR).`); }
    if (!String(moi.Id).startsWith(this.nomMachine) && moi.Config?.Hostname !== this.nomMachine) throw new HttpError(409, `Le conteneur « ${this.config.conteneurHub} » n’est pas celui où tourne ce Hub (HUB_CONTENEUR).`);
    let reseau = null;
    for (const nom of Object.keys(moi.NetworkSettings?.Networks || {})) {
      const n = await this.api('GET', `/networks/${encodeURIComponent(nom)}`).catch(() => null);
      if (Object.values(n?.Containers || {}).some(c => /docker-proxy/.test(c.Name || ''))) { reseau = nom; break; }
    }
    if (!reseau) throw new HttpError(409, 'Le réseau du proxy de socket est introuvable : la relève ne pourrait pas joindre Docker.');
    return { moi, reseau };
  }

  /** Lance la mise à jour ; la réponse part tout de suite, la suite arrive par les événements. */
  async lancer(acteur) {
    if (this.enCours && !this.enCours.fini) throw new HttpError(409, 'Une mise à jour du Hub est déjà en cours.');
    const { derniere, disponible } = this.etat();
    if (!disponible) throw new HttpError(409, 'Le Hub est déjà à la dernière version publiée.');
    const lieu = await this.ouSuisJe();
    this.enCours = { version: derniere, etapes: [], fini: false, erreur: null };
    this.audit.write(acteur, 'hub.mise_à_jour', 'hub', { de: this.config.version, vers: derniere });
    this.deroule(derniere, lieu, acteur).catch(e => {
      this.etape(e.message, 'error');
      this.enCours.fini = true; this.enCours.erreur = e.message;
      const { releve, ...reste } = this.lire();
      this.ecrire({ ...reste, resultat: { ok: false, de: this.config.version, vers: derniere, message: e.message, date: Date.now() } });
      this.audit.write(acteur, 'hub.mise_à_jour_échec', 'hub', { vers: derniere, erreur: e.message });
      this.bus.emit('hub.maj', { etat: this.etat() });
    });
    return this.etat();
  }

  async deroule(version, { moi, reseau }, acteur) {
    const [owner, repo] = this.config.depotHub.split('/');
    this.etape(`Téléchargement de la version ${version}`);
    const tgz = await archiveGithub({ owner, repo }, `refs/tags/v${version}`, { sortie: this.sortie });
    if (!tgz) throw new Error(`Le tag v${version} est introuvable sur github.com/${this.config.depotHub}.`);
    const contexte = reempaqueter(tgz);
    const pkg = [...lireTar(contexte)].find(e => e.nom === 'package.json' && e.type === 'fichier');
    let lue = null;
    try { lue = JSON.parse(pkg?.donnees?.toString('utf8') || '{}').version; } catch { /* lue reste null */ }
    if (lue !== version) throw new Error(`L’archive du tag v${version} annonce la version ${lue || 'inconnue'} : mise à jour refusée.`);
    this.etape('Archive vérifiée', 'ok');
    this.etape('Construction de l’image (quelques minutes)');
    const ref = `hub:${version}`;
    await this.construire(ref, contexte, 'hub');
    const image = (await this.api('GET', `/images/${encodeURIComponent(ref)}/json`)).Id;
    this.etape('Image construite', 'ok');

    this.etape('Le Hub redémarre sur la nouvelle version');
    this.ecrire({ ...this.lire(), releve: { de: this.config.version, vers: version, debut: Date.now(), acteur } });
    await this.api('DELETE', `/containers/${RELEVE}?force=true`).catch(() => {});
    const id = (await this.api('POST', `/containers/create?name=${RELEVE}`, {
      Image: moi.Image,
      Cmd: ['node', 'server/releve.js'],
      Env: [`DOCKER_HOST=${process.env.DOCKER_HOST || ''}`, `RELEVE_CIBLE=${moi.Id}`, `RELEVE_IMAGE=${image}`, `RELEVE_AVANT=${this.config.version}`],
      Labels: { 'hub.role': 'releve' },
      HostConfig: {
        NetworkMode: reseau, ReadonlyRootfs: true, CapDrop: ['ALL'], SecurityOpt: ['no-new-privileges:true'],
        Memory: 128 * 1048576, PidsLimit: 32, RestartPolicy: { Name: 'no' },
        LogConfig: { Type: 'json-file', Config: { 'max-size': '1m', 'max-file': '1' } },
      },
    })).Id;
    await this.api('POST', `/containers/${id}/start`);
    // La relève arrête ce conteneur : SIGTERM, arrêt propre (main.js).
  }

  /** Au démarrage : le résultat d'une relève, puis la vérification régulière. */
  demarrer() {
    const m = this.lire();
    const r = m.releve;
    if (r) {
      const ok = this.config.version === r.vers;
      const fin = async () => {
        let raison = '';
        try {
          const c = await this.api('GET', `/containers/${RELEVE}/json`);
          if (c.State?.Running) return setTimeout(fin, 15000).unref();
          const journal = demeler(await this.api('GET', `/containers/${RELEVE}/logs?stdout=1&stderr=1&tail=40`, undefined, { brut: true }));
          raison = /RESULTAT echec (.+)/.exec(journal)?.[1]?.trim() || '';
          await this.api('DELETE', `/containers/${RELEVE}?force=true`).catch(() => {});
        } catch { /* relève déjà retirée */ }
        if (!ok) {
          const message = raison || `la version ${r.vers} n’a pas démarré`;
          this.ecrire({ ...this.lire(), resultat: { ok: false, de: r.de, vers: r.vers, message, date: Date.now() } });
          this.audit.write(r.acteur || 'hub', 'hub.mise_à_jour_échec', 'hub', { vers: r.vers, erreur: message });
          this.bus.emit('hub.maj', { etat: this.etat() });
        }
      };
      const suite = { ...m };
      delete suite.releve;
      if (ok) {
        suite.resultat = { ok: true, de: r.de, vers: r.vers, date: Date.now() };
        this.audit.write(r.acteur || 'hub', 'hub.mis_à_jour', 'hub', { de: r.de, vers: r.vers });
      }
      this.ecrire(suite);
      setTimeout(fin, ok ? 60000 : 20000).unref();
    }
    setTimeout(() => this.verifier().catch(() => {}), 45000).unref();
    this.minuteur = setInterval(() => this.verifier().catch(() => {}), SIX_HEURES);
    this.minuteur.unref();
    return this.minuteur;
  }
}
