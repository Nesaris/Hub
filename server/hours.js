// Hours and days when something is let through: « 08:00 to 22:00, Monday to
// Friday ». Read on the user's clock, like the schedules. A window may pass
// midnight; it then belongs to the day it starts on: « 22:00 to 07:00 on
// Friday » ends on Saturday morning.
import { nextRun, parseCron, wallClock } from './cron.js';

const DAY = 1440, MORNING = 8 * 60;

function clock(text, top) {
  const said = String(text ?? '').trim();
  if (!said) return null;
  const m = /^(\d{1,2})\s*(?:[:h]\s*(\d{2})?)?$/i.exec(said), at = m ? Number(m[1]) * 60 + Number(m[2] || 0) : NaN;
  if (!(at <= top) || Number(m[2] || 0) > 59) throw new Error(`Heure invalide : ${said.slice(0, 20)} (écris HH:MM, par exemple 08:00)`);
  return at;
}

/** @param {{days?: string, from?: string, to?: string}} said  days as in a cron expression (« 1-5 », « 6,0 »); nothing = every day, all day */
export function readHours({ days, from, to } = {}) {
  const list = String(days ?? '').replace(/\s+/g, '') || '*';
  let set;
  try { set = parseCron(`0 0 * * ${list}`)[4].set; } catch { throw new Error(`Jours invalides : ${list.slice(0, 40)} (1 = lundi … 6 = samedi, 0 = dimanche)`); }
  return { days: set, from: clock(from, DAY - 1), to: clock(to, DAY) };
}
export const isAlways = h => h.days.size === 7 && ((h.from ?? 0) === (h.to ?? DAY) % DAY);

/** Is this instant inside the window? */
export function covers(h, at = new Date(), tz) {
  const { minute, day } = wallClock(at, tz), from = h.from ?? 0, to = h.to ?? DAY;
  if (from < to) return h.days.has(day) && minute >= from && minute < to;
  return (minute >= from && h.days.has(day)) || (minute < to && h.days.has((day + 6) % 7));
}

/**
 * The next time it opens: when the window starts, or when it ends for what is
 * let through outside of it. With days only, that is at eight in the morning
 * and not at midnight: what was held back is often a message to someone.
 */
export function opening(h, { outside = false, after = new Date(), tz } = {}) {
  const [edge, other] = outside ? [h.to, h.from] : [h.from, h.to];
  const at = (edge ?? (other === null ? MORNING : 0)) % DAY, daily = `${at % 60} ${Math.floor(at / 60)} * * *`;
  let next = after;
  for (let i = 0; i < 9; i++) {
    next = nextRun(daily, next, tz);
    if (covers(h, next, tz) !== outside) return next;
  }
  return null;
}
