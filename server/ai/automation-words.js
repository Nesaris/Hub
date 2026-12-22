/**
 * The words of the automations the Hub builds by itself, in French and in
 * English: what the events and the orders of the services are called, how a
 * schedule reads, what the assistant answers. No decision is taken here,
 * `automations.js` makes them.
 */
import { NIGHT, DAYTIME, workday } from './window.js';

/** Events, by trigger id or by the kind they carry: [emoji, title of the message, « when … »]. */
const EVENTS = {
  fr: {
    'device.new': ['🆕', 'Nouvel appareil', 'quand un nouvel appareil arrive sur le réseau'],
    'alert.new': ['🚨', 'Nouvelle alerte', 'à chaque nouvelle alerte'],
    'security.alert': ['🚨', 'Alerte de sécurité', 'à chaque alerte de sécurité'],
    'port.nouveau': ['🚪', 'Nouveau port ouvert', 'quand un nouveau port s’ouvre'],
    'intrusion.detected': ['🚨', 'Intrusion détectée', 'quand une intrusion est détectée'],
    'isolation.auto': ['🔒', 'Appareil isolé', 'quand un appareil est isolé automatiquement'],
    'host.compromised': ['🚨', 'Machine suspecte', 'quand une machine du réseau devient suspecte'],
    'threat.blocked': ['⛔', 'Adresse bloquée', 'quand une adresse est bloquée'],
    'storm.detected': ['🌊', 'Déni de service', 'quand une attaque par déni de service est détectée'],
    'host.alert': ['🚨', 'Alerte d’une machine', 'à chaque alerte d’une machine surveillée'],
    'scan.complete': ['✅', 'Scan terminé', 'quand un scan est terminé'],
    'audit.done': ['✅', 'Audit terminé', 'quand un audit est terminé'],
    'guest.down': ['🔴', 'Machine virtuelle arrêtée', 'quand une machine virtuelle s’arrête'],
    'guest.recovered': ['🟢', 'Machine virtuelle de retour', 'quand une machine virtuelle revient'],
    'node.offline': ['🔴', 'Nœud hors ligne', 'quand un nœud ne répond plus'],
    'event.new': ['📌', 'Nouvel événement', 'à chaque nouvel événement'],
    'ticket.created': ['🎫', 'Nouveau ticket', 'quand un ticket est créé'],
    'message.new': ['✉️', 'Nouveau courriel', 'quand un courriel arrive'],
    'service.unreachable': ['🔴', 'Service hors ligne', x => `quand ${x || 'un service'} ne répond plus`],
    'service.back': ['🟢', 'Service de retour', x => `quand ${x || 'un service'} répond de nouveau`],
    'service.added': ['🧩', 'Service ajouté', () => 'quand un service est ajouté'],
    'service.install_failed': ['⚠️', 'Installation en échec', () => 'quand une installation échoue'],
    'catalog.refreshed': ['🗂️', 'Catalogue relu', () => 'quand le catalogue est relu'],
  },
  en: {
    'device.new': ['🆕', 'New device', 'when a new device joins the network'],
    'alert.new': ['🚨', 'New alert', 'on every new alert'],
    'security.alert': ['🚨', 'Security alert', 'on every security alert'],
    'port.nouveau': ['🚪', 'New open port', 'when a new port opens'],
    'intrusion.detected': ['🚨', 'Intrusion detected', 'when an intrusion is detected'],
    'isolation.auto': ['🔒', 'Device isolated', 'when a device is isolated automatically'],
    'host.compromised': ['🚨', 'Suspicious machine', 'when a machine of the network turns suspicious'],
    'threat.blocked': ['⛔', 'Address blocked', 'when an address is blocked'],
    'storm.detected': ['🌊', 'Denial of service', 'when a denial of service attack is detected'],
    'host.alert': ['🚨', 'Machine alert', 'on every alert of a watched machine'],
    'scan.complete': ['✅', 'Scan finished', 'when a scan finishes'],
    'audit.done': ['✅', 'Audit finished', 'when an audit finishes'],
    'guest.down': ['🔴', 'Virtual machine down', 'when a virtual machine stops'],
    'guest.recovered': ['🟢', 'Virtual machine back', 'when a virtual machine comes back'],
    'node.offline': ['🔴', 'Node offline', 'when a node stops answering'],
    'event.new': ['📌', 'New event', 'on every new event'],
    'ticket.created': ['🎫', 'New ticket', 'when a ticket is created'],
    'message.new': ['✉️', 'New email', 'when an email arrives'],
    'service.unreachable': ['🔴', 'Service offline', x => `when ${x || 'a service'} stops answering`],
    'service.back': ['🟢', 'Service back', x => `when ${x || 'a service'} answers again`],
    'service.added': ['🧩', 'Service added', () => 'when a service is added'],
    'service.install_failed': ['⚠️', 'Installation failed', () => 'when an installation fails'],
    'catalog.refreshed': ['🗂️', 'Catalogue refreshed', () => 'when the catalogue is refreshed'],
  },
};
/** The first of `ids` described here; an event nobody described keeps the name its service gives it. */
export function eventWords(ids, name, lang) {
  const known = EVENTS[lang][ids.find(id => id && Object.hasOwn(EVENTS[lang], id))];
  return known ? { emoji: known[0], title: known[1], when: known[2] }
    : { emoji: '🔔', title: name, when: lang === 'en' ? `on “${name}”` : `à chaque « ${name} »` };
}

