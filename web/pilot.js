// Only known Hub views and local DOM targets. Never execute a plan during replay.
export const norm = v => String(v || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const words = s => ' ' + s.replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ';

/* What can be shown on each page: [the elements that carry a name, the field to
   point at when none of them is the one meant]. A plan only ever picks an entry
   by its name; the selectors are these ones. */
export const FIELDS = {
  users: { '': ['.flowrow.svc', ''] },
  probes: { '': ['[data-probe]', ''] },
  liens: { '': ['[data-lien]', ''] },
  journal: { '': ['', '#jQ'] },
  secrets: { '': ['[data-edit], [data-svc]', '#secQ'] },
  ia: { '': ['[data-edit]', ''], ajout: ['[data-edit]', '#addAi'] },
  wf: { dossier: ['[data-cible]', '#newDossier, #plusWf'] },
  theme: {
    '': ['[data-commun]', ''], gamme: ['[data-commun]', ''], menu: ['[data-disp]', '[data-disp]'],
    service: ['.theme-ligne', ''], gammeDe: ['[data-cle]', ''], menuDe: ['[data-dcle]', ''],
  },
  conn: {
    '': ['[data-hote], [data-publier]', ''], route: ['[data-hote]', '#cnNouvelle'],
    hub: ['', '#cnHubPublier, #cnHubRetirer'], domaines: ['', '#domNeuf'], cloudflare: ['', '#cfRetirer, #cfConnecter'],
    tunnel: ['', '#tunChoix, #tunCouper, #cfConnecter'], tunnelTout: ['', '#tunTout, #tunCouper, #tunChoix, #cfConnecter'],
  },
  settings: {
    maj: ['', '#majVerifier'], exposition: ['', '#expoMode'], machine: ['', '#expoMachine'],
    alertes: ['[data-alr]', '#alrCanal'], essai: ['', '#alrEssai'], bots: ['[data-bot]', '#botCompte'],
    defaut: ['', '#melDefaut'], courriel: ['', '#melHote'], support: ['', '#supUrl'],
    coupure: ['[data-coupure]', '[data-coupure]'], destinations: ['', '#destListe'],
    autonomie: ['', 'input[name="aut"]:checked'], jetons: ['', '#addJeton'], variables: ['[data-delvar]', '#vKey'],
  },
};

/* The words of a request, in French or in English, when nothing else says where to look: page, field. */
const pages = [
  ['journal', /\bqui a (fait|change|modifie|supprime|cree|installe|retire|coupe|active)\b|\bwho (did|changed|deleted|created|installed|removed|disabled|enabled)\b|\bjournal (des|du hub|d.audit)\b|\baudit log\b|(historique des|history of) (actions|connexions|logins)/],
  ['users', /comptes? ((des?|du) )?services?|service accounts?/],
  ['wf', /workflow|automatisation|automation|scenario/],
  ['probes', /sonde|probe|metri(que|c)/],
  ['secrets', /\bcles? (et |& |d.)?api\b|\bapi keys?\b/],
  ['ia', /modele|\bmodels?\b|ollama|fournisseur ia|connexions? ia|\bai (connection|provider)/],
  ['theme', /(position|place|cote) du menu|menu (a|en) (gauche|droite|haut|bas)|menu (position|(on|at|to) the (left|right|top|bottom))/, 'menu'],
  ['theme', /theme|apparence|appearance|gamme/],
  ['settings', /smtp|courriel/, 'courriel'], ['settings', /\bbots?\b/, 'bots'], ['settings', /telegram|alertes du hub|hub alerts/, 'alertes'],
  ['settings', /coupure|kill switch/, 'coupure'], ['settings', /exposition|exposure/, 'exposition'], ['settings', /variable/, 'variables'],
  ['settings', /autonom(ie|y)/, 'autonomie'], ['settings', /jetons? d.acces|access tokens?/, 'jetons'],
  ['settings', /destinations? (interne|autorisee)|(internal|allowed) destinations?/, 'destinations'],
  ['settings', /(mise a jour|version) du hub|mets? (a jour le hub|le hub a jour)|update (of )?the hub|hub (update|version)/, 'maj'],
  ['settings', /(reglages|parametres) du hub|hub settings/],
  ['conn', /tunnel/, 'tunnel'], ['conn', /cloudflare/, 'cloudflare'], ['conn', /domaine|domain name/, 'domaines'], ['conn', /connexion|reverse proxy/],
  ['liens', /liens entre|dependance|links between|dependenc/],
  ['ext', /service|extension|conteneur|docker|container|hors[- ]ligne|en panne|offline|redeploi|redeploy|redemarr|restart|mise[s]? a jour|\bupdates?\b|catalog/],
  ['journal', /journal|historique|logs|history/], ['settings', /reglage|parametre|settings/],
  ['comptes', /compte|\baccounts?\b/],
  ['securite', /securite|security|double facteur|two.factor/], ['dash', /vue d.ensemble|tableau de bord|resume du hub|overview|dashboard/],
];

const list = v => Array.isArray(v) ? v : [];
const keys = v => v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v) : [];
const on = (page, spot, ...refs) => ({ page, spot: spot || '', refs, catalog: false });
const inCatalog = (...refs) => ({ ...on('ext', '', ...refs), catalog: true });
// Being installed: in the catalogue until it is done, then among the services.
const installing = ref => ({ ...inCatalog(ref), moves: true });
const plain = v => { try { return decodeURIComponent(v); } catch { return v; } };

