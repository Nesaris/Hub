// Preview the exact graph proposed by the agent, without calling the workflow API.
export function graphs(plan) {
  return (plan.steps || []).filter(s => ['create_workflow', 'update_workflow'].includes(s.tool)
    && Array.isArray(s.args?.graph?.nodes) && s.args.graph.nodes.length && Array.isArray(s.args.graph.edges));
}

export function drawPlan(host, plan) {
  const steps = graphs(plan);
  if (!steps.length) return;
  const section = document.createElement('section');
  section.className = 'card';
  section.style.padding = '14px';
  const title = document.createElement('strong'), status = document.createElement('p');
  status.setAttribute('role', 'status');
  const skip = document.createElement('button');
  skip.className = 'btn sm';
  skip.textContent = 'Afficher tout';
  section.append(title, status, skip);
  host.prepend(section);
  let version = 0;
  function show(step) {
    const current = ++version;
    section.querySelector('.graph-preview')?.remove();
    const { nodes, edges } = step.args.graph;
    title.textContent = 'Aperçu · ' + (step.args.name || step.args.workflow || 'Workflow');
    const canvas = document.createElement('div');
    canvas.className = 'graph-preview';
    canvas.style.cssText = 'overflow:auto;max-height:48vh;margin:12px 0';
    section.append(canvas);
    const make = (name, attrs) => {
      const el = document.createElementNS('http://www.w3.org/2000/svg', name);
      for (const [k,v] of Object.entries(attrs)) el.setAttribute(k, v);
      return el;
    };
    const points = new Map(), used = new Set();
    nodes.forEach((n, i) => {
      if (!n) return;
      const x = Number.isFinite(n.x) ? n.x : (i % 4) * 260;
      let y = Number.isFinite(n.y) ? n.y : Math.floor(i / 4) * 130;
      while (used.has(x + ':' + y)) y += 130;
      used.add(x + ':' + y);
      points.set(n.id, { x, y });
    });
    const coords = [...points.values()];
    if (!coords.length) return;
    const xs = coords.map(p => p.x), ys = coords.map(p => p.y);
    const left = Math.min(...xs) - 25, top = Math.min(...ys) - 20;
    const width = Math.max(...xs) - left + 240, height = Math.max(...ys) - top + 110;
    const svg = make('svg', { viewBox: [left, top, width, height].join(' '), width, height, role: 'img', 'aria-label': title.textContent });
    canvas.append(svg);
    const jobs = [];
    for (const n of nodes) {
      if (!n) continue;
      const {x,y} = points.get(n.id);
      const label = String(n.name || n.label || n.type || n.id);
      const group = make('g', { transform: 'translate(' + x + ' ' + y + ')' });
      group.append(make('rect', { width: 202, height: 82, rx: 12, stroke: 'var(--accent)', fill: 'var(--surface)' }));
      const lines = [label, String(n.type || ''), Object.keys(n.config || n.params || {}).join(', ')];
      lines.forEach((line,i) => {
        const text = make('text', { x: 10, y: 23 + i * 22, fill: 'var(--ink)', 'font-size': i ? 11 : 13 });
        text.textContent = line.length > 25 ? line.slice(0,24) + '…' : line;
        group.append(text);
      });
      jobs.push([group, label]);
    }
    let missing = 0;
    for (const edge of edges) {
      const a = points.get(edge?.from), b = points.get(edge?.to);
      if (!a || !b) { missing++; continue; }
      const x = a.x + 202, y = a.y + 41, end = b.y + 41;
      const path = make('path', { d: `M${x} ${y} C${x+48} ${y} ${b.x-48} ${end} ${b.x} ${end} m-7 -5 l7 5 -7 5`, fill:'none', stroke:'var(--accent)', 'stroke-width': 2 });
      jobs.push([path, [edge.from, edge.port, edge.to].filter(Boolean).join(' → ')]);
    }
    let i = 0, timer;
    const tick = (all = false) => {
      if (current !== version || !section.isConnected) return;
      do {
        const [el, label] = jobs[i++];
        svg.append(el);
        status.textContent = i + ' / ' + jobs.length + ' · ' + label;
        if (!all) {
          const box = el.getBBox();
          canvas.scrollLeft = box.x - left - 12;
          canvas.scrollTop = box.y - top - 12;
          el.animate([{opacity:0},{opacity:1}], {duration:300});
        }
      } while (all && i < jobs.length);
      if (i < jobs.length) timer = setTimeout(tick, 480);
      else {
        skip.hidden = true;
        status.textContent = nodes.length + ' blocs · ' + (edges.length - missing) + ' liaisons' +
          (missing ? ' · ' + missing + ' liaison(s) invalide(s)' : '') + (plan.status === 'proposed' ? ' · En attente de validation' : '');
        canvas.scrollLeft = canvas.scrollTop = 0;
      }
    };
    skip.hidden = false;
    skip.onclick = () => { clearTimeout(timer); if (i < jobs.length) tick(true); };
    tick(matchMedia('(prefers-reduced-motion: reduce)').matches);
  }
  if (steps.length > 1) steps.forEach((step,i) => {
    const button = document.createElement('button');
    button.className = 'btn sm';
    button.textContent = 'Workflow ' + (i + 1);
    button.onclick = () => show(step);
    section.append(button);
  });
  show(steps[0]);
}