/** Orders, by action id: [title, what the assistant does, once done]. */
const ORDERS = {
  fr: {
    scan: ['Scan du réseau', 'je lance un scan du réseau', 'Scan du réseau lancé'],
    'device.deep-scan': ['Scan approfondi', 'je lance un scan approfondi de l’appareil', 'Scan approfondi lancé'],
    'device.quarantine': ['Mise en quarantaine', 'je mets l’appareil en quarantaine', 'Appareil mis en quarantaine'],
    'host.isolate': ['Isolement', 'j’isole l’appareil', 'Appareil isolé'],
    'device.ban': ['Bannissement', 'je bannis l’appareil', 'Appareil banni'],
    'alert.ack': ['Acquittement', 'j’acquitte l’alerte', 'Alerte acquittée'],
    'topology.rebuild': ['Carte du réseau', 'je redessine la carte du réseau', 'Carte du réseau redessinée'],
    'audit.run': ['Audit de sécurité', 'je lance un audit de sécurité', 'Audit de sécurité lancé'],
    'ip.block': ['Blocage', 'je bloque l’adresse', 'Adresse bloquée'],
    'ticket.create': ['Ticket', 'j’ouvre un ticket', 'Ticket ouvert'],
    poll: ['Relève du courrier', 'je relève les boîtes mail', 'Boîtes mail relevées'],
    apply: ['Configuration', 'j’applique la configuration', 'Configuration appliquée'],
  },
  en: {
    scan: ['Network scan', 'I start a network scan', 'Network scan started'],
    'device.deep-scan': ['Deep scan', 'I run a deep scan of the device', 'Deep scan started'],
    'device.quarantine': ['Quarantine', 'I quarantine the device', 'Device quarantined'],
    'host.isolate': ['Isolation', 'I isolate the device', 'Device isolated'],
    'device.ban': ['Ban', 'I ban the device', 'Device banned'],
    'alert.ack': ['Acknowledgement', 'I acknowledge the alert', 'Alert acknowledged'],
    'topology.rebuild': ['Network map', 'I redraw the network map', 'Network map redrawn'],
    'audit.run': ['Security audit', 'I run a security audit', 'Security audit started'],
    'ip.block': ['Block', 'I block the address', 'Address blocked'],
    'ticket.create': ['Ticket', 'I open a ticket', 'Ticket opened'],
    poll: ['Mail check', 'I check the mailboxes', 'Mailboxes checked'],
    apply: ['Configuration', 'I apply the configuration', 'Configuration applied'],
  },
};
ORDERS.fr['host.deepscan'] = ORDERS.fr['device.deep-scan'];
ORDERS.en['host.deepscan'] = ORDERS.en['device.deep-scan'];
export function orderWords(action, lang) {
  const [title, doing, done] = (Object.hasOwn(ORDERS[lang], action.id) && ORDERS[lang][action.id])
    || (lang === 'en' ? [action.name, `I run “${action.name}”`, `${action.name}: done`] : [action.name, `je lance « ${action.name} »`, `${action.name} : fait`]);
  return { title, doing, done };
}

/**
 * What services measure, by probe id. A level reads « le CPU dépasse 90 % », a
 * number of things « il y a plus de 5 tickets ouverts »: [title, level] or
 * [title, null, things]. A measure nobody described keeps the name its service
 * gives it, between quotes.
 */
const PROBES = {
  fr: {
    'host.cpu': ['CPU', 'le CPU'], 'host.mem': ['Mémoire', 'la mémoire'], 'host.disk': ['Disque', 'le disque'], storage: ['Stockage', 'le stockage'],
    'health.score': ['Santé du réseau', 'le score de santé du réseau'], score: ['Score de sécurité', 'le score de sécurité'],
    'devices.count': ['Appareils connus', null, 'appareils connus'], critiques: ['Constats critiques', null, 'constats critiques'], 'en.attente': ['Événements à examiner', null, 'événements à examiner'],
    bloquees: ['Adresses bloquées', null, 'adresses bloquées'], 'hotes.sentinelle': ['Alertes des machines (24 h)', null, 'alertes des machines en 24 h'],
    running: ['Machines en marche', null, 'machines en marche'], nodes_down: ['Nœuds hors ligne', null, 'nœuds hors ligne'], to_handle: ['Alertes à traiter', null, 'alertes à traiter'],
    open: ['Tickets ouverts', null, 'tickets ouverts'], critical: ['Tickets critiques', null, 'tickets critiques'], 'boxes-failing': ['Boîtes mail en erreur', null, 'boîtes mail en erreur'],
    machines: ['Machines', null, 'machines'], offline: ['Machines hors ligne', null, 'machines hors ligne'],
  },
  en: {
    'host.cpu': ['CPU', 'the CPU'], 'host.mem': ['Memory', 'the memory'], 'host.disk': ['Disk', 'the disk'], storage: ['Storage', 'the storage'],
    'health.score': ['Network health', 'the network health score'], score: ['Security score', 'the security score'],
    'devices.count': ['Known devices', null, 'known devices'], critiques: ['Critical findings', null, 'critical findings'], 'en.attente': ['Events to review', null, 'events to review'],
    bloquees: ['Blocked addresses', null, 'blocked addresses'], 'hotes.sentinelle': ['Machine alerts (24 h)', null, 'machine alerts in 24 h'],
    running: ['Running machines', null, 'running machines'], nodes_down: ['Offline nodes', null, 'offline nodes'], to_handle: ['Alerts to handle', null, 'alerts to handle'],
    open: ['Open tickets', null, 'open tickets'], critical: ['Critical tickets', null, 'critical tickets'], 'boxes-failing': ['Failing mailboxes', null, 'failing mailboxes'],
    machines: ['Machines', null, 'machines'], offline: ['Offline machines', null, 'offline machines'],
  },
};
const one = { fr: t => t.replace(/(?<!\bhor)s(?=\s|$)/g, ''), en: t => t.replace(/(ss|x)es\b|s\b/, '$1') };
const SIGNS = { '>=': '≥', '<=': '≤', '!=': '≠' };
/**
 * Everything one needs to speak of a measure: its title, `value(v)` with its
 * unit, `limit` for a title (« > 90 % ») and `when`, the event in a sentence.
 */
export function measureWords(probe, lang, { op, threshold }) {
  const id = String(probe.id).replace(/^security\./, ''), known = Object.hasOwn(PROBES[lang], id) ? PROBES[lang][id] : null, name = known?.[0] || probe.name || probe.id;
  const unit = known?.[2] ? '' : probe.unit || '', glued = !unit || unit.startsWith('/') || (unit === '%' && lang === 'en') ? unit : ` ${unit}`, value = v => `${v}${glued}`;
  const some = known?.[2] && ((op === '>' && Number(threshold) === 0) || (op === '>=' && Number(threshold) === 1)), T = TEXTS[lang];
  const things = known?.[2] && (Number(threshold) === 1 ? one[lang](known[2]) : known[2]);
  return { name, value, some, limit: `${SIGNS[op] || op} ${value(threshold)}`,
    when: some ? T.some(known[2]) : things ? T.many[op](threshold, things) : T.gauge(known?.[1] || T.quoted(name), T.passes[op](value(threshold))) };
}

