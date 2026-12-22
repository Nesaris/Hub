// What a plan proposes for workflows, built in the real editor in front of the
// reader: each block leaves the palette, takes its place, gets its settings and
// its wires. It is a copy. Nothing here saves, tests or turns on anything: only
// « Valider » runs the plan, as the server has stored it.
import { I } from './icons.js';
import { $, $$, html, element, GET, fail, clockOf } from './lib.js';
import { openEditor, recaler } from './editor.js';
import { buildSteps, graphs } from './workflow-preview.js';
import { pause, still, travel } from './pilot.js';

const FAR = 0.6;   // building is never watched from further away than this
const textOf = v => (v === undefined || v === null ? '' : typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v));
const isOn = v => v === true || v === 'true';
const written = (field, v) => (field.type === 'time' ? clockOf(v) || '' : textOf(v));

/* The settings of a block are filled in the inspector's own fields. */
function holds(field, value) {
  if (field.type === 'checkbox') return field.checked === isOn(value);
  if (field.multiple) return [...field.selectedOptions].map(o => o.value).sort().join() === [value].flat().map(String).sort().join();
  return field.value === written(field, value);
}
async function enter(field, value, signal, typed) {
  if (field.type === 'checkbox') field.checked = isOn(value);
  else if (field.tagName === 'SELECT') {
    const wanted = [value].flat().map(String);
    for (const v of wanted) if (![...field.options].some(o => o.value === v)) field.add(new Option(v, v));
    if (field.multiple) for (const o of field.options) o.selected = wanted.includes(o.value);
    else field.value = wanted[0];
  } else {
    const text = written(field, value), steps = typed && !['number', 'time', 'hidden'].includes(field.type) && !still() ? Math.min(12, text.length) : 0;
    for (let i = 1; i < steps && !signal.aborted; i++) {
      field.value = text.slice(0, Math.ceil(text.length * i / steps));
      field.scrollTop = field.scrollHeight;
      await pause(20, signal);
    }
    field.value = text;
  }
  field.dispatchEvent(new Event('change', { bubbles: true }));
}
// What shows a field on screen: its menu for a list, its widget for a hidden one.
const shownBy = field => (field.classList.contains('csel-cache') ? field.nextElementSibling : field.type === 'hidden' ? field.parentElement : field);

/* An interruption usually starts with a press: what was pressed gets its click
   before the page is drawn again. */
const released = () => new Promise(done => {
  const ctl = new AbortController();
  const end = () => { clearTimeout(limit); ctl.abort(); setTimeout(done, 40); };
  const limit = setTimeout(end, 1500);
  for (const e of ['pointerup', 'pointercancel']) window.addEventListener(e, end, { capture: true, signal: ctl.signal });
});

/* What each workflow step of the plan starts from and ends with, laid out
   together so that nothing jumps between the two. */
async function frame(plan) {
  const todo = graphs(plan), frames = [];
  const saved = todo.some(s => s.tool === 'update_workflow') ? await GET('/api/workflows') : [];
  for (const { tool, args, problems = [] } of todo) {
    let name = args.name, base = null;
    if (tool === 'update_workflow') {
      const from = frames.findLast(f => f.name === args.workflow) || saved.find(w => w.name === args.workflow || w.id === args.workflow);
      base = structuredClone(from?.graph) || null;
      name ||= from?.name || args.workflow;
    }
    const ops = buildSteps(structuredClone(args.graph));
    const graph = { nodes: ops.filter(o => o.op === 'add').map(o => o.node), edges: ops.filter(o => o.op === 'link').map(o => o.edge) };
    for (const n of graph.nodes) if (!n.params || typeof n.params !== 'object') n.params = {};
    recaler({ nodes: [...(base?.nodes || []), ...graph.nodes] });
    frames.push({
      name: String(name || 'Workflow'), graph, base,
      problems: problems.map(message => ({ message, node: graph.nodes.find(n => n.name && message.startsWith(`${n.name} `))?.id })),
    });
  }
  return frames;
}

