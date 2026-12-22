// Five-field cron parser (minute hour day month weekday), read on the user's
// clock: the time zone their browser gave the Hub, the server's own without one.
import { fuseau } from './manifest/template.js';

const RANGES = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];
const NAMES = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12, sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

export function parseCron(expr) {
  const aliases = { '@hourly': '0 * * * *', '@daily': '0 0 * * *', '@weekly': '0 0 * * 0', '@monthly': '0 0 1 * *' };
  const parts = (aliases[String(expr).trim()] || String(expr)).trim().split(/\s+/);
  if (parts.length !== 5) throw new Error('Expression cron : 5 champs attendus (minute heure jour mois jour-semaine)');
  return parts.map((p, i) => {
    const [lo, hi] = RANGES[i];
    // Sunday is 0 or 7: « 7 » and « 1-7 » are both right.
    const top = hi + (i === 4 ? 1 : 0);
    const set = new Set();
    for (const chunk of p.toLowerCase().split(',')) {
      const [range, stepS] = chunk.split('/');
      const step = stepS ? Number(stepS) : 1;
      if (!Number.isInteger(step) || step < 1) throw new Error(`Pas invalide : ${chunk}`);
      let a = lo, b = hi;
      if (range !== '*') {
        const [x, y] = range.split('-').map(v => (v in NAMES ? NAMES[v] : Number(v)));
        if (!Number.isInteger(x)) throw new Error(`Valeur invalide : ${chunk}`);
        a = x; b = y ?? (stepS ? hi : x);
      }
      if (!Number.isInteger(b) || a < lo || b > top || a > b) throw new Error(`Hors limites : ${chunk}`);
      for (let v = a; v <= b; v += step) set.add(i === 4 && v === 7 ? 0 : v);
    }
    return { set, any: p === '*' };
  });
}

const MIN = 60e3, DAY = 1440;
const zones = new Map(); // time zone -> { format, known: quarter hour -> offset }

/** Minutes between the wall clock of a time zone and UTC, at a given instant. */
function offset(t, tz) {
  if (!tz) return -new Date(t).getTimezoneOffset();
  let z = zones.get(tz);
  if (!z) zones.set(tz, z = { known: new Map(), format: new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) });
  // Clocks only change on a quarter of an hour: one reading per quarter is enough.
  const quarter = Math.floor(t / (15 * MIN));
  let off = z.known.get(quarter);
  if (off === undefined) {
    const p = Object.fromEntries(z.format.formatToParts(quarter * 15 * MIN).map(x => [x.type, Number(x.value)]));
    off = Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - quarter * 15 * MIN) / MIN);
    if (z.known.size > 4000) z.known.clear();
    z.known.set(quarter, off);
  }
  return off;
}

/** What the clock on the wall says: the minute of the day, and the day (0 = Sunday). */
export function wallClock(d = new Date(), tz = fuseau()) {
  const t = d.getTime(), l = new Date(t + offset(t, tz) * MIN);
  return { minute: l.getUTCHours() * 60 + l.getUTCMinutes(), day: l.getUTCDay() };
}

// `l`: a wall clock reading, held in the UTC fields of a date.
const dayMatches = ([, , dom, mon, dow], l) => {
  if (!mon.set.has(l.getUTCMonth() + 1)) return false;
  const domOk = dom.set.has(l.getUTCDate()), dowOk = dow.set.has(l.getUTCDay());
  return dom.any || dow.any ? domOk && dowOk : domOk || dowOk;
};
const wallMatches = (fields, l) => fields[0].set.has(l.getUTCMinutes()) && fields[1].set.has(l.getUTCHours()) && dayMatches(fields, l);

/**
 * Does it run at this minute? On the day clocks go forward, a time that does
 * not exist runs as soon as they have changed; on the day they go back, a
 * chosen hour runs on its first pass only, while « every … minutes » goes on.
 */
export function cronMatches(fields, d = new Date(), tz = fuseau()) {
  const t = Math.floor(d.getTime() / MIN) * MIN;
  const off = offset(t, tz), before = offset(t - MIN, tz);
  for (let m = before; m < off; m++) if (wallMatches(fields, new Date(t + m * MIN))) return true;
  if (!wallMatches(fields, new Date(t + off * MIN))) return false;
  if (fields[1].any) return true;
  const earlier = offset(t - 180 * MIN, tz);
  return !(earlier > off && offset(t - (earlier - off) * MIN, tz) === earlier);
}

/** The next minute it runs, within eight years (February 29 comes back in that time). */
export function nextRun(expr, from = new Date(), tz = fuseau()) {
  const fields = parseCron(expr);
  let t = Math.floor(from.getTime() / MIN) * MIN + MIN;
  for (const end = t + 8 * 366 * DAY * MIN; t < end;) {
    const off = offset(t, tz);
    // No clock change in sight: a day, then an hour that does not match is skipped at once.
    if (offset(t - MIN, tz) === off && offset(t + DAY * MIN, tz) === off) {
      const l = new Date(t + off * MIN);
      if (!dayMatches(fields, l)) { t += (DAY - l.getUTCHours() * 60 - l.getUTCMinutes()) * MIN; continue; }
      if (!fields[1].set.has(l.getUTCHours())) { t += (60 - l.getUTCMinutes()) * MIN; continue; }
    }
    if (cronMatches(fields, new Date(t), tz)) return new Date(t);
    t += MIN;
  }
  return null;
}
