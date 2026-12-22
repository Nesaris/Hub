// A Hub reduced to its workflows, for the tests of what it builds from a plain
// sentence: services with their events, actions and measures, places to write to,
// and a store that accepts or refuses the graphs as the real one does.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.HUB_LOG_LEVEL = 'error';
const { openDb } = await import('../server/db/index.js');
const { WorkflowStore } = await import('../server/workflows/store.js');
const { automate } = await import('../server/ai/automations.js');

const evt = (id, name, sample) => ({ id, name, sample, delivery: { type: 'poll', interval: '1m', request: { method: 'GET', path: `/${id}` }, items: '$', dedupeKey: '$.id' } });
const act = (id, name, risk = 'reversible', ...keys) => ({ id, name, risk, request: { method: 'POST', path: `/${id}` }, params: keys.map(k => ({ key: k.replace('*', ''), label: k.replace('*', ''), type: 'string', ...(k.endsWith('*') ? { required: true } : {}) })) });
const gauge = (id, name, unit) => ({ id, name, kind: 'gauge', ...(unit ? { unit } : {}), interval: '1m' });
const alert = { id: 'a1', severity: 'high', message: 'Unknown device', deviceId: 'd1', deviceIp: '192.0.2.7' };
export const SERVICES = [
  ['map', 'MapMyLAN', 'mapmylan', [evt('alert.new', 'Nouvelle alerte', alert), evt('device.new', 'Nouvel appareil', { id: 'd1', hostname: 'cam', ip: '192.0.2.7', mac: 'AA:BB:CC:00:11:22', vendor: 'Acme' }), evt('scan.complete', 'Scan terminé', { subnet: '192.0.2.0/24', hostsFound: 4 })],
    [act('scan', 'Lancer un scan'), act('device.deep-scan', 'Scan approfondi', 'reversible', 'deviceId*'), act('device.quarantine', 'Mettre en quarantaine', 'destructive', 'deviceId*', 'reason')], [gauge('host.cpu', 'CPU', '%'), gauge('health.score', 'Score de santé du réseau', '/100')]],
  ['vig', 'VIGIE', 'vigie', [evt('alert.new', 'Alerte de sécurité', { id: 'v1', gravite: 'eleve', titre: 'Port', texte: 'Open port', sujet: 'nas' }), evt('intrusion.detected', 'Intrusion détectée', { id: 'v2', gravite: 'critique', titre: 'Intrusion', sujet: 'cam' })],
    [act('audit.run', 'Lancer un audit'), act('ip.block', 'Bloquer une adresse', 'reversible', 'ip*')], []],
  ['mail', 'Nesmail', 'nesmail', [evt('ticket.created', 'Ticket créé', { id: 1, subject: 'Printer', urgency: 'crit', service: 'IT' })], [act('ticket.create', 'Créer un ticket', 'reversible', 'subject*', 'service')], [gauge('open', 'Tickets ouverts')]],
].map(([id, name, ext_id, triggers, actions, probes]) => ({ id, name, ext_id, status: 'online', manifest: { id: ext_id, name, install: {}, triggers, actions, probes } }));
const place = (service, type, compte, params) => ({ service, compte, canal: `${service[0].toUpperCase()}${service.slice(1)} (${compte})`, pret: true, noeud: { type, params } });
export const ALERTS = place('telegram', 'out.telegram', 'Alerts', { token: '{{ $vars.TG_TOKEN }}', chat: '{{ $vars.TG_CHAT }}' });
export const FAMILY = place('telegram', 'out.telegram', 'Family', { token: '{{ $vars.TG2_TOKEN }}', chat: '{{ $vars.TG2_CHAT }}' });
export const TEAM = place('discord', 'out.discord', 'Team', { webhook: '{{ $vars.DISCORD_HOOK }}' });

/** A Hub reduced to its workflows: `ask` answers as the assistant does, `approve` does what it proposed. */
function hub({ channels = [ALERTS], services = SERVICES, builtIn = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'automations-')), db = openDb(path.join(dir, 'h.db'));
  const vault = { seal: v => 'v1:' + v, open: v => String(v).replace(/^v1:/, ''), sealFields: c => c };
  const store = new WorkflowStore({ db, vault, audit: { write() {} }, bus: new EventEmitter(), services: { get: id => services.find(x => x.id === id), list: () => services, configOf: () => ({}) } });
  store.attach({ triggers: { activate: async () => {}, deactivate: async () => {}, refresh: async () => {}, status: () => [] } });
  const world = () => ({ services, channels, fallback: '', builtIn, workflows: store.list().map(({ id, name, enabled, graph }) => ({ id, name, enabled: !!enabled, graph })),
    freeName: name => store.nomLibre(name), raw: id => store.get(id, { reveal: true }).graph, ready: graph => !store.validate(graph, { forEnable: true }).length, advise: options => options.map((c, i) => ({ canal: c.canal, recommande: !i, pourquoi: '' })), report: () => ({ text: '✅' }) });
  const h = { store, world, last: null, done: () => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
  const byName = name => store.list().find(w => w.name === name);
  h.ask = text => { const a = automate(text, world(), h.last?.automatisation || null); h.last = a; return a; };
  h.approve = async (answer = h.last) => {
    for (const { tool, args } of answer.steps) {
      if (tool === 'create_workflow') store.create({ name: args.name, graph: structuredClone(args.graph) }, 'test');
      else if (tool === 'enable_workflow' || tool === 'disable_workflow') await store.setEnabled(byName(args.workflow).id, tool === 'enable_workflow', 'test');
      else if (tool === 'update_workflow') await store.update(byName(args.workflow).id, { ...(args.name ? { name: args.name } : {}), graph: structuredClone(args.graph) }, 'test');
      else assert.fail(`unexpected ${tool}`);
    }
    return store.list().map(w => `${w.name}${w.enabled ? '' : ' (off)'}`);
  };
  return h;
}
export const using = async (options, run) => { const h = hub(options); try { await run(h); } finally { h.done(); } };
export const graphOf = a => a?.steps?.find(s => s.args.graph)?.args.graph;
/** « trigger.cron > data.hub > out.telegram »: the chain that ends at each last block. */
export const chains = graph => {
  const from = id => graph.edges.filter(e => e.from === id), kind = n => (n.type === 'service.action' ? n.ref : n.type.replace(/^(trigger|logic|out|data)\./, ''));
  const walk = n => { const next = from(n.id); return next.length ? next.flatMap(e => walk(graph.nodes.find(x => x.id === e.to)).map(t => `${kind(n)}${e.port === 'main' ? '' : `.${e.port}`} > ${t}`)) : [kind(n)]; };
  return graph.nodes.filter(n => n.type.startsWith('trigger.')).flatMap(walk);
};
export const find = (graph, type) => graph.nodes.find(n => n.type === type);
