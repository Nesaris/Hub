/**
 * Parts of the week said in words (« pas la nuit », « seulement en semaine »,
 * « sauf le week-end et la nuit »), put together into the one window that a
 * « Plage horaire » block can hold:
 *
 *   { days: [1, 2, 3, 4, 5] | null, hours: [420, 1320] | null, not, wait }
 *
 * Hours are minutes since midnight, 0 being also the end of the day. `not`:
 * everything but this. `wait`: what comes at another time is kept for later.
 */
import { readHours } from '../hours.js';

const DAY = 1440, WEEK = [0, 1, 2, 3, 4, 5, 6];
export const NIGHT = [22 * 60, 7 * 60], DAYTIME = [7 * 60, 22 * 60];

const uniq = list => [...new Set(list)];
const others = days => WEEK.filter(d => !days.includes(d));
/** The rest of the clock. */
const turn = ([from, to]) => [to, from];
const length = ([from, to]) => (to - from + DAY) % DAY || DAY;
/** Two stretches of the clock as a single one; null when they do not touch, or leave nothing out. */
function unite(a, b) {
  const gap = (x, y) => (y[0] - x[0] + DAY) % DAY;
  const [x, y] = gap(a, b) <= length(a) ? [a, b] : gap(b, a) <= length(b) ? [b, a] : [];
  const total = x && Math.max(length(x), gap(x, y) + length(y));
  return x && total < DAY ? [x[0], (x[0] + total) % DAY] : null;
}
const shared = (a, b) => { const u = unite(turn(a), turn(b)); return u && turn(u); };
const within = ([from, to], m) => (from < (to || DAY) ? m >= from && m < (to || DAY) : m >= from || m < to);

/** Evenings, nights, weekends. */
const restful = ({ days, hours }) => (hours ? hours[0] >= 17 * 60 || (hours[0] < 5 * 60 && hours[1] > 0 && hours[1] <= 8 * 60) : days.every(d => d === 0 || d === 6));
/** Asked for on their own, these and a day or two are a condition (« si quelqu’un se connecte la nuit », « le mardi »), not the hours one wants to be written to. */
const condition = p => restful(p) || p.days?.length < 3;

/** Two parts said one after the other, each `{ days, hours, not }`. */
function join(a, b) {
  const both = [a, b], simple = both.every(t => !t.days !== !t.hours);
  if (simple && a.not === b.not && !a.days === !b.days) {
    if (a.days) return { ...a, days: WEEK.filter(d => a.days.includes(d) || b.days.includes(d)) };
    const hours = unite(a.hours, b.hours);
    return hours && { ...a, hours };
  }
  // « seulement la nuit et le week-end »: either of them, that is all but the days of work.
  if (simple && !a.not && !b.not && both.every(restful)) return { not: true, days: others((a.days || b.days)), hours: turn(a.hours || b.hours) };
  // Otherwise each one narrows the other: « en semaine, mais pas la nuit ».
  if (both.some(t => t.not && t.days && t.hours)) return null;
  const days = both.filter(t => t.days).map(t => (t.not ? others(t.days) : t.days)), hours = both.filter(t => t.hours).map(t => (t.not ? turn(t.hours) : t.hours));
  const out = { not: false, days: days.length ? WEEK.filter(d => days.every(list => list.includes(d))) : null, hours: hours.length > 1 ? shared(...hours) : hours[0] || null };
  return (days.length && !out.days.length) || (hours.length && !out.hours) ? null : out;
}
const known = w => w && (w.hours ? w.hours[0] !== w.hours[1] : w.days?.length > 0 && w.days.length < 7);

/**
 * Parts as they were said, `not` being « pas … », `loose` « en dehors de … »,
 * `but` « sauf … »: after « pas la nuit », « sauf le week-end » is what it still
 * lets through. What falls outside is kept for later, unless the window is the
 * condition itself: the night, the weekend, « en dehors des heures de bureau ».
 * Null when the parts do not hold in one window.
 */
export function combine(parts) {
  const at = parts.findIndex((p, i) => p.but && i > 0 && parts[i - 1].not && !parts[i - 1].but);
  if (at > 0) {
    const shut = combine(parts.map((p, i) => ({ ...p, not: i >= at, but: false })));
    return shut && { ...shut, not: !shut.not, wait: !parts.some(p => p.loose) };
  }
  const all = parts.map(({ days = null, hours = null, not = false }) => ({ days, hours, not }));
  const w = all.slice(1).reduce((x, y) => x && join(x, y), all[0]);
  return known(w) ? { days: w.days, hours: w.hours, not: w.not, wait: parts.every(p => (p.not ? !p.loose : !condition(p))) } : null;
}

