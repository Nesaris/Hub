// The state of the Hub in a few lines, ready to be sent: which services answer,
// what their probes last measured, which workflows failed. Every figure comes
// from the database at the moment of sending; no AI model is involved.
import { parseDuration } from '../util/common.js';
import { FILTERS } from '../manifest/template.js';

const RANK = { crit: 0, warn: 1, ok: 2 };
const DOT = { crit: '🔴', warn: '🟠', ok: '🟢' };
const PER_SERVICE = 3, WORKFLOWS = 5, MAX_SERVICES = 30;

const WORDS = {
  fr: {
    online: 'est en ligne', offline: since => (since ? `ne répond pas depuis ${since}` : 'ne répond pas'), busy: 'est en cours d’installation', broken: 'est en erreur',
    fine: n => (n > 1 ? `Tout va bien : tes ${n} services sont en ligne` : 'Tout va bien : ton service est en ligne'),
    look: n => (n > 1 ? `${n} points à regarder` : 'Un point à regarder'),
    ratio: (a, b) => `${a} service${a > 1 ? 's' : ''} sur ${b} en ligne`,
    none: 'Aucun service installé sur le Hub.', failing: 'Workflow en échec', more: n => `et ${n} de plus`,
    waiting: n => (n > 1 ? `${n} validations t’attendent dans le Hub` : 'Une validation t’attend dans le Hub'), nothing: 'Aucune mesure récente.', sep: ' : ',
  },
  en: {
    online: 'is online', offline: since => (since ? `has not answered for ${since}` : 'is not answering'), busy: 'is being installed', broken: 'is in error',
    fine: n => (n > 1 ? `All good: your ${n} services are online` : 'All good: your service is online'),
    look: n => (n > 1 ? `${n} things to look at` : 'One thing to look at'),
    ratio: (a, b) => `${a} of ${b} services online`,
    none: 'No service installed on the Hub.', failing: 'Failing workflow', more: n => `and ${n} more`,
    waiting: n => (n > 1 ? `${n} approvals are waiting for you in the Hub` : 'One approval is waiting for you in the Hub'), nothing: 'No recent reading.', sep: ': ',
  },
};

