// The security flaws found in the services, and in the Hub itself: a feed read
// from one public address, the same for every Hub, which Réglages → Failles des
// services can change or cut. The Hub keeps the last
// valid answer, says which flaws concern the versions that run here, and
// service-updates.js passes them to the services. A flaw without a fix is
// announced too: that is the point of the feed.
//
// { "version": 1, "advisories": [ { "id": "CVE-2026-12345", "service": "nexarc",
//   "severity": "high", "score": 7.5, "introduced": "2.0.0", "fixed": null } ] }
//
//   service     the extension id of the catalogue, or "hub"
//   introduced  first version concerned (optional: all of them)
//   fixed       first version without the flaw, null while there is none
import { sortir } from './sortie.js';
import { compareVersions } from './services.js';
import { HttpError, log } from './util/common.js';

/** Where every Hub reads the flaws from, unless its administrator chose otherwise. */
export const FLUX_PUBLIC = 'https://support.nesaris.cloud/v1/advisories.json';
export const MOTIF_FLUX = /^https?:\/\/[^\s?#"'<>@]{3,300}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9-]{2,39}$/;
const SERVICE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const NUMERO = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
export const GRAVITES = ['critical', 'high', 'medium', 'low'];
const MAX = 500, PAR_SERVICE = 20;
const CINQ_MINUTES = 300e3;

/** The valid entries of a feed; a feed that is not one throws, an invalid entry is skipped. */
export function lireFlux(flux) {
  if (flux?.version !== 1 || !Array.isArray(flux.advisories)) throw new Error('le flux doit être { "version": 1, "advisories": [...] }');
  const vues = new Set(), liste = [];
  let ignorees = 0;
  for (const a of flux.advisories.slice(0, MAX)) {
    const borne = v => v === undefined || v === null || (typeof v === 'string' && NUMERO.test(v));
    if (!a || !ID.test(a.id) || !SERVICE.test(a.service) || !GRAVITES.includes(a.severity) || !borne(a.introduced) || !borne(a.fixed)) { ignorees++; continue; }
    const cle = `${a.service} ${a.id}`;
    if (vues.has(cle)) continue;
    vues.add(cle);
    liste.push({ id: a.id, service: a.service, severity: a.severity,
      score: typeof a.score === 'number' && a.score >= 0 && a.score <= 10 ? a.score : null,
      introduced: a.introduced || null, fixed: a.fixed || null });
  }
  return { liste, ignorees: ignorees + Math.max(0, flux.advisories.length - MAX) };
}

export class Failles {
  constructor({ db, bus, audit, sortie = sortir }) {
    Object.assign(this, { db, bus, audit, sortie });
    this.enCours = null;
  }

  // Never set: the public feed. Set to nothing: cut, and it stays so.
  lire() { return this.db.setting('failles', null) || { url: FLUX_PUBLIC }; }
  url() { return this.lire().url || ''; }

  vue() {
    const { url = '', liste = [], ignorees = 0, luLe = null, erreur = null } = this.lire();
    return { url, origine: FLUX_PUBLIC, nombre: liste.length, ignorees, luLe, erreur };
  }

  /** Set the address (empty: no feed, nothing announced any more), then read it. */
  async poser(brut, acteur) {
    const url = String(brut ?? '').trim();
    if (url && !MOTIF_FLUX.test(url)) throw new HttpError(400, 'Adresse du flux : https://… sans « ? » ni « # ».');
    if (url !== this.url()) {
      this.db.setSetting('failles', { url });
      this.audit.write(acteur, 'failles.flux_modifié', null, { url: url || null });
      this.bus.emit('failles', {});
    }
    return this.relever();
  }

  /** Read the feed. An unreachable or invalid feed changes nothing to what is known. */
  relever() {
    this.enCours ||= this.#relever().finally(() => { this.enCours = null; });
    return this.enCours;
  }

  async #relever() {
    const url = this.url();
    if (!url) return this.vue();
    let suite;
    try {
      const res = await this.sortie(url, { headers: { accept: 'application/json', 'user-agent': 'hub' } }, { taille: 524288, delai: 15000 });
      if (!res.ok) throw new Error(`réponse ${res.status}`);
      const { liste, ignorees } = lireFlux(await res.json());
      suite = { liste, ignorees, erreur: null };
    } catch (e) {
      log.warn('failles', e.message);
      suite = { erreur: String(e.message).slice(0, 200) };
    }
    // The address changed while this one was being read: its answer is not wanted.
    const avant = this.lire();
    if (avant.url !== url) return this.vue();
    this.db.setSetting('failles', { ...avant, ...suite, ...(suite.erreur ? {} : { luLe: Date.now() }) });
    if (suite.liste && JSON.stringify(suite.liste) !== JSON.stringify(avant.liste || [])) this.bus.emit('failles', {});
    return this.vue();
  }

  /**
   * The flaws of one version of a service, worst first. « corrigee »: the
   * version on offer (disponible) has the fix.
   */
  pour(service, version, disponible = null) {
    return (this.lire().liste || [])
      .filter(a => a.service === service && (!a.introduced || compareVersions(version, a.introduced) >= 0) && (!a.fixed || compareVersions(version, a.fixed) < 0))
      .sort((a, b) => GRAVITES.indexOf(a.severity) - GRAVITES.indexOf(b.severity) || (b.score ?? 0) - (a.score ?? 0) || a.id.localeCompare(b.id))
      .slice(0, PAR_SERVICE)
      .map(a => ({ id: a.id, severity: a.severity, score: a.score, fixed: !!(disponible && a.fixed && compareVersions(disponible, a.fixed) >= 0) }));
  }

  /**
   * The flaws of an installed service. An image tag chosen by hand decides what
   * really runs, whatever the manifest says: a service held back on an old
   * image is still concerned, and the manifest in place may already have the fix.
   */
  pourInstance(inst, disponible = null) {
    const image = inst.mode === 'compose' && inst.config?.IMAGE_TAG;
    const tourne = typeof image === 'string' && NUMERO.test(image) ? image : inst.version;
    return this.pour(inst.ext_id, tourne, disponible || inst.version);
  }

  demarrer(hasard = Math.random) {
    const lire = () => this.relever().catch(e => log.warn('failles', e.message));
    // Every Hub reads the same address: the first reading comes at a random moment, so that they do not all call at once.
    setTimeout(lire, 10000 + hasard() * 60000).unref();
    const t = setInterval(lire, CINQ_MINUTES);
    t.unref();
    return t;
  }
}
