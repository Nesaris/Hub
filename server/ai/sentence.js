// Reads an automation written in plain words — « préviens-moi sur Telegram quand
// un nouvel appareil se connecte », « scan the network every night at 2am » —
// and gives back a structured request. French and English, no model involved.
//
// What keeps it honest: every word has to be accounted for. Whatever the
// sentence says that this reader does not know (« sauf si je dors », « only the
// Apple ones ») stays on the table, and the request is given up rather than
// built wrong. A model, or the person, takes it from there.

import { DAYTIME, NIGHT, adjust, allow, combine, instead, limit } from './window.js';

const MAX = 400;
const QUOTE = '\u0001', SERVICE = '\u0002', NOTIFY = '\u0003', ACCOUNT = '\u0004';

const base = c => { const b = c.normalize('NFD')[0].toLowerCase(); return b.length === 1 ? b : c; };
/** Lower case, no accent, straight apostrophes — and the very same length. */
export const flat = text => Array.from({ length: text.length }, (_, i) => base(text[i])).join('');
const tidy = text => String(text ?? '').normalize('NFC').replace(/[‘’ʼ´`]/g, "'").replace(/[\u0000-\u001f    ]/g, ' ');
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const cache = new Map();
const rx = (source, flags) => {
  const k = flags + source;
  let r = cache.get(k);
  if (!r) { if (cache.size > 2000) cache.clear(); cache.set(k, r = new RegExp(source, flags)); }
  return r;
};

/** A sentence being read: what is understood is taken out, the rest stays. */
class Sentence {
  constructor(text) {
    this.raw = tidy(text);
    // « des qu un service », « s il y a »: typed on a phone, the apostrophe left out.
    this.t = flat(this.raw).replace(/(?<![a-z0-9'])(qu|jusqu|lorsqu|[cdjlmns]) (?=[aeiouyh])/g, "$1'");
    this.gone = new Uint8Array(this.raw.length);
    this.marks = new Map(); // where a quote or a service name stood -> what it was
  }
  /** Looks for a pattern from a place on, or exactly at that place. */
  find(source, from = 0) { const r = rx(source, 'dg'); r.lastIndex = from; return this.wrap(r.exec(this.t)); }
  at(source, from) { const r = rx(source, 'dy'); r.lastIndex = from; return this.wrap(r.exec(this.t)); }
  wrap(m) { return m && { at: m.index, end: m.index + m[0].length, text: m[0], g: m.slice(1), n: m.groups || {}, i: m.indices }; }
  blank(from, to, mark = '', value) {
    this.t = this.t.slice(0, from) + (mark + ' '.repeat(to - from)).slice(0, to - from) + this.t.slice(to);
    this.gone.fill(1, from, to);
    if (mark) this.marks.set(from, { kind: mark, value });
  }
  take(source, from = 0) { const m = this.find(source, from); if (m) { m.marks = this.within(m.at, m.end); this.blank(m.at, m.end); } return m; }
  /** What stood behind the marks of a stretch, in order. */
  within(from, to) { const out = []; for (let i = from; i < to; i++) if (this.marks.has(i) && this.t[i] === this.marks.get(i).kind) out.push(this.marks.get(i)); return out; }
  /** The person's own words in a stretch, without what was already read. */
  words(from, to = this.raw.length) {
    let out = '';
    for (let i = from; i < to; i++) out += !this.gone[i] ? this.raw[i] : this.marks.get(i)?.kind === QUOTE ? `« ${this.marks.get(i).value} »` : ' ';
    return out.replace(/\s+/g, ' ').trim();
  }
}

const servicesOf = marks => marks.filter(m => m.kind === SERVICE).map(m => m.value);
const quotesOf = marks => marks.filter(m => m.kind === QUOTE).map(m => m.value);
const uniq = list => [...new Set(list)];

// ---- Numbers, days, hours ----
const NUMBERS = { un: 1, une: 1, one: 1, deux: 2, two: 2, trois: 3, three: 3, quatre: 4, four: 4, cinq: 5, five: 5, six: 6, sept: 7, seven: 7, huit: 8, eight: 8, neuf: 9, nine: 9,
  dix: 10, ten: 10, onze: 11, eleven: 11, douze: 12, twelve: 12, quinze: 15, fifteen: 15, vingt: 20, twenty: 20, trente: 30, thirty: 30, 'quarante-cinq': 45, 'forty-five': 45 };
const NUM = `(?:\\d{1,5}|${Object.keys(NUMBERS).sort((a, b) => b.length - a.length).join('|')})`;
const number = s => NUMBERS[s] ?? Number(String(s).replace(',', '.'));
const DAYS = [['dimanches?', 'sundays?'], ['lundis?', 'mondays?'], ['mardis?', 'tuesdays?'], ['mercredis?', 'wednesdays?'], ['jeudis?', 'thursdays?'], ['vendredis?', 'fridays?'], ['samedis?', 'saturdays?']];
const DAY = `(?:${DAYS.flat().join('|')})`;
const dayOf = w => DAYS.findIndex(names => names.some(n => new RegExp(`^${n}$`).test(w)));
const HOUR = "(?:(?<noon>midi|noon)|(?<midnight>minuit|midnight)|(?<h>\\d{1,2})(?:(?<unit>\\s*(?:heures?|h|o'clock)|\\s*:)(?:\\s*(?<m>[0-5]\\d))?)?(?:\\s*(?<ampm>am|pm|a\\.m\\.?|p\\.m\\.?))?)(?![\\d%])"
  + "(?:\\s+(?<more>et demie?|et quart|moins le quart))?(?:\\s+(?<part>du matin|du soir|de l'apres-midi|de la nuit|in the morning|in the evening|in the afternoon|at night))?\\b";
const PARTS = { matin: 'morning', morning: 'morning', midi: 'noon', noon: 'noon', 'apres-midi': 'afternoon', afternoon: 'afternoon', soir: 'evening', evening: 'evening', nuit: 'night', night: 'night', minuit: 'midnight', midnight: 'midnight' };
const partOf = w => PARTS[Object.keys(PARTS).find(k => String(w || '').includes(k))] || null;
export const DEFAULT_HOUR = { morning: 8, noon: 12, afternoon: 14, evening: 20, night: 3, midnight: 0 };

/** An hour written at this very place: « 8h30 », « 20:15 », « 8 pm », « midi et demi ». */
function hourAt(s, from) {
  const m = s.at(HOUR, from);
  if (!m) return null;
  const n = m.n;
  let h = n.noon ? 12 : n.midnight ? 0 : Number(n.h), min = Number(n.m || 0);
  if (n.ampm) { if (h < 1 || h > 12) return null; h = (h % 12) + (n.ampm[0] === 'p' ? 12 : 0); }
  if (n.more === 'et quart') min = 15; else if (n.more === 'moins le quart') { min = 45; h = (h + 23) % 24; } else if (n.more) min = 30;
  if (h > 24 || (h === 24 && min)) return null;
  // « à 8 » alone is only an hour after « at »: elsewhere it could be anything.
  return { h: h % 24, min, end: m.end, bare: !n.unit && !n.ampm && !n.noon && !n.midnight, fixed: !!(n.ampm || n.noon || n.midnight), part: partOf(n.part) };
}
/** « tous les soirs à 8 h » is at 20:00. */
function onTheClock(x, part) {
  const p = x.part || part;
  if (x.fixed || !p) return x.h;
  if (p === 'evening' && x.h >= 5 && x.h < 12) return x.h + 12;
  if (p === 'afternoon' && x.h >= 1 && x.h < 8) return x.h + 12;
  if (p === 'night' && x.h >= 9 && x.h < 12) return x.h + 12;
  return x.h;
}

// ---- Schedules ----
const EACH = '(?:tou(?:te)?s les|chaque|every|each)';
const MOMENT = "(?:matin(?:ee)?s?|midis?|apres-midis?|soir(?:ee)?s?|nuits?|mornings?|noons?|afternoons?|evenings?|nights?)";

/** Hours following a word like « à » or « at », as many as are listed. */
function hoursFrom(s, near = -1, freely = false) {
  const list = [];
  const follow = (first, start) => {
    list.push(first);
    let end = first.end, c;
    while ((c = s.at("\\s*(?:,|et|and|&|puis|then)\\s*(?:(?:a|at|vers)\\s+)?", end))) {
      const x = hourAt(s, c.end);
      if (!x || (x.bare && !first.bare)) break;
      list.push(x); end = x.end;
    }
    s.blank(start, end);
  };
  for (let from = 0, p; !list.length && (p = s.find("\\b(a partir de|a|vers|at|around|des|pour|@)\\s+", from)); from = p.end) {
    const x = hourAt(s, p.end);
    if (x && (!x.bare || p.g[0] === 'at')) follow(x, p.at);
  }
  if (!list.length && near >= 0) {
    const gap = s.at('[\\s,]*', near), x = hourAt(s, gap.end);
    if (x && !x.bare) follow(x, gap.end);
  }
  if (!list.length && freely) {
    const m = s.find('(?<![\\w.,:])\\d{1,2}\\s*(?:h|:|am|pm)'), x = m && hourAt(s, m.at);
    if (x) follow(x, m.at);
  }
  return list;
}

/**
 * What the sentence says about time: null when it says nothing, otherwise the
 * list of moments. `hours: null` means none was given: a default one is taken.
 */
function readSchedule(s) {
  let every = null, days = null, dom = null, preset = null, part = null, seen = false, near = -1, range = null, m;
  const mark = x => { seen = true; near = Math.max(near, x.end); return x; };
  const add = list => { days = uniq([...(days || []), ...list]); };

  if ((m = s.take('\\b(?:(deux|2|trois|3) fois par jour|(twice|two times|2 times|three times|3 times) (?:a|per) day)\\b'))) { mark(m); preset = /tr|th|3/.test(m.g[0] || m.g[1]) && !/^tw/.test(m.g[1] || '') ? [8, 14, 20] : [8, 20]; }
  if ((m = s.take(`\\b(?:${EACH} )?(?:matins? et (?:${EACH} |le )?soirs?|mornings? and (?:${EACH} )?evenings?)\\b`))) { mark(m); preset = [8, 20]; }
  if ((m = s.take(`\\b${EACH}\\s+(${NUM})\\s*(minutes?|mins?|mn|heures?|hours?|hrs?|h|jours?|days?|semaines?|weeks?)\\b`))) { mark(m); every = { n: number(m.g[0]), unit: /^m/.test(m.g[1]) ? 'm' : /^h/.test(m.g[1]) ? 'h' : /^(j|d)/.test(m.g[1]) ? 'd' : 'w' }; }
  else if ((m = s.take(`\\b(?:${EACH}\\s+(?:(demi[- ]?heures?|half(?:[- ]an?)?[- ]hour)|(quarts? d'heure|quarter(?: of an)?[- ]hour)|(minutes?)|heures?|hours?)|hourly|une fois par heure|once (?:an|per) hour)\\b`))) { mark(m); every = m.g[0] ? { n: 30, unit: 'm' } : m.g[1] ? { n: 15, unit: 'm' } : m.g[2] ? { n: 1, unit: 'm' } : { n: 1, unit: 'h' }; }
  if (every && (m = s.find('\\b(?:entre|between|de|from)\\s+'))) {
    const a = hourAt(s, m.end), to = a && s.at("\\s*(?:et|and|a|to|until|jusqu'a)\\s+", a.end), b = to && hourAt(s, to.end);
    if (b && !(a.bare && b.bare)) { range = [a.h, b.h]; if (a.min || b.min || a.h >= b.h) return { bad: true }; s.blank(m.at, b.end); }
  }

  while ((m = s.take(`(?:\\b(?:${EACH} (?:jours?|days?) )?(?:du|de|from)\\s+)?\\b(${DAY})\\s*(?:au|a|to|through|until|jusqu'au|-)\\s*(${DAY})\\b`))) {
    mark(m);
    const b = dayOf(m.g[1]), l = []; let d = dayOf(m.g[0]);
    for (l.push(d); d !== b;) l.push(d = (d + 1) % 7);
    add(l);
  }
  if ((m = s.take(`\\b(?:en semaine|(?:(?:${EACH}|les|on|on the)\\s+)?(?:jours? (?:de (?:la )?semaine|ouvres?|ouvrables?)|week ?days?|working days?|business days?))\\b`))) { mark(m); add([1, 2, 3, 4, 5]); }
  if ((m = s.take(`\\b(?:(?:${EACH}|le|les|on|the|pendant|durant|during)\\s+)*week-?ends?\\b`))) { mark(m); add([6, 0]); }
  while ((m = s.take(`\\b(?:${EACH}|les?|on)\\s+(${DAY}(?:\\s*(?:,|et|and|&)\\s*(?:(?:${EACH}|les?|on)\\s+)?${DAY})*)\\b(?:\\s+(${MOMENT})\\b)?`))) {
    mark(m); part = partOf(m.g[1]) || part;
    add(m.g[0].match(new RegExp(DAY, 'g')).map(dayOf));
  }
  if ((m = s.take(`\\b(?:${EACH} (\\d{1,2})(?:er)? (?:du|de chaque|of the|of each) (?:mois|month)|(?:chaque |tous les )?(?:mois )?le (?:(\\d{1,2})(?:er)?|premier(?: jour)?) (?:du|de chaque|de tous les) mois|(?:tous )?les premiers(?: jours?)? (?:du|de chaque) mois|(?:chaque|tous les) mois,? le (\\d{1,2})(?:er)?|(?:on )?the (?:first|(\\d{1,2})(?:st|nd|rd|th)?)(?: day)? of (?:the|each|every) month|(?:${EACH}) mois|mensuel(?:le)?s?(?:ment)?|une fois par mois|monthly|(?:every|each) month|once (?:a|per) month)\\b`))) {
    mark(m); dom = Number(m.g.find(Boolean) || 1);
    if (dom < 1 || dom > 31 || days) return { bad: true };
  }
  if ((m = s.take(`\\b(?:${EACH} semaines?|(?:une|1) fois par semaine|hebdo(?:madaires?)?(?:ment)?|weekly|(?:every|each) week|once (?:a|per) week)\\b`))) { mark(m); if (!days) add([1]); }
  if ((m = s.take(`\\b(?:${EACH}\\s+(?:jours?|days?|(${MOMENT}))|quotidien(?:ne)?s?(?:ment)?|daily|(nightly)|une fois par jour|once (?:a|per) day)\\b(?:\\s+(${MOMENT})\\b)?`))) { mark(m); part = partOf(m.g[0] || m.g[1] || m.g[2]) || part; if (!days && dom === null) add([0, 1, 2, 3, 4, 5, 6]); }
  // « le soir », « at night »: a habit when nothing else says how often.
  if ((m = s.take("\\b(?:(?:pendant|durant|during) )?(?:le (matin|midi|soir)|l'(apres-midi)|la (nuit)|in the (morning|afternoon|evening)|(overnight)|at (night))\\b"))) { mark(m); part = partOf(m.g.find(Boolean)) || part; if (!days && dom === null && !every) add([0, 1, 2, 3, 4, 5, 6]); }
  if (!seen) return null;

  const all = !days || days.length === 7, dow = all ? '*' : days.slice().sort((a, b) => a - b);
  if (every) {
    const { n, unit } = every;
    if (!(n >= 1) || dom !== null || preset || (part && !range)) return { bad: true };
    if (unit === 'm' && n % 60) {
      if (!range && all) return { list: [{ k: 'interval', every: `${n}m` }] };
      if (60 % n) return { bad: true };
      return { list: [{ k: 'cron', minute: n === 1 ? '*' : `*/${n}`, hours: range ? `${range[0]}-${range[1] - 1}` : '*', dom: '*', days: dow }] };
    }
    if (unit === 'm' || unit === 'h') {
      const h = unit === 'h' ? n : n / 60;
      if (24 % h === 0 && h < 24) return { list: [{ k: 'cron', minute: 0, hours: `${range ? `${range[0]}-${range[1]}` : '*'}${h > 1 ? `/${h}` : ''}`, dom: '*', days: dow }] };
      return range || !all ? { bad: true } : { list: [{ k: 'interval', every: h % 24 ? `${h}h` : `${h / 24}d` }] };
    }
    if (n > 1 || unit === 'w') {
      if (range || days) return { bad: true };
      if (n > 1) return hoursFrom(s, near).length ? { bad: true } : { list: [{ k: 'interval', every: `${unit === 'w' ? 7 * n : n}d` }] };
      days = [1];
    }
  }
  const hours = hoursFrom(s, near);
  const clock = hours.map(x => ({ h: onTheClock(x, part), min: x.min }));
  return { list: moments(clock.length ? clock : preset ? preset.map(h => ({ h, min: 0 })) : null, { dom: dom ?? '*', days: !days || days.length === 7 ? '*' : days.slice().sort((a, b) => a - b), part }) };
}

/** One entry per distinct minute: « 8 h et 20 h » is one schedule, « 8 h et 9 h 30 » two. */
function moments(clock, { dom, days, part }) {
  if (!clock) return [{ k: 'cron', minute: 0, hours: null, dom, days, ...(part ? { part } : {}) }];
  return uniq(clock.map(x => x.min)).map(min => ({ k: 'cron', minute: min, hours: uniq(clock.filter(x => x.min === min).map(x => x.h)).sort((a, b) => a - b), dom, days, ...(part ? { part } : {}) }));
}

// ---- Times of the week when something holds: « la nuit », « sauf entre 12 h et 14 h » ----
const LITTLE = "(?:\\s*(?:(?:pendant|durant|during|through(?:out)?|over|dans|la|le|les|en|de|des|du|on|at|in|the|my|mes)(?![a-z0-9'])|l'))*\\s*";
/** « la nuit dernière », « le lundi 24 »: one of them, not all. */
const EVERY_ONE = "(?![a-z0-9'])(?!\\s+(?:\\d+(?!\\d*\\s*(?:h|:))|dernie|prochain|passee?s?\\b|suivante?s?\\b|d'apres|last|next|feries?|de (?:noel|l'an)))";
const WORKDAYS = [1, 2, 3, 4, 5];
const PERIODS = [
  ["(?:heures?|horaires?) (?:de (?:bureau|travail)|ouvrees?|ouvrables?)|(?:office|business|working|work) hours", { days: WORKDAYS, hours: [9 * 60, 18 * 60] }],
  ["semaine|week ?days?|week(?!\\s*-?ends?)|jours? (?:de (?:la )?semaine|ouvres?|ouvrables?)|(?:working|business|work) ?days?", { days: WORKDAYS }],
  ['week-?ends?', { days: [6, 0] }],
  ['nuits?|night(?:s|time)?|overnight', { hours: NIGHT }],
  ["jour(?:nee)?s?(?!\\s+(?:ou|que|de)\\b)|daytime|(?<=\\b(?:during|in|by|over|through(?:out)?) (?:the )?)day", { hours: DAYTIME }],
  ['matin(?:ee)?s?|mornings?', { hours: [6 * 60, 12 * 60] }],
  ['midis?|lunch ?(?:time|break)', { hours: [12 * 60, 14 * 60] }],
  ['apres[- ]midis?|afternoons?', { hours: [12 * 60, 18 * 60] }],
  ['soir(?:ee)?s?|evenings?', { hours: [18 * 60, 0] }],
];

/** « entre 22 h et 6 h », « from 8 to 10pm », « 8h-18h », « après 22 h »: a stretch of the clock. */
function rangeAt(s, from) {
  const minutes = x => onTheClock(x) * 60 + x.min;
  const word = s.at('(?:entre|de|between|from)\\s+', from), a = hourAt(s, word ? word.end : from);
  const to = a && s.at(`\\s*(?:(?:et|a|jusqu'a|and|to|until|till?)(?![a-z0-9'])|[-–—])\\s*`, a.end), b = to && hourAt(s, to.end);
  if (b) {
    if (a.bare && b.bare) return null;
    const end = minutes(b);
    let start = minutes(a);
    // « between 8 and 10 pm »: in the evening, both of them.
    if (a.bare && (b.fixed || b.part) && a.h <= 12) start = [0, 12].map(h => (a.h % 12 + h) * 60 + a.min).sort((x, y) => (end - x + 1440) % 1440 - (end - y + 1440) % 1440)[0];
    return start === end ? null : { hours: [start, end], end: b.end };
  }
  const edge = s.at("(?:(apres|a partir de|passe|des|after|past|from|starting(?: at)?)|avant|before)\\s+", from), x = edge && hourAt(s, edge.end);
  // « après 22 h » is when, « après 2 h » may be how long.
  if (!x || x.bare || (/^(?:a[pf]|pas)/.test(edge.g[0] || '') && x.h < 13 && !x.fixed && !x.part)) return null;
  const at = minutes(x);
  if (!edge.g[0]) return at ? { hours: [0, at], end: x.end } : null;
  return { hours: [at, at >= 18 * 60 || at < 5 * 60 ? NIGHT[1] : 0], end: x.end };
}
/** Days by their names: « du lundi au vendredi », « le samedi et le dimanche ». */
function daysAt(s, from) {
  const range = s.at(`(${DAY})\\s*(?:au|a|to|through|until|jusqu'au|-)\\s*(${DAY})${EVERY_ONE}`, from);
  if (range) {
    const days = [dayOf(range.g[0])], last = dayOf(range.g[1]);
    while (days.at(-1) !== last) days.push((days.at(-1) + 1) % 7);
    return { days, end: range.end };
  }
  const list = s.at(`${DAY}(?:\\s*(?:,|et|ou|ni|and|or|nor|&)\\s*(?:(?:les?|on)\\s+)?${DAY})*${EVERY_ONE}`, from);
  return list && { days: uniq(list.text.match(new RegExp(DAY, 'g')).map(dayOf)), end: list.end };
}
/** A part of the week written at this very place, days and hours together: « en semaine de 8 h à 18 h ». */
function periodAt(s, from) {
  let end = from, days = null, hours = null;
  for (;;) {
    const next = s.at('[\\s,(]*', end).end, start = s.at(LITTLE, next).end;
    let found = daysAt(s, start);
    for (const [words, said] of found ? [] : PERIODS) { const m = s.at(`(?:${words})${EVERY_ONE}`, start); if (m) { found = { ...said, end: m.end }; break; } }
    found ||= rangeAt(s, next);
    if (!found || (found.days && days) || (found.hours && hours)) break;
    days = found.days || days; hours = found.hours || hours; end = found.end;
  }
  return days || hours ? { days, hours, end } : null;
}

const NOTICE = "(?:alertes?|messages?|notifications?|notifs?|alerts?)";
const EXCEPT_WHEN = `(?<quiet>(?:\\bne\\s+(?:(?:me|nous)\\s+|m')|\\bn')(?:previen\\w*|derange\\w*|reveille\\w*|averti\\w*|alerte\\w*|notifie\\w*|envoie\\w*|embete\\w*|dis|ecris)\\s+(?:pas|plus|rien|jamais)|(?:do not|don't|never)\\s+(?:tell|disturb|bother|wake|notify|alert|ping|text|message|warn|write to)\\s+(?:me|us)(?:\\s+up)?`
  + `|(?:arrete[rsz]?|evite[rsz]?|pas besoin|inutile) (?:de |d')(?:(?:me|nous) |m')(?:prevenir|deranger|reveiller|avertir|alerter|notifier|embeter|ecrire|envoyer (?:des? |tes |les )?${NOTICE})|stop (?:telling|waking|bothering|messaging|notifying|alerting|pinging|texting|disturbing|warning) (?:me|us)(?: up)?)`
  + `|(?<loose>en dehors(?= de)|hors|outside(?: of)?)`
  + `|(?<not>(?<!\\b(?:ne |n')[a-z' -]{1,25} )(?:pas|jamais)(?: (?:d'|de )${NOTICE})?|(?:aucune?|no)\\s+${NOTICE}|rien|nothing|sauf|excepte|hormis|a l'exception(?= de)|a part|ni|except(?:ing)?(?: for)?|unless|never|not|nor)`;
/** Words that take a time out of what stands before them. */
const BUT = /^(?:sauf|excepte|hormis|a l'exception|a part|except|unless)/;
/** « même la nuit », « even on weekends »: that time counts too. « le même jour » says something else. */
const EVEN_WHEN = "(?<even>(?:meme|y compris|even|including)(?=\\s+(?:l[ae]s?|en|du|de|entre|apres|avant|pendant|durant|si|quand|on|at|in|if|when|during|over|between|after|before|the|week-?ends?)(?![a-z0-9'])|\\s+l'))";
const ANY_TIME = "[\\s,(]*\\b(?:a (?:toute|n'importe quelle) heure(?: d(?:e la journee|u jour)(?: (?:et|ou|comme) de la nuit)?)?|a tout moment|n'importe quand|tout le temps|en permanence|en continu|(?:de |le )?jour (?:et|ou|comme) (?:de |la )?nuit|(?:de |la )?nuit (?:et|ou|comme) (?:de |le )?jour|24 ?(?:h|heures) ?(?:/|sur) ?24(?:\\s*(?:,|et)?\\s*7 ?(?:j|jours) ?(?:/|sur) ?7)?|7 ?(?:j|jours) ?(?:/|sur) ?7|24 ?/ ?7|(?:at )?any ?time(?: of (?:the )?day)?(?: or night)?(?! (?:a|an|the|it|one|my|some|any|i)\\b)|at all (?:times|hours)|all the time|day (?:and|or) night|night (?:and|or) day|(?:a?round) the clock)(?![a-z0-9'])[),]?";
const IT_IS = "(?:c'est|on est|il fait|it's|it is|we are|we're)", IF = '(?:si|quand|lorsque|if|when)';
const ONLY_WHEN = `seulement|uniquement|exclusivement|juste|only|just|(?<!\\b(?:des|fois|aussitot|tant|alors|depuis) )que|${IF}\\s+${IT_IS}`;
/** Where a time of the week can start without any such word in front. */
const ON_ITS_OWN = "(?<!\\b(?:tou(?:te)?s|chaque|every|each|all|ces?|cette|this|that|next|last) )(?=(?:pendant|durant|during|over|l[ae]s?|en|dans|du|on|at|in|entre|de|between|from|apres|a partir de|passe|des|after|past|starting|avant|before|week-?ends?|week ?days?|jours? ouvr\\w+|overnight|\\d{1,2}\\s*[h:])(?![a-z])|l'|"
  + `${DAY}\\s*(?:au|to|through|-)\\s*${DAY})`;

/**
 * Every time of the week the sentence gives, taken nowhere yet: `bare` when no
 * word like « sauf » or « seulement » introduces it — it may be a schedule then.
 */
function timesOf(s) {
  const out = [], free = (at, end) => !out.some(p => at < p.end && end > p.at);
  const add = (at, from, flags) => {
    let p = periodAt(s, from);
    if (!p || !free(at, p.end)) return at;
    for (;;) {
      const only = s.at('\\s*,?\\s*\\b(?:seulement|uniquement|exclusivement|only)\\b(?!\\s+(?:si|if|quand|when|les|the)\\b)', p.end);
      if (only && !flags.not && !flags.even) p.end = only.end;
      // « si, la nuit, un appareil se connecte »: its commas go with it.
      const open = /[,(]\s*$/.exec(s.t.slice(0, at)), close = open && s.at('\\s*[,)]', p.end);
      if (close) { at = open.index; p.end = close.end; }
      out.push({ at, ...p, ...flags });
      const and = s.at("(?:\\s*,)?\\s*(?:et|ou|and|or|&)(?![a-z0-9'])", p.end), next = and && periodAt(s, and.end);
      if (!next || !free(and.at, next.end)) return p.end;
      at = and.at; p = next;
    }
  };
  for (let from = 0, m; (m = s.find(`(?:[\\s,(]*(?<![a-z0-9'])(?:mais|et|but|and)\\s+)?(?:surtout\\s+)?(?<![a-z0-9'])(?:${EXCEPT_WHEN}|${EVEN_WHEN}|${ONLY_WHEN})(?![a-z0-9'])(?:\\s+${IF})?(?:\\s+${IT_IS})?\\s*`, from));) {
    const not = m.n.quiet || m.n.not || m.n.loose;
    from = Math.max(add(m.at, m.end, m.n.even ? { even: true } : not ? { not: true, ...(m.n.loose ? { loose: true } : BUT.test(not) ? { but: true } : {}) } : {}), m.at + 1);
  }
  for (let from = 0, m; (m = s.find(`(?<![a-z0-9'])${ON_ITS_OWN}`, from));) from = Math.max(add(m.at, m.at, { bare: true }), m.at + 1);
  return out.sort((a, b) => a.at - b.at);
}

/**
 * « rappelle-moi tous les matins de ne pas travailler le week-end »: where the
 * text of a reminder starts, once a whole schedule stands before it. -1 when none does.
 */
function textOf(s, from) {
  let found = -1, tries = 0;
  for (let at = from, m; tries++ < 8 && (m = s.find("(?<![a-z0-9'])(?:(?:de|que|not to|to|that|about|pour)(?![a-z0-9'])|d'|qu'|:(?=\\s))", at)); at = m.end) {
    const head = new Sentence(s.t.slice(from, m.at));
    for (const p of timesOf(head)) if (p.not && !p.loose) head.blank(p.at, p.end);
    if (readSchedule(head)?.list && !/[a-z0-9]/.test(head.t)) found = m.at;
  }
  return found;
}

// ---- Quotes, services, where to write ----
/** The answer to « which bot? » comes back as « … — sur le compte « X » ». */
function takeSuffix(s, channels) {
  const m = s.find(' [—-] sur le compte\\s+["«“]\\s*([^"»”]+?)\\s*["»”]\\s*$');
  if (!m) return null;
  const name = flat(s.raw.slice(...m.i[1])).trim(), c = channels.find(x => flat(x.canal) === name);
  s.blank(m.at, m.end);
  return c ? { canal: c.canal } : { bad: true };
}
/** Texts between quotes are the person's own: nothing inside them is an order. */
function takeQuotes(s, services, channels) {
  for (let m; (m = s.find('[«“]\\s*([^«»“”]*?)\\s*[»”]|"\\s*([^"]*?)\\s*"'));) {
    const at = m.i[1] || m.i[2], text = s.raw.slice(at[0], at[1]).trim();
    const own = services.find(x => x.names.includes(flat(text))), account = !own && channels.find(c => [c.canal, c.compte].some(n => n && flat(n).trim() === flat(text)));
    s.blank(m.at, m.end, own ? SERVICE : account ? ACCOUNT : QUOTE, own ? own.id : account ? account.canal : text);
  }
}
/** Every installed service named in the sentence becomes a mark, the longest name first. */
function takeServices(s, services) {
  const names = services.flatMap(x => [...x.names.map(n => ({ n, id: x.id })), ...(x.aliases || []).map(n => ({ n, id: x.id, alias: true }))]).filter(x => x.n.length >= 2).sort((a, b) => b.n.length - a.n.length);
  const doubtful = new Set(names.filter(x => names.some(y => y.n === x.n && y.id !== x.id)).map(x => x.n));
  for (const { n, id, alias } of names) {
    const source = `(?<![a-z0-9])${escape(n).replace(/[\s-]+/g, '[\\s-]*')}(?![a-z0-9])`;
    for (let m; (m = s.find(source));) {
      if (doubtful.has(n)) return { doubtful: s.raw.slice(m.at, m.end) };
      s.blank(m.at, m.end, SERVICE, id);
      if (alias) s.marks.get(m.at).alias = true;
    }
  }
  return {};
}

const TYPES = { telegram: 'out.telegram', discord: 'out.discord', slack: 'out.slack', ntfy: 'out.ntfy' };
const BY = '(?:(?:uniquement|seulement|only|just)\\s+)?(?:sur|par|via|dans|avec|on|by|through|over|in|to|using|with|a|vers)\\s+(?:(?:mon|ma|mes|le|la|les|the|my|un|une|an?)\\s+)?';
const SPOT = '(?:canal|compte|bot|salon|groupe|chat|channel|account|group|discussion)';
/** Ways to write to someone that the Hub does not have. Naming one is understood, and answered. */
const NOT_HERE = [
  ['mail', "(?:(?:par|via|by|through|per)\\s+(?:(?:une?|an?|mon|my)\\s+)?(?:e-?mails?|mails?|courriels?)|(?:sur|dans|to|on|in|a)\\s+(?:ma|mon|my)\\s+(?:boite(?: mail)?|adresse(?: mail)?|e-?mail|mail|inbox|mailbox))(?![a-z0-9])"],
  ['SMS', '(?:(?:par|via|by|through|per|en)\\s+)(?:(?:une?|an?)\\s+)?(?:sms|textos?|text(?: message)?)(?![a-z0-9])'],
  ...['WhatsApp', 'Signal', 'Teams', 'Messenger', 'Matrix', 'Mattermost', 'Gotify', 'Pushover', 'Google Chat', 'Instagram', 'iMessage'].map(name => [name, `${BY}(?:microsoft\\s+)?${name.toLowerCase().replace(' ', '\\s*')}(?![a-z0-9])`]),
];
/** « envoie-moi un mail quand… », « text me when… »: both the order to tell and the way to do it. */
const TELL_THERE = [
  ['mail', "(?:(?:envoi(?:e|es|er)|envoyer|ecri(?:s|t|re))[- ]?(?:moi|nous)\\s+(?:une?\\s+)?(?:petit\\s+)?|(?:m'|me |nous )(?:envoi(?:e|es|er)|envoyer|ecri(?:s|t|re))\\s+(?:une?\\s+)?|sends?\\s+(?:me|us)\\s+(?:an?\\s+)?)(?:e-?mails?|mails?|courriels?)(?![a-z0-9])|\\be-?mail\\s+(?:me|us)\\b"],
  ['SMS', "(?:(?:envoi(?:e|es|er)|envoyer|ecri(?:s|t|re))[- ]?(?:moi|nous)\\s+(?:une?\\s+)?|(?:m'|me |nous )(?:envoi(?:e|es|er)|envoyer)\\s+(?:une?\\s+)?|sends?\\s+(?:me|us)\\s+(?:an?\\s+)?)(?:sms|textos?)(?![a-z0-9])"],
];
function takeElsewhere(s) {
  for (const [name, re] of TELL_THERE) { const m = s.find(`(?<![a-z0-9])(?:${re})`); if (m) { s.blank(m.at, m.end, NOTIFY, true); return { none: name }; } }
  for (const [name, re] of NOT_HERE) if (s.take(`(?<![a-z0-9])(?:${re})`)) return { none: name };
  return null;
}
/** Telegram, Discord…, one of their accounts by its name, or the Hub's journal. */
function takeChannel(s, channels, strict = false, next = false) {
  const ON = !strict ? `(?:${BY})?` : next ? `(?:${BY}|(?:,|et|and)\\s*(?:sur\\s+|on\\s+)?)` : BY;
  const quoted = s.take(`(?:\\b${BY})?(?:\\b${SPOT}\\s+)?(?:\\b(?:telegram|discord|slack|ntfy)\\s+)?${ACCOUNT}(?:\\s+(?:sur|de|on)\\s+(?:telegram|discord|slack|ntfy)\\b)?`);
  if (quoted) return { canal: quoted.marks.find(x => x.kind === ACCOUNT).value };
  const named = channels.filter(c => c.compte && flat(c.compte).trim().length >= 2).sort((a, b) => b.compte.length - a.compte.length);
  for (const c of named) {
    const name = flat(c.compte).trim().split(/[^a-z0-9]+/).filter(Boolean).map(escape).join('[^a-z0-9]+');
    const type = Object.keys(TYPES).find(t => TYPES[t] === c.noeud?.type);
    if (!name || !type) continue;
    if (s.take(`\\b${ON}(?:${SPOT}\\s+)?${type}\\s*(?:${SPOT}\\s+)?(?:(?:de|du|d'|:|sur)\\s*)?[(«"“]?\\s*${name}\\b\\s*[)»"”]?`)
      || s.take(`\\b${ON}${SPOT}\\s+(?:${type}\\s+)?(?:(?:de|du|:)\\s+)?[(«"“]?\\s*${name}\\b\\s*[)»"”]?(?:\\s+(?:sur|de|on)\\s+${type}\\b)?`)) return { canal: c.canal };
  }
  for (const t of Object.keys(TYPES)) {
    let said = false;
    while (s.take(`(?<![a-z0-9])${ON}(?:${SPOT}\\s+)?${t}\\b(?:\\s+${SPOT}\\b)?`)) said = true;
    if (said) return { type: TYPES[t] };
  }
  if (s.take("\\b(?:(?:dans|au|sur|in|into|to|on)\\s+)?(?:le\\s+|the\\s+|un\\s+)?(?:journal|journaux|logs?)\\b(?:\\s+(?:du|de mon|of the|of my)\\s+hub\\b)?") || s.take("\\bthe hub'?s? (?:journal|logs?)\\b")) return { journal: true };
  return null;
}

/** Every place named, `first` included: « sur Telegram et Discord ». */
function takePlaces(s, channels, first, strict = false) {
  const all = first ? [first] : [], typeOf = w => w.type || channels.find(c => c.canal === w.canal)?.noeud?.type;
  while (all.length < 4 && !all.at(-1)?.bad) {
    const w = takeChannel(s, channels, strict, !!all.length) || (all.length ? null : takeElsewhere(s));
    if (!w) break;
    all.push(w);
  }
  // « un message Telegram sur mon compte Famille »: one place, named twice.
  return all.filter((w, i) => all.findIndex(x => JSON.stringify(x) === JSON.stringify(w)) === i && !(w.type && all.some(x => x.canal && typeOf(x) === w.type)));
}

// ---- Telling the person ----
const SMALL = '(?:(?:petite?|court|quick|short|simple)\\s+)?';
const TELL = [
  // « envoie-moi une alerte », « send me a message »: the noun belongs to the verb, it is not an event.
  `(?:que tu )?(?:me |m'|nous )?(?:envoi(?:e|es|er)|envoy(?:er|ez)|fais|fasses|faire|cree[rsz]?|ajoute[rsz]?|programme[rsz]?|mets|mettre|poste[rz]?|recevoir|recois|balance|file|passe|ecris|ecrire)(?:[- ]?(?:moi|nous))?\\s+(?:un|une|des|le|la|l')\\s*${SMALL}(?:message|alerte|notification|notif|mp|ping|mot|signe|push|avertissement|rappel)s?\\b`,
  `(?:to )?(?:sends?|gives?|posts?|gets?|receive|drop|shoot|write|create|add|set|make)(?:\\s+(?:me|us))?\\s+(?:an?|the|some)?\\s*${SMALL}(?:message|alert|notification|ping|heads[- ]up|note|text|push|reminder|warning)s?\\b`,
  "(?:que tu |de )?(?:me |m'|nous )(?:preven(?:ir|e)|previen(?:s|t|ne|nes)|averti(?:r|s|t|sse|sses)|alerter?|alertes|notifier?|notifies|informer?|informes|signaler?|signales|dire|dises|tenir (?:au courant|informee?))\\b",
  "(?:previens|prevenez|avertis|alerte|notifie|informe|signale|tiens|dis|dites|ecris|ecrivez)[- ]*(?:le[- ])?(?:moi|nous)(?: (?:au courant|informee?|signe))?(?![a-z])",
  "fais[- ](?:le[- ])?(?:moi|nous)(?: le)? (?:savoir|signe)\\b",
  "(?:etre|sois|soit) (?:prevenue?s?|avertie?s?|alertee?s?|notifiee?s?|informee?s?|tenue?s? au courant)\\b",
  "(?:to )?(?:notif(?:y|ies)|alerts?|tells?|warns?|pings?|informs?|messages?|texts?|writes?(?:\\s+to)?)\\s+(?:me|us)\\b",
  "let\\s+(?:me|us)\\s+know\\b", "keep\\s+(?:me|us)\\s+(?:posted|informed|updated)\\b",
  "(?:to )?(?:get|be|getting)\\s+(?:notified|alerted|warned|told|informed|pinged)\\b",
];
const WITH_DETAILS = "\\s*(?:avec|et|with|and)\\s+(?:tou(?:te)?s\\s+)?(?:les?|la|the|all the|leurs?|son|ses)?\\s*(?:details?|infos?|informations?|resume|nom|ip|its? details?)\\b";
function takeTell(s) {
  let seen = false;
  for (const source of TELL) for (let m; (m = s.find(`\\b${source}`));) {
    const d = s.at(WITH_DETAILS, m.end);
    s.blank(m.at, d ? d.end : m.end, NOTIFY, true); seen = true;
  }
  return seen;
}

// ---- What can happen ----
const WHEN = "\\b(?:quand|lorsque|lorsqu'|des qu(?:e\\b|')|si|s'(?=ils?\\b|elles?\\b)|a chaque(?: fois)?(?: qu(?:e\\b|'))?|chaque fois qu(?:e\\b|')|a la moindre|au moindre|en cas d(?:e\\b|')|aussitot qu(?:e\\b|')|au cas ou|apres (?:chaque|une?)|pour (?:chaque|toute?|tou(?:te)?s les)|when(?:ever)?|if|as soon as|(?:every|each|any) ?time|in case of|once|at(?= the end of)|(?:for|on|upon|after) (?:each|every|any|an?))(?:(?<=')|(?![a-z0-9]))";
const ABOUT = `${NOTIFY}\\s*(?:(?:de|des|du|pour|about|of|for|on|quand)(?![a-z0-9'])|d'|:)?`;
const OR = "\\s*,?\\s*(?:(?:ou|et|or|and)(?![a-z0-9'])\\s*(?:aussi|egalement|also)?|,)\\s*(?:(?:quand|lorsque|si|des que|when(?:ever)?|if|en cas de|in case of|a chaque|pour|for)(?![a-z0-9']))?";
const SKIP = "(?:\\s*(?:(?:que|il y a|y a|y'a|there's|there (?:is|are)|on a|j'ai|i (?:have|get|receive)|i've got|we (?:get|have)|je recois|on recoit|ils?|elles?|it|they|jamais|ever|une?|des?|du|les?|la|one of|mon|ma|mes|nos|notre|chaque|tou(?:te)?s?|an?|the|any|some|my|our|each|every|all|of|new alert:)(?![a-z0-9'])|(?:qu|d|l|j)'))*\\s*";
const SVC = SERVICE;
const LIST = `${SVC}(?:\\s*(?:(?:,|et|ou|ni|and|or|nor)\\s*)(?:(?:de|sur|le|la|the)\\s+)?${SVC})*`;
const FROM = `(?:\\s*(?:sur|dans|de|du|chez|par|depuis|au|a|on|in|from|by|of|via|at|to|avec|with)\\s+(?:(?:le|la|mon|the|my)\\s+|l')?(?:(?:service|appli|app|serveur|server)\\s+)?${LIST})`;
const NETWORK = "(?:\\s*(?:a|au|sur|dans|to|on|in|within|de|du|of)\\s+(?:(?:le|mon|ma|notre|la|the|my|our)\\s+|l')?(?:reseau|wi-?fi|lan|network|maison|home(?: network)?|homelab|box|domicile)(?: local| domestique)?\\b)";
const DEVICE = '(?:appareils?(?: connectes?)?|peripheriques?|equipements?|machines?|objets?(?: connectes?)?|postes?|ordinateurs?|pcs?|telephones?|devices?|hosts?|hotes?|clients?|computers?|phones?|gadgets?)';
const NEW = '(?:nouve(?:aux?|lles?|l)|inconnue?s?|jamais vue?s?|new|unknown|unrecogni[sz]ed|non reconnue?s?)';
const UNKNOWN = "(?:que (?:je|l'on|on) (?:ne )?connai(?:s|t) pas|(?:that |which )?(?:i|we) (?:don't|do not) (?:know|recogni[sz]e))";
const JOINS = "(?:se connecte(?:nt)?|rejoi(?:nt|gnent)|arrive(?:nt)?|apparai(?:t|ssent)|debarque(?:nt)?|(?:est|sont) (?:detecte|trouve|vu|connecte|repere|decouvert|ajoute|present)e?s?|joins?|connects?|appears?|shows? up|pops? up|(?:is|are|gets?) (?:detected|found|seen|discovered|connected|added)|comes? online)";
const SEVERITY = '(critiques?|critical|graves?|serieu(?:x|ses?)|importante?s?|severes?|serious|hautes?|elevee?s?|high(?:[- ]severity)?|urgente?s?|majeure?s?|major)';
const HAPPENS = "(?:\\s+(?:(?:est|sont|a ete|is|are|has been|gets?)\\s+(?:levee?s?|declenchee?s?|emise?s?|creee?s?|detectee?s?|signalee?s?|trouvee?s?|reperee?s?|recue?s?|ouverte?s?|raised|triggered|fired|created|detected|reported|found|received|opened)|arrive(?:nt)?|tombe(?:nt)?|apparai(?:t|ssent)|survien(?:t|nent)|se declenche(?:nt)?|sort(?:ent)?|remonte(?:nt)?|a lieu|se produit|s'ouvre(?:nt)?|comes? (?:in|up)|fires?|happens?|occurs?|pops? up|appears?|opens?)\\b)?";
const DONE = "(?:(?:est|sont|is|are|a ete|has|s'est|se|soit)\\s+)?(?:termine(?:es?|s|nt)?|finie?s?|finit|finissent|finish(?:es|ed)?|acheve(?:es?|s)?|complete?(?:s|d|es)?|done|over|ended|ends)\\b";
const DOWN = "(?:tombe(?:nt)?(?:\\s+(?:en (?:panne|rade)|hors[- ]?(?:ligne|service)))?|(?:est|sont|passe(?:nt)?|devien(?:t|nent)|soit|se retrouve(?:nt)?)\\s+(?:hors[- ]?(?:ligne|service)|en (?:panne|rade|erreur|carafe)|injoignables?|indisponibles?|inaccessibles?|down|offline|plantee?s?|morte?s?|arretee?s?|stoppee?s?|eteinte?s?|hs|ko|deconnectee?s?)|ne\\s+(?:repond(?:ent)?|fonctionne(?:nt)?|marche(?:nt)?|tourne(?:nt)?)\\s+(?:plus|pas)|(?:n'est|ne sont)\\s+(?:plus|pas)\\s+(?:joignables?|disponibles?|en ligne|accessibles?|connectee?s?|up)|plante(?:nt)?|crashe(?:nt)?|lache(?:nt)?|s'arrete(?:nt)?|s'etei(?:nt|gnent)|se deconnecte(?:nt)?|(?:is|are|goes|go|gets?|becomes?|ha(?:s|ve) (?:gone|been))\\s+(?:down|offline|unreachable|unavailable|dead)|stops?\\s+(?:responding|working|answering|running)|crash(?:es)?|fails?|dies|(?:does(?:n't| not)|do(?:n't| not))\\s+(?:respond|answer|work)|(?:is(?:n't| not)|are(?:n't| not))\\s+(?:reachable|responding|available|up|online|working)|disconnects?|perd(?:ent)? (?:la|sa) connexion)\\b(?:\\s+any ?more\\b)?";
const UP = "(?:(?:revien(?:t|nent)|repart(?:ent)?|remarche(?:nt)?|refonctionne(?:nt)?)(?:\\s+(?:en ligne|a la normale|a la vie))?|(?:est|sont)\\s+(?:de retour|(?:de|a) nouveau\\s+(?:en ligne|joignables?|disponibles?|accessibles?|la|up)|retablie?s?|revenue?s?|reparee?s?)|repond(?:ent)?\\s+(?:de|a) nouveau|se\\s+(?:reconnecte(?:nt)?|retabli(?:t|ssent))|(?:is|are|comes?|gets?|goes)\\s+(?:back|up again|online again|restored)(?:\\s+(?:online|up|again))*|recovers?)\\b";
const CALM = "(?:(?:redevien(?:t|nent)|(?:est|sont|redevenue?s?)(?: (?:de|a) nouveau)?|repasse(?:nt)?|revien(?:t|nent)|(?:est|sont) (?:revenue?s?|repassee?s?)|retourne(?:nt)?|redescend(?:ent)?|retombe(?:nt)?|rentre(?:nt)?|(?:is|are|goes|go|gets?|comes?|falls?|drops?|returns?)(?: back)?)\\s+(?:(?:a la|to|dans l') ?)?(?:normale?s?|l'ordre|ordre)(?: again)?|redescend(?:ent)?|se calme(?:nt)?|calms? down|(?:is|are) (?:ok|okay|fine) again)\\b";
const FAILS = "(?:echoue(?:nt)?|plante(?:nt)?|rate(?:nt)?|(?:(?:est|sont|tombe(?:nt)?|passe(?:nt)?|finit|se termine(?:nt)?)\\s+)?en\\s+(?:echec|erreur)|fail(?:s|ures?|ed|ing)?|crash(?:es)?|errors?|(?:is|are)\\s+failing)\\b";
const WORKS = "(?:reussi(?:t|ssent)|se termine(?:nt)?(?:\\s+bien)?|finit|succeeds?|finishes|completes|(?:est|is)\\s+(?:termine|fini|done|finished))\\b";

/* The events services announce, by the id their manifests share. `both`: the
   word covers several of them (« une alerte » of MapMyLAN 3 is either kind). */
const EVENTS = [
  { ids: ['storm.detected'], re: '(?:(?:attaques?|attacks?)\\s+)?(?:ddos|dos|(?:par |en )?deni de service|denial of service)(?:\\s+attacks?)?|tempetes?|floods?' },
  { ids: ['host.alert'], re: "alertes?\\s+(?:d'hotes?|(?:de la |de |du )?sentinelle)|(?:host|sentinel)\\s+alerts?|(?:attaques?\\s+(?:par |en )?)?(?:force brute|brute[- ]force)(?:\\s+ssh)?(?:\\s+attacks?)?" },
  { ids: ['isolation.auto'], re: `${DEVICE}\\s+(?:est|sont|a ete|is|are|gets?|has been)\\s+(?:mise?s?\\s+en\\s+quarantaine|isolee?s?|isolated|quarantined|put in quarantine)|(?:mises?\\s+en\\s+quarantaine|isolations?(?:\\s+automatiques?)?|quarantines?)(?!\\s*(?:it|them|that|the|this|le|la|les|l')(?![a-z]))|(?:isole|met en quarantaine|isolates|quarantines)\\s+(?:(?:une?|an?)\\s+)?${DEVICE}` },
  { ids: ['host.compromised'], re: `${DEVICE}\\s+(?:(?:est|sont|semble(?:nt)?|parait|devient|a l'air|a ete|is|are|gets?|looks?|seems?|has been)\\s+)?(?:d'etre\\s+|etre\\s+)?(?:suspecte?s?|compromise?s?|piratee?s?|infectee?s?|hackee?s?|hacked|compromised|infected|suspicious)|(?:suspicious|compromised|infected|hacked)\\s+${DEVICE}|comportements?\\s+suspects?|suspicious\\s+behaviou?r` },
  { ids: ['threat.blocked'], re: '(?:adresses?(?:\\s+ip)?|ips?(?:\\s+address(?:es)?)?|menaces?|attaquants?|address(?:es)?|threats?|attackers?)\\s+(?:est|sont|a ete|is|are|gets?|has been)\\s+(?:bloquee?s?|bannie?s?|blocked|banned)|(?:adresses?(?:\\s+ip)?|ips?|menaces?)\\s+bloquee?s?|blocked\\s+(?:ip\\s+)?(?:address(?:es)?|ips?|threats?)|blocages?|(?:bloque|bannit|blocks|bans)\\s+(?:(?:une?|an?)\\s+)?(?:adresses?(?:\\s+ip)?|ips?(?:\\s+address)?|address|menaces?|threats?|attaquants?|attackers?)' },
  { ids: ['security.alert', 'alert.new'], kind: 'port.nouveau', re: "(?:nouveaux?\\s+)?ports?\\s+(?:(?:est\\s+)?(?:nouvellement\\s+)?ouverts?|s'ouvre(?:nt)?|is opened|opens)|(?:nouveaux?|new)\\s+(?:open\\s+)?ports?(?:\\s+(?:ouverts?|opens?|is opened))?|open(?:ed)?\\s+ports?" },
  { ids: ['intrusion.detected'], re: "(?:signes?|tentatives?|signs?|attempts?)\\s+(?:d'|of\\s+(?:an\\s+)?)(?:intrusions?|attaques?|attacks?|piratages?)|intrusions?(?:\\s+attempts?)?|attaques?|attacks?|piratages?|hacks?|break-?ins?|activites?\\s+suspectes?|suspicious\\s+activit(?:y|ies)|(?:quelqu'un|someone)\\s+(?:me\\s+)?(?:pirate|attaque|s'introduit|hacks|attacks|breaks in(?:to)?)" },
  { ids: ['device.new'], wide: true, re: `(?:${NEW}\\s+${DEVICE}(?:\\s+(?:${NEW}|${UNKNOWN}))?|${DEVICE}\\s+(?:${NEW}|${UNKNOWN}))(?:\\s+(?:qui\\s+)?${JOINS})?|(?:quelqu'un|quelque chose|someone|something)\\s+(?:(?:de |d')?${NEW}\\s+)?${JOINS}` },
  { ids: ['device.new'], wide: true, onlyNew: true, re: `${DEVICE}\\s+(?:qui\\s+)?${JOINS}` },
  { ids: ['scan.complete'], wide: true, re: `(?:network\\s+)?(?:scans?|balayages?)(?:\\s+(?:du|de mon|le|reseau|network|of the network|complet|full))*\\s+${DONE}|fin\\s+(?:du|d'un|des|de chaque|de)\\s+(?:scans?|balayages?)|end\\s+of\\s+(?:(?:the|an?|each|every)\\s+)?(?:network\\s+)?scans?` },
  { ids: ['audit.done'], wide: true, re: `(?:security\\s+)?audits?(?:\\s+(?:du|de mon|le|reseau|network|of the network|de securite|complet|full))*\\s+${DONE}|fin\\s+(?:du|d'un|des|de chaque|d')\\s*audits?|end\\s+of\\s+(?:(?:the|an?|each|every)\\s+)?(?:security\\s+)?audits?` },
  { ids: ['ticket.created'], severity: true, re: `(?:${NEW}\\s+)?tickets?(?:\\s+${NEW})?` },
  { ids: ['message.new'], severity: true, re: `(?:${NEW}\\s+)?(?:e-?mails?|mails?|courriels?)(?:\\s+${NEW})?` },
  { ids: ['security.alert', 'alert.new'], severity: true, re: `(?:${NEW}\\s+)?(?:alertes?\\s+(?:de\\s+)?securite|security\\s+alerts?)(?:\\s+${NEW})?` },
  { ids: ['alert.new', 'security.alert'], severity: true, both: true, re: `(?:${NEW}\\s+)?alert(?:es?|s)?(?:\\s+${NEW})?` },
  { ids: ['event.new'], severity: true, re: `(?:${NEW}\\s+)?(?:evenements?|events?)(?:\\s+${NEW})?` },
];
const ANNOUNCES = "(?:(?:me |nous )?(?:detecte|trouve|voit|voient|signale|repere|recoit|recoivent|leve|lance|emet|emettent|cree|remonte|annonce|declenche|envoie|envoient|a|ont|has|have|gets?|finds?|detects?|sees?|reports?|receives?|raises?|spots?|notices?|creates?|triggers?|fires?|sends?|announces?)(?:nt)?)(?![a-z0-9'])";
const THING = `(?:(?:services?|extensions?|applis?|applications?|apps?)(?:\\s+(?:du|de mon|de|of my|on my|in my|installee?s?|installed)(?:\\s+hub)?)?${NETWORK}?|quelque chose|something|anything)(?:\\s+(?:qui|that|which)\\b)?`;
const GUEST = '(?:machines? virtuelles?|virtual machines?|vms?|conteneurs?|containers?|lxcs?|cts?)';
const NODE = '(?:(?:n(?:œ|oe)uds?|nodes?)(?:\\s+(?:proxmox|du cluster|de la grappe|of the cluster))?|(?:proxmox|cluster)\\s+nodes?|hyperviseurs?|hypervisors?|proxmox)';
const MACHINE = '(?:machines?|postes?|pcs?|ordinateurs?|serveurs?|servers?|computers?|workstations?|agents?)';

/** What services measure, in people's words. Their own names are tried too. */
const METRICS = [
  { ids: ['host.cpu'], re: '(?:utilisation |usage |charge )?(?:du |de |of )?(?:cpu|processeur|processor)(?:\\s+(?:usage|load|use))?' },
  { ids: ['host.mem'], re: '(?:utilisation |usage )?(?:de la |de |of )?(?:memoire(?: vive)?|ram|memory)(?:\\s+(?:usage|use))?' },
  { ids: ['host.disk', 'storage'], re: '(?:utilisation |occupation |espace |usage )?(?:du |de |of )?(?:disques?(?: durs?)?|disks?)(?:\\s+(?:usage|space|use))?' },
  { ids: ['storage', 'host.disk'], re: '(?:utilisation |occupation |espace (?:de )?)?(?:du )?(?:stockages?|storage)(?:\\s+(?:usage|space|use|occupe))?' },
  { ids: ['health.score'], re: 'score de sante(?: du reseau)?|sante du reseau|(?:network\\s+)?health(?:\\s+score)?' },
  { ids: ['score', 'security.score'], re: 'security\\s+score|score de securite|note de securite' },
  { ids: ['score', 'security.score', 'health.score'], re: 'scores?' },
  { ids: ['open'], re: 'tickets?(?: (?:sont|are))? (?:ouverts?|en cours|open)|open tickets?|tickets?' },
  { ids: ['critical'], re: 'tickets?(?: (?:sont|are))? (?:critiques?|critical)|critical tickets?' },
  { ids: ['offline'], re: `${MACHINE}(?: (?:sont|est|are|is))? (?:hors[- ]?ligne|offline|down|deconnectee?s?)|offline ${MACHINE}` },
  { ids: ['nodes_down'], re: `${NODE}(?: (?:sont|est|are|is))? (?:hors[- ]?ligne|offline|down)|offline ${NODE}` },
  { ids: ['to_handle'], re: 'alertes? a traiter|alerts? to handle|pending alerts?' },
  { ids: ['devices.count'], re: `${DEVICE}(?: (?:connus?|connectes?|known|connected|sur le reseau|on the network))?|(?:known|connected) ${DEVICE}` },
  { ids: ['bloquees', 'security.bloquees'], re: "adresses?(?: ip)?(?: (?:sont|are))? bloquees?|blocked (?:ip )?(?:addresses|address|ips?)" },
  { ids: ['critiques', 'security.critiques'], re: 'constats? critiques?|critical findings?|failles? critiques?' },
];
const GT = "(?:(?:est|sont|passe(?:nt)?|monte(?:nt)?|devien(?:t|nent)|va|is|are|goes|go|rises?|gets?|climbs?|il y a|y a|there (?:is|are)|has|have|j'ai|i have)\\s+)?(?:au[- ]?dessus de|superieure?s? a|plus (?:haute?s? |elevee?s? )?(?:de\\b|que\\b|d'|qu')|above|over|higher than|greater than|more than|past)|depasse(?:nt)?|exceeds?|>(?!=)";
const GE = "(?:(?:est|sont|is|are|monte|passe|arrive|gets?|goes)\\s+)?(?:a|at|to)(?=\\s+\\d)|atteint|atteignent|reach(?:es)?|hits?|(?:il y a |there are )?(?:au moins|at least)|>=";
const LT = "(?:(?:est|sont|passe(?:nt)?|tombe(?:nt)?|descend(?:ent)?|devien(?:t|nent)|is|are|goes|go|drops?|falls?|gets?)\\s+)?(?:sous(?: (?:de|la barre des?))?|en[- ]?dessous de|au[- ]?dessous de|inferieure?s? a|moins (?:de\\b|que\\b|d'|qu')|below|under|lower than|less than)|<(?!=)";
const LE = "<=|(?:descend|tombe|baisse|falls|drops)\\s+(?:a|to)(?=\\s+\\d)";
const TOO_MUCH = "(?:(?:est|sont|devien(?:t|nent)|is|are|gets?|goes)\\s+)?(?:trop|too)\\s+(?:haute?s?|elevee?s?|forte?s?|importante?s?|charge?e?s?|pleine?s?|rempli?e?s?|utilise?e?s?|high|full|busy)|(?:(?:est|is|gets?|devient)\\s+)?(?:presque|quasi(?:ment)?|bientot|almost|nearly)\\s+(?:pleine?s?|full|sature?e?s?)|sature(?:nt)?|se rempli(?:t|ssent)|(?:is )?(?:filling|fills) up|explose(?:nt)?|s'emballe(?:nt)?";
const TOO_LOW = "(?:(?:est|sont|devien(?:t|nent)|is|are|gets?)\\s+)?(?:trop|too)\\s+(?:basse?s?|faibles?|mauvaise?s?|low|bad)|(?:est |is |devient |gets )?(?:mauvaise?s?|bad|poor)|se degrade(?:nt)?|baisse(?:nt)?|chute(?:nt)?|drops|falls|degrades";
// « 10 minutes », « une demi-heure », « 1h30 », « half an hour », « quelques minutes ».
const LENGTH = `(?:(?:une |1 )?demi[- ]?heure|half an hour|(?:un |1 )?quart d'heure|a quarter of an hour|(?:quelques|plusieurs|several|a few) minutes|\\d{1,2}\\s*h\\s*\\d{2}|(?:an?|${NUM})\\s*(?:secondes?|seconds?|sec|s|minutes?|mins?|mn|m|heures?|hours?|h|jours?|days?))\\b`;
const OVER = "(?:plus d(?:e\\s+|')|au moins\\s+|more than\\s+|at least\\s+|over\\s+)";
// « après 22 h » is a time of day, « après 10 minutes » a delay.
const FOR = `\\s*,?\\s*(?:(?:(?:pendant|depuis|durant|for)\\s+|au bout d(?:e\\s+|'))${OVER}?|(?:apres|after)\\s+(?=[a-z0-9]+\\s*(?:s|m)[a-z]*\\b|(?:une|an|1) (?:heure|hour)\\b|une demi|half|un quart|a quarter)|${OVER})(${LENGTH})`;

/** « Adresse bloquée », « Tickets ouverts »: a name of a manifest, found even in the plural or with small words between. */
function nameRx(name) {
  const words = flat(tidy(name)).split(/[^a-z0-9œ]+/).filter(w => w.length > 2 && !/^(?:les|des|une|the|and|dans|sur|par|pour|non)$/.test(w));
  return words.length ? words.map(w => `${escape(w.length > 6 ? w.slice(0, -2) : w.replace(/[sx]$/, '')).replace('œ', '(?:œ|oe)')}[a-z]*`).join("(?:\\s+(?:de|du|des|la|le|les|en|est|sont|of|the|is|are|a|ete)|\\s+[dl]')*\\s*") : null;
}
/** Measures that exist here, each with the services and probes behind its words. */
function metricsOf(services) {
  const gauges = x => (x.manifest?.probes || []).filter(p => p.kind !== 'state');
  const list = METRICS.map(m => ({ re: m.re, pairs: services.flatMap(x => { const id = m.ids.find(i => gauges(x).some(p => p.id === i)); return id ? [{ instanceId: x.id, probe: id }] : []; }) })).filter(m => m.pairs.length);
  for (const x of services) for (const p of gauges(x)) { const re = nameRx(p.name); if (re) list.push({ re, pairs: [{ instanceId: x.id, probe: p.id }] }); }
  return list;
}

const VALUE = `(\\d{1,7}(?:[.,]\\d+)?|${NUM})(?![a-z])\\s*(%|pour ?cent|percent|/\\s*100|points?)?`;
/** « le CPU de MapMyLAN dépasse 90 % pendant 5 minutes », « plus de 5 tickets ouverts ». */
function readThreshold(s, from, metrics) {
  const metricAt = at => metrics.map(x => ({ ...x, m: s.at(`${x.re}(?![a-z0-9])`, at) })).filter(x => x.m && x.m.end > at).sort((a, b) => b.m.end - a.m.end)[0];
  const compareAt = at => { for (const [op, re] of [['>', GT], ['<', LT], ['<=', LE], ['>=', GE]]) { const c = s.at(`(?:${re})\\s*${VALUE}`, at); if (c) return { op, value: number(c.g[0]), percent: /^[%p/]/.test(c.g[1] || '') && !/^point/.test(c.g[1]), end: c.end }; } return null; };
  const on = [], places = end => { for (let x; (x = s.at(FROM, end)); end = x.end) on.push(...servicesOf(s.within(x.at, x.end))); return end; };
  let metric = metricAt(from), c, end;
  if (metric) {
    end = s.at('\\s*', places(metric.m.end)).end;
    c = compareAt(end) || (['much', 'low'].map((level, i) => ({ level, m: s.at(`(?:${[TOO_MUCH, TOO_LOW][i]})\\b`, end) })).find(x => x.m));
    if (!c) return null;
    end = c.m ? c.m.end : c.end;
  } else {
    c = compareAt(from);
    if (!c) return null;
    metric = metricAt(s.at("\\s*(?:(?:de|of|des|en|for)\\s+|d'\\s*)?", c.end).end);
    if (!metric) return null;
    end = metric.m.end;
  }
  // « l'espace disque passe sous 10 % » speaks of what is left: the probes count what is used.
  if (/espace|space/.test(metric.m.text) && (c.op?.[0] === '<' || c.level === 'low')) return null;
  end = places(end);
  const during = s.at(FOR, end);
  if (during) end = places(during.end);
  return { k: 'probe', pairs: metric.pairs, end, ...(on.length ? { on: uniq(on) } : {}), ...(c.level ? { level: c.level } : { op: c.op, value: c.value, percent: c.percent }),
    for: during ? span(during.g[0]) : '0s' };
}
const span = text => {
  if (/^(?:une |1 )?demi|^half/.test(text)) return '30m';
  if (/quart/.test(text)) return '15m';
  if (/^(?:quelques|plusieurs|several|a few)/.test(text)) return '5m';
  const both = /^(\d+)\s*h\s*(\d{2})$/.exec(text);
  if (both) return `${both[1] * 60 + Number(both[2])}m`;
  const [, n, unit] = /^(.*?)\s*([a-z]+)$/.exec(text), v = /^an?$/.test(n) ? 1 : number(n);
  return /^[jd]/.test(unit) ? `${v * 24}h` : `${v}${/^s/.test(unit) ? 's' : /^h/.test(unit) ? 'h' : 'm'}`;
};

/** One event at this place, or null. `last` is the event just read: « tombe ou revient » shares its subject. */
function readEvent(s, from, world, last) {
  const { services, metrics, workflows } = world;
  const small = s.at(SKIP, from).text;
  let p = from + small.length, on = null, alias = false, m;
  const found = (record, end) => {
    let where = [];
    end = s.at(HAPPENS, end).end;
    for (let x; (x = s.at(FROM, end) || s.at(NETWORK, end) || s.at(`\\s+(?:${UNKNOWN}|${LIST})`, end)); end = x.end) where.push(...servicesOf(s.within(x.at, x.end)));
    end = s.at(HAPPENS, end).end;
    // « … depuis 10 minutes »: only for what can be looked at again once that time has passed.
    const during = record.event === 'service.unreachable' || record.what === 'machine' ? s.at(FOR, end) : null;
    if (during) end = during.end;
    where = uniq([...(record.on || []), ...(on || []), ...where]);
    return { ...record, ...(during ? { for: span(during.g[0]) } : {}), ...(where.length ? { on: where } : {}), end };
  };
  if ((m = s.at(`(?:reseau|wi-?fi|network|lan)\\s+${ANNOUNCES}`, p))) p = s.at(SKIP, m.end).end;
  if (last) {
    if (last.k === 'probe' && (m = s.at(`(?:(?:ca|c'|it|it's|tout|everything|cela)\\s*)?(?:${CALM}|${UP})|(?:le |the |au )?(?:retour a la normale|back to normal|return to normal)`, p))) { last.recover = true; return { again: true, k: 'probe', end: m.end, recover: true }; }
    if (last.k === 'hub' && (m = s.at(DOWN, p))) return { ...last, event: 'service.unreachable', end: m.end };
    if (last.k === 'hub' && (m = s.at(`(?:${UP}|(?:back|up)(?:\\s+(?:online|up|again))*\\b|de retour\\b)`, p))) return { ...last, event: 'service.back', for: undefined, end: m.end };
    if (last.k === 'guest' && (m = s.at(UP, p))) return { ...last, what: 'up', end: m.end };
    if (last.k === 'workflow' && ((m = s.at(WORKS, p)) || (m = s.at(FAILS, p)))) { last.status = 'any'; return { again: true, ...last, end: m.end }; }
  }
  const who = s.at(`(?:(?:service|appli|app|extension)\\s+)?(${LIST})\\s*(?:(?:qui|that|which)\\s+)?`, p);
  if (who) { const marks = s.within(who.at, who.end).filter(x => x.kind === SERVICE); on = marks.map(x => x.value); alias = marks.some(x => x.alias); p = who.end; }

  const th = readThreshold(s, p, metrics);
  if (th) return { ...th, ...(on ? { on } : {}) };

  const thing = on ? null : s.at(`${THING}\\s+`, p), q = thing ? thing.end : p;
  if (on || thing) {
    if (alias && (m = s.at(DOWN, q))) return found({ k: 'guest', what: 'node' }, m.end);
    if ((m = s.at(DOWN, q))) return found({ k: 'hub', event: 'service.unreachable' }, m.end);
    if ((m = s.at(UP, q))) return found({ k: 'hub', event: 'service.back' }, m.end);
    if (on && (m = s.at('(?:outages?|downtimes?)\\b', q))) return found({ k: 'hub', event: 'service.unreachable' }, m.end);
  }
  if (!on) {
    if ((m = s.at(`(?:pannes?|coupures?|outages?|downtimes?|indisponibilites?)\\b(?:\\s+(?:d'une?|de|du|des|of an?|of|on)\\s*(?:(?:mes|my|the|tou(?:te)?s les)\\s+)?(?:services?|applis?|apps?|extensions?)\\b)?|(?:service|app)\\s+(?:outages?|failures?|downtimes?)\\b`, p))) return found({ k: 'hub', event: 'service.unreachable' }, m.end);
    if ((m = s.at(`(?:nouveaux?\\s+|new\\s+)?services?\\s+(?:(?:est|is|a ete|has been|gets?)\\s+)?(?:ajoutee?s?|installee?s?|added|installed)\\b|(?:nouveaux?|new)\\s+services?\\b`, p))) return found({ k: 'hub', event: 'service.added' }, m.end);
    if ((m = s.at(`installations?(?:\\s+(?:d'un service|de service|of a service))?\\s+${FAILS}|echecs?\\s+d'installation|(?:failed installs?|install(?:ation)? failures?)\\b`, p))) return found({ k: 'hub', event: 'service.install_failed' }, m.end);
  }
  if (on && (m = s.at(ANNOUNCES, p))) p = s.at(SKIP, m.end).end;
  // Flows of the Hub itself, one by its name or all of them.
  const flow = `(?:(?:workflows?|automatisations?|automations?|flux)\\b(?:\\s*${QUOTE})?|${QUOTE})`;
  if ((m = s.at(`(${flow})\\s*(?:(?:qui|that)\\s+)?(?:(${FAILS})|(${WORKS}))`, p)) || (m = s.at(`(?:echecs?|erreurs?|plantages?|failures?|errors?)\\s+(?:d'une?|de|du|des|dans une?|of an?|of|in an?)\\s*(${flow})|(?:failed|failing)\\s+(?:workflows?|automations?)|(?:workflow|automation)\\s+(?:failures?|errors?)\\b`, p))) {
    const name = quotesOf(s.within(m.at, m.end))[0], w = name && workflows.find(x => flat(tidy(x.name)).trim() === flat(name));
    if (name && !w) return null;
    return found({ k: 'workflow', status: m.g[2] ? 'success' : 'error', workflow: w ? w.id : '' }, m.end);
  }
  // Virtual machines, nodes, computers of the fleet.
  if ((m = s.at(`${GUEST}\\s+(?:${SVC}\\s+)?(?:(?:qui|that)\\s+)?(?:(${DOWN})|(${UP}))`, p))) return found({ k: 'guest', what: m.g[0] ? 'down' : 'up', ...own(s, m) }, m.end);
  if ((m = s.at(`${NODE}\\s+(?:${SVC}\\s+)?(?:(?:qui|that)\\s+)?${DOWN}`, p))) return found({ k: 'guest', what: 'node', ...own(s, m) }, m.end);
  if ((m = s.at(`${MACHINE}\\s+(?:(?:qui|that)\\s+)?${DOWN}`, p))) return found({ k: 'guest', what: 'machine' }, m.end);

  for (const e of world.events) {
    // « quand mon PC se connecte » is about one device, not about any newcomer.
    if (e.onlyNew && /\b(?:mon|ma|mes|my|notre|nos|our|le|la|les|the)\b|\bl'/.test(small)) continue;
    const lvl = `(?:\\s+(?:de (?:gravite|niveau|severite)\\s+|(?:(?:qui|that)\\s+)?(?:est|sont|is|are)\\s+)?${SEVERITY}(?:\\s+(?:ou|et|or|and)\\s+${SEVERITY})?)?`;
    const x = e.severity ? s.at(`(?:${SEVERITY}(?:\\s+(?:ou|et|or|and)\\s+${SEVERITY})?\\s+)?(?:${e.re})(?![a-z0-9])${lvl}`, p) : s.at(`(?:${e.re})(?![a-z0-9])`, p);
    if (!x) continue;
    const words = e.severity ? x.g.filter(Boolean) : [];
    return found({ k: 'service', refs: e.ids, ...(e.instanceId ? { on: [e.instanceId] } : {}), ...(e.both ? { both: true } : {}), ...(e.kind ? { kind: e.kind } : {}), ...(e.onlyNew ? { onlyNew: true } : {}), ...(words.length ? { severity: levelOf(words) } : {}) }, x.end);
  }
  return null;
}
const own = (s, m) => { const on = servicesOf(s.within(m.at, m.end)); return on.length ? { on } : {}; };
const levelOf = words => words.every(w => /^crit/.test(w)) ? 'critical' : 'important';

/** Every event of the sentence, taken out of it. */
function readEvents(s, world, where) {
  const out = [];
  const chain = (start, from, e = readEvent(s, from, world, null)) => {
    while (e) {
      s.blank(start, e.end);
      e.at = start;
      if (!e.again) out.push(e);
      // « , quarantine it »: after a mere comma, a word without its article is an order, not another event.
      const or = s.at(OR, e.end), bare = or && !/[a-z]/.test(or.text) && !s.at(SKIP, or.end).text.trim();
      const next = or && or.end > e.end && !bare ? readEvent(s, or.end, world, e.again ? out.at(-1) : e) : null;
      start = e.end; e = next;
    }
  };
  // « Un nouvel appareil se connecte : préviens-moi »
  const first = s.at('\\s*', 0).end, e = readEvent(s, first, world, null);
  if (e && s.at(`\\s*(?:[,:;→]|[-=]+>|${NOTIFY}${where ? '|$' : ''})`, e.end)) chain(first, first, e);
  for (let from = 0, m; (m = s.find(`${WHEN}|${ABOUT}`, from)); from = Math.max(m.end, from + 1)) chain(m.at, m.end);
  // « envoie-moi les alertes de VIGIE », « forward me every new ticket »
  const forward = !out.length && s.find("\\b(?:envoie[rsz]?|envoyer|transfere[rsz]?|relaie[rsz]?|fais suivre|send|forward|relay)(?:[- ]?(?:moi|nous|me|us))?\\s+(?=(?:tou(?:te)?s|all|les|mes|the|my|chaque|every|each)\\s)");
  if (forward) { chain(forward.at, forward.end); if (out.length) out.told = true; }
  // « mets en quarantaine tout nouvel appareil », « open a ticket on any critical alert »: one at a time, so from now on.
  for (let from = 0, m; !out.length && (m = s.find("\\b(?:tout|toute|chaque|every|each|any|tou(?:te)?s (?:les |ces )?(?=nouve)|all (?:the )?(?=new\\b))\\s*(?<![a-z])(?=[a-z])", from)); from = m.end) { const x = readEvent(s, m.end, world, null); if (x && x.k !== 'probe') chain(m.at, m.end, x); }
  return out;
}

const triggersOf = x => x.manifest?.triggers || [];
const LEVEL_FIELDS = ['severity', 'gravite', 'urgency'];
const MAX_TRIGGERS = 6;
/** Which triggers of which services an event stands for. Null when none can say it. */
function resolve(e, services, elsewhere, except = []) {
  const on = e.on || (elsewhere.length ? elsewhere : null), pool = services.filter(x => (on ? on.includes(x.id) : !except.includes(x.id)));
  if (except.length && (on || e.k === 'workflow')) return null;
  const each = pick => { // every service named has to offer it; without a name, all those that do
    const lists = pool.map(pick);
    return !lists.length || (on && lists.some(l => !l.length)) ? null : lists.flat();
  };
  if (e.k === 'hub') {
    if (e.event !== 'service.unreachable' && e.event !== 'service.back') return on || except.length ? null : [{ k: 'hub', event: e.event, services: [] }];
    return [{ k: 'hub', event: e.event, services: on || [], ...(except.length ? { except } : {}), ...(e.for ? { for: e.for } : {}) }];
  }
  if (e.k === 'workflow') return e.on ? null : [{ k: 'workflow', status: e.status, workflow: e.workflow }];
  if (e.k === 'probe') return each(x => e.pairs.filter(p => p.instanceId === x.id).flatMap(p => {
    const probe = x.manifest.probes.find(q => q.id === p.probe), t = probe.thresholds || {};
    let { op, value } = e;
    if (e.level) { // « trop haut », « presque plein »: the service's own limit
      if (t.warn == null || (t.direction === 'below') !== (e.level === 'low')) return [];
      [op, value] = [e.level === 'low' ? '<' : '>=', t.warn];
    }
    if (e.percent && !/^%$|100/.test(probe.unit || '')) return [];
    return [{ k: 'probe', instanceId: x.id, probe: p.probe, op, threshold: value, for: e.for, recover: !!e.recover }];
  }));
  if (e.k === 'guest') {
    const lab = pool.filter(x => x.ext_id === 'proxlab'), fleet = pool.filter(x => x.ext_id === 'nexarc');
    if (e.what === 'machine' && fleet.length) return fleet.map(x => ({ k: 'probe', instanceId: x.id, probe: 'offline', op: '>', threshold: 0, for: e.for || '0s', recover: false }));
    if (e.for) return null;
    const [ref, kind] = e.what === 'up' ? ['event.new', 'guest.recovered'] : ['alert.new', e.what === 'node' ? 'node.offline' : 'guest.down'];
    const list = lab.filter(x => triggersOf(x).some(t => t.id === ref)).map(x => ({ k: 'service', instanceId: x.id, ref, field: 'kind', equals: kind }));
    return list.length ? list : null;
  }
  return each(x => {
    const mine = e.refs.map(id => triggersOf(x).find(t => t.id === id)).filter(Boolean).slice(0, e.both ? 9 : 1);
    return mine.flatMap(t => {
      const sample = t.sample || {}, field = LEVEL_FIELDS.find(k => k in sample);
      if (e.kind && !('type' in sample)) return [];
      if (e.severity && !field) return [];
      return [{ k: 'service', instanceId: x.id, ref: t.id, ...(e.kind ? { field: 'type', equals: e.kind } : {}), ...(e.severity ? { severity: e.severity } : {}), ...(e.onlyNew ? { onlyNew: true } : {}) }];
    });
  });
}

const ONLY = '(?:(?:mais |but |et |and )?(?:seulement|uniquement|juste|only|just|que)\\s+)';
/** « seulement si c'est critique », « only the critical ones ». */
function takeSeverity(s, short = false) {
  const m = s.take(`,?\\s*\\b${ONLY}?(?:si|if|quand|when|pour|for)\\s+(?:c'est|ce sont|it's|it is|they are|they're|elles? (?:est|sont)|ils? (?:est|sont)|(?:les |des |the )?(?:alertes? |alerts? |tickets? )?)\\s*(?:vraiment |really |tres |very )?${SEVERITY}(?:\\s+(?:ones?|alerts?|alertes?))?\\b`)
    || s.take(`,?\\s*\\b${ONLY}(?:(?:les|des|the|pour les|for the)\\s+)?(?:(?:alertes?|alerts?|tickets?|evenements?|events?)\\s+)?(?:(?:les |the )?(?:plus|most)\\s+)?${SEVERITY}(?:\\s+(?:ou|et|or|and)\\s+${SEVERITY})?(?:\\s+(?:ones?|alerts?|tickets?|events?))?\\b`)
    || (short && s.take(`\\b(?:(?:les|the)\\s+)?${SEVERITY}(?:\\s+(?:ones?|alerts?|alertes?))?\\s+(?:seulement|uniquement|only)\\b`));
  return m ? levelOf(m.g.filter(Boolean)) : null;
}

/** « sauf MuxAI », « a service other than MuxAI »: the services left out. */
function takeExcept(s) {
  const m = s.take(`,?\\s*(?:\\b(?:mais|but)\\s+)?\\b(?:sauf|excepte|hormis|a part|a l'exception de|en dehors de|autres? que|pas|except(?:ing)?(?: for)?|apart from|other than|not)\\s+(?:(?:pour|si c'est|quand c'est|for|if it's|when it's|le|la|les|the|ceux|celles?|celui|those|ones?|alertes?|alerts?|services?|de|du|des|from|of|ni)\\s+)*${LIST}`);
  return m ? uniq(servicesOf(m.marks)) : [];
}

// ---- What to do ----
const DO = "(?:(?:(?:re)?lance[rsz]?|(?:re)?fai[st]|fasses?|(?:re)?faire|execute[rsz]?|demarre[rsz]?|declenche[rsz]?|programme[rsz]?|planifie[rsz]?|(?:re)?runs?|starts?|launch(?:es)?|triggers?|do|perform|make|schedule)(?:[- ]?(?:moi|nous|me|us))?\\s+)?(?:(?:un nouveau|une nouvelle|une?|le|la|mon|an?|the|my|another|l')\\s*)?";
const IT = "(?:[- ]?(?:le|la|les|it|them|that|this|cet|cette|ce)\\b)?";
const TARGET = `(?:\\s*(?:(?:le|la|les|cet|cette|ce|the|this|that|new|nouvel|nouvelle|concernee?|en question|${DEVICE})\\b|l'))*`;
const ON_IT = "(?:\\s+(?:dessus|sur lui|on it|of it|(?:sur|de|on|of)\\s+(?:l'|le |la |cet |cette |the |this |that )(?:nouvel )?(?:appareil|machine|device)))?";
const ACTIONS = [
  { ids: ['device.deep-scan', 'host.deepscan'], re: `${DO}(?:deep[- ]?scans?|(?:scans?|balayages?|analyses?)\\s+(?:approfondie?s?|en profondeur|detaillee?s?))\\b${ON_IT}|(?:scanne[rsz]?|analyse[rsz]?|balaye[rsz]?|scans?)${IT}${TARGET}\\s*(?:en profondeur|a fond|deeply|in depth)\\b` },
  { ids: ['scan'], re: `${DO}(?:(?:network|full|complete|quick|new)\\s+)*(?:scans?|balayages?)\\b(?:\\s+(?:complets?|full|rapides?|quick|du|de|mon|le|reseau|network|of|the|my|lan|tout)\\b)*|(?:re)?scann?(?:e|er|es|ez)?\\s+(?:(?:tout|le|mon|the|my|all|entire|whole)\\s+)*(?:reseau|network|lan)\\b(?: local)?` },
  { ids: ['audit.run'], re: `${DO}(?:(?:security|full|complete|new|network)\\s+)*audits?\\b(?:\\s+(?:complets?|de securite|du|de|mon|le|reseau|network|of|the|my|lan)\\b)*|audite[rsz]?\\s+(?:(?:tout|le|mon)\\s+)*reseau\\b` },
  { ids: ['topology.rebuild'], re: `(?:(?:re)?construi(?:s|re|t|ses)|refai[st]|refaire|regenere[rsz]?|rafraichi(?:s|r|t)|rebuilds?|refresh(?:es)?|redraws?|regenerates?)\\s+(?:la |ma |the |my )?(?:network )?(?:carte|cartographie|topologie|map|topology)\\b(?:\\s+(?:du|de mon|of the|of my)\\s+(?:reseau|network)\\b)?` },
  { ids: ['ip.block'], re: `(?:bloque[rsz]?|block|banni(?:s|r|sses)|ban)\\s+(?:l'|son |cette |the |its |this |that |the source |the attacking )?(?:adresse(?: ip)?(?: source)?|ip(?: address)?|address|attaquant|attacker)\\b` },
  { ids: ['device.quarantine', 'host.isolate'], re: `(?:met(?:s|tre|tez)?|place[rsz]?|put|move)${IT}${TARGET}\\s*(?:en|in(?:to)?)\\s+(?:quarantaine|quarantine|isolement|isolation)\\b|(?:isole[rsz]?|isolate|quarantine)${IT}${TARGET}|(?:mise en |une |a )?(?:quarantaine|quarantine)\\b` },
  { ids: ['device.ban'], re: `(?:banni(?:s|r|sses)|ban|bloque[rsz]?|block)${IT}${TARGET}` },
  { ids: ['ticket.create'], re: "(?:ouvr(?:e|es|ir|ez)|cree[rsz]?|open|create|file|raise|make|fai[st]|faire|ajoute[rsz]?|add)(?:[- ]?(?:moi|me))?\\s+(?:une?|an?|the|le)?\\s*(?:nouveau |new )?tickets?\\b|(?:un |a )?tickets?\\b" },
  { ids: ['poll'], re: "(?:releve[rsz]?|verifie[rsz]?|recupere[rsz]?|check|fetch|poll|collect)\\s+(?:(?:les|mes|la|ma|the|my)\\s+)?(?:nouveaux |new )?(?:e-?mails?|mails?|courriels?|boites?(?: mail)?|mailbox(?:es)?|inbox)\\b" },
  { ids: ['apply'], re: "(?:(?:re)?applique[rsz]?|(?:re)?apply)\\s+(?:la |the )?(?:config(?:uration)?|routes?)\\b" },
];
const actionsOf = x => (x.manifest?.actions || []).filter(a => a.risk !== 'read' || a.id === 'poll');

/** « scanne-le », about the device that has just arrived: that device, not the whole network. */
const SCAN_IT = { ids: ['device.deep-scan', 'host.deepscan'], re: '(?<!\\b(?:une?|le|la|les|mon|ma|an?|the|my|new|nouveau|nouvelle|network|full|complete|quick)\\s+)(?:scann?(?:e|er|es|ez)?|analyse[rsz]?|analy[sz]e)(?:[- ]?(?:le|la|les|it|them|that))?(?=\\s*(?:$|[,.;:!]|(?:et|and|puis|then)\\b))' };
/** Orders given to services: « lance un scan », « bloque-le », « open a ticket ». */
function takeActions(s, services, aboutDevice = false) {
  const out = [], known = new Set(ACTIONS.flatMap(a => a.ids));
  const list = [...(aboutDevice ? [SCAN_IT, ...ACTIONS] : ACTIONS).map(a => ({ re: a.re, refs: services.flatMap(x => { const id = a.ids.find(i => actionsOf(x).some(y => y.id === i)); return id ? [{ instanceId: x.id, ref: id }] : []; }) })),
    ...services.flatMap(x => actionsOf(x).filter(a => !known.has(a.id)).map(a => ({ re: nameRx(a.name), refs: [{ instanceId: x.id, ref: a.id }] })))].filter(a => a.re && a.refs.length);
  for (const { re, refs } of list) {
    const m = s.find(`(?<![a-z0-9'])(?:${re})(?![a-z0-9])${FROM}?`);
    if (!m) continue;
    const on = servicesOf(s.within(m.at, m.end)), fits = on.length ? refs.filter(r => on.includes(r.instanceId)) : refs;
    if (!fits.length || new Set(on).size > fits.length) return null;
    s.blank(m.at, m.end);
    out.push({ fits, named: !!on.length, at: m.at });
  }
  return out;
}

const ASK = "(?:(?:envoi(?:e|es|er)|envoyer|fai[st]|fasses|faire|donne[rsz]?|prepare[rsz]?|poste[rsz]?|recevoir|avoir|sends?|gives?|gets?|makes?|prepare|posts?|receive|have)(?:[- ]?(?:moi|nous|me|us))?\\s+)?";
const REPORT = `(?:${NOTIFY}\\s*)?(?:(?:qui |that )?(?:me |m')?${ASK})(?:(?:avec|with|de|du|about|of|on|sur)\\s+)?(?:(?:une?|le|la|mon|ma|an?|the|my|petite?|courte?|bref|rapide|quick|short|small|brief|full|complete?|daily|weekly|monthly|morning)\\s+|l')*(?:resumes?|rapports?|bilans?|etats?(?: des lieux)?|point|recap(?:itulatif)?s?|compte[- ]rendus?|syntheses?|statuts?|status(?: report)?|summar(?:y|ies)|reports?|digest|overview|state|sante|health(?: report)?|situation|nouvelles|news|recaps?)\\b(?:\\s+(?:complete?|rapide|quotidien(?:ne)?|general|globale?|de sante|de securite))*`;
const REPORT_ON = `(?:\\s*(?:(?:de|du|des|sur|of|for|on|about|from|et|and|,)(?![a-z0-9'])|d')?\\s*(?:(?:tou(?:t|s|tes?)|all|mes|mon|ma|les|le|la|the|my|of|nos|notre)\\s+|l')*(?:services?|applis?|apps?|hub|reseau|network|homelab|serveurs?|servers?|installation|infra(?:structure)?|systemes?|systems?|tout|everything|maison|${SVC})(?![a-z0-9]))*`;
const ALL_WELL = "(?:si|que|whether|if)\\s+(?:tout\\s+(?:va|est|marche|fonctionne)(?:\\s+(?:bien|ok|bon|en ordre|en ligne))?|(?:everything|all)(?:'s| is)?\\s+(?:ok|okay|fine|well|good|running|up|works?|working|online)(?:\\s+(?:fine|well))?)";
const GREETING = "(?:\u0003\\s*|\\b(?:dis|dire|souhaite[rsz]?|say|wish|tell)(?:[- ]?(?:moi|nous|me|us))?\\s+)(bonjour|bonne nuit|bonsoir|bonne journee|good (?:morning|night|evening)|hello)\\b";
const CALL_IT = `,?\\s*(?:\\b(?:et|and)\\s+)?\\b(?:appelle|nomme|renomme|intitule|call|name|rename)(?:[- ]?(?:le|la|it|ca|this|that))?\\s*(?:en|to|:)?\\s*${QUOTE}`;
const MAKE_ONE = `(?:cree[rsz]?|fai[st]|faire|ajoute[rsz]?|mets en place|mettre en place|programme[rsz]?|build|create|make|add|set up|setup)(?:[- ]?(?:moi|nous|me|us))?\\s+(?:une?|an?|the|le|la)?\\s*(?:(?:nouveau|nouvelle|new|petite?|small)\\s+)?(?:workflow|automatisation|automation|regle|rule|routine|flux)(?:\\s+(?:automatique|automatic))?(?:\\s*(?:(?:appelee?|nommee?|called|named)\\s*)?${QUOTE})?\\s*(?:(?:qui|pour|that|which|to|for|afin de|:)(?![a-z0-9]))?`;
const HELLO = "(?:(?:ok|okay|bon|alors|donc|salut|hello|hey|hi|bonjour|bonsoir|coucou|so|well|stp|svp|s'il te plait|please|dis(?=\\s*,)|oui|yes)(?![a-z0-9'])[\\s,!.:]*)*";
const POLITE = "(?:(?:est[- ]ce que\\s+)?(?:tu peux|peux[- ]tu|tu pourrais|pourrais[- ]tu|vous pouvez|pouvez[- ]vous|pourriez[- ]vous|on peut|can you|could you|would you|will you|can i|could i)|(?:il faut|il faudrait|j'aimerais(?: bien)?|je voudrais(?: bien)?|je veux|je souhaite|j'ai besoin|fais en sorte)(?:\\s+(?:que tu|que|de|d'))?|(?:i want|i'd like|i would like|i need)(?:\\s+(?:you\\s+)?to)?|make sure(?:\\s+(?:to|you|that you))?)(?![a-z0-9])[\\s,:]*";
const QUESTION = "(?:pourquoi|comment|combien|quel(?:le)?s?|qui|que|quoi|ou est|qu'|est[- ]ce|why|how|what|which|who|where|is|are|does|did|do you|when (?:is|are|was|were|did|does|do|will)|quand (?:est|a|as|sera|etait))(?![a-z0-9])";

const list = words => new Set(words.split(/\s+/));
/** Words that change nothing once the rest is understood. Never a negation nor a restriction. */
const NEUTRAL = list(`a ai alors as aussi au automatically automatique automatiquement aux avec bien bon c ca cela ce cet cette d de des directement directly donc du elle en et eux i il ils immediately immediatement instantly
  it j je l la le les lui m ma me merci mes moi mon my n nous oh ok okay on or ou par please pour puis qu que qui right s so sont sorte sous stp svp sur t te then this toi tu un une us we y
  after and an also away at by egalement for from i'd immediate in into is its of our please same thanks thank that the there to too via with you your est
  arrive arrivent apparait happens reseau network maison home homelab hub tout suite aussitot moment time temps reel real message messages canal compte faire fais fait envoie envoyer send dessus
  plait plz cool super hey salut hello bonjour quand when then ensuite chez dans notification notifications toujours always`);
const FRENCH = /\b(?:le|la|les|un|une|des|du|et|ou|ne|plus|arrete|supprime|desactive|active|renomme|change|mets|quand|moi|mon|mes|tous|toutes|chaque|sur|dans|si|est|sont|que|qui|pour|avec|appareil|reseau|jours?|heures?|previens|rappelle|envoie|alerte|lance|plutot|seulement)\b/g;
const ENGLISH = /\b(?:the|a|an|and|or|when|whenever|if|me|my|every|each|on|in|is|are|goes|that|to|for|with|device|network|days?|hours?|notify|remind|send|let|alert|run|scan|instead|only|at|morning|night|turn|it|off|delete|remove|rename|disable|enable|don't|stop|any|more|after|back|down)\b/g;
export const languageOf = text => { const t = flat(tidy(text).replace(/[àâ]/gi, ' ')); return (t.match(ENGLISH) || []).length > (t.match(FRENCH) || []).length ? 'en' : 'fr'; };

/** What nobody read yet, neutral words aside. */
function leftovers(s, extra = null) {
  const out = [];
  for (const m of s.t.matchAll(/[a-z0-9œ]+|[\u0001\u0004]/g)) if (!NEUTRAL.has(m[0]) && !extra?.has(m[0])) out.push(m[0].length === 1 && m[0] < ' ' ? `« ${s.marks.get(m.index).value} »` : s.raw.slice(m.index, m.index + m[0].length));
  return out;
}
const NOTICES = list('rien plus alerte alertes alert alerts notif notifs anything any nothing telegram discord slack ntfy plutot finalement instead rather actually');
/**
 * The times of the week in a few words about messages or workflows that exist:
 * « la nuit », « « Sauvegarde » le week-end ». `alone` when nothing else is
 * said, `open` for « à toute heure », `quiet` when it says to write nothing,
 * `words` the text without the times. Null when there is none.
 */
export function timesIn(text) {
  const s = new Sentence(text);
  if (s.raw.length > 160 || /\?/.test(s.raw)) return null;
  takeQuotes(s, [], []);
  const open = !!s.take(ANY_TIME), times = timesOf(s);
  let words = s.raw;
  for (const p of times.toReversed()) { s.blank(p.at, p.end); words = `${words.slice(0, p.at)} ${words.slice(p.end)}`; }
  s.take(`^\\s*${HELLO}`);
  // « la nuit, ne me dérange pas », « aucune alerte sauf en semaine »: the order stands apart from the time.
  const hush = s.find(EXCEPT_WHEN), quiet = !!hush && (!!hush.n.quiet || /alert|messag|notif|rien|nothing/.test(hush.n.not || ''));
  if (quiet) {
    s.blank(hush.at, hush.end);
    const lone = times.filter(p => p.but && !times.some(x => x.at < p.at && !x.but));
    for (const p of times) if (lone.includes(p)) { p.not = false; delete p.but; } else if (!p.even) p.not = true;
  }
  return times.length || open ? { times, open, quiet: quiet || times.some(p => p.not && !p.but), alone: !s.marks.size && !leftovers(s, NOTICES).length, words } : null;
}
const SAID_OF = new Set([...NOTICES, ...list('about propos concernant concerne regarding concerning service services')]);
/** The services named in « pour MapMyLAN », « les alertes de NEXARC et VIGIE », when nothing else is said; otherwise null. */
export function servicesIn(text, given) {
  const s = new Sentence(text);
  if (takeServices(s, worldOf(given).services).doubtful) return null;
  const found = freeServices(s);
  return found.length && !leftovers(s, SAID_OF).length ? found : null;
}
/** « ignore le reste »: 'skip'; « dis-moi le reste plus tard »: 'wait'; null when the sentence says anything else. */
export function readRest(text) {
  const s = new Sentence(text), m = s.take(REST);
  return m && !leftovers(s).length ? (m.g[0] ? 'skip' : 'wait') : null;
}
/** Services named that no part of the sentence took. */
function freeServices(s) {
  const out = [];
  for (const [at, m] of s.marks) if (m.kind === SERVICE && s.t[at] === SERVICE) { out.push(m.value); s.blank(at, at + 1); }
  return uniq(out);
}
/** The names a sentence can use for each service, and what it can announce. */
function worldOf({ services = [], channels = [], workflows = [] }) {
  const all = services.map(x => ({ ...x, names: uniq([x.name, x.manifest?.name, x.ext_id].filter(Boolean).map(n => flat(tidy(n)).trim())) }));
  const taken = new Set(all.flatMap(x => x.names));
  for (const x of all) x.aliases = x.ext_id === 'proxlab' && !taken.has('proxmox') ? ['proxmox'] : [];
  const known = new Set(EVENTS.flatMap(e => e.ids));
  const others = all.flatMap(x => triggersOf(x).filter(t => !known.has(t.id)).map(t => ({ ids: [t.id], instanceId: x.id, re: nameRx(t.name), severity: LEVEL_FIELDS.some(k => k in (t.sample || {})) }))).filter(e => e.re);
  return { services: all, channels, workflows, metrics: metricsOf(all), events: [...EVENTS, ...others] };
}

/** « … quand c'est fini », « with the results »: said about the action just asked. */
const AFTERWARDS = `(?:${NOTIFY}\\s*)?(?:\\b(?:quand|lorsque|des que|une fois que|une fois|when|once|as soon as)\\s+(?:(?:c'est|ce sera|ca|il|elle|tout|it's|it is|it|that's|everything)\\s*)?(?:est |soit |is |has )?${DONE}|\\b(?:a la fin|at the end|(?:avec |de |du |with |of )?(?:le|les|the)? ?(?:resultats?|results?))\\b)`;

/**
 * Reads a whole request. Returns null when the sentence asks for something else,
 * `{ unknown: [words] }` when it clearly is an automation but says more than what
 * is understood here, otherwise what to do, when, and where to write it.
 */
export function readRequest(text, given) {
  // « la nuit » is a schedule in « lance un scan la nuit », and the hours that count in « si un appareil arrive la nuit ».
  const bare = [], first = read(text, given, [], bare);
  if (!first?.unknown || !bare.length) return first;
  const second = read(text, given, bare);
  return second && !second.unknown ? second : first;
}
/** `mine`: where stand the times of the week that are no schedule. `found` receives those that could be. */
function read(text, given, mine, found = []) {
  const clean = tidy(text).trim();
  if (!clean || clean.length > MAX || clean.includes('📩')) return null;
  const world = worldOf(given), { services, channels } = world, s = new Sentence(clean);
  let where = takeSuffix(s, channels), m;
  takeQuotes(s, services, channels);
  const request = { lang: languageOf(clean), when: [], actions: [], report: null, text: '', reminder: false, notify: false, after: false, where: null, name: '' };

  // Politeness asks nothing; a true question is not an order.
  s.take(`^\\s*${HELLO}`);
  const polite = s.take(`^\\s*${POLITE}`);
  if (/\?/.test(s.t) && !polite) return null;
  if (s.at(`\\s*${QUESTION}`, 0)) return null;
  if ((m = s.take(`^\\s*${MAKE_ONE}`))) request.name = quotesOf(m.marks)[0] || '';
  if ((m = s.take(CALL_IT))) request.name = quotesOf(m.marks)[0];

  const REMIND = "\\b(?:(?:me |nous )?rappel(?:le[rsz]?|ez)?|remind)(?:[- ]*(?:moi|nous|me|us)\\b)?|\\b(?:fai[st]|fasses|mets|envoie|programme|cree|set|create|send|get)(?:[- ]*(?:moi|nous|me|us))?\\s+(?:un|a)\\s+(?:petit |little )?(?:rappel|reminder)\\b";
  // « tous les jours sauf le week-end »: in a reminder, only right after the schedule. The rest is its text.
  const told = s.find(REMIND), link = told ? textOf(s, told.end) : -1, own = link < 0 ? '' : s.t.slice(link);
  const dated = p => p.not && !p.loose && (link < 0 || p.at < link) && rx(`\\b${EACH}\\s+[^,.:;]{1,24}[\\s,]*$`, 'd').test(s.t.slice(0, p.at));
  const always = !told && s.take(ANY_TIME), all = timesOf(s).filter(told ? dated : Boolean);
  for (const p of all) if (!p.bare || mine.includes(p.at)) s.blank(p.at, p.end);
  // « même la nuit », « jour et nuit »: no time is left out, there is nothing to hold.
  const times = all.filter(p => !p.even), anyhow = always || all.find(p => p.even);
  if (own) s.t = s.t.slice(0, link) + ' '.repeat(own.length);
  const bare = times.filter(p => p.bare && !mine.includes(p.at)), schedule = readSchedule(s);
  if (own) s.t = s.t.slice(0, link) + own;
  found.push(...bare.map(p => p.at));
  if (schedule?.bad) return { unknown: [] };
  const wordsOf = list => list.map(p => s.raw.slice(p.at, p.end).replace(/^[\s,(]+/, '').trim());

  const reminds = schedule && !where?.bad && s.find(REMIND);
  const places = takePlaces(s, channels, where, !!reminds);
  if (places.some(w => w.bad)) return { unknown: [] };
  where = places[0] || null;
  if (places.length > 1) request.also = places.slice(1);
  if (reminds) {
    const start = s.at("[\\s,]*(?:(?:de|que|to|that|about|of|pour|for)(?![a-z0-9'])|d'|qu'|:)?\\s*(?:il faut (?:que je |que )?)?", reminds.end).end;
    const odd = s.find(`${WHEN}|\\b(?:sauf|except|unless|mais pas|but not)\\b`, start);
    if (odd) return { unknown: [s.words(odd.at)] };
    if (TELL.some(x => s.find(`\\b${x}`, start))) return { unknown: [] };
    const what = quotesOf(s.within(start, s.t.length)), said = s.words(start).replace(/^[\s,:;-]+|[\s,:;.!-]+$/g, '');
    s.blank(reminds.at, s.t.length);
    request.text = what.length === 1 && said === `« ${what[0]} »` ? what[0] : said;
    request.reminder = request.notify = true;
    if (!request.text) return { unknown: [] };
  }

  const { doubtful } = takeServices(s, services);
  if (doubtful) return { unknown: [doubtful] };
  const said = times.filter(p => !p.bare || mine.includes(p.at));
  // « sauf la nuit et MuxAI », « sauf MuxAI et la nuit »: that service too is left out, which hours do not say.
  const AND = '\\s*,?\\s*(?:et|ou|ni|and|or|nor)\\s+', tied = p => s.at(`${AND}(?:(?:pour|sur|le|la|for|on|the)\\s+)*${SVC}`, p.end) || rx(`${SVC}${AND}$`, 'd').test(`${s.t.slice(0, p.at)} `);
  if (said.some(tied)) return { unknown: wordsOf(said.filter(tied)) };
  const except = takeExcept(s);
  request.notify = takeTell(s) || request.notify;
  // « note dans le journal chaque nouvel appareil »: writing verbs, once it is known where.
  if (where?.journal && (m = s.find("\\b(?:ecri[st]|ecrire|note[rsz]?|consigne[rsz]?|enregistre[rsz]?|trace[rsz]?|logs?|write|records?)\\b(?:[- ]?(?:le|la|it|that)\\b)?"))) { s.blank(m.at, m.end, NOTIFY, true); request.notify = true; }

  if (!request.reminder) {
    if ((m = s.take(`(?:${NOTIFY}\\s*(?:(?:avec|with|disant|saying|en disant|qui dit|that says|says)\\s+)?|\\b(?:envoie[rsz]?|envoyer|dis|dire|ecri[st]|ecrire|poste[rsz]?|publie[rsz]?|send|say|post|write|publish)(?:[- ]?(?:moi|nous|me|us))?\\s*)(?:(?:le|un|the|a|ce|this)\\s+(?:petit\\s+|simple\\s+)?(?:message|texte|text|mot|note)\\s*(?:suivant|following)?\\s*)?:?\\s*${QUOTE}|,?\\s*(?:avec (?:le|un|ce)|with (?:the|a|this)) (?:message|texte|text)\\s*:?\\s*${QUOTE}|\\b(?:en disant|saying|disant)\\s*:?\\s*${QUOTE}`))) { request.text = quotesOf(m.marks)[0]; request.notify = true; }
    else if ((m = s.take(GREETING))) { request.text = s.raw.slice(...m.i[1]); request.text = request.text[0].toUpperCase() + request.text.slice(1); request.notify = true; }
  }

  const seen = readEvents(s, world, where);
  if (seen.told) request.notify = true;
  if (anyhow && !schedule && !seen.length) return { unknown: wordsOf([anyhow]) };
  const once = s.take(`,?\\s*(?:\\b(?:et|and|puis|then)\\s+)?(?:${AFTERWARDS})`);
  request.after = !!once;
  const severity = takeSeverity(s), clauses = [...seen, ...(once ? [once] : [])].map(e => ({ at: e.at, event: true }));

  if (!request.text && ((m = s.take(`${REPORT}${REPORT_ON}`)) || (m = s.take(`(?:${NOTIFY}\\s*|\\b(?:dis|tell|say)(?:[- ]?(?:moi|me))\\s+)?\\b${ALL_WELL}\\b${REPORT_ON}`)))) {
    request.report = { services: uniq(servicesOf(m.marks)) };
    request.notify = true;
    clauses.push(m);
  }
  const actions = takeActions(s, services, seen.some(e => e.refs?.includes('device.new')));
  if (!actions) return { unknown: [] };

  // A time of the week goes with what stands just before it: « lance un scan la nuit et préviens-moi quand… ».
  clauses.push(...actions);
  const withEvent = p => !!(clauses.filter(c => c.at < p.at).sort((a, b) => b.at - a.at)[0] || clauses.sort((a, b) => a.at - b.at)[0])?.event;
  if (seen.length && bare.some(withEvent)) return read(text, given, [...mine, ...bare.filter(withEvent).map(p => p.at)]);
  // « bloque-le entre 22 h et 6 h » may well say how long: only what stands next to the event is about it.
  if (!schedule && said.some(p => p.bare && !withEvent(p))) return { unknown: [] };
  const during = said.filter(p => withEvent(p) || (seen.length && !schedule)), apart = said.filter(p => !during.includes(p));
  if (during.length && !seen.length) return { unknown: wordsOf(during) };
  if (during.length) {
    const w = combine(during);
    if (!w) return { unknown: wordsOf(during) };
    request.window = { ...w, wait: w.wait && (!actions.length || !!schedule) };
  }
  if (apart.length && schedule) {
    const w = combine(apart), kept = w && limit(schedule.list, w);
    if (!kept || (kept.window && seen.length)) return { unknown: wordsOf(apart) };
    request.limits = { ...w, wait: false };
  }

  let free = freeServices(s);
  if (free.length && request.report && !request.report.services.length && !seen.length) { request.report.services = free; free = []; }
  if (free.length && seen.length && seen.some(e => e.on)) return { unknown: free.map(id => services.find(x => x.id === id).name) };
  for (const e of seen) {
    if (severity && !e.severity && e.k === 'service') e.severity = severity;
    const found = resolve(e, services, free, except);
    if (!found || !found.length) return { unknown: [], impossible: true };
    request.when.push(...found);
  }
  if (except.length && !seen.length) return { unknown: except.map(id => services.find(x => x.id === id).name) };
  if (severity && !seen.some(e => e.k === 'service')) return { unknown: [] };
  if (free.length && !seen.length) return !schedule ? null : { unknown: free.map(id => services.find(x => x.id === id).name) };
  request.when = request.when.filter((w, i, all) => all.findIndex(x => JSON.stringify(x) === JSON.stringify(w)) === i);
  // An order without a service goes to the one that raised the event, else to the first that can.
  const near = request.when.map(w => w.instanceId).filter(Boolean);
  request.actions = actions.flatMap(({ fits, named }) => named ? fits : [fits.find(r => near.includes(r.instanceId)) || { ...fits[0], ...(fits.length > 1 ? { guess: true } : {}) }]);
  if (schedule) request.when.unshift(...schedule.list);
  return finish(request, s, { where, scheduled: !!schedule, seen, during: wordsOf(during), apart: schedule ? [] : wordsOf(apart), asked: /\b(?:envoi|envoy|send|donne|give|fai[st]|prepare|poste?)/.test(flat(clean)), expected: expects(flat(clean)) });
}

const ENDS = { 'scan.complete': 'scan', 'audit.done': 'audit.run' };
/** « préviens-moi quand… », « dis-moi dès que… »: an automation, whatever comes next. « dis-moi quand a eu lieu le dernier scan » is a question. */
const WARN_ME = /\b(?:previen|preveni|averti|m'alert|alerte[- ](?:moi|nous)|notifie|notify|alert (?:me|us)|warn (?:me|us)|ping (?:me|us)|let (?:me|us) know)/;
const TELL_ME = /\b(?:(?:dis|ecris|envoie|signale)[- ]*(?:le[- ])?(?:moi|nous)|(?:tell|message|text|write to) (?:me|us))\b.{0,40}?\b(?:quand|lorsqu|des qu|a chaque|chaque fois|when|whenever|as soon as|every time|each time)/;
const PAST = /\b(?:derni(?:er|ere)s?|last|latest|was|were|did|ran|happened|etait|a ete|a eu|ont ete|date)\b/;
const expects = said => WARN_ME.test(said) || (TELL_ME.test(said) && !PAST.test(said));

/** Does the request hold together, and was every word of it understood? */
function finish(q, s, { where, scheduled, seen, during, apart, asked, expected }) {
  const rest = [...apart, ...leftovers(s)], orders = q.actions.length || q.report || q.text || q.notify;
  if (expected && !scheduled && !seen.length && s.find(WHEN)) return { unknown: rest };
  if (scheduled && seen.length) {
    // « scanne chaque nuit et préviens-moi quand le scan est terminé »: the end of what was asked.
    if (seen.every(e => e.refs?.some(ref => q.actions.some(a => a.ref === ENDS[ref])))) {
      if (during.length) return { unknown: during };
      q.when = q.when.filter(w => w.k === 'cron' || w.k === 'interval');
      q.after = q.notify = true;
    } else if (q.actions.length && q.notify && !q.report && !q.text && !q.after) q.split = true; // « scanne chaque heure et préviens-moi des nouveaux appareils »
    else return { unknown: rest };
  }
  if (!q.when.length) {
    if (rest.length || q.after || q.reminder) return null;
    // « envoie-moi l'état de mes services », « envoie « coucou » sur Telegram »: at once.
    if (!q.actions.length && (q.report ? asked : q.text && where)) return { ...q, where: where || null, now: true };
    return q.actions.length && !q.notify && !q.report && !q.text && !where ? { ...q, now: true } : null;
  }
  if (where && !q.actions.length) q.notify = true;
  if (!orders && !q.notify) return null;
  if (q.after && !q.actions.length) return { unknown: rest };
  if (q.after) q.notify = true;
  if (where && !q.notify) q.notify = true;
  if (rest.length) return { unknown: rest };
  if (q.when.length > MAX_TRIGGERS) return { unknown: [] };
  // A schedule alone has nothing to say: « préviens-moi tous les jours » of what?
  if (scheduled && !q.actions.length && !q.report && !q.text) return { unknown: rest, idle: q.when };
  q.where = where || null;
  return q;
}

const CHANGE = list(`plutot non finalement fait change changer change-le mets met mettre passe passer deplace decale garde envoie-le envoie ecris note write send it le la les ca instead rather actually make move
  set put keep use utilise only seulement uniquement juste just heure heures hour hours time ok et and also aussi maintenant now canal channel but mais ones`);
/** « ignore le reste », « dis-moi le reste plus tard »: what becomes of the messages outside the hours. */
const REST = "\\b(?:(ignore[rsz]?|oublie[rsz]?|laisse[rsz]?(?: tomber)?|saute[rsz]?|jette[rsz]?|forget|skip|drop)|garde[rsz]?|dis|envoie[rsz]?|donne[rsz]?|keep|tell|send|give|save)(?:[- ]?(?:moi|me))?\\s+(?:le reste|les autres|the rest|the others?|everything else)(?:\\s+(?:pour\\s+|for\\s+)?(?:plus tard|apres|ensuite|later|afterwards|le matin|au matin|in the morning))?(?![a-z0-9'])";
const TOO = '\\b(?:aussi|egalement|also|too|as well)\\b';
const onClock = w => w.k === 'cron' || w.k === 'interval';
/** Several times a day: « toutes les heures ». */
const repeats = w => w.k === 'interval' || (w.k === 'cron' && typeof w.hours === 'string');
/**
 * « Plutôt sur Discord », « à 9 h », « seulement les critiques », « et quand il
 * revient »: a short correction of the automation just built. Null when it is not one.
 */
export function readChange(text, given, before) {
  // How long it has to last: « après 30 minutes », « seulement si ça dure 5 minutes », « attends une heure ».
  const LASTING = `(?<!\\b(?:a|at|vers|by|from|de|entre|between|jusqu'a|until)\\s+)(?:\\b(?:si|s'|quand|if|when|once)\\s*(?:ca|cela|il|elle|it|that)\\s+(?:dure|persiste|continue|lasts?|persists?|goes on)\\s+|\\b(?:attends|attendre|wait)\\s+(?:(?:plutot|juste|rather|just)\\s+)?)?(?:\\b(?:pendant|depuis|durant|for)\\s+|\\bau bout d(?:e\\s+|')|\\b(?:apres|after)\\s+(?!(?:1[3-9]|2\\d)\\s*h|\\d+\\s*h(?:\\s*\\d|\\b)))?${OVER}?\\b(${LENGTH})`;
  const AT_ONCE = "\\b(?:tout de suite|immediatement|aussitot|sans attendre|sans delai|right away|straight away|immediately|at once|without (?:waiting|delay))\\b";
  const clean = tidy(text).trim();
  if (!before?.when || !clean || clean.length > 100 || clean.includes('📩') || /\?/.test(clean)) return null;
  const world = worldOf(given), { services, channels } = world, s = new Sentence(clean), out = {};
  const where = takeSuffix(s, channels);
  let m;
  takeQuotes(s, services, channels);
  s.take(`^\\s*${HELLO}`); s.take(`^\\s*${POLITE}`);
  if ((m = s.take(CALL_IT))) out.name = quotesOf(m.marks)[0];
  const timed = before.when.some(onClock);
  // « pas la nuit », « seulement en semaine », « même le week-end »: when it counts. « le soir » alone changes the time of a daily task.
  if ((m = s.take(REST))) out.rest = m.g[0] ? 'skip' : 'wait';
  if (s.take(ANY_TIME)) out.open = true;
  const times = timesOf(s).filter(p => p.not || p.even || before.when.every(w => !onClock(w) || repeats(w)));
  if (times.length) {
    const said = times.filter(p => !p.even);
    for (const p of times) s.blank(p.at, p.end);
    if (said.length < times.length) out.even = times.filter(p => p.even).map(({ days, hours }) => ({ days, hours }));
    if (said.length && !(out.window = combine(said))) return null;
    out.too = said.every(p => !p.not) && !!s.find(TOO);
    out.other = said.every(p => p.bare) && (s.find('\\b(?:plutot|finalement|instead|rather|actually)\\b') ? 'whole' : 'part');
    s.take('\\b(?:non plus|either|too|as well)\\b');
  }
  if (timed) {
    const schedule = readSchedule(s);
    if (schedule?.bad) return null;
    if (schedule) out.schedule = schedule.list;
    else { const hours = hoursFrom(s, 0, true); if (hours.length) out.hours = hours.map(x => ({ h: onTheClock(x, before.when[0].part), min: x.min })); }
  }
  if (!timed) {
    if ((m = s.find(LASTING)) && !/^\d+\s*h(?:\s*\d+)?$/.test(m.text)) { s.blank(m.at, m.end); out.lasts = span(m.g[0]); }
    else if (before.when.some(lasting) && s.take(AT_ONCE)) out.lasts = '0s';
  }
  const places = takePlaces(s, channels, where);
  if (places.some(w => w.bad)) return null;
  if (places.length) { out.places = places; out.also = !!s.take('\\ben plus\\b') || /\b(?:aussi|egalement|also|too|as well)\b/.test(s.t); }
  if (takeServices(s, services).doubtful) return null;
  const except = takeExcept(s);
  if (except.length) out.except = except;
  const tells = takeTell(s);
  const severity = takeSeverity(s, true);
  if (severity) out.severity = severity;
  const graded = w => w.k === 'service' && LEVEL_FIELDS.some(k => k in (triggersOf(services.find(x => x.id === w.instanceId) || {}).find(t => t.id === w.ref)?.sample || {}));
  if (!timed) {
    const subject = before.when.find(w => w.k === 'hub') || before.when.find(w => w.k === 'probe') || null;
    // « et quand il revient »: the subject is the one of the first request.
    const about = subject && { k: subject.k, event: subject.event, ...(subject.services?.length ? { on: subject.services } : {}) };
    const also = s.at('[\\s,]*(?:(?:et|and|mais|but)\\s+)?(?:(?:aussi|egalement|also)\\s+)?', 0).end, start = s.at(`${NOTIFY}\\s*(?:(?:aussi|egalement|also)\\s+)?`, also)?.end ?? also;
    const when = s.at(`(?:${WHEN}|aussi|also)\\s*`, start);
    if (when) {
      const e = readEvent(s, when.end, world, about);
      if (e && e.end) {
        s.blank(when.at, e.end);
        if (e.recover) out.recover = true;
        else { const found = resolve(e, services, []); if (!found?.length) return null; out.when = found; }
      }
    }
  }
  const only = freeServices(s);
  if (only.length) out.services = only;
  if (!Object.keys(out).length || (tells && !out.when && !out.recover && !out.places && !out.severity && !out.window && !out.even && !out.open) || leftovers(s, CHANGE).length) return null;
  return applyChange(before, out, graded);
}
/** Only what can be looked at again once the time has passed. */
const lasting = w => w.k === 'probe' || (w.k === 'hub' && w.event === 'service.unreachable');
function applyChange(before, c, graded) {
  const q = structuredClone(before);
  if (c.lasts) {
    const mine = q.when.filter(lasting);
    if (!mine.length) return null;
    for (const w of mine) if (w.k === 'probe' || c.lasts !== '0s') w.for = c.lasts; else delete w.for;
  }
  if (c.name) q.name = c.name;
  if (c.places) {
    const all = c.also && q.where && !c.places[0].none ? [q.where, ...(q.also || []), ...c.places] : c.places;
    [q.where, ...q.also] = all.filter((w, i) => all.findIndex(x => JSON.stringify(x) === JSON.stringify(w)) === i);
    if (!q.also.length) delete q.also;
    q.notify = true;
  }
  if (c.schedule) {
    // « seulement en semaine »: the days change, the hour stays.
    const olds = q.when.filter(w => w.k === 'cron' && (w.hours === null || Array.isArray(w.hours)));
    const next = c.schedule.flatMap(w => (w.k === 'cron' && w.hours === null && !w.part && olds.length
      ? olds.map(o => ({ ...w, minute: o.minute, hours: o.hours, ...(o.part ? { part: o.part } : {}) })) : [w]));
    q.when = [...next, ...q.when.filter(w => w.k !== 'cron' && w.k !== 'interval')];
  }
  if (c.hours) {
    const old = q.when.find(w => w.k === 'cron' && (w.hours === null || Array.isArray(w.hours))) || (q.when.every(repeats) && { dom: '*', days: '*' });
    if (!old) return null;
    q.when = [...moments(c.hours, old), ...q.when.filter(w => !onClock(w))];
  }
  if (c.severity) { const mine = q.when.filter(graded); if (!mine.length) return null; for (const w of mine) w.severity = c.severity; }
  if (c.recover) { const mine = q.when.filter(w => w.k === 'probe'); if (!mine.length) return null; for (const w of mine) w.recover = true; }
  if (c.when) { for (const w of c.when) if (!q.when.some(x => JSON.stringify(x) === JSON.stringify(w))) q.when.push(w); if (q.when.length > MAX_TRIGGERS) return null; }
  if (c.except) {
    const mine = q.when.filter(w => w.k === 'hub' && !w.services.length);
    if (!mine.length && !q.when.some(w => w.instanceId && !c.except.includes(w.instanceId))) return null;
    for (const w of mine) w.except = uniq([...(w.except || []), ...c.except]);
    q.when = q.when.filter(w => !w.instanceId || !c.except.includes(w.instanceId));
  }
  if (c.services) {
    if (q.when.some(w => w.k === 'hub')) for (const w of q.when.filter(x => x.k === 'hub')) w.services = c.services;
    else if (q.report && !q.when.some(w => w.instanceId)) q.report.services = c.services;
    else { q.when = q.when.filter(w => !w.instanceId || c.services.includes(w.instanceId)); if (!q.when.length) return null; }
  }
  if ((c.window || c.even || c.open || c.rest) && !keepTo(q, c)) return null;
  if (q.limits && !limit(q.when.filter(onClock), q.limits)) return null;
  return JSON.stringify(q) === JSON.stringify(before) ? { same: true } : q;
}
/** The hours of a request, corrected: those of its events, or those its schedule is kept to. False when it cannot hold. */
function keepTo(q, { window, too, other, even = [], open, rest }) {
  const key = q.when.every(onClock) ? 'limits' : 'window';
  // « toutes les heures entre 8 h et 20 h », then « à toute heure » or « entre 9 h et 18 h ».
  const widen = (days, hours) => { if (key === 'limits') q.when = q.when.map(w => (!repeats(w) || w.k !== 'cron' ? w : { ...w, ...(hours ? { hours: w.hours.replace(/^\d+-\d+/, '*') } : {}), ...(days && w.dom === '*' ? { days: '*' } : {}) })); };
  const set = w => { if (w) q[key] = w; else delete q[key]; };
  if (open) { set(null); widen(true, true); }
  for (const p of even) {
    const r = q[key] ? allow(q[key], p) : { same: true };
    if (!r) return false;
    if (!r.same) set(r.window);
  }
  if (window && (!too || q[key])) {
    // « et le week-end aussi »: it counts too when it did not, else it is left out like the rest.
    const more = too && allow(q[key], window);
    if (more && !more.same) set(more.window);
    else {
      if (!window.not) widen(!!window.days, !!window.hours);
      const w = (q[key] && other && !too && instead(q[key], window, other === 'whole')) || adjust(q[key], window, too);
      if (!w) return false;
      set(w);
    }
  }
  const orders = q.actions.length && !q.split, waits = () => !orders && (q.rest ? q.rest === 'wait' : q.window.wait);
  if (rest && (!q.window || (rest === 'wait' && orders))) return false;
  if (rest && waits() !== (rest === 'wait')) q.rest = rest;
  if (q.window) q.window = { ...q.window, wait: waits() };
  if (q.limits) {
    q.limits = { ...q.limits, wait: false };
    // « pas la nuit », for what runs at eight: nothing changes.
    const when = q.when.filter(onClock), kept = limit(when, q.limits);
    if (kept && !kept.window && JSON.stringify(kept.list) === JSON.stringify(when)) delete q.limits;
  }
  return true;
}