/* Where a change made through the Hub's own API is seen. The route decides; the
   body only brings names, compared later with those the page shows. */
function ofRoute(action, body) {
  const path = String(action || '').match(/^\s*(?:\w+\s+)?\/api\/([^?\s]+)/);
  if (!path) return [];
  const [root, id, sub] = path[1].split('/').map(plain), b = body && typeof body === 'object' ? body : {};
  switch (root) {
    case 'instances': return [id ? on('ext', '', id) : installing(b.extId)];
    case 'catalog': return [inCatalog(/^(refresh|registres|depots|sources|import)$/.test(id) ? '' : id)];
    case 'workflows':
      if (id === 'dossiers') return [on('wf', 'dossier', b.chemin, b.de, b.vers)];
      if (id === 'ranger') return [on('wf', '', ...list(b.affectations).map(x => x?.workflow || x?.id))];
      return [on('wf', '', id, b.name)];
    case 'executions': return [on('wf')];
    case 'accounts': return [on('users', '', id)];
    case 'probes': return [on('probes', '', id && sub && `${id}|${sub}`)];
    case 'secrets': return [on('secrets', '', b.service)];
    case 'ai': return [id ? on('ia', '', /^(order|modeles|outils)$/.test(id) ? b.id : id) : on('ia', 'ajout', b.name)];
    case 'connexions':
      if (id === 'services') return [on('conn', '', sub)];
      if (id === 'routes') return [sub ? on('conn', '', sub) : on('conn', 'route', b.hote)];
      if (id === 'tunnel' && sub) return [on('conn', 'tunnelTout')];
      return [on('conn', Object.hasOwn(FIELDS.conn, id) ? id : '')];
    case 'theme': {
      const pairs = v => keys(v).map(k => `${k}|${v[k] ?? ''}`);
      const stops = [b.commun && on('theme', 'gamme', b.commun), b.disposition && on('theme', 'menu', b.disposition),
        keys(b.parService).length && on('theme', 'gammeDe', ...pairs(b.parService)),
        keys(b.dispositionParService).length && on('theme', 'menuDe', ...pairs(b.dispositionParService))].filter(Boolean);
      return stops.length ? stops : [on('theme')];
    }
    case 'alertes': return [id === 'essai' ? on('settings', 'essai') : on('settings', 'alertes', ...keys(b.types))];
    case 'bots-ia': return [on('settings', 'bots', ...list(b.bots).map(x => x?.service))];
    case 'courriel': return [on('settings', b.defaut !== undefined && !b.relais ? 'defaut' : 'courriel')];
    case 'exposition': return [on('settings', b.machine !== undefined && !b.global && !b.parService ? 'machine' : 'exposition')];
    case 'coupure': return [on('settings', 'coupure', ...keys(b))];
    case 'variables': return [on('settings', 'variables', id)];
    case 'hub': return [on('settings', 'maj')];
    case 'ai-autonomy': return [on('settings', 'autonomie')];
    case 'support': case 'destinations': case 'jetons': return [on('settings', root)];
    case 'journal': case 'audit': return [on('journal')];
    default: return [];
  }
}
function ofStep({ tool, args }) {
  const a = args || {};
  switch (tool) {
    case 'hub': return ofRoute(a.action, a.corps);
    case 'install_extension': return [installing(a.extId)];
    case 'exposer': return [on('conn', 'tunnel')];
    case 'ajouter_envoi': return [on('wf', '', ...list(a.cibles))];
    case 'ranger_workflows': return [on('wf', '', ...list(a.affectations).map(x => x?.workflow))];
    case 'envoyer_message': case 'converser': case 'attendre_reponse': return [on('secrets', '', a.canal)];
  }
  if (/workflow/.test(tool)) return [on('wf', '', a.workflow, a.name)];
  return a.instance ? [on('ext', '', a.instance)] : [];
}