const cut = (text, n) => { const t = String(text ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** The last value of each probe of a service, the worrying ones first; what is too old to be true is left out. */
function readings(db, inst, lang) {
  const n = new Intl.NumberFormat(lang === 'en' ? 'en-US' : 'fr-FR', { maximumFractionDigits: 1 }), out = [];
  for (const p of inst.manifest?.probes || []) {
    const oldest = Date.now() - Math.max(900e3, 3 * parseDuration(p.interval, 60000));
    const rows = db.all(`SELECT labels, num, txt, level, MAX(ts) AS ts FROM probe_samples WHERE instance_id=? AND probe_id=? AND ts>=? GROUP BY labels ORDER BY labels`, inst.id, p.id, oldest);
    for (const r of rows) {
      // « Joignable : true » says nothing the status of the service does not already say.
      if (p.kind === 'state' && (r.level === 'ok' || p.id === 'reachable')) continue;
      let labels = {}; try { labels = r.labels ? JSON.parse(r.labels) : {}; } catch { /* unreadable: no label */ }
      const tag = Object.values(labels).filter(Boolean).join(' · ');
      const unit = !p.unit ? '' : p.unit.startsWith('/') || (lang === 'en' && p.unit === '%') ? p.unit : ` ${p.unit}`;
      out.push({ id: p.id, name: `${p.name}${tag ? ` (${cut(tag, 40)})` : ''}`, value: r.num ?? r.txt, level: r.level || 'ok',
        shown: r.num != null ? `${n.format(r.num)}${unit}` : cut(r.txt ?? '—', 40) });
    }
  }
  return out.sort((a, b) => (RANK[a.level] ?? 2) - (RANK[b.level] ?? 2));
}

/**
 * @param {{db, services, store}} hub
 * @param {{instance?: string|string[], lang?: 'fr'|'en'}} wanted  no instance = every service
 */
export function hubReport({ db, services, store }, { instance = '', lang = 'fr' } = {}) {
  const w = WORDS[lang] || WORDS.fr, asked = [instance].flat().filter(Boolean);
  const all = services.list(), chosen = asked.length ? all.filter(i => asked.includes(i.id) || asked.includes(i.name)) : all;
  const rows = chosen.map(i => {
    const found = i.status === 'online' ? readings(db, i, lang) : [];
    const level = ['offline', 'error'].includes(i.status) ? 'crit' : i.status !== 'online' ? 'warn' : found.some(r => r.level === 'crit') ? 'crit' : found.some(r => r.level === 'warn') ? 'warn' : 'ok';
    return { id: i.id, name: i.name, status: i.status, since: i.status_since || null, detail: i.status_detail || '', level, readings: found };
  }).sort((a, b) => RANK[a.level] - RANK[b.level]);
  const failing = store.list().filter(x => x.enabled && x.lastStatus === 'error' && (!asked.length || x.instances.some(id => rows.some(r => r.id === id)))).map(x => x.name);
  const approvals = asked.length ? 0 : db.get("SELECT COUNT(*) n FROM approvals WHERE status='pending'")?.n || 0;
  const online = rows.filter(r => r.status === 'online').length, worries = rows.filter(r => r.level !== 'ok').length + failing.length;
  const said = r => (r.status === 'online' ? w.online : r.status === 'installing' ? w.busy : r.status === 'error' ? w.broken : w.offline(r.since ? FILTERS.duration((Date.now() - r.since) / 1000) : ''));
  const why = r => (r.detail && r.status !== 'online' ? ` (${cut(r.detail, 90)})` : ''), measure = x => `${x.name}${w.sep}${x.shown}`;

  // Since when, as in the event of the outage: equal, it is still the same one.
  const down = rows.filter(r => r.status === 'offline' && r.since).map(r => r.since);
  const downSince = down.length ? Math.min(...down) : null, downFor = downSince ? Math.max(0, Math.floor((Date.now() - downSince) / 1000)) : 0;

  const lines = [];
  if (!rows.length) lines.push(w.none);
  else if (rows.length === 1) {
    const [r] = rows;
    lines.push(`${DOT[r.status === 'online' ? 'ok' : r.level]} ${r.name} ${said(r)}${why(r)}`);
    if (r.status === 'online') lines.push('', ...(r.readings.length ? r.readings.slice(0, 12).map(x => `${x.level === 'ok' ? '•' : DOT[x.level]} ${measure(x)}`) : [w.nothing]));
  } else {
    lines.push(worries ? `⚠️ ${w.look(worries)} · ${w.ratio(online, rows.length)}` : `✅ ${w.fine(rows.length)}`, '');
    for (const r of rows.slice(0, MAX_SERVICES)) {
      const few = r.readings.slice(0, PER_SERVICE).map(measure).join(' · ');
      lines.push(`${DOT[r.level]} ${r.name}${r.status === 'online' ? (few ? ` — ${few}` : ` ${w.online}`) : ` ${said(r)}${why(r)}`}`);
    }
    if (rows.length > MAX_SERVICES) lines.push(w.more(rows.length - MAX_SERVICES));
  }
  if (failing.length || approvals) lines.push('');
  for (const name of failing.slice(0, WORKFLOWS)) lines.push(`⚙️ ${w.failing}${w.sep}${cut(name, 80)}`);
  if (failing.length > WORKFLOWS) lines.push(w.more(failing.length - WORKFLOWS));
  if (approvals) lines.push(`⏳ ${w.waiting(approvals)}`);
  return { ok: !worries, online, offline: rows.length - online, downFor, downSince, total: rows.length, services: rows.map(({ readings: r, ...x }) => ({ ...x, readings: r.map(({ shown, ...y }) => y) })), failing, approvals, text: lines.join('\n') };
}
