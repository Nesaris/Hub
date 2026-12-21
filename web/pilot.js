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
  const r = el.getBoundingClientRect();
  const x = Math.round(r.left + Math.min(64, r.width / 2)), y = Math.round(r.top + r.height / 2);
  return el.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
}

export async function indicate(el, signal) {
  if (!el || signal.aborted || document.hidden) return;
  el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  const pos = point(el);
  if (!pos) return;
  const cursor = document.createElement('span');
  cursor.className = 'hub-pointer';
  cursor.textContent = '➤ IA';
  cursor.setAttribute('aria-hidden', 'true');
  cursor.style.left = pos.x + 'px';
  cursor.style.top = pos.y + 'px';
  document.body.append(cursor);
  const remove = () => cursor.remove();
  signal.addEventListener('abort', remove);
  try {
    for (let i = 0; i < 13 && !signal.aborted; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      const now = point(el);
      if (!now || now.x !== pos.x || now.y !== pos.y) break;
    }
  } finally { remove(); signal.removeEventListener('abort', remove); }
}
