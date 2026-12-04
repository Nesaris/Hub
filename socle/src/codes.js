// Codes d'erreur : un repère stable par endroit du code, pour qu'un signalement
// mène droit à la ligne qui a refusé ou cassé.
//
//   NEXA-404-K2F9Q
//   │    │   └ empreinte du lieu (fichier:ligne d'où l'erreur est partie),
//   │    │     la même à chaque fois que ce même endroit refuse
//   │    └ le statut HTTP
//   └ le service
//
// Le lieu lui-même ne quitte jamais le serveur : la réponse ne porte que son
// empreinte. Qui a le dépôt à cette version la retrouve avec
// « node socle/outils/code-erreur.mjs NEXA-404-K2F9Q » (toutes les lignes du
// dépôt sont essayées). Une erreur interne (5xx) porte en plus une référence
// propre à cette occurrence, écrite dans le journal du serveur avec la pile.
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Lettres sans ambiguïté à la lecture ou à la dictée (ni I, L, O, U, 0, 1).
const ALPHABET = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
const RACINE = process.cwd();

export const prefixeService = id => String(id || '').replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 4) || 'SVC';

/** L'empreinte d'un lieu « chemin/relatif.js:ligne » : cinq caractères. */
export function empreinteLieu(lieu) {
  const h = crypto.createHash('sha256').update(String(lieu || '?')).digest();
  let n = h.readUInt32BE(0), s = '';
  for (let i = 0; i < 5; i++) { s += ALPHABET[n % ALPHABET.length]; n = Math.floor(n / ALPHABET.length); }
  return s;
}

export const codeErreur = (prefixe, status, lieu) => `${prefixe}-${status}-${empreinteLieu(lieu)}`;

// Le socle se reconnaît par son propre dossier, où qu'il soit vendu.
const SOCLE_SRC = path.dirname(fileURLToPath(import.meta.url)) + path.sep;
const PLOMBERIE = new Set(['outils.js', 'codes.js', 'http.js'].map(f => SOCLE_SRC + f));
const ignore = f => f.startsWith('node:') || f.includes(`${path.sep}node_modules${path.sep}`) || PLOMBERIE.has(f);

/**
 * D'où l'erreur est partie : la première ligne de la pile qui appartient au
 * service ; à défaut (refus du socle lui-même, une validation par exemple),
 * la première du socle. Chemin relatif au dossier du service.
 */
export function lieuDe(e, racine = RACINE) {
  const lieux = [];
  for (const l of String(e?.stack || '').split('\n').slice(1)) {
    const m = /\(?((?:file:\/\/)?[^\s()]+?):(\d+):\d+\)?\s*$/.exec(l.trim());
    if (!m) continue;
    let f = m[1];
    if (f.startsWith('file://')) { try { f = fileURLToPath(f); } catch { continue; } }
    if (ignore(f)) continue;
    lieux.push({ socle: f.startsWith(SOCLE_SRC), lieu: `${path.relative(racine, f).split(path.sep).join('/')}:${m[2]}` });
  }
  return (lieux.find(x => !x.socle) || lieux[0])?.lieu || null;
}

// Le service et son formulaire de signalement, posés au démarrage du socle.
let prefixe = 'SVC', lienSignalement = () => null;
export function definirCodes({ service, signalement } = {}) {
  if (service) prefixe = prefixeService(service);
  if (typeof signalement === 'function') lienSignalement = signalement;
}

/** Ce que la réponse d'erreur porte en plus : code, et le lien de signalement prérempli. */
export function reperes(e, status, ref = null) {
  const lieu = lieuDe(e);
  const code = codeErreur(prefixe, status, lieu);
  const base = lienSignalement();
  let signaler = null;
  if (base) {
    const u = new URL(base);
    u.searchParams.set('code', code);
    if (ref) u.searchParams.set('ref', ref);
    signaler = u.href;
  }
  return { code, lieu, signaler };
}