export function destinations(p, services = []) {
  const q = norm(p.request);
  const out = [];
  function add({ page, spot = '', refs = [], catalog = false }) {
    let d = out.find(x => x.page === page && x.catalog === catalog && x.spot === spot);
    if (!d) { d = { page, spot, q, catalog, refs: [] }; out.push(d); }
    for (const ref of refs) if (typeof ref === 'string' && ref && ref !== ':id' && !d.refs.includes(norm(ref))) d.refs.push(norm(ref));
  }
  /* An answer the Hub wrote itself says what it speaks of. Guessed from the
     words of the request, « lequel j'utilise ? » would open another page. */
  if (!p.steps?.length && (p.view !== undefined || p.choix)) {
    const { page, ref } = p.view || {};
    if (page && typeof ref === 'string' && Object.hasOwn(FIELDS[page] || {}, ref)) add(on(page, ref));
    else if (pages.some(([known]) => known === page)) add(on(page, '', ...[ref].flat()));
    return out;
  }
  for (const step of p.steps || []) for (const d of ofStep(step)) add(d.moves && p.status === 'done' ? { ...d, catalog: false } : d);
  if (!out.length) {
    const [explicit, , spot] = pages.find(([, re]) => re.test(q)) || [];
    const named = services.some(name => name.length >= 3 && words(q).includes(words(norm(name))));
    if (named && explicit === 'theme' && !spot) add(on('theme', 'service'));
    else if (named && explicit === 'comptes') add(on('users'));
    else if (named && (!explicit || explicit === 'journal')) add(on('ext'));
    else if (explicit) add({ ...on(explicit, spot), catalog: explicit === 'ext' && /catalog|install(er)? /.test(q) });
  }
  return out;
}

export function selectRows(rows, d) {
  if (!d || d.spot) return rows;
  const names = r => [r.id, r.name, r.extId, r.ext?.name, r.instance, r.instanceId && `${r.instanceId}|${r.id}`].filter(Boolean).map(norm);
  if (d.refs.length) return rows.filter(r => names(r).some(n => d.refs.includes(n)));
  const q = words(d.q);
  const specific = rows.filter(r => names(r).some(n => n.length >= 3 && q.includes(words(n))));
  return (specific.length ? specific : rows).filter(r => {
    if (d.page === 'wf') {
      if (/desactiv|inactif|disabled|en pause/.test(d.q)) return !r.enabled;
      if (/\b(actifs?|actives?|enabled)\b/.test(d.q)) return r.enabled;
      return true;
    }
    if (d.page === 'probes') return !/critique|critical|alert|rouge|\bred\b|depass/.test(d.q) || !!r.series?.some(s => s.level === 'warn' || s.level === 'crit');
    // The accounts page does not say how a service is deployed.
    if (d.page !== 'users') {
      if (!specific.length && /conteneur|docker|container/.test(d.q) && r.mode !== 'compose') return false;
      if (/distant|remote/.test(d.q) && r.mode !== 'remote') return false;
    }
    if (/hors[- ]ligne|offline|en panne|\bdown\b|indisponible|unavailable/.test(d.q)) return r.status === 'offline';
    if (/en ligne|online/.test(d.q)) return r.status === 'online';
    if (/a mettre a jour|mises? a jour|to update|out ?dated|\bupdates\b/.test(d.q)) return d.page === 'users' ? r.gestion === 'mise-a-jour' : !!r.miseAJour;
    return true;
  });
}