/** The details worth a line in a message, most useful first. */
export const FIELDS = {
  fr: { hostname: 'Nom', ip: 'IP', mac: 'MAC', vendor: 'Fabricant', from: 'De', severity: 'Gravité', gravite: 'Gravité', urgency: 'Urgence', sujet: 'Concerne', deviceIp: 'IP', target: 'Machine', host: 'Machine', node: 'Nœud', service: 'Service',
    score: 'Score', subnet: 'Réseau', hostsFound: 'Appareils trouvés', source: 'Source', declencheur: 'Lancé par', by: 'Par', status: 'État' },
  en: { hostname: 'Name', ip: 'IP', mac: 'MAC', vendor: 'Vendor', from: 'From', severity: 'Severity', gravite: 'Severity', urgency: 'Urgency', sujet: 'About', deviceIp: 'IP', target: 'Machine', host: 'Machine', node: 'Node', service: 'Service',
    score: 'Score', subnet: 'Network', hostsFound: 'Devices found', source: 'Source', declencheur: 'Started by', by: 'By', status: 'Status' },
};

export const listOf = (items, word) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} ${word} ${items.at(-1)}`);
const two = n => String(n).padStart(2, '0');
const clock = (h, m) => `${two(h)}:${two(m)}`;
const DAYS = {
  fr: ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'],
  en: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
};
const nth = n => `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;

/** « 5 minutes », from the « 5m » of a workflow. */
export function spanLabel(span, lang) {
  const [, n, unit] = /^(\d+)\s*([smh])/.exec(String(span)) || [], [one, many] = { s: lang === 'en' ? ['second', 'seconds'] : ['seconde', 'secondes'], m: ['minute', 'minutes'], h: lang === 'en' ? ['hour', 'hours'] : ['heure', 'heures'] }[unit] || [];
  return Number(n) ? `${n} ${Number(n) === 1 ? one : many}` : '';
}

const ordered = days => [...days].sort((a, b) => (a || 7) - (b || 7));
/** Three days in a row or more, by their two ends: « du lundi au samedi », « Friday to Monday ». */
function row(days, lang) {
  const first = days.filter(d => !days.includes((d + 6) % 7));
  if (days.length < 3 || first.length !== 1) return '';
  const [a, b] = [first[0], (first[0] + days.length - 1) % 7].map(d => DAYS[lang][d]);
  return lang === 'en' ? `${a} to ${b}` : `du ${a} au ${b}`;
}
/** The only day left out, when « sauf le mardi » is clearer than « du mercredi au lundi »; 0 otherwise. */
const hole = days => (days.length === 6 && [2, 3, 4, 5, 6].find(d => !days.includes(d))) || 0;

/** « tous les jours à 08:00 », « every 2 hours from 08:00 to 20:00, Monday to Friday ». */
export function scheduleLabel(w, lang) {
  const fr = lang !== 'en';
  if (w.k === 'interval') {
    const n = parseInt(w.every, 10), unit = String(w.every).slice(-1);
    const [one, many] = { m: fr ? ['toutes les minutes', 'toutes les # minutes'] : ['every minute', 'every # minutes'],
      h: fr ? ['toutes les heures', 'toutes les # heures'] : ['every hour', 'every # hours'], d: fr ? ['tous les jours', 'tous les # jours'] : ['every day', 'every # days'] }[unit];
    return n === 1 ? one : many.replace('#', n);
  }
  const days = w.days === '*' ? null : ordered(w.days), rest = days && same(days, [6, 0]) ? (fr ? 'le week-end' : 'on weekends') : '', run = rest || (days && row(days, lang)), but = days && hole(days);
  const names = days && listOf(days.map(d => DAYS[lang][d]), fr ? 'et' : 'and');
  if (Array.isArray(w.hours)) {
    const at = listOf(w.hours.map(h => clock(h, w.minute)), fr ? 'et' : 'and'), night = !days && w.dom === '*' && w.hours.every(h => h < 5);
    if (w.dom !== '*') return fr ? `le ${w.dom === 1 ? '1er' : w.dom} de chaque mois à ${at}` : `on the ${nth(w.dom)} of every month at ${at}`;
    if (!days) return fr ? `${night ? 'toutes les nuits' : 'tous les jours'} à ${at}` : `every ${night ? 'night' : 'day'} at ${at}`;
    if (but) return fr ? `tous les jours sauf le ${DAYS.fr[but]}, à ${at}` : `every day except ${DAYS.en[but]}, at ${at}`;
    if (run) return fr ? `${run} à ${at}` : `${run} at ${at}`;
    return fr ? `chaque ${names} à ${at}` : `every ${names} at ${at}`;
  }
  // Several times a day.
  const [span, step] = String(w.hours).split('/'), every = String(w.minute).startsWith('*/') ? Number(String(w.minute).slice(2)) : 0;
  let label = w.minute === '*' ? (fr ? 'toutes les minutes' : 'every minute')
    : every ? (fr ? `toutes les ${every} minutes` : `every ${every} minutes`)
      : step ? (fr ? `toutes les ${step} heures` : `every ${step} hours`) : (fr ? 'toutes les heures' : 'every hour');
  if (span.includes('-')) { // « toutes les 5 minutes », in the hours 8 to 19: until 20:00
    const [a, b] = span.split('-').map(h => Number(h) * 60), end = time(w.minute === '*' || every ? b + 60 : b, lang);
    label += fr ? ` de ${time(a, lang)} à ${end}` : ` from ${time(a, lang)} to ${end}`;
  }
  if (Number(w.minute) > 0) label += fr ? `, à la minute ${Number(w.minute)}` : `, at minute ${Number(w.minute)}`;
  if (w.dom !== '*') label += fr ? `, le ${w.dom === 1 ? '1er' : w.dom} du mois` : `, on the ${nth(w.dom)}`;
  if (days) label += `, ${but ? (fr ? `sauf le ${DAYS.fr[but]}` : `except on ${DAYS.en[but]}s`) : stretch({ days }, lang)}`;
  return label;
}

