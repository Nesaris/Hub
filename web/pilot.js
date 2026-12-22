// Only known Hub views and local DOM targets. Never execute a plan during replay.
const norm = v => String(v || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const pages = [
  ['users', /comptes? (des? )?services?/],
  ['wf', /workflow|automatisation|scenario/],
  ['probes', /sonde|probe|metrique/],
  ['ia', /modele|ollama|fournisseur ia|connexion ia/],
  ['theme', /theme|apparence|gamme/],
  ['settings', /smtp|courriel|telegram|coupure|exposition|variable|reglages du hub|parametres du hub/],
  ['conn', /connexion|tunnel|domaine/], ['liens', /liens entre|dependance/],
  ['ext', /service|extension|conteneur|docker|container|hors[- ]ligne|en panne|offline|redeploi|redemarr|mise[s]? a jour|catalogue/],
  ['journal', /journal|historique|logs/], ['settings', /reglage|parametre|settings/],
  ['comptes', /compte/],
  ['securite', /securite|double facteur/], ['dash', /vue d.ensemble|tableau de bord|resume du hub/],
];
export function destinations(p, services = []) {
  const q = norm(p.request);
  const out = [];
  function add(page, ref, catalog = false) {
    let d = out.find(x => x.page === page && x.catalog === catalog);
    if (!d) { d = { page, q, catalog, refs: [] }; out.push(d); }
    if (typeof ref === 'string' && ref && ref !== ':id') d.refs.push(norm(ref));
  }
  /* An answer the Hub wrote itself says what it speaks of. Guessed from the
     words of the request, « lequel j'utilise ? » would open another page. */
  if (!p.steps?.length && (p.view !== undefined || p.choix)) {
    const { page, ref } = p.view || {};
    if (page === 'secrets' || pages.some(([known]) => known === page)) for (const one of [ref ?? ''].flat()) add(page, one);
    return out;
  }
  for (const step of p.steps || []) {
    const a = step.args || {};
    const path = String(a.action || '').match(/\/api\/([\w-]+)(?:\/([^/?\s]+))?/);
    if (step.tool === 'install_extension') add('ext', a.extId, true);
    else if (/workflow/.test(step.tool) || path?.[1] === 'workflows') add('wf', a.workflow || a.name || path?.[2]);
    else if (path?.[1] === 'instances' || a.instance) add('ext', a.instance || path?.[2]);
    else if (step.tool === 'exposer') add('conn');
    else if (path) {
      const page = new Map([['ai','ia'],['probes','probes'],['variables','settings'],['courriel','settings'],['bots-ia','settings'],['alertes','settings'],['exposition','settings'],['coupure','settings'],['theme','theme'],['journal','journal']]).get(path[1]);
      if (page) add(page);
    }
  }
  if (!out.length) {
    const explicit = pages.find(([, re]) => re.test(q))?.[0];
    const named = services.some(name => name.length >= 3 && words(q).includes(words(norm(name))));
    const page = named && (!explicit || explicit === 'journal') ? 'ext' : explicit;
    if (page) add(page, null, page === 'ext' && /catalogue|installer /.test(q));
  }
  return out;
}

const words = s => ' ' + s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ';
export function selectRows(rows, d) {
  if (!d) return rows;
  const names = r => [r.id, r.name, r.extId, r.ext?.name].filter(Boolean).map(norm);
  if (d.refs.length) return rows.filter(r => names(r).some(n => d.refs.includes(n)));
  const q = words(d.q);
  const specific = rows.filter(r => names(r).some(n => n.length >= 3 && q.includes(words(n))));
  return (specific.length ? specific : rows).filter(r => {
    if (d.page === 'wf') {
      if (/desactiv|inactif|disabled|en pause/.test(d.q)) return !r.enabled;
      if (/\b(actifs?|actives?|enabled)\b/.test(d.q)) return r.enabled;
      return true;
    }
    if (!specific.length && /conteneur|docker|container/.test(d.q) && r.mode !== 'compose') return false;
    if (/distant|remote/.test(d.q) && r.mode !== 'remote') return false;
    if (/hors[- ]ligne|offline|en panne|indisponible/.test(d.q)) return r.status === 'offline';
    if (/en ligne|online/.test(d.q)) return r.status === 'online';
    if (/a mettre a jour|mises? a jour/.test(d.q)) return !!r.miseAJour;
    return true;
  });
}

export function point(el) {
  if (!el?.isConnected || document.hidden || el.closest('[hidden],[inert],:disabled,[aria-disabled=true],[aria-hidden=true]')) return null;
  if (el.checkVisibility && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null;
  let x, y;
  if (el.getTotalLength) {
    // A drawn line: the middle of its box is usually beside it.
    const m = el.getScreenCTM(), p = el.getPointAtLength(el.getTotalLength() / 2);
    if (!m) return null;
    x = Math.round(m.a * p.x + m.c * p.y + m.e); y = Math.round(m.b * p.x + m.d * p.y + m.f);
  } else {
    const r = el.getBoundingClientRect();
    x = Math.round(r.left + Math.min(64, r.width / 2)); y = Math.round(r.top + r.height / 2);
  }
  return el.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
}

/* The assistant's own cursor: one element for the whole page, which only ever
   goes to a point that point() has just proved visible and on top. It never
   clicks anything itself: the caller changes the page once travel() says the
   cursor got there. */
const SVG = 'http://www.w3.org/2000/svg';
let pointer = null, at = null;
const watched = new WeakSet();
export const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function pause(ms, signal) {
  return new Promise(resolve => {
    if (signal.aborted) return resolve();
    const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
    const timer = setTimeout(done, still() ? Math.min(ms, 120) : ms);
    signal.addEventListener('abort', done);
  });
}

function show(signal) {
  if (!pointer?.isConnected) {
    pointer = document.createElement('span');
    pointer.className = 'hub-pointer';
    pointer.setAttribute('aria-hidden', 'true');
    const arrow = document.createElementNS(SVG, 'svg'), shape = document.createElementNS(SVG, 'path'), tag = document.createElement('b');
    arrow.setAttribute('viewBox', '0 0 18 18');
    shape.setAttribute('d', 'M2.5 1.5 15.6 8l-5.7 1.7-2.2 5.6z');
    arrow.append(shape);
    tag.textContent = 'IA';
    pointer.append(arrow, tag);
    document.body.append(pointer);
    // Arrives from the assistant's side of the screen the first time.
    if (!at) at = { x: innerWidth - 40, y: Math.round(innerHeight * 0.6) };
    place(at);
  }
  if (!watched.has(signal)) {
    watched.add(signal);
    signal.addEventListener('abort', hidePointer, { once: true });
  }
  return pointer;
}
const place = p => { pointer.style.transform = `translate(${p.x}px,${p.y}px)`; };
export function hidePointer() { pointer?.remove(); pointer = null; at = null; }

/* Move the cursor to an element, wherever it is now: true once it rests on
   it, false when the element is not on screen (the cursor then stays put).
   `label` is what it carries there, `scroll: false` when the caller has
   already brought the element into view, `pace` under 1 to go faster. */
export async function travel(el, signal, { click = false, label = '', scroll = true, pace = 1 } = {}) {
  if (!el || signal.aborted || document.hidden) return false;
  if (scroll) el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  let goal = point(el);
  if (!goal) return false;
  const cursor = show(signal);
  cursor.lastElementChild.textContent = label ? `IA · ${label}` : 'IA';
  for (let hop = 0; hop < 3; hop++) {
    const far = Math.hypot(goal.x - at.x, goal.y - at.y);
    if (far > 1 && !still()) {
      const move = cursor.animate([{ transform: `translate(${at.x}px,${at.y}px)` }, { transform: `translate(${goal.x}px,${goal.y}px)` }],
        { duration: Math.max(180, Math.min(620, far * 0.9)) * pace, easing: 'cubic-bezier(.45,0,.2,1)' });
      const cut = () => move.cancel();
      signal.addEventListener('abort', cut);
      // Never wait for an animation the browser has suspended (hidden tab).
      await Promise.race([move.finished.catch(() => {}), pause(1500, signal)]);
      signal.removeEventListener('abort', cut);
    }
    if (signal.aborted || !pointer) return false;
    at = goal; place(at);
    // The page may have moved under it while it travelled.
    const now = point(el);
    if (!now) return false;
    if (now.x === goal.x && now.y === goal.y) break;
    goal = now;
  }
  if (click) {
    cursor.classList.remove('click');
    void cursor.offsetWidth;
    cursor.classList.add('click');
    await pause(150 * pace, signal);
  }
  return !signal.aborted;
}

export async function indicate(el, signal) {
  if (!(await travel(el, signal))) return;
  const pos = point(el);
  for (let i = 0; i < 11 && pos && !signal.aborted; i++) {
    await pause(50, signal);
    const now = point(el);
    if (!now || now.x !== pos.x || now.y !== pos.y) break;
  }
}
