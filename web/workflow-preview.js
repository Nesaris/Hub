// What a plan proposes for workflows, and the order in which the assistant
// shows it being built in the editor. Pure data: nothing here touches the page
// or the workflow API.
export function graphs(plan) {
  return (plan.steps || []).filter(s => ['create_workflow', 'update_workflow'].includes(s.tool)
    && Array.isArray(s.args?.graph?.nodes) && s.args.graph.nodes.length && Array.isArray(s.args.graph.edges));
}

const port = e => (typeof e.port === 'string' && e.port ? e.port : 'main');
const edgeKey = e => [e.from, port(e), e.to].join('\u0000');
const sameBlock = (a, b) => a.type === b.type && (a.instanceId || '') === (b.instanceId || '') && (a.ref || '') === (b.ref || '');
const sameSettings = (a, b) => (a.name || '') === (b.name || '') && JSON.stringify(a.params || {}) === JSON.stringify(b.params || {});

// The palette entry a block comes from; null when the palette has none.
export function paletteKey(n) {
  if (typeof n?.type !== 'string' || !n.type) return null;
  if (n.type === 'trigger.service' || n.type === 'service.action')
    return n.instanceId && n.ref ? `${n.type === 'trigger.service' ? 'trg' : 'act'}:${n.instanceId}:${n.ref}` : null;
  return `core:${n.type}`;
}

/* The gestures that turn `base` (the workflow as it is, or nothing) into
   `graph`, in the order a person would make them: take away what goes, then
   place each block from the triggers onwards and wire it as soon as both ends
   are there. Blocks without a usable id and wires to nowhere are left out. */
export function buildSteps(graph, base = null) {
  const nodes = [];
  const byId = new Map();
  for (const n of Array.isArray(graph?.nodes) ? graph.nodes : []) {
    if (!n || typeof n.id !== 'string' || !n.id || byId.has(n.id)) continue;
    byId.set(n.id, n); nodes.push(n);
  }
  const edges = [];
  const wanted = new Set();
  for (const e of Array.isArray(graph?.edges) ? graph.edges : []) {
    if (!e || !byId.has(e.from) || !byId.has(e.to) || e.from === e.to || wanted.has(edgeKey(e))) continue;
    wanted.add(edgeKey(e)); edges.push({ from: e.from, port: port(e), to: e.to });
  }

  const ops = [];
  const before = new Map((Array.isArray(base?.nodes) ? base.nodes : []).filter(n => n && typeof n.id === 'string').map(n => [n.id, n]));
  const present = new Set();
  for (const [id, old] of before) {
    const next = byId.get(id);
    if (next && sameBlock(old, next)) present.add(id); else ops.push({ op: 'remove', id });
  }
  const drawn = new Set();
  for (const e of Array.isArray(base?.edges) ? base.edges : []) {
    if (!e || !present.has(e.from) || !present.has(e.to)) continue;
    if (wanted.has(edgeKey(e))) drawn.add(edgeKey(e));
    else ops.push({ op: 'unlink', edge: { from: e.from, port: port(e), to: e.to } });
  }

  // From the blocks nothing leads to, following the wires; a loop with no
  // entry keeps the order of the plan.
  const order = [], seen = new Set();
  const entered = new Set(edges.map(e => e.to));
  const walk = start => {
    const queue = [start];
    while (queue.length) {
      const n = queue.shift();
      if (seen.has(n.id)) continue;
      seen.add(n.id); order.push(n);
      for (const e of edges) if (e.from === n.id && !seen.has(e.to)) queue.push(byId.get(e.to));
    }
  };
  for (const n of nodes) if (!entered.has(n.id)) walk(n);
  for (const n of nodes) walk(n);

  for (const n of order) {
    if (!present.has(n.id)) { ops.push({ op: 'add', node: n, key: paletteKey(n) }); present.add(n.id); }
    else if (!sameSettings(before.get(n.id), n)) ops.push({ op: 'update', node: n });
    for (const e of edges) {
      if (drawn.has(edgeKey(e)) || !present.has(e.from) || !present.has(e.to)) continue;
      drawn.add(edgeKey(e)); ops.push({ op: 'link', edge: e });
    }
  }
  return ops;
}
