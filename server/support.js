// Le formulaire où l'on signale un problème (Réglages → Signalement). Le Hub le
// donne à chaque service du socle qui déclare SOCLE_SUPPORT et ne l'a pas réglé
// lui-même, à son prochain déploiement ; la page Sécurité de chaque compte y
// renvoie, avec le nom et la version du service. Le Hub s'en sert aussi.
import { HttpError } from './util/common.js';

// Une adresse https:// sans requête ni fragment : le service y ajoute la sienne.
export const MOTIF_SUPPORT = /^https:\/\/[^\s?#"'<>]{3,200}$/;

export function lireSupport(db) {
  const u = db.setting('support_url', '') || '';
  return MOTIF_SUPPORT.test(u) ? u : '';
}

export function poserSupport(db, audit, url, acteur) {
  const u = String(url ?? '').trim();
  if (u && !MOTIF_SUPPORT.test(u)) throw new HttpError(400, 'Adresse du formulaire : https://… sans « ? » ni « # ».');
  db.setSetting('support_url', u);
  audit.write(acteur, 'support.modifié', null, { url: u || null });
  return { url: u };
}

/** Le réglage à poser dans un service : seulement s'il le déclare et ne l'a pas déjà. */
export function supportPourService(url, m, cfg) {
  if (!url || !(m.config || []).some(f => f.key === 'SOCLE_SUPPORT')) return {};
  if (String(cfg.SOCLE_SUPPORT || '').trim()) return {};
  return { SOCLE_SUPPORT: url };
}
