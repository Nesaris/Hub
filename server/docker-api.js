// L'API du démon Docker, en HTTP, par le proxy de socket (DOCKER_HOST =
// tcp://docker-proxy:2375) : ce que la CLI ne fait pas d'un seul appel —
// recréer un conteneur à l'identique sur une autre image (server/releve.js).
import http from 'node:http';

export class ErreurDocker extends Error {
  constructor(statut, message) { super(message); this.statut = statut; }
}

/** Un client de l'API : (méthode, chemin, corps?) → réponse JSON (ou texte brut avec { brut: true }). */
export function clientDocker(hote = process.env.DOCKER_HOST || '') {
  const tcp = /^tcp:\/\/([\w.-]{1,253}):(\d{1,5})$/.exec(hote);
  const cible = tcp ? { host: tcp[1], port: Number(tcp[2]) } : { socketPath: hote.replace(/^unix:\/\//, '') || '/var/run/docker.sock' };
  return (methode, chemin, corps, { brut = false, delai = 60000 } = {}) => new Promise((ok, ko) => {
    const donnees = corps === undefined ? null : Buffer.from(JSON.stringify(corps));
    const req = http.request({ ...cible, method: methode, path: chemin, headers: { host: 'docker', ...(donnees ? { 'content-type': 'application/json', 'content-length': donnees.length } : {}) } }, res => {
      const morceaux = [];
      let taille = 0;
      res.on('data', d => { taille += d.length; if (taille <= 4 * 1048576) morceaux.push(d); });
      res.on('end', () => {
        const buf = Buffer.concat(morceaux);
        if (res.statusCode >= 400) {
          let msg = buf.toString('utf8').slice(0, 300);
          try { msg = JSON.parse(msg).message || msg; } catch { /* texte brut */ }
          return ko(new ErreurDocker(res.statusCode, `${methode} ${chemin.split('?')[0]} : ${res.statusCode} ${msg}`.trim()));
        }
        if (brut) return ok(buf);
        if (!buf.length) return ok(null);
        try { ok(JSON.parse(buf.toString('utf8'))); } catch { ok(buf.toString('utf8')); }
      });
    });
    req.setTimeout(delai, () => req.destroy(new ErreurDocker(504, `${methode} ${chemin.split('?')[0]} : délai dépassé`)));
    req.on('error', e => ko(e instanceof ErreurDocker ? e : new ErreurDocker(503, `Docker injoignable : ${e.message}`)));
    req.end(donnees);
  });
}

/** Les journaux d'un conteneur sans terminal : trames de 8 octets d'en-tête, démêlées. */
export function demeler(buf) {
  const lignes = [];
  let i = 0;
  while (i + 8 <= buf.length) {
    const n = buf.readUInt32BE(i + 4);
    lignes.push(buf.subarray(i + 8, i + 8 + n).toString('utf8'));
    i += 8 + n;
  }
  return i === 0 && buf.length ? buf.toString('utf8') : lignes.join('');
}

const egal = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Le corps de création d'un conteneur identique à `ancien` (réponse de
 * GET /containers/{id}/json), mais sur `image`. Ce que l'ancienne image
 * apportait d'elle-même (variables, commande, contrôle de santé, étiquettes)
 * est laissé à la nouvelle ; ce que le conteneur avait en propre (Compose :
 * réglages, secrets, volumes, ports, limites) est repris tel quel.
 * Les étiquettes de Compose sont toujours reprises, même si l'image les porte
 * aussi (Compose les y met en construisant) : sans elles, « docker compose
 * up -d » ne reconnaîtrait plus le conteneur et buterait sur son nom.
 */
export function corpsRecreation(ancien, imageAvant, image) {
  const c = ancien.Config || {}, ia = imageAvant?.Config || {};
  const propre = champ => (egal(c[champ], ia[champ]) ? undefined : c[champ]);
  const envImage = new Set(ia.Env || []);
  const labelsImage = ia.Labels || {};
  // Le réseau de NetworkMode d'abord : c'est à lui que Docker rattache la création.
  const mode = ancien.HostConfig?.NetworkMode;
  const reseaux = Object.entries(ancien.NetworkSettings?.Networks || {}).sort(([a], [b]) => (b === mode) - (a === mode));
  const court = String(ancien.Id || '').slice(0, 12);
  const point = ([, n]) => ({ Aliases: (n.Aliases || []).filter(a => a !== court && a !== ancien.Id) });
  const corps = {
    Image: image,
    Env: (c.Env || []).filter(e => !envImage.has(e)),
    Labels: Object.fromEntries(Object.entries(c.Labels || {}).filter(([k, v]) => k.startsWith('com.docker.compose.') || labelsImage[k] !== v)),
    Cmd: propre('Cmd'),
    Entrypoint: propre('Entrypoint'),
    WorkingDir: propre('WorkingDir'),
    User: propre('User'),
    Healthcheck: propre('Healthcheck'),
    StopSignal: propre('StopSignal'),
    StopTimeout: c.StopTimeout,
    ExposedPorts: c.ExposedPorts,
    Tty: c.Tty,
    OpenStdin: c.OpenStdin,
    HostConfig: ancien.HostConfig,
    NetworkingConfig: { EndpointsConfig: reseaux.length ? { [reseaux[0][0]]: point(reseaux[0]) } : {} },
  };
  for (const k of Object.keys(corps)) if (corps[k] === undefined) delete corps[k];
  return { corps, autresReseaux: reseaux.slice(1).map(r => [r[0], point(r)]) };
}
