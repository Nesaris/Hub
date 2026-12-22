import { SERVICE_HUB } from './connexions.js';
import { log } from './util/common.js';

// A published name works from outside the Docker network too. When the
// operator uses host ports, the browser supplies its own host in place of hub.
export function hubOrigin({ connexions, config, tls, env }) {
  for (const address of [connexions?.publications?.()[SERVICE_HUB], config.uiOrigin, config.publicUrl]) {
    if (!address) continue;
    try {
      const url = new URL(address);
      if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && url.hostname !== 'hub') return url.origin;
    } catch { /* use the next configured address */ }
  }
  const port = Number(env.HUB_BIND_PORT) || config.port;
  return new URL(`${tls ? 'https' : 'http'}://hub:${port}`).origin;
}

// Use the existing authenticated channel only for local, opted-in services.
// A failed delivery never blocks the catalogue, and notices expire on their own.
export function serviceUpdates(options) {
  const { runtime, services, failles } = options;
  const sent = new Set();
  let running = false;
  return async function publishNotices() {
    if (running) return;
    running = true;
    try {
      const hub = hubOrigin(options);
      const instances = services.list().filter(i => i.mode === 'compose' &&
        i.manifest.capabilities?.accepts?.includes('hub.updates'));
      for (const id of sent) if (!instances.some(i => i.id === id)) sent.delete(id);
      await Promise.all(instances.map(async i => {
        if (i.status !== 'online') return;
        const version = services.versionDisponible(i);
        const image = !version && !!services.imagesNeuves?.has(i.id);
        const available = !!version || image;
        // Flaws only go to a service that knows how to show them.
        const advisories = i.manifest.capabilities.accepts.includes('hub.advisories') ? failles?.pourInstance(i, version) || [] : [];
        const notice = available || advisories.length > 0;
        if (!notice && !sent.has(i.id)) return;
        const accounts = i.manifest.accounts;
        const path = accounts?.list?.path === '/api/compte/hub/comptes' ? '/api/compte/hub/update'
          : i.ext_id === 'muxai' ? '/api/hub/update' : i.ext_id === 'vox' ? '/v1/hub/update' : null;
        const tokenKey = i.ext_id === 'vox' ? i.manifest.api?.auth?.localToken : accounts?.tokenKey;
        if (!path || !tokenKey || !i.config[tokenKey]) return;
        const body = notice ? { hub, instance: i.id,
          ...(available ? { version: version || i.version, image, replacement: services.remplacePar(i)?.name || '' } : {}),
          ...(advisories.length ? { advisories } : {}) } : { clear: true };
        try {
          await runtime.request(i, { method: 'POST', path, body }, { tokenKey, brut: true, timeout: 5000 });
          if (notice) sent.add(i.id);
          else sent.delete(i.id);
        } catch (e) {
          log.warn('updates', i.name, e.upstreamStatus || 'unreachable');
        }
      }));
    } finally { running = false; }
  };
}
