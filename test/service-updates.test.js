import { test } from 'node:test';
import assert from 'node:assert/strict';
import { serviceUpdates, hubOrigin } from '../server/service-updates.js';

test('Use the published Hub or its browser address, never an internal container port when remapped', () => {
  const options = { config: { publicUrl: 'http://hub:8100', port: 8100 }, tls: true, env: { HUB_BIND_PORT: '9999' } };
  assert.equal(hubOrigin(options), 'https://hub:9999');
  options.config.uiOrigin = 'https://portal.example.org/';
  assert.equal(hubOrigin(options), 'https://portal.example.org');
  options.connexions = { publications: () => ({ 'le-hub': 'https://hub.example.org/' }) };
  assert.equal(hubOrigin(options), 'https://hub.example.org');
});

test('Notify only the matching managed service, renew, then clear when no longer available', async () => {
  const instance = {
    id: 'i_demo', name: 'demo', mode: 'compose', status: 'online', version: '1.0.0', config: { ADMIN: true },
    manifest: { accounts: { list: { path: '/api/compte/hub/comptes' }, tokenKey: 'ADMIN' },
      capabilities: { accepts: ['hub.updates'] } },
  };
  const services = {
    list: () => [instance, { ...instance, mode: 'remote' }, { ...instance, manifest: {} }, { ...instance, config: {} }],
    versionDisponible: () => '1.1.0', remplacePar: () => null, imagesNeuves: new Set(),
  };
  const calls = [];
  const notify = serviceUpdates({ services, runtime: { request: async (...args) => calls.push(args) },
    config: { publicUrl: 'https://hub.example.org' }, env: {} });
  await notify();
  assert.equal(calls.length, 1);
  const [target, req, opts] = calls[0];
  assert.equal(target, instance);
  assert.equal(req.method, 'POST');
  assert.equal(req.path, '/api/compte/hub/update');
  assert.equal(opts.tokenKey, 'ADMIN');
  assert.equal(opts.brut, true);
  assert.deepEqual(req.body, { instance: 'i_demo', hub: 'https://hub.example.org', version: '1.1.0', image: false, replacement: '' });
  await notify();
  assert.equal(calls.length, 2);
  services.versionDisponible = () => null;
  await notify();
  await notify();
  assert.equal(calls.length, 3);
  assert.deepEqual(calls.at(-1)[1].body, { clear: true });
  services.imagesNeuves.add(instance.id);
  await notify();
  assert.equal(calls.at(-1)[1].body.image, true);
  instance.ext_id = 'muxai';
  instance.manifest.accounts.list.path = '/api/hub/comptes';
  await notify();
  assert.equal(calls.at(-1)[1].path, '/api/hub/update');
  instance.ext_id = 'vox';
  delete instance.manifest.accounts;
  instance.manifest.api = { auth: { localToken: 'ADMIN' } };
  await notify();
  assert.equal(calls.at(-1)[1].path, '/v1/hub/update');
});
