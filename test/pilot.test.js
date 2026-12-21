import { test } from 'node:test';
import assert from 'node:assert/strict';
import { destinations, selectRows } from '../web/pilot.js';

const services = [
  { id: 'one', name: 'MapMyLAN', status: 'offline', mode: 'compose' },
  { id: 'two', name: 'Vox', status: 'online', mode: 'remote' },
  { id: 'three', name: 'Oracle', status: 'installing', mode: 'compose' },
];
test('filter current inventory by deployment, status and name', () => {
  const rows = request => selectRows(services, destinations({ request })[0]).map(r => r.id);
  assert.deepEqual(rows('conteneurs hors ligne'), ['one']);
  assert.deepEqual(rows('services distants'), ['two']);
  assert.deepEqual(rows('services Docker'), ['one', 'three']);
  assert.deepEqual(rows('état du service MapMyLAN'), ['one']);
  assert.deepEqual(rows('service Vox hors ligne'), []);
  assert.equal(destinations({ request: 'Logs de MapMyLAN' }, ['MapMyLAN'])[0].page, 'ext');
  assert.deepEqual(destinations({ request: 'vocal' }, ['cal']), []);
});
test('plan destinations use validated IDs, ignore arbitrary selectors and group steps', () => {
  const routes = destinations({ steps: [
    { tool: 'hub', args: { action: 'POST /api/instances/two/redeploy' } },
    { tool: 'run_action', args: { instance: 'missing' } },
    { tool: 'disable_workflow', args: { workflow: 'Daily' } },
    { tool: 'hub', args: { action: 'POST /api/unknown', selector: '#logout' } },
  ] });
  assert.deepEqual(routes.map(x => x.page), ['ext', 'wf']);
  assert.deepEqual(selectRows(services, routes[0]), [services[1]]);
  assert.deepEqual(selectRows([{ name: 'Other' }], routes[1]), []);
});
test('workflow state, SMTP settings and unrelated chat', () => {
  const list = [{ enabled: false }, { enabled: true }];
  for (const [q, i] of [['workflows désactivés', 0], ['workflows actifs', 1]])
    assert.deepEqual(selectRows(list, destinations({ request: q })[0]), [list[i]]);
  assert.equal(destinations({ request: 'Mes réglages SMTP' })[0].page, 'settings');
  assert.deepEqual(destinations({ request: 'Bonjour' }), []);
});
