// Gamme de l'interface : celle du Hub, et celle des services qui l'acceptent.
//
// Un service la reçoit par une variable de son Compose (posée en SOCLE_THEME) ;
// un service dont le Compose ne la lit pas garde son apparence, quel que soit
// ce réglage. Changer de gamme redéploie ceux qui la lisent.
//
// Trois variables, parce qu'un service publié a un socle qui refuse au
// démarrage une gamme qu'il ne connaît pas : {{hub.theme}} ne rend que SOMA ou
// Console, {{hub.gamme}} y ajoute Exploitation, {{hub.apparence}} rend toutes
// les gammes, Lavande comprise. Une gamme qu'un service ne connaît pas lui
// arrive en SOMA.
//
// Studio est venue après : pour la recevoir par {{hub.apparence}}, le Compose
// d'un service le dit par une ligne de commentaire, « # hub-gammes: studio ».
// Un commentaire et pas une variable : un Hub plus ancien refuserait une
// variable inconnue et bloquerait la mise à jour, il ignore un commentaire
// (et continue d'envoyer SOMA à la place de Studio).
//
// Deux façons de choisir, page Thème : une gamme pour tout, ou une par
// service (le Hub compris, sous la clé « hub »). En mode par service, ce qui
// n'a pas de choix propre prend la gamme commune.
import { GAMMES, DISPOSITIONS } from '../socle/src/index.js';

export { GAMMES, DISPOSITIONS };
export const LIBELLES_GAMME = {
  soma: 'SOMA — fond papier ou sombre, accent bleu',
  console: 'Console — noir et vert, ou blanc et bleu',
  exploitation: 'Exploitation — surfaces neutres, accent sauge, claire ou sombre',
  lavande: 'Lavande — verre clair sur fond lavande, rail sombre, accent indigo',
  studio: 'Studio — fond gris clair, rail blanc flottant, bandeau bleu, formes rondes',
};
// Ce que comprend le socle des services publiés avant la gamme Exploitation.
export const GAMMES_PREMIERES = ['soma', 'console'];
export const gammeCompatible = g => (GAMMES_PREMIERES.includes(g) ? g : 'soma');
// Ce que comprend le socle des services publiés avant la gamme Lavande.
export const GAMMES_EXPLOITATION = ['soma', 'console', 'exploitation'];
// Ce que lit le Compose d'un service : {{hub.theme}} (« premieres »),
// {{hub.gamme}} (« exploitation ») ou {{hub.apparence}} (« toutes »).
export const composeLitToutes = texte => /\{\{\s*hub\.gamme\s*\}\}/.test(texte || '');
export const composeLitApparence = texte => /\{\{\s*hub\.apparence\s*\}\}/.test(texte || '');
// Studio est propre au Hub : aucun socle de service publié ne la connaît, elle leur arrive en SOMA.
export const GAMMES_SERVICES = ['soma', 'console', 'exploitation', 'lavande'];
// Ce que comprend un socle qui connaît aussi Studio (son Compose l'annonce).
export const GAMMES_STUDIO = [...GAMMES_SERVICES, 'studio'];
export const composeLitStudio = texte => /^[ \t]*#[ \t]*hub-gammes[ \t]*:[^\n]*\bstudio\b/m.test(texte || '');
export const gammesOffertes = niveau => (niveau === 'studio' ? GAMMES_STUDIO : niveau === 'toutes' ? GAMMES_SERVICES : niveau === 'exploitation' ? GAMMES_EXPLOITATION : GAMMES_PREMIERES);
/** La gamme qu'un service reçoit vraiment : la sienne s'il la connaît, sinon SOMA. */
export const gammeRecue = (g, niveau) => (gammesOffertes(niveau).includes(g) ? g : 'soma');
export const MODES_THEME = ['commun', 'service'];
export const CLE_HUB = 'hub';

export function gammeDu(db, defaut = 'soma') {
  const g = db.setting('theme_services', defaut);
  return GAMMES.includes(g) ? g : 'soma';
}

/** Le réglage tel qu'il est enregistré, nettoyé de toute valeur inconnue. */
export function reglageTheme(db) {
  const mode = db.setting('theme_mode', 'commun') === 'service' ? 'service' : 'commun';
  const brut = db.setting('theme_par_service', {});
  const parService = brut && typeof brut === 'object' && !Array.isArray(brut)
    ? Object.fromEntries(Object.entries(brut).filter(([, g]) => GAMMES.includes(g)))
    : {};
  return { mode, commun: gammeDu(db), parService };
}

/** La gamme qui s'applique à `cle` : un identifiant de service, ou CLE_HUB. */
export const gammePour = (reglage, cle) => (reglage.mode === 'service' && reglage.parService[cle]) || reglage.commun;

// La pile rendue d'un service dit s'il suit la gamme : SOCLE_THEME y est posé.
export const pileSuitLaGamme = texte => /^\s*SOCLE_THEME\s*:/m.test(texte || '');

// Où se tient le menu, dans le Hub et dans les services dont le Compose lit
// {{hub.disposition}} (posé en SOCLE_DISPOSITION) : une pour tout, ou une par
// service quand le thème se règle par service. Chaque personne peut encore en
// choisir une autre dans chaque application ; ceci n'est que la valeur par défaut.
export const LIBELLES_DISPOSITION = { gauche: 'À gauche', haut: 'En haut', bas: 'En bas', droite: 'À droite' };
export function reglageDisposition(db) {
  const commun = db.setting('disposition', 'gauche');
  const brut = db.setting('disposition_par_service', {});
  const parService = brut && typeof brut === 'object' && !Array.isArray(brut)
    ? Object.fromEntries(Object.entries(brut).filter(([, d]) => DISPOSITIONS.includes(d)))
    : {};
  return { mode: reglageTheme(db).mode, commun: DISPOSITIONS.includes(commun) ? commun : 'gauche', parService };
}
/** La disposition qui s'applique à `cle` : un identifiant de service, ou CLE_HUB. */
export const dispositionPour = (reglage, cle) => (reglage.mode === 'service' && reglage.parService[cle]) || reglage.commun;
// La pile rendue d'un service dit s'il suit la disposition : SOCLE_DISPOSITION y est posé.
export const pileSuitLaDisposition = texte => /^\s*SOCLE_DISPOSITION\s*:/m.test(texte || '');