const WORKING = [1, 2, 3, 4, 5], same = (a, b) => a?.join() === b.join();
const time = (m, lang) => (m % 1440 ? clock(Math.floor(m / 60), m % 60) : lang === 'en' ? 'midnight' : 'minuit');
/** A part of the week: « du lundi au vendredi, de 08:00 à 20:00 », « la nuit (de 22:00 à 07:00) »; `short` in a title: « en semaine, 08:00–20:00 ». */
function stretch({ days, hours, not }, lang, short, glue = ', ') {
  const fr = lang !== 'en', list = ordered(days || []), each = list.map(d => (fr ? `le ${DAYS.fr[d]}` : `${DAYS.en[d]}s`)), but = !not && hole(list);
  const on = !days ? '' : same(list, WORKING) && short ? (fr ? 'en semaine' : 'on weekdays') : same(list, [6, 0]) ? (fr ? 'le week-end' : 'on weekends')
    : but ? (fr ? `tous les jours sauf le ${DAYS.fr[but]}` : `every day except ${DAYS.en[but]}s`) : row(list, lang) || (fr ? listOf(each, 'et') : `on ${listOf(each, 'and')}`);
  if (!hours) return on;
  const [from, to] = hours.map(m => time(m, lang)), known = same(hours, NIGHT) ? (fr ? 'la nuit' : 'at night') : same(hours, DAYTIME) ? (fr ? 'en journée' : 'during the day') : '';
  const at = known ? (short ? known : `${known} (${fr ? `de ${from} à ${to}` : `${from} to ${to}`})`) : short ? `${from}–${to}` : fr ? `de ${from} à ${to}` : `from ${from} to ${to}`;
  return !on ? at : known && glue === ' ' ? `${at} ${on}` : `${on}${glue}${at}`;
}
/** Is it said as an exception, « sauf la nuit »? */
export const barring = w => workday(w) !== !!w.not;
const resting = (lang, short) => listOf([stretch({ hours: NIGHT }, lang, short), stretch({ days: [6, 0] }, lang)], lang === 'en' ? 'and' : 'et');
/** The hours an automation is kept to: « sauf la nuit (de 22:00 à 07:00) », « Monday to Friday ». */
export function windowLabel(w, lang, short = false) {
  const but = lang === 'en' ? 'except' : 'sauf';
  if (workday(w)) return `${w.not ? '' : `${but} `}${resting(lang, short)}`;
  return w.not ? `${but} ${stretch(w, lang, short, ' ')}` : stretch(w, lang, short);
}
/** The other hours, to say what becomes of them: « la nuit », « le reste du temps ». */
export const restLabel = (w, lang) => (workday(w) && !w.not ? resting(lang, true) : w.not && !workday(w) ? stretch(w, lang, same(w.hours, NIGHT), ' ') : lang === 'en' ? 'the rest of the time' : 'le reste du temps');
/** When what was kept is told: « 07:00 », « lundi 08:00 ». */
export function openingLabel({ days, hours, not }, lang) {
  const fr = lang !== 'en', next = at => (fr ? `la prochaine plage, à ${at}` : `the next slot, at ${at}`);
  if (hours) return days && !not ? next(time(hours[0], lang)) : time(hours[not ? 1 : 0], lang);
  const first = [0, 1, 2, 3, 4, 5, 6].filter(d => days.includes(d) !== not && days.includes((d + 6) % 7) === not);
  return first.length === 1 ? `${DAYS[lang][first[0]]} ${clock(8, 0)}` : next(clock(8, 0)); // `opening` in hours.js
}

