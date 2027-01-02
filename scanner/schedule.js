// The owner's own list of automatic scans. Plain functions, no browser APIs.
// Each entry runs one kind of scan on chosen days, either every few hours or
// at exact times. All times are this computer's local time.

export const SCAN_TYPES = {
  both: "Home Depot and Lowe's",
  clearance: "Home Depot clearance",
  lowes: "Lowe's",
  "deep-both": "Deep scan, both stores",
  deep: "Deep scan, Home Depot",
  "lowes-deep": "Deep scan, Lowe's",
  morning: "All Home Depot SKUs",
  watch: "Home Depot watchlist",
  discovery: "Search for new SKUs"
};
// Combined choices, in the order they run.
const PAIRS = { both: ["clearance", "lowes"], "deep-both": ["deep", "lowes-deep"] };
export const scansIn = type => PAIRS[type] || [type];
export const MAX_ENTRIES = 30;

export const DEFAULT_SCHEDULE = [
  { id: "both", on: true, what: "both", days: [0, 1, 2, 3, 4, 5, 6], mode: "every", every: 6, start: "00:00", end: "", times: [] },
  { id: "deep", on: true, what: "deep-both", days: [0], mode: "at", every: 6, start: "00:00", end: "", times: ["22:00"] }
];

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const minutes = t => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

export function cleanEntry(raw, id) {
  if (!raw || !Object.hasOwn(SCAN_TYPES, raw.what)) return null;
  const days = [...new Set((Array.isArray(raw.days) ? raw.days : []).map(Number))].filter(d => Number.isInteger(d) && d >= 0 && d <= 6).sort();
  const times = [...new Set((Array.isArray(raw.times) ? raw.times : []).filter(t => TIME.test(t)))].sort().slice(0, 24);
  const mode = raw.mode === "at" ? "at" : "every";
  if (!days.length || (mode === "at" && !times.length)) return null;
  const every = Math.min(24, Math.max(1, Math.round(Number(raw.every)) || 6));
  return { id: /^[\w-]{1,40}$/.test(raw.id) ? raw.id : id, on: raw.on !== false, what: raw.what, days, mode, every,
    start: TIME.test(raw.start) ? raw.start : "00:00", end: TIME.test(raw.end) ? raw.end : "", times };
}
// An empty list is a valid choice. Only a missing list gets the default.
export function cleanSchedule(list) {
  if (!Array.isArray(list)) return DEFAULT_SCHEDULE.map(e => ({ ...e, days: [...e.days], times: [...e.times] }));
  const seen = new Set();
  return list.slice(0, MAX_ENTRIES).map((e, i) => cleanEntry(e, "scan-" + i)).filter(e => {
    if (!e) return false;
    while (seen.has(e.id)) e.id += "x";
    return seen.add(e.id);
  });
}

// Minutes after midnight, for one chosen day. Values over 1440 belong to a
// window that started that day and runs past midnight.
export function slotsOf(e) {
  if (e.mode === "at") return e.times.map(minutes);
  const start = minutes(e.start), step = e.every * 60, out = [];
  if (!e.end) { for (let m = start % step; m < 1440; m += step) out.push(m); return out; }
  const end = minutes(e.end), last = end >= start ? end : end + 1440;
  for (let m = start; m <= last; m += step) out.push(m);
  return out;
}
export function nextRun(e, now = new Date()) {
  const slots = slotsOf(e);
  for (let day = -1; day <= 8; day++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + day);
    if (!e.days.includes(d.getDay())) continue;
    for (const m of slots) {
      const when = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, m);
      if (when > now) return later(e, slots, now, when);
    }
  }
  return null;
}
// A window past midnight can reach into the next chosen day, so compare both.
function later(e, slots, now, found) {
  for (let day = -1; day <= 1; day++) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + day);
    if (e.days.includes(d.getDay())) for (const m of slots) {
      const when = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, m);
      if (when > now && when < found) found = when;
    }
  }
  return found;
}

export const ALARM = "scan:";
export function schedulePlan(settings, now = new Date()) {
  if (settings.autoScans === false) return [];
  return settings.schedule.filter(e => e.on).map(e => ({ alarm: ALARM + e.id, type: e.what, when: nextRun(e, now) })).filter(p => p.when);
}
export const entryOf = (settings, alarmName) => String(alarmName).startsWith(ALARM) ? settings.schedule.find(e => ALARM + e.id === alarmName) || null : null;

// Everything that came due while the program was closed, each scan once. A
// deep scan already covers the quicker scan of the same retailer.
export function missedScans(alarms, settings, now = Date.now()) {
  if (settings.autoScans === false) return [];
  const due = new Set((alarms || []).filter(a => a.scheduledTime <= now).map(a => entryOf(settings, a.name)).filter(e => e && e.on).flatMap(e => scansIn(e.what)));
  if (due.has("deep")) for (const t of ["clearance", "morning", "watch", "discovery"]) due.delete(t);
  if (due.has("lowes-deep")) due.delete("lowes");
  return [...due];
}

const clock = m => new Date(2001, 0, 1, 0, m % 1440).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], FULL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export function describe(e) {
  const key = e.days.join(""), slots = slotsOf(e);
  const days = key === "0123456" ? "every day" : key === "12345" ? "Monday to Friday" : key === "06" ? "weekends" : e.days.length === 1 ? FULL[e.days[0]] + "s" : e.days.map(d => DAY[d]).join(", ");
  const list = slots.length > 8 ? slots.length + " times, " + clock(slots[0]) + " to " + clock(slots.at(-1)) : slots.map(clock).join(", ");
  return { days, times: list, count: slots.length };
}