/* The word of a request that singles out the fewest lines, '' when none does. */
const COMMON = new Set('journal journaux historique action actions montre affiche ouvre regarde liste dernier derniers derniere dernieres depuis quand hier aujourd semaine dans avec pour tout tous toute toutes fait faire show open list last latest history since when yesterday today week with that this what done have been from'.split(' '));
export function searchWord(request, lines) {
  const l = lines.map(norm), hits = w => l.filter(x => x.includes(w)).length;
  return [...new Set(norm(request).split(/[^\p{L}\p{N}.@_-]+/u))].filter(w => w.length >= 4 && !COMMON.has(w))
    .map(w => [w, w.replace(/e?s$/, '')].find(x => x.length >= 4 && hits(x))).filter(Boolean)
    .sort((a, b) => hits(a) - hits(b))[0] || '';
}

/* The elements of an open page a destination speaks of (`named`), and where the
   cursor may rest, best first: the element, its card, the title of the page. */
const rowOf = el => el.closest('tr, .flowrow, .setrow, .theme-ligne, .bot-ligne, label.check') || el;
const visible = el => !el.checkVisibility || el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
export function targets(d, page) {
  const [many, one] = FIELDS[d.page]?.[d.spot || ''] || ['', ''];
  const labels = el => { const v = Object.values(el.dataset); return [...v, v.join('|'), rowOf(el).querySelector('b, strong')?.textContent].filter(Boolean).map(norm); };
  const q = words(d.q);
  const meant = d.refs.length ? n => d.refs.includes(n) : n => n.length >= 3 && q.includes(words(n));
  const named = many ? [...page.querySelectorAll(many)].filter(el => labels(el).some(meant)) : [];
  const found = named.length ? named : one.split(', ').map(s => s && page.querySelector(s)).filter(Boolean);
  // A drop-down list is hidden behind the button that replaces it.
  const field = found.map(el => el.dataset.csel ? el.nextElementSibling : el).find(visible);
  return { marks: named.length ? named.map(rowOf) : field ? [field] : [], stops: [field, field && rowOf(field), field?.closest('.card')?.querySelector('h2'), page.querySelector('h1')].filter(Boolean) };
}

export function point(el) {
  if (!el?.isConnected || document.hidden || el.closest('[hidden],[inert],:disabled,[aria-disabled=true],[aria-hidden=true]')) return null;
  if (!visible(el)) return null;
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

/* A page that opens fades in, and what is in it does not count as visible
   before its first frame: when the data arrive faster than that, wait. */
export const appeared = (page, signal) => Promise.race([Promise.allSettled((page.getAnimations?.() || []).map(a => a.finished)), pause(800, signal)]);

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
  if (!el) return false;
  // At the edge of the screen its row would be cut, or lie under a bar that stays in place.
  const { top, bottom } = el.getBoundingClientRect(), bar = document.querySelector('.hub-guide')?.getBoundingClientRect().bottom || 0;
  if (top < Math.max(90, bar + 8) || bottom > innerHeight - 90) el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  if (!(await travel(el, signal))) return false;
  const pos = point(el);
  for (let i = 0; i < 11 && pos && !signal.aborted; i++) {
    await pause(50, signal);
    const now = point(el);
    if (!now || now.x !== pos.x || now.y !== pos.y) break;
  }
  return true;
}