/**
 * What is said of the hours after a first window. « pas la nuit », after
 * « seulement en semaine », narrows it; « entre 8 h et 22 h » replaces the
 * hours and keeps the days; `also` (« et le week-end aussi ») adds to it.
 * Null when both do not hold in one window.
 */
export function adjust(old, next, also = false) {
  if (!old) return next;
  if (also && ((old.days && old.hours) || (next.days && next.hours))) return null;
  // « la nuit », then « et le week-end aussi »: one or the other.
  if (also && !old.not && !old.days !== !next.days) return { not: true, days: others(old.days || next.days), hours: turn(old.hours || next.hours), wait: old.wait };
  if ((next.days && next.hours) || (old.not && old.days && old.hours)) return next;
  const said = also ? { ...next, not: old.not } : next;
  const kept = said.not || also ? old : { ...old, [next.days ? 'days' : 'hours']: null };
  if (!kept.days && !kept.hours) return next;
  const w = join(kept, said);
  return known(w) ? { ...w, wait: old.wait || (next.wait && !condition(old)) } : null;
}

/** « la nuit et le week-end » left out: the block then holds what is left, the working day. */
export const workday = w => String(w.days) === '1,2,3,4,5' && String(w.hours) === String(DAYTIME);
/** Most of `b` lies in `a`: 23:00 to 08:00 is another way to say « la nuit », 08:00 to 22:00 is not. */
const alike = {
  days: (a, b) => b.filter(d => a.includes(d)).length * 2 > b.length,
  hours: (a, b) => { let n = 0; for (let m = 0; m < length(b); m += 5) n += within(a, (b[0] + m) % DAY) ? 1 : -1; return n > 0; },
};
/**
 * « (plutôt) de 23 h à 8 h », after « pas la nuit »: another night to leave out,
 * where « de 8 h à 22 h » is the day to keep. `whole`, with « plutôt »: « le
 * week-end » takes the place of the night. Null when nothing was left out, or
 * when these are the very same times: only the opposite can be meant then.
 */
export function instead(old, next, whole = false) {
  const kinds = ['days', 'hours'].filter(k => next[k]), both = kinds.filter(k => old[k]);
  if (next.not || !(old.not || workday(old))) return null;
  if (!both.length) return whole && restful(next) ? { ...next, not: true, wait: old.wait } : null;
  if (kinds.length === both.length && both.every(k => String(old[k]) === String(next[k]))) return null;
  if (both.every(k => alike[k](old[k], next[k]))) return { ...old, ...Object.fromEntries(kinds.map(k => [k, next[k]])) };
  if (kinds.length > 1) return null;
  return old.days && old.hours ? { ...old, ...(next.days ? { days: others(next.days) } : { hours: turn(next.hours) }) } : { ...next, wait: old.wait };
}

/**
 * « même la nuit », after « pas la nuit »: that time counts too.
 * `{ window }`, null in it once nothing is left out; `{ same }` when it already counted; null when it does not hold.
 */
export function allow(old, { days, hours }) {
  if (days && hours) return null;
  // « même la nuit », after « pas de 23 h à 8 h »: the night as they said it, not a strict one.
  const shut = old.hours && (old.not ? old.hours : turn(old.hours));
  if (shut && String(hours) === String(NIGHT) && alike.hours(hours, shut) && alike.hours(shut, hours)) hours = shut;
  const covers = (a, b) => (b[0] - a[0] + DAY) % DAY + length(b) <= length(a);
  if (old.not && old.days && old.hours) {
    if (days ? !old.days.some(d => days.includes(d)) : covers(turn(old.hours), hours)) return { same: true };
    if (days) { const left = old.days.filter(d => !days.includes(d)); return { window: left.length ? { ...old, days: left } : null }; }
    const left = covers(hours, old.hours) ? null : shared(old.hours, turn(hours));
    return left || covers(hours, old.hours) ? { window: left && { ...old, hours: left } } : null;
  }
  const w = old.not ? { ...old, not: false, days: old.days && others(old.days), hours: old.hours && turn(old.hours) } : { ...old };
  if (days ? !w.days || days.every(d => w.days.includes(d)) : !w.hours || covers(w.hours, hours)) return { same: true };
  if (days) { w.days = WEEK.filter(d => w.days.includes(d) || days.includes(d)); if (w.days.length === 7) w.days = null; }
  else if (covers(hours, turn(w.hours))) w.hours = null;
  else if (!(w.hours = unite(w.hours, hours))) return null;
  return { window: w.days || w.hours ? w : null };
}