/** Everything the assistant says, and what the messages of its workflows contain. */
export const TEXTS = {
  fr: {
    and: 'et', or: 'ou', colon: ' :',
    level: { critical: 'critique', important: 'prioritaire' },
    name: { report: 'Rapport', everything: 'des services', reminder: 'Rappel', message: 'Message', workflow: 'Workflow en échec', done: 'Workflow terminé', ended: 'Workflow réussi', log: 'journal' },
    node: { filter: 'Filtre', gravity: 'Gravité', approval: 'Ton accord', state: 'Toujours en alerte ?', report: 'Bilan', message: 'Message', reminder: 'Rappel', back: 'Retour à la normale', fields: 'Appareil connu', except: 'Sauf',
      wait: span => `Attendre ${span}`, check: 'État du service', still: 'Toujours hors ligne ?', long: span => `Absent au moins ${span}` },
    only: { critical: 'seulement si c’est critique', important: 'seulement si c’est important' },
    // What it does.
    at: names => ` sur ${names}`, inLog: ' dans le journal du Hub',
    write: where => `je t’écris${where}`, writeLog: 'je l’écris dans le journal du Hub',
    report: (names, where, log) => `${log ? 'j’écris' : 'je t’envoie'} le bilan de ${names || 'tes services'}${where}`,
    remind: (text, where, log) => `${log ? 'j’écris' : 'je te rappelle'} « ${text} »${where}`,
    send: (text, where, log) => `${log ? 'j’écris' : 'j’envoie'} « ${text} »${where}`,
    then: (where, log) => (log ? 'je note la fin dans le journal du Hub' : `je t’écris${where} quand c’est fini`),
    // When a measure passes its limit.
    quoted: name => `« ${name} »`, some: things => `quand il y a des ${things}`, gauge: (what, passes) => `quand ${what} ${passes}`,
    passes: { '>': v => `dépasse ${v}`, '>=': v => `atteint ${v}`, '<': v => `passe sous ${v}`, '<=': v => `descend à ${v}`, '=': v => `vaut ${v}`, '!=': v => `n’est plus à ${v}` },
    many: { '>': (n, things) => `quand il y a plus de ${n} ${things}`, '>=': (n, things) => `quand il y a ${n} ${things} ou plus`, '<': (n, things) => `quand il y a moins de ${n} ${things}`,
      '<=': (n, things) => `quand il y a ${n} ${things} ou moins`, '=': (n, things) => `quand il y a exactement ${n} ${things}`, '!=': (n, things) => `quand il n’y a plus exactement ${n} ${things}` },
    during: span => ` pendant ${span}`, since: span => ` depuis ${span}`, back: ', puis quand c’est revenu à la normale', upAgain: ', puis quand il répond de nouveau', other: names => `un service autre que ${names}`,
    workflow: (name, status) => `quand ${name ? `le workflow « ${name} »` : 'un workflow'} ${{ error: 'échoue', success: 'réussit', any: 'se termine' }[status]}`,
    // The messages themselves.
    msg: { down: 'ne répond plus', downFor: span => `ne répond plus depuis ${span}`, up: 'répond de nouveau', away: 'Absence', limit: 'limite', normal: 'est revenu à la normale', reminder: 'Rappel', failed: 'a échoué', succeeded: 'a réussi', ended: 'est terminé',
      waits: what => `${what} : ça attend ton accord dans le Hub, Vue d’ensemble.`, from: 'Depuis' },
    ask: what => `${what} : tu confirmes ?`, reason: 'Demandé par une automatisation du Hub',
    // What is worth knowing before saying yes.
    approval: what => `**${what}** ne part jamais seul : je te demande ton accord dans **Vue d’ensemble** à chaque fois.`,
    doubled: to => `Tes alertes du Hub (Réglages → Alertes) te préviennent déjà de ça sur **${to}** : tu auras les deux.`,
    offline: names => `${names} ne répond pas en ce moment : ça s’armera tout seul à son retour.`,
    hour: at => `Tu n’as pas donné d’heure, j’ai mis ${at}.`, shortMonths: n => `Les mois sans ${n} sont sautés.`,
    everyEnd: 'Le message part à la fin de chaque scan ou audit, même lancé à la main.', chosen: name => `Plusieurs services savent le faire : j’ai pris **${name}**.`,
    // What becomes of the hours left out.
    rest: { wait: (when, until) => `${when}, les messages attendent ${until}.`, others: 'Les autres messages attendent aussi.', silent: when => `${when}, je ne te dis rien.`, idle: when => `${when}, je ne fais rien.`,
      checked: 'Une panne n’est alors signalée que si elle dure encore.', outage: (when, until, back) => `${when}, une panne attend ${until} : je te la signale seulement si elle dure encore${back ? ' ; sinon, je te dis combien de temps elle a duré' : ''}.` },
    anytime: to => `Tes alertes du Hub (Réglages → Alertes) t’écrivent aussi pour ça sur **${to}**, à toute heure : coupe-les là-bas pour ne garder que celles-ci.`,
    usual: to => `J’ai pris **${to}**, ton compte habituel.`, onlyNew: 'Seuls les appareils encore jamais vus sont annoncés.', spike: span => `J’attends que ça dure ${span}, pour ne pas t’alerter sur un simple pic.`,
    // Answers.
    overlap: (names, many) => (many ? `${names} t’écrivent déjà dans ce cas : tu recevras plusieurs messages.` : `${names} t’écrit déjà dans ce cas : tu recevras les deux messages.`), changed: name => `Je modifie « ${name} ».`, same: 'C’est déjà comme ça.', running: (doing, name) => `${doing} (**${name}**).`,
    already: name => `C’est déjà en place : le workflow « ${name} » fait exactement ça.`, asleep: name => `Le workflow « ${name} » fait déjà ça, mais il est désactivé. Je le réactive ?`,
    builtIn: to => `C’est déjà en place : tes alertes du Hub t’écrivent pour ça sur **${to}** (Réglages → Alertes).`,
    understood: (when, what) => `J’ai compris : **${when}**, ${what}.`,
    noChannel: 'Il me manque où t’écrire : aucun canal n’est prêt. Remplis Telegram, Discord, Slack ou ntfy dans **Clés & API** et redemande-le-moi. En attendant, je peux l’écrire dans le journal du Hub.',
    noSuch: what => `Le Hub n’écrit pas par ${what} : il connaît Telegram, Discord, Slack et ntfy.`,
    noneOf: type => `${type} n’est pas prêt : remplis-le dans **Clés & API** et redemande-le-moi.`, notReady: (to, keys) => `**${to}** n’est pas prêt : il manque ${keys} dans **Clés & API**.`,
    which: (type, list) => `Tu as ${list.length} comptes ${type} prêts : ${list.join(', ')}.`, whichAny: list => `Plusieurs canaux sont prêts : ${list.join(', ')}.`, advise: (to, why) => ` Je te conseille ${to}${why ? ` : ${why}` : ''}.`, whichOne: ' Lequel j’utilise ?', on: to => `Sur le compte « ${to} »`,
    missing: (order, field, name) => `Je n’ai pas de quoi remplir « ${field} » pour « ${order} » (**${name}**) avec cet événement. Je peux te prévenir, et tu lances l’action toi-même.`,
    privateOnly: (order, name) => `« ${order} » (**${name}**) ne vise que des adresses venues d’Internet : jamais un appareil de ton réseau. Pour un appareil, demande plutôt une mise en quarantaine.`,
    // What was not understood, without any model to ask.
    lost: words => `Je n’ai pas compris ${words.map(w => `« ${w} »`).join(', ')}.`, nobody: 'Aucun de tes services ne signale ça.', whose: 'Quel workflow ? Donne-moi son nom, par exemple : désactive « Sauvegarde NAS ».',
    watch: lines => `Ici, je sais surveiller :\n${lines}\n\nDis-le avec ces mots, ou branche une IA dans la page **IA** pour parler librement : une locale (Ollama), une clé d’API ou un abonnement.`,
    idle: when => `J’ai compris **${when}**, mais pas quoi t’écrire.`,
    any: 'N’importe quel service', states: ['hors ligne', 'de retour'], quoted: name => `« ${name} »`, flows: 'Tes workflows', fails: 'un échec', succeeds: 'une réussite',
    noModel: `Aucune IA n’est branchée : seul, je sais construire des automatisations (« préviens-moi quand… », « tous les matins, envoie-moi… », « rappelle-moi… »), lancer les actions de tes services, activer ou couper un workflow, donner l’état des services et les mettre à jour.\n\nPour le reste, branche une IA dans la page **IA** : une locale (Ollama), une clé d’API ou un abonnement.`,
    command: { enable: name => `J’active « ${name} ».`, disable: name => `Je désactive « ${name} » : il ne se déclenchera plus, rien n’est supprimé.`, test: name => `Je lance « ${name} » une fois, maintenant, et je te dis ce que ça donne.`,
      delete: name => `Je supprime « ${name} » et son historique : ça ne se défait pas. Pour l’arrêter seulement, demande-moi de le désactiver.`, rename: (name, to) => `Je renomme « ${name} » en « ${to} ».`,
      on: name => `« ${name} » est déjà actif.`, off: name => `« ${name} » est déjà désactivé.`, taken: to => `Un workflow s’appelle déjà « ${to} » : donne-moi un autre nom.`,
      none: 'Il n’y a encore aucun workflow.', allOn: names => `${names} : déjà actifs.`, enableAll: names => `J’active ${names}.`, stuck: (names, many) => (many ? `${names} restent désactivés : il leur manque un réglage.` : `${names} reste désactivé : il lui manque un réglage.`),
      several: names => `Lequel : ${names} ?`, missing: name => `Je ne trouve pas de workflow « ${name} ».`, more: (words, names) => `Je n’ai pas compris « ${words} » : je n’ai rien changé à ${names}.`, verbs: { enable: 'Active', disable: 'Désactive', delete: 'Supprime', test: 'Lance' } },
    // « Ne me préviens plus quand… »
    others: n => `${n} autre${n > 1 ? 's' : ''}`,
    stop: { nothing: 'Ne me préviens plus de rien', nothingLeft: 'Supprime les workflows qui me préviennent de quoi que ce soit', hubToo: to => `Les alertes du Hub lui-même (Réglages → Alertes) continuent sur **${to}**.`, none: 'Aucun workflow ne te prévient de ça.', nobody: 'Aucun workflow actif ne t’écrit.', builtIn: to => `Ce sont les alertes du Hub lui-même qui t’écrivent ça sur **${to}** : coupe-les dans **Réglages → Alertes**.`, still: to => `Les alertes du Hub (Réglages → Alertes) continueront de t’écrire pour ça sur **${to}**.`,
      several: names => `Je désactive ${names} : ils ne se déclencheront plus, rien n’est supprimé.`, deletes: names => `Je supprime ${names}, avec leur historique : ça ne se défait pas. Pour les arrêter seulement, demande-moi de les désactiver.`, off: names => `${names} : déjà désactivés.`, wider: (names, many) => (many ? `${names} ne parlent pas que de ça : leurs autres messages s’arrêtent aussi.` : `${names} ne parle pas que de ça : ses autres messages s’arrêtent aussi.`), left: (names, many) => `${names} ${many ? 'parlent' : 'parle'} aussi d’autre chose : je n’y touche pas.`, acts: (name, orders) => `« ${name} » lance aussi : ${orders}. Ça s’arrête avec lui.`,
      except: (name, services) => `« ${name} » ne te parlera plus de **${services}**, il continue pour les autres services.`, which: names => `Ces workflows t’écrivent : ${names}. Lequel j’arrête ?`, chip: name => `Désactive « ${name} »` },
    // « Ne me préviens plus la nuit »
    hours: { keeps: (names, many, w, not) => `${names} ${many ? 't’écrivent' : 't’écrit'} ${not ? 'comme avant, ' : 'seulement '}${w}.`, runs: (names, many, w, not) => `${names} ${many ? 'tournent' : 'tourne'} ${not ? 'comme avant, ' : 'seulement '}${w}.`, again: (names, many, w) => `${names} ${many ? 't’écrivent' : 't’écrit'} de nouveau ${w}.`, back: (names, many, w) => `${names} ${many ? 'tournent' : 'tourne'} de nouveau ${w}.`, always: 'à toute heure',
      calm: (w, not) => `C’est déjà le cas : tes workflows t’écrivent ${not ? 'à toute heure ' : 'seulement '}${w}.`, never: name => `« ${name} » ne se déclenche jamais à ces heures-là : il n’y a rien à changer.`, over: (names, many) => `${names} ne ${many ? 'se déclenchent' : 'se déclenche'} qu’à ces heures-là.`, wider: (names, many) => (many ? `${names} ne parlent pas que de ça : leurs autres messages gardent aussi ces horaires.` : `${names} ne parle pas que de ça : ses autres messages gardent aussi ces horaires.`), merged: 'Les heures déjà exclues le restent.', next: 'la prochaine plage', dead: (names, many) => (many ? `${names} se déclenchent toujours en dehors de ces heures : ils ne tourneront plus.` : `${names} se déclenche toujours en dehors de ces heures : il ne tournera plus.`), unheard: (names, many) => (many ? `${names} partent toujours en dehors de ces heures : tu ne les recevras plus.` : `${names} part toujours en dehors de ces heures : tu ne le recevras plus.`),
      tied: (names, many) => `${names} ${many ? 'enchaînent' : 'enchaîne'} autre chose après ${many ? 'leurs messages' : 'son message'} : je n’y touche pas.`, tell: (when, w) => `Préviens-moi ${when}, ${w}`, hub: to => `Les alertes du Hub lui-même (Réglages → Alertes) t’écrivent à toute heure sur **${to}**.` },
    chip: { report: text => `${text} avec l’état de mes services`, replace: name => `Remplace « ${name} »`, critical: 'Seulement les critiques', on: type => `Plutôt sur ${type}`, at: h => `Plutôt à ${h} h`, back: 'Préviens-moi aussi quand il revient', normal: 'Préviens-moi aussi quand ça redevient normal', log: 'Écris-le dans le journal du Hub', week: 'Seulement en semaine', tell: 'Préviens-moi seulement', skip: 'Ignore le reste', later: 'Dis-moi le reste plus tard', nights: 'Pas la nuit', mornings: 'Envoie-moi l’état de mes services tous les matins' },
  },
  en: {
    and: 'and', or: 'or', colon: ':',
    level: { critical: 'critical', important: 'high priority' },
    name: { report: 'Report', everything: 'of the services', reminder: 'Reminder', message: 'Message', workflow: 'Failed workflow', done: 'Finished workflow', ended: 'Successful workflow', log: 'journal' },
    node: { filter: 'Filter', gravity: 'Severity', approval: 'Your approval', state: 'Still over the limit?', report: 'Report', message: 'Message', reminder: 'Reminder', back: 'Back to normal', fields: 'Known device', except: 'Except',
      wait: span => `Wait ${span}`, check: 'State of the service', still: 'Still offline?', long: span => `Away for at least ${span}` },
    only: { critical: 'only when it is critical', important: 'only when it matters' },
    at: names => ` on ${names}`, inLog: ' in the Hub’s journal',
    write: where => `I write to you${where}`, writeLog: 'I write it in the Hub’s journal',
    report: (names, where, log) => `I ${log ? 'write' : 'send you'} the report of ${names || 'your services'}${where}`,
    remind: (text, where, log) => `I ${log ? 'write' : 'remind you'} “${text}”${where}`,
    send: (text, where, log) => `I ${log ? 'write' : 'send'} “${text}”${where}`,
    then: (where, log) => (log ? 'I note the end in the Hub’s journal' : `I write to you${where} once it is done`),
    quoted: name => `“${name}”`, some: things => `when there are ${things}`, gauge: (what, passes) => `when ${what} ${passes}`,
    passes: { '>': v => `goes above ${v}`, '>=': v => `reaches ${v}`, '<': v => `goes below ${v}`, '<=': v => `drops to ${v}`, '=': v => `is ${v}`, '!=': v => `is no longer ${v}` },
    many: { '>': (n, things) => `when there are more than ${n} ${things}`, '>=': (n, things) => `when there are ${n} ${things} or more`, '<': (n, things) => `when there are fewer than ${n} ${things}`,
      '<=': (n, things) => `when there are ${n} ${things} or fewer`, '=': (n, things) => `when there are exactly ${n} ${things}`, '!=': (n, things) => `when there are no longer exactly ${n} ${things}` },
    during: span => ` for ${span}`, since: span => ` for ${span}`, back: ', then once it is back to normal', upAgain: ', then once it answers again', other: names => `a service other than ${names}`,
    workflow: (name, status) => `when ${name ? `the workflow “${name}”` : 'a workflow'} ${{ error: 'fails', success: 'succeeds', any: 'ends' }[status]}`,
    msg: { down: 'stopped answering', downFor: span => `has not answered for ${span}`, up: 'answers again', away: 'Away for', limit: 'limit', normal: 'is back to normal', reminder: 'Reminder', failed: 'failed', succeeded: 'succeeded', ended: 'has ended',
      waits: what => `${what}: it waits for your approval in the Hub, Overview.`, from: 'Since' },
    ask: what => `${what}: do you confirm?`, reason: 'Asked by an automation of the Hub',
    approval: what => `**${what}** never runs on its own: I ask for your approval in the **Overview** every time.`,
    doubled: to => `Your Hub alerts (Settings → Alerts) already tell you about this on **${to}**: you will get both.`,
    offline: names => `${names} is not answering right now: this arms itself as soon as it is back.`,
    hour: at => `You gave no time, I chose ${at}.`, shortMonths: n => `Months without a ${nth(n)} are skipped.`,
    everyEnd: 'The message goes out at the end of every scan or audit, even one started by hand.', chosen: name => `Several services can do it: I chose **${name}**.`,
    rest: { wait: (when, until) => `${when}, messages wait until ${until}.`, others: 'The other messages wait too.', silent: when => `${when}, I tell you nothing.`, idle: when => `${when}, I do nothing.`,
      checked: 'An outage is then only reported if it is still going on.', outage: (when, until, back) => `${when}, an outage waits until ${until}: I only report it if it is still going on${back ? '; otherwise I tell you how long it lasted' : ''}.` },
    anytime: to => `Your Hub alerts (Settings → Alerts) also write to you about this on **${to}**, at any hour: turn them off there to keep only these.`,
    usual: to => `I chose **${to}**, your usual account.`, onlyNew: 'Only devices never seen before are announced.', spike: span => `I wait for it to last ${span}, so that a mere spike does not alert you.`,
    overlap: (names, many) => (many ? `${names} already write to you in that case: you will get several messages.` : `${names} already writes to you in that case: you will get both messages.`), changed: name => `I am changing “${name}”.`, same: 'It is already like that.', running: (doing, name) => `${doing} (**${name}**).`,
    already: name => `It is already there: the workflow “${name}” does exactly that.`, asleep: name => `The workflow “${name}” already does that, but it is off. Shall I turn it on again?`,
    builtIn: to => `It is already there: your Hub alerts write to you about this on **${to}** (Settings → Alerts).`,
    understood: (when, what) => `Understood: **${when}**, ${what}.`,
    noChannel: 'I only need to know where to write: no channel is ready. Fill in Telegram, Discord, Slack or ntfy in **Keys & API** and ask me again. Meanwhile I can write it in the Hub’s journal.',
    noSuch: what => `The Hub does not write by ${what}: it knows Telegram, Discord, Slack and ntfy.`,
    noneOf: type => `${type} is not ready: fill it in in **Keys & API** and ask me again.`, notReady: (to, keys) => `**${to}** is not ready: ${keys} is missing in **Keys & API**.`,
    which: (type, list) => `You have ${list.length} ${type} accounts ready: ${list.join(', ')}.`, whichAny: list => `Several channels are ready: ${list.join(', ')}.`, advise: (to, why) => ` I suggest ${to}${why ? `: ${why}` : ''}.`, whichOne: ' Which one do I use?', on: to => `On the account “${to}”`,
    missing: (order, field, name) => `This event does not give me the “${field}” that “${order}” (**${name}**) needs. I can tell you about it, and you run the action yourself.`,
    privateOnly: (order, name) => `“${order}” (**${name}**) only targets addresses coming from the Internet, never a device of your network. For a device, ask for a quarantine instead.`,
    lost: words => `I did not understand ${words.map(w => `“${w}”`).join(', ')}.`, nobody: 'None of your services reports that.', whose: 'Which workflow? Give me its name, for example: turn off “NAS backup”.',
    watch: lines => `Here is what I can watch:\n${lines}\n\nSay it with these words, or connect an AI in the **AI** page to speak freely: a local one (Ollama), an API key or a subscription.`,
    idle: when => `I understood **${when}**, but not what to write to you.`,
    any: 'Any service', states: ['offline', 'back online'], quoted: name => `“${name}”`, flows: 'Your workflows', fails: 'a failure', succeeds: 'a success',
    noModel: `No AI is connected: on my own I can build automations (“tell me when…”, “every morning, send me…”, “remind me…”), run the actions of your services, turn a workflow on or off, give the state of the services and update them.\n\nFor the rest, connect an AI in the **AI** page: a local one (Ollama), an API key or a subscription.`,
    command: { enable: name => `I am turning “${name}” on.`, disable: name => `I am turning “${name}” off: it will not start any more, nothing is deleted.`, test: name => `I run “${name}” once, now, and tell you what happens.`,
      delete: name => `I am deleting “${name}” and its history: this cannot be undone. To only stop it, ask me to turn it off.`, rename: (name, to) => `I am renaming “${name}” to “${to}”.`,
      on: name => `“${name}” is already on.`, off: name => `“${name}” is already off.`, taken: to => `A workflow is already called “${to}”: give me another name.`,
      none: 'There is no workflow yet.', allOn: names => `${names}: already on.`, enableAll: names => `I am turning ${names} on.`, stuck: (names, many) => (many ? `${names} stay off: they lack a setting.` : `${names} stays off: it lacks a setting.`),
      several: names => `Which one: ${names}?`, missing: name => `I cannot find a workflow called “${name}”.`, more: (words, names) => `I did not understand “${words}”: I left ${names} as it was.`, verbs: { enable: 'Turn on', disable: 'Turn off', delete: 'Delete', test: 'Run' } },
    others: n => `${n} other${n > 1 ? 's' : ''}`,
    stop: { nothing: 'Stop notifying me about anything', nothingLeft: 'Delete the workflows that notify me about anything', hubToo: to => `The alerts of the Hub itself (Settings → Alerts) go on, on **${to}**.`, none: 'No workflow tells you about that.', nobody: 'No active workflow writes to you.', builtIn: to => `The alerts of the Hub itself write this to you on **${to}**: turn them off in **Settings → Alerts**.`, still: to => `The Hub’s alerts (Settings → Alerts) will still write to you about this on **${to}**.`,
      several: names => `I am turning ${names} off: they will not start any more, nothing is deleted.`, deletes: names => `I am deleting ${names}, and their history: this cannot be undone. To only stop them, ask me to turn them off.`, off: names => `${names}: already off.`, wider: (names, many) => (many ? `${names} are not only about that: their other messages stop too.` : `${names} is not only about that: its other messages stop too.`), left: (names, many) => `${names} ${many ? 'also speak' : 'also speaks'} of something else: I leave ${many ? 'them' : 'it'} alone.`, acts: (name, orders) => `“${name}” also runs: ${orders}. That stops with it.`,
      except: (name, services) => `“${name}” will not tell you about **${services}** any more, it goes on for the other services.`, which: names => `These workflows write to you: ${names}. Which one do I stop?`, chip: name => `Turn off “${name}”` },
    hours: { keeps: (names, many, w, not) => `${names} ${many ? 'write' : 'writes'} to you ${not ? 'as before, ' : 'only '}${w}.`, runs: (names, many, w, not) => `${names} ${many ? 'run' : 'runs'} ${not ? 'as before, ' : 'only '}${w}.`, again: (names, many, w) => `${names} ${many ? 'write' : 'writes'} to you ${w} again.`, back: (names, many, w) => `${names} ${many ? 'run' : 'runs'} ${w} again.`, always: 'at any hour',
      calm: (w, not) => `It is already like that: your workflows write to you ${not ? 'at any hour ' : 'only '}${w}.`, never: name => `“${name}” never starts at those hours: there is nothing to change.`, over: (names, many) => `${names} only ${many ? 'start' : 'starts'} at those hours.`, wider: (names, many) => (many ? `${names} are not only about that: their other messages keep to these hours too.` : `${names} is not only about that: its other messages keep to these hours too.`), merged: 'The hours already left out stay out.', next: 'the next slot', dead: (names, many) => `${names} always ${many ? 'start' : 'starts'} outside these hours: ${many ? 'they' : 'it'} will not run any more.`, unheard: (names, many) => `${names} always ${many ? 'leave' : 'leaves'} outside these hours: you will not get ${many ? 'them' : 'it'} any more.`,
      tied: (names, many) => `${names} ${many ? 'do' : 'does'} something else after ${many ? 'their messages' : 'its message'}: I leave ${many ? 'them' : 'it'} alone.`, tell: (when, w) => `Tell me ${when}, ${w}`, hub: to => `The alerts of the Hub itself (Settings → Alerts) write to you at any hour, on **${to}**.` },
    chip: { report: text => `${text} with the state of my services`, replace: name => `Replace “${name}”`, critical: 'Only the critical ones', on: type => `Rather on ${type}`, at: h => `Rather at ${h}:00`, back: 'Also tell me when it is back', normal: 'Also tell me when it is back to normal', log: 'Write it in the Hub’s journal', week: 'Only on weekdays', tell: 'Just tell me', skip: 'Ignore the rest', later: 'Tell me the rest later', nights: 'Not at night', mornings: 'Send me the state of my services every morning' },
  },
};
export const CHANNEL_TYPES = { 'out.telegram': 'Telegram', 'out.discord': 'Discord', 'out.slack': 'Slack', 'out.ntfy': 'ntfy' };