/**
 * Opens the draft of a plan in the editor.
 * @param o.plan     the assistant's answer
 * @param o.live     start empty, ready for play()
 * @param o.from     the graph already on screen, when this plan revises it
 * @param o.lock     why this reader cannot approve it, or ''
 * @param o.line     draws one step of the plan, as the conversation does
 * @param o.approve, o.refuse, o.replay  what the buttons do
 * @param o.correct  asks the assistant for a correction, in words
 */
export async function openDraft(stage, app, o) {
  let plan = o.plan, at = 0, busy = false;
  const frames = await frame(plan);
  const wide = () => stage.clientWidth > 760;
  const note = element(html`<div class="ed-note"><span class="itile sm ink">${I('sparkle', 13)}</span><span class="grow" role="status"></span></div>`);
  const say = text => { note.lastElementChild.textContent = text; };
  const made = () => plan.results?.map(r => r.result?.workflow || r.result?.updated).find(Boolean);
  const wrong = () => plan.steps.flatMap(s => s.problems || []);

  const ed = await openEditor(stage, null, app, {
    workflow: { name: frames[0].name, origin: 'IA', enabled: false, graph: { nodes: [], edges: [] }, problems: [] },
    note: () => note,
    tools: E => (E.building ? '' : html`<button class="btn sm" id="dSteps" aria-label="Étapes du plan" aria-expanded=${String(E.panel === 'steps')}>${I('logs', 14)}<span class="etiq">Étapes</span></button>
      <button class="btn sm" id="dReplay" aria-label="Revoir la construction">${I('play', 13)}<span class="etiq">Revoir</span></button>`),
    actions: E => (E.building ? html`<button class="btn sm" id="dAll">Tout afficher</button>`
      : plan.status === 'proposed' ? html`<button class="btn sm" id="dNo" disabled=${busy}>Refuser</button>${wrong().length
        ? html`<button class="btn solid sm" id="dFix" disabled=${busy}>${I('sparkle', 13)}Faire corriger</button>`
        : html`<button class="btn solid sm" id="dOk" disabled=${busy || !!o.lock}>${I('check', 13)}Valider</button>`}`
      : made() ? html`<button class="btn solid sm" id="dOpen">Ouvrir le workflow</button>` : ''),
    panel: E => (E.panel === 'steps' ? html`<aside class="insp2 ${E.calm ? 'calme' : ''}">
      <header><span class="itile ink">${I('sparkle')}</span><div class="grow"><h2>Plan de l’assistant</h2><p>${plan.steps.length} étape${plan.steps.length > 1 ? 's' : ''}</p></div><button class="ghost" id="dShut" aria-label="Fermer">${I('x', 14)}</button></header>
      <div class="bd ed-plan">
        ${frames.length > 1 ? html`<div class="views">${frames.map((f, i) => html`<button class="view ${i === at ? 'on' : ''}" data-frame=${i} aria-pressed=${String(i === at)}>${f.name}</button>`)}</div>` : ''}
        <ol class="steps2">${plan.steps.map((s, i) => o.line(s, i, plan.results?.find(r => r.step === i)))}</ol>
        <p class="hint">Clique sur un bloc pour lire ses réglages.</p>
      </div></aside>` : ''),
    bind: E => {
      const on = (id, fn) => { const b = $('#' + id, stage); if (b) b.onclick = fn; };
      on('dSteps', () => { E.panel = E.panel === 'steps' && !E.sel ? null : 'steps'; E.sel = null; ed.render(); });
      on('dShut', () => { E.panel = null; ed.render(); });
      on('dReplay', o.replay);
      on('dOpen', () => app.go('editor', made()));
      on('dNo', () => act(o.refuse));
      on('dFix', () => o.correct(`Corrige ta proposition : ${wrong().join(' ; ')}`));
      on('dOk', () => { say('Exécution du plan…'); act(o.approve); });
      $$('[data-frame]', stage).forEach(b => { b.onclick = () => show(Number(b.dataset.frame)); });
    },
  });
  if (!stage.isConnected) return null;   // the reader went elsewhere meanwhile
  const { E, render } = ed;

  async function act(fn) {
    busy = true; render();
    try { await fn(); } catch (e) { fail(e); }
    busy = false;
    if (stage.isConnected) { describe(); render(); }
  }
  function describe() {
    const [first, ...others] = wrong();
    say(plan.status === 'done' ? 'Déjà enregistré par l’assistant : voici ce qu’il a fait.'
      : plan.status !== 'proposed' ? 'Ce plan n’a pas abouti : le détail est dans les étapes.'
      : first ? `À corriger avant de valider : ${first}${others.length ? ` (+${others.length})` : ''}`
      : o.lock || 'Proposition de l’assistant : rien n’est enregistré avant « Valider ».');
    note.classList.toggle('alerte', plan.status !== 'done' && (plan.status !== 'proposed' || !!first));
  }

  /* The whole draft at once: at the end, after an interruption, or without
     the show. */
  function show(i) {
    at = i;
    Object.assign(E, { name: frames[i].name, graph: structuredClone(frames[i].graph), problems: frames[i].problems, building: false, ghost: null, arm: null, sel: null, palOpen: false, panel: wide() ? 'steps' : null });
    describe();
    render();
    ed.cadrer();
  }

  // The workflow as it was, or an empty plan. Blocks that stay are already where they will be.
  function begin(i, base) {
    const { name, graph } = frames[i];
    at = i;
    const place = new Map(graph.nodes.map(n => [n.id, n]));
    const nodes = (base?.nodes || []).map(n => ({ ...structuredClone(n), x: place.get(n.id)?.x ?? n.x, y: place.get(n.id)?.y ?? n.y }));
    Object.assign(E, { name, graph: { nodes, edges: structuredClone(base?.edges || []) }, problems: [], building: true, ghost: null, arm: null, sel: null, panel: null, palOpen: wide() });
    note.classList.remove('alerte');
    say('Préparation du plan de travail…');
    render();
    // Close enough to read a block, far enough to see the one that follows it.
    const near = Math.max(FAR, Math.min(1, (stage.clientWidth - (wide() ? 340 : 48)) / 540));
    ed.fit([...nodes, ...graph.nodes], nodes.length ? FAR : near, near);
  }

  const node = id => E.graph.nodes.find(n => n.id === id);
  const block = id => $(`[data-node="${CSS.escape(id)}"] .nh`, stage);

  /* Bring blocks into the part of the plan the panels leave free. */
  async function reveal(blocks, signal, panel = false) {
    const c = $('#cvw', stage), from = [c.scrollLeft, c.scrollTop], to = ed.vers(blocks, panel);
    if (!to) return;
    for (let i = 1, n = still() ? 1 : 18; i <= n && !signal.aborted; i++) {
      const t = 1 - (1 - i / n) ** 3;
      c.scrollTo(from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t);
      if (i < n) await pause(16, signal);
    }
  }

  // The fields on screen are filled one after the other; the block then takes
  // everything the plan gives it, the settings nobody saw included.
  async function fill(n, wanted, { signal, go, beat, fields }) {
    const title = $('#nodeName', stage);
    if (title && title.value !== wanted.name && await go(title, { scroll: true })) { fields--; await enter(title, wanted.name, signal, true); }
    for (const field of $$('#nodeForm [data-key]', stage)) {
      const { key } = field.dataset;
      if (signal.aborted) return;
      if (!Object.hasOwn(wanted.params, key) || holds(field, wanted.params[key])) continue;
      const seen = fields > 0 && await go(shownBy(field), { scroll: true });
      if (seen) fields--;
      await enter(field, wanted.params[key], signal, seen);
      if (seen) await beat(80);
    }
    if (signal.aborted) return;
    Object.assign(n, structuredClone(wanted));
    render();
    await beat(220);
  }

  async function build(i, signal, base) {
    begin(i, base);
    const { graph } = frames[i], ops = buildSteps(graph, base);
    // The longer the plan, the quicker the hand and the fewer the fields filled one by one.
    const pace = Math.max(0.45, Math.min(1, 12 / ops.length));
    const beat = ms => pause(ms * pace, signal);
    const go = (el, o) => travel(el, signal, { click: true, scroll: false, pace, ...o });
    const hand = { signal, go, beat, fields: Math.round(4 * pace) };
    const blocks = ops.filter(op => op.op === 'add' || op.op === 'update').length;
    let done = 0;
    await beat(350);
    for (const { op, id, node: wanted, edge, key } of ops) {
      if (signal.aborted) return;
      if (E.sel) { E.sel = null; render(); }
      if (op === 'add') {
        const d = ed.defOf(wanted), title = wanted.name || d.name;
        say(`${++done}/${blocks} · J’ajoute « ${title} »`);
        await go(ed.source(key), { scroll: true });
        if (signal.aborted) return;   // drawing now would swallow the press that stopped it
        E.ghost = wanted; render();
        await reveal([wanted], signal, true);
        await go($('#edGhost .nh', stage), { label: d.name });
        if (signal.aborted) return;
        const n = { ...structuredClone(wanted), name: title };
        if (wide()) Object.assign(n, { name: ed.uniqueName(d.name), params: {} });
        E.graph.nodes.push(n);
        Object.assign(E, { ghost: null, fresh: n.id, sel: wide() ? n.id : null });
        render();
        await beat(240);
        if (wide()) await fill(n, { ...wanted, name: title }, hand);
      } else if (op === 'update') {
        const n = node(wanted.id), title = wanted.name || n.name;
        say(`${++done}/${blocks} · Je règle « ${title} »`);
        await reveal([n], signal, true);
        await go(block(n.id));
        if (signal.aborted) return;
        if (wide()) {
          E.sel = n.id; render();
          await beat(240);
          await fill(n, { ...wanted, name: title }, hand);
        } else { Object.assign(n, structuredClone(wanted), { name: title }); E.fresh = n.id; render(); await beat(240); }
      } else if (op === 'link') {
        const { from, port, to } = edge;
        say(`Je relie « ${node(from).name} » à « ${node(to).name} »`);
        await reveal([node(from), node(to)], signal);
        if (await go($(`[data-out="${CSS.escape(from)}"][data-port="${CSS.escape(port)}"]`, stage))) {
          E.arm = { node: from, port }; render();
          await go($(`[data-in="${CSS.escape(to)}"]`, stage));
        }
        if (signal.aborted) return;
        E.arm = null;
        E.traced = E.graph.edges.push(edge) - 1;
        render();
        await beat(260);
      } else if (op === 'unlink') {
        const n = E.graph.edges.findIndex(e => e.from === edge.from && e.to === edge.to && (e.port || 'main') === edge.port);
        if (n < 0) continue;
        say(`Je retire le lien de « ${node(edge.from).name} » à « ${node(edge.to).name} »`);
        await reveal([node(edge.from), node(edge.to)], signal);
        await go($(`path.hit[data-edge="${n}"]`, stage));
        if (signal.aborted) return;
        E.graph.edges.splice(n, 1); render();
        await beat(200);
      } else {
        say(`Je retire « ${node(id).name} »`);
        await reveal([node(id)], signal);
        await go(block(id));
        if (signal.aborted) return;
        E.graph.nodes = E.graph.nodes.filter(n => n.id !== id);
        E.graph.edges = E.graph.edges.filter(e => e.from !== id && e.to !== id);
        render();
        await beat(200);
      }
    }
    if (signal.aborted) return;
    if (E.sel) { E.sel = null; render(); }
    await beat(500);
  }

  // Watched the first time, a revised plan starts from what is already on screen.
  let from = o.live && o.from || null;
  if (o.live) begin(0, from || frames[0].base); else show(0);
  return {
    /** What is on screen, for the plan that revises this one. */
    shown: () => structuredClone(frames[at].graph),
    /** Builds every workflow of the plan, then leaves the cursor on the decision, which stays the reader's. */
    async play(signal) {
      for (let i = 0; i < frames.length && !signal.aborted; i++) await build(i, signal, !i && from || frames[i].base);
      from = null;
      if (signal.aborted && /pointerdown|touchstart/.test(signal.reason)) await released();
      if (!stage.isConnected) return;
      show(at);
      if (!(await travel($('#dOk', stage) || $('#dFix', stage) || $('#dOpen', stage), signal))) return;
      await pause(1400, signal);
    },
    /** The plan was run from the conversation, or failed: show where it stands. */
    settle(p) { plan = p; describe(); E.panel = 'steps'; E.sel = null; render(); },
  };
}
