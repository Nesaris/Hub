import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSteps, graphs, paletteKey } from '../web/workflow-preview.js';

const block = (id, type = 'out.log', more = {}) => ({ id, type, name: id, params: {}, ...more });
const written = ops => ops.map(o => (o.edge ? `${o.op} ${o.edge.from}:${o.edge.port}>${o.edge.to}` : `${o.op} ${o.id || o.node.id}`));

test('only the workflow steps of a plan that hold a usable graph are drawn', () => {
  const graph = { nodes: [block('a')], edges: [] };
  const plan = { steps: [
    { tool: 'create_workflow', args: { name: 'One', graph } },
    { tool: 'run_action', args: { graph } },
    { tool: 'update_workflow', args: { workflow: 'One', graph: { nodes: [], edges: [] } } },
    { tool: 'update_workflow', args: { workflow: 'One', graph: { nodes: [block('a')] } } },
    { tool: 'create_workflow' },
  ] };
  assert.deepEqual(graphs(plan).map(s => s.args.name), ['One']);
  assert.deepEqual(graphs({}), []);
});

test('a block comes from the palette entry of its type or of its service', () => {
  assert.equal(paletteKey({ type: 'logic.if' }), 'core:logic.if');
  assert.equal(paletteKey({ type: 'trigger.service', instanceId: 'i1', ref: 'container.event' }), 'trg:i1:container.event');
  assert.equal(paletteKey({ type: 'service.action', instanceId: 'i1', ref: 'container.list' }), 'act:i1:container.list');
  for (const n of [null, {}, { type: '' }, { type: 'service.action', ref: 'x' }, { type: 'trigger.service', instanceId: 'i1' }]) assert.equal(paletteKey(n), null);
});

test('a new workflow is built from its triggers, each wire as soon as both ends are there', () => {
  const graph = {
    nodes: [block('end'), block('if', 'logic.if'), block('start', 'trigger.manual'), block('other')],
    edges: [{ from: 'start', to: 'if' }, { from: 'if', port: 'true', to: 'end' }, { from: 'if', port: 'false', to: 'other' }],
  };
  assert.deepEqual(written(buildSteps(graph)), ['add start', 'add if', 'link start:main>if', 'add end', 'link if:true>end', 'add other', 'link if:false>other']);
});

test('holes, doubles, loops and wires to nowhere do not stop the drawing', () => {
  const graph = {
    nodes: [null, { type: 'out.log' }, block('a'), block('a'), block('b')],
    edges: [null, { from: 'a', to: 'b' }, { from: 'a', port: 'main', to: 'b' }, { from: 'b', to: 'a' }, { from: 'a', to: 'a' }, { from: 'a', to: 'gone' }],
  };
  assert.deepEqual(written(buildSteps(graph)), ['add a', 'add b', 'link a:main>b', 'link b:main>a']);
  for (const nothing of [null, {}, { nodes: 'x', edges: 'y' }]) assert.deepEqual(buildSteps(nothing), []);
});

test('a changed workflow only shows what changes', () => {
  const base = {
    nodes: [block('t', 'trigger.manual'), block('a'), block('b'), block('gone')],
    edges: [{ from: 't', to: 'a' }, { from: 'a', to: 'b' }, { from: 'b', to: 'gone' }],
  };
  assert.deepEqual(buildSteps(base, base), []);
  const next = {
    nodes: [block('t', 'trigger.manual'), block('a', 'out.log', { params: { message: 'hi' } }), block('new'), block('b')],
    edges: [{ from: 't', to: 'a' }, { from: 'a', to: 'new' }, { from: 'new', to: 'b' }],
  };
  assert.deepEqual(written(buildSteps(next, base)), ['remove gone', 'unlink a:main>b', 'update a', 'add new', 'link a:main>new', 'link new:main>b']);
  // Same id, another kind of block: it is replaced, not adjusted.
  assert.deepEqual(written(buildSteps({ nodes: [block('a', 'logic.if')], edges: [] }, { nodes: [block('a')], edges: [] })), ['remove a', 'add a']);
});