/**
 * A schedule kept to a window. The days go into the schedule itself, and so do
 * whole hours when it runs several times a day; `window` is what a block still
 * has to hold. Null when nothing is left of the schedule.
 */
export function limit(list, w) {
  const days = w.days && (w.not ? others(w.days) : w.days), hours = w.hours && (w.not ? turn(w.hours) : w.hours), end = hours && (hours[1] || DAY);
  const block = { list, window: { ...w, wait: false } };
  if ((w.not && days && hours) || list.some(x => x.k === 'cron' && x.dom !== '*')) return block;
  const whole = hours && hours[0] < end && hours.every(m => m % 60 === 0), out = [];
  for (let x of list) {
    if (x.k === 'interval') {
      const [, n, unit] = /^(\d+)([mhd])$/.exec(x.every) || [];
      if (unit !== 'm' || 60 % n) return block;
      x = { k: 'cron', minute: Number(n) === 1 ? '*' : `*/${n}`, hours: '*', dom: '*', days: '*' };
    }
    if (days) x = { ...x, days: x.days === '*' ? days : days.filter(d => x.days.includes(d)) };
    if (days && !x.days.length) return null;
    if (hours && Array.isArray(x.hours)) {
      x = { ...x, hours: x.hours.filter(h => within(hours, h * 60 + Number(x.minute))) };
      if (!x.hours.length) return null;
    } else if (hours) {
      const step = /^\*(\/\d+)?$/.exec(String(x.hours));
      if (x.hours === null) return null;
      if (!whole || !step) return block;
      // « toutes les heures entre 8 h et 20 h » runs at 20:00 too, « toutes les 5 minutes » stops there.
      const last = Math.min(23, end / 60 - (!w.not && Number(x.minute) === 0 ? 0 : 1));
      x = { ...x, hours: `${hours[0] / 60}-${last}${step[1] || ''}` };
    }
    out.push(x);
  }
  return { list: out };
}

const two = n => String(n).padStart(2, '0');
export const clock = m => `${two(Math.floor(m / 60))}:${two(m % 60)}`;
/** Days as the editor writes them: « 1-5 », « 6,0 ». */
function inCron(days) {
  const list = [...days].sort((a, b) => (a || 7) - (b || 7));
  return list.length > 2 && list.at(-1) && list.at(-1) - list[0] === list.length - 1 ? `${list[0]}-${list.at(-1)}` : list.join(',');
}
/** What the settings of a block say; null when they leave nothing out. */
export function windowOf(params = {}) {
  const { days, from, to } = readHours(params), hours = [from ?? 0, (to ?? DAY) % DAY];
  const w = { days: days.size < 7 ? WEEK.filter(d => days.has(d)) : null, hours: hours[0] === hours[1] ? null : hours, not: params.pass === 'outside', wait: params.else === 'wait' };
  return w.days || w.hours ? w : null;
}
/** Is this minute of the week let through? Read as `covers` does: past midnight, a stretch belongs to the day it starts on. */
export function lets({ days, hours, not }, day, minute) {
  const [from, to] = hours || [0, 0], on = d => !days || days.includes(d);
  return (from < (to || DAY) ? on(day) && minute >= from && minute < (to || DAY) : (minute >= from && on(day)) || (minute < to && on((day + 6) % 7))) !== not;
}
/** Does this hold at every minute of the week? Nothing changes but where one of the two opens or shuts. */
function always(a, b, holds) {
  const edges = uniq([0, ...(a.hours || []), ...(b.hours || [])]);
  return WEEK.every(d => edges.every(m => holds(lets(a, d, m), lets(b, d, m))));
}
/** Everything `b` holds back, `a` holds back already. */
export const stricter = (a, b) => always(a, b, (x, y) => y || !x);
/** Nothing gets through both. */
export const apart = (a, b) => always(a, b, (x, y) => !x || !y);
/** The settings of the block. */
export const settings = w => ({ ...(w.days ? { days: inCron(w.days) } : {}), ...(w.hours ? { from: clock(w.hours[0]), to: clock(w.hours[1]) } : {}), pass: w.not ? 'outside' : 'inside', else: w.wait ? 'wait' : 'skip' });
