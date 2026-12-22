// La relève : un conteneur d'une minute, lancé par le Hub sur l'image qui
// tourne déjà (code connu), qui remplace le conteneur du Hub par le même sur
// la nouvelle image. Le Hub ne peut pas le faire lui-même : il s'arrêterait
// au milieu.
//
//   1. l'ancien conteneur est renommé puis arrêté (ni supprimé, ni ses volumes) ;
//   2. le nouveau est créé à l'identique (réglages, secrets, volumes, réseaux,
//      ports, limites : server/docker-api.js), puis démarré ;
//   3. il doit être « healthy » en moins de quatre minutes. Sinon, retour en
//      arrière : le nouveau est retiré, l'ancien reprend son nom et redémarre ;
//   4. réussi, l'ancien conteneur est retiré ; son image garde une étiquette
//      à sa version (hub:0.36.12), et l'étiquette de Compose (hub:local)
//      passe à la nouvelle, pour qu'un « docker compose up -d » la garde.
//
// Aucun réseau hors du proxy de socket, aucun volume, aucune capacité.
// Entrées : RELEVE_CIBLE (identifiant du conteneur), RELEVE_IMAGE (identifiant
// de la nouvelle image), RELEVE_AVANT (version qui tourne).
import { clientDocker, corpsRecreation } from './docker-api.js';

const api = clientDocker();
const dire = m => process.stdout.write(`${new Date().toISOString()} ${m}\n`);
const pause = ms => new Promise(r => setTimeout(r, ms));
const enc = encodeURIComponent;
const LABEL_IMAGE = 'hub.image';
const ETIQUETTE = /^[\w][\w.-]{0,127}$/;

/** Attend que le conteneur soit sain : true, ou la raison de l'échec. */
async function attendreSante(id, { delai = 240000 } = {}) {
  const fin = Date.now() + delai;
  let enMarche = 0;
  while (Date.now() < fin) {
    await pause(3000);
    const c = await api('GET', `/containers/${enc(id)}/json`);
    if (!c.State?.Running) return `le conteneur s’est arrêté (code ${c.State?.ExitCode})`;
    const sante = c.State.Health?.Status;
    if (sante === 'healthy') return true;
    if (sante === 'unhealthy') return 'contrôle de santé en échec';
    if (!sante && (enMarche += 3000) >= 30000) return true;
  }
  return 'pas sain après quatre minutes';
}

export async function releve({ cible, image, avant }) {
  const ancien = await api('GET', `/containers/${enc(cible)}/json`);
  const imageAvant = await api('GET', `/images/${enc(ancien.Image)}/json`);
  const nom = ancien.Name.replace(/^\//, '');
  const nomAvant = `${nom}-avant`;
  const { corps, autresReseaux } = corpsRecreation(ancien, imageAvant, image);
  // Le nouveau conteneur est créé par l'identifiant de l'image : il retient à
  // part l'étiquette de Compose, sinon la relève suivante ne la connaîtrait plus.
  const nomImage = String(ancien.Config?.Image || '');
  const reference = nomImage.startsWith('sha256:') ? ancien.Config.Labels?.[LABEL_IMAGE] || '' : nomImage;
  if (reference) corps.Labels = { ...corps.Labels, [LABEL_IMAGE]: reference };
  let neuf = null;
  const retour = async raison => {
    dire(`échec : ${raison} — retour à la version ${avant}`);
    if (neuf) {
      await api('POST', `/containers/${enc(neuf)}/stop?t=20`).catch(() => {});
      await api('DELETE', `/containers/${enc(neuf)}?force=true`).catch(e => dire(`retrait du nouveau conteneur : ${e.message}`));
    }
    await api('POST', `/containers/${enc(ancien.Id)}/rename?name=${enc(nom)}`).catch(e => dire(`nom rendu : ${e.message}`));
    await api('POST', `/containers/${enc(ancien.Id)}/start`).catch(e => { if (e.statut !== 304) dire(`redémarrage de l’ancien : ${e.message}`); });
    dire(`RESULTAT echec ${raison}`);
    return false;
  };

  dire(`relève de ${nom} : ${avant} → nouvelle image ${image.slice(0, 19)}`);
  await api('DELETE', `/containers/${enc(nomAvant)}?force=true`).catch(() => {});
  await api('POST', `/containers/${enc(ancien.Id)}/rename?name=${enc(nomAvant)}`);
  try {
    dire('arrêt de l’ancien conteneur');
    await api('POST', `/containers/${enc(ancien.Id)}/stop?t=30`, undefined, { delai: 90000 }).catch(e => { if (e.statut !== 304) throw e; });
    dire('création du nouveau conteneur');
    neuf = (await api('POST', `/containers/create?name=${enc(nom)}`, corps)).Id;
    for (const [reseau, point] of autresReseaux) await api('POST', `/networks/${enc(reseau)}/connect`, { Container: neuf, EndpointConfig: point });
    await api('POST', `/containers/${enc(neuf)}/start`);
    dire('démarrage : attente du contrôle de santé');
    const sain = await attendreSante(neuf);
    if (sain !== true) return retour(sain);
  } catch (e) { return retour(e.message); }

  dire('nouveau conteneur sain : retrait de l’ancien');
  await api('DELETE', `/containers/${enc(ancien.Id)}`).catch(e => dire(`retrait de l’ancien : ${e.message}`));
  // L'étiquette de Compose (hub:local) suit la nouvelle image ; l'ancienne garde sa version.
  const [depot, etiquette] = reference.split(/:(?=[^:/]+$)/);
  if (depot && /^[a-z0-9][a-z0-9._/-]{0,127}$/.test(depot)) {
    if (ETIQUETTE.test(avant)) await api('POST', `/images/${enc(ancien.Image)}/tag?repo=${enc(depot)}&tag=${enc(avant)}`).catch(e => dire(`étiquette ${avant} : ${e.message}`));
    if (etiquette && ETIQUETTE.test(etiquette)) await api('POST', `/images/${enc(image)}/tag?repo=${enc(depot)}&tag=${enc(etiquette)}`).catch(e => dire(`étiquette ${etiquette} : ${e.message}`));
  }
  dire('RESULTAT ok');
  return true;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { RELEVE_CIBLE: cible = '', RELEVE_IMAGE: image = '', RELEVE_AVANT: avant = '' } = process.env;
  if (!/^[0-9a-f]{12,64}$/.test(cible) || !/^sha256:[0-9a-f]{64}$/.test(image)) { dire('RESULTAT echec entrées invalides'); process.exit(2); }
  releve({ cible, image, avant }).then(ok => process.exit(ok ? 0 : 1), e => { dire(`RESULTAT echec ${e.message}`); process.exit(1); });
}
