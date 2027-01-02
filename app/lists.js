// Copied from scanner/lists.js by tools/build-app.mjs. Edit that file instead.
// Penny lists. Keeps reported items apart from prices your own scans saw.
// A list entry says somebody reported it somewhere. It never becomes a price
// at your store until a scan or a register check shows one.

const DAY = 86400000;
export const RETAILERS = { homedepot: "Home Depot", lowes: "Lowe's" };
const SOURCE = "https://clearancefinds.com/alerts/lowes-penny-list-december-2026/";

// Lowe's item numbers reported at 2 cents in December 2026 by ClearanceFinds
// shoppers. Starting points for price checks, credited to that page.
export const STARTER = [
  ["515933", "Kobalt 106-piece screwdriver bit set", "2026-12-31"],
  ["828488", "NeatHeat 3-in baseboard heater cover, outside corner", "2026-12-30"],
  ["828487", "NeatHeat 3-in baseboard heater cover, inside corner", "2026-12-30"],
  ["1359842", "Satori Hudson tile", "2026-12-30"],
  ["5081759", "Satori Aurora Ash tile", "2026-12-30"],
  ["1348636", "Satori Ikon Mica tile", "2026-12-30"],
  ["160888", "Steel adjustable clamp, 2-pack", "2026-12-28"],
  ["1097055", "12-oz straw indoor spray foam insulation", "2026-12-27"],
  ["1541490", "Lifestyle 36-in x 60-in window screen", "2026-12-26"]
].map(([id, name, day]) => ({ key: "lowes|" + id, retailer: "lowes", id, name, cents: 2, day, source: SOURCE, builtin: true }));

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");
function isoDay(y, m, d) {
  const t = Date.UTC(y, m - 1, d), x = new Date(t);
  return x.getUTCMonth() === m - 1 && x.getUTCDate() === d ? x.toISOString().slice(0, 10) : "";
}
export function findDay(text) {
  const iso = text.match(/\b(20\d\d)-(\d\d)-(\d\d)\b/);
  if (iso) return isoDay(+iso[1], +iso[2], +iso[3]);
  const us = text.match(/\b(\d{1,2})\/(\d{1,2})\/(20\d\d|\d\d)\b/);
  if (us) return isoDay(us[3].length === 2 ? 2000 + +us[3] : +us[3], +us[1], +us[2]);
  const word = text.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(20\d\d)\b/i);
  return word ? isoDay(+word[3], MONTHS.indexOf(word[1].toLowerCase()) + 1, +word[2]) : "";
}

const HD_ID = /(?<![\d-])(1\d{3})-?(\d{3})-?(\d{3})(?![\d-])|(?<![\d-])(\d{3})-(\d{3})(?![\d-])/g;
export const idOK = (retailer, id) => retailer === "lowes" ? /^[1-9]\d{3,7}$/.test(id) : /^(?:\d{6}|\d{10})$/.test(id) && !/^0+$/.test(id);

// Reads pasted text or a page you have open. A bare number only counts when a
// line starts with it, so prices, UPCs and phone numbers are not mistaken for items.
export function parsePennyText(text, { retailer = "homedepot", source = "", today = new Date().toISOString().slice(0, 10) } = {}) {
  const found = new Map();
  let heading = "", pending = null, previous = "";
  const lines = String(text || "").slice(0, 2000000).split(/\r?\n/);
  const put = (id, line) => {
    if (!idOK(retailer, id)) return;
    const day = findDay(line) || heading;
    const label = line.replace(/\b(?:store\s*)?(?:sku|item|model|internet|upc)\s*(?:number|no\.?)?\s*[#:]*\s*[\d-]+/gi, " ").replace(/\$?\d*\.\d\d\b/g, " ")
      .replace(new RegExp("\\b" + id + "\\b", "g"), " ").replace(/^[\s,;|•:#–—-]+|[\s,;|•:#–—-]+$/g, "").replace(/\s+/g, " ").trim();
    const nearby = /[a-z]{3}/i.test(label) ? label : /[a-z]{3}/i.test(previous) && previous.length < 140 && !/\b(sku|item\s*#)/i.test(previous) ? previous : "";
    const entry = { key: retailer + "|" + id, retailer, id, name: nearby.slice(0, 140), cents: retailer === "lowes" ? 2 : 1,
      day: day && day <= today ? day : "", source: String(source).slice(0, 300) };
    const old = found.get(id);
    if (!old) { found.set(id, entry); pending = entry; }
    else { if (entry.day > old.day) old.day = entry.day; if (!old.name) old.name = entry.name; }
  };
  for (const raw of lines) {
    const line = raw.trim().slice(0, 600);
    if (!line) continue;
    const ids = [];
    if (retailer === "lowes") {
      for (const m of line.matchAll(/\bitem\s*(?:number|no\.?)?\s*[#:]+\s*(\d{4,8})\b/gi)) ids.push(m[1]);
      if (!ids.length) { const m = line.match(/^"?(\d{4,8})"?(?=$|[\s,;|\t])/); if (m) ids.push(m[1]); }
    } else {
      for (const m of line.matchAll(/\bsku\s*(?:number|no\.?)?\s*[#:]*\s*(\d{4}-?\d{3}-?\d{3}|\d{3}-?\d{3})(?![\d-])/gi)) ids.push(m[1].replaceAll("-", ""));
      if (!ids.length) for (const m of line.matchAll(HD_ID)) ids.push((m[1] ? m[1] + m[2] + m[3] : m[4] + m[5]));
      if (!ids.length) { const m = line.match(/^"?(\d{6})"?(?=$|[\s,;|\t])/); if (m) ids.push(m[1]); }
    }
    if (ids.length) ids.forEach(id => put(id, line));
    else {
      const day = findDay(line);
      if (day && day <= today) { if (line.length < 90) heading = day; else if (pending && !pending.day) pending.day = day; }
    }
    previous = line;
  }
  return [...found.values()].slice(0, 2000);
}

export function mergeLists(current, incoming, now = Date.now()) {
  const map = new Map((current || []).filter(e => e && e.key).map(e => [e.key, e]));
  let added = 0, updated = 0;
  for (const e of incoming || []) {
    if (!e || !RETAILERS[e.retailer] || !idOK(e.retailer, e.id)) continue;
    const old = map.get(e.key);
    if (!old) { map.set(e.key, { ...e, addedAt: e.addedAt || now }); added++; }
    else if ((e.day || "") > (old.day || "") || (!old.name && e.name)) {
      map.set(e.key, { ...old, name: old.name || e.name, day: (e.day || "") > (old.day || "") ? e.day : old.day,
        source: (e.day || "") > (old.day || "") ? e.source || old.source : old.source });
      updated++;
    }
  }
  return { list: [...map.values()].slice(-5000), added, updated };
}
export function activeEntries(list, retailer, now = Date.now(), days = 60) {
  return (list || []).filter(e => e.retailer === retailer && now - (Date.parse(e.day || "") || e.addedAt || 0) <= days * DAY)
    .sort((a, b) => String(b.day || "").localeCompare(String(a.day || "")) || (b.addedAt || 0) - (a.addedAt || 0));
}

const RANK = { cent: 5, penny: 4, price_gone: 4, left_list: 3, dollar: 3, "90": 3, "75": 2, "50": 1 };
// Joins reports with what your scans saw. Every entry says which it is.
export function pennyBoard(list, rows, stageOf) {
  const board = new Map((list || []).map(e => [e.key, { ...e, reported: true, local: [] }]));
  for (const r of rows || []) {
    const stage = r.stage || stageOf(r), key = (r.retailer || "homedepot") + "|" + r.sku;
    const signal = ["cent", "penny", "price_gone"].includes(stage);
    if (!board.has(key)) { if (!signal) continue; board.set(key, { key, retailer: r.retailer || "homedepot", id: r.sku, name: r.name, reported: false, local: [] }); }
    const e = board.get(key);
    if (!e.name) e.name = r.name;
    e.local.push({ ...r, stage });
  }
  for (const e of board.values()) {
    e.local.sort((a, b) => (RANK[b.stage] || 0) - (RANK[a.stage] || 0) || String(b.observedAt).localeCompare(String(a.observedAt)));
    e.best = e.local.length ? RANK[e.local[0].stage] || 0 : -1;
  }
  return [...board.values()].sort((a, b) => b.best - a.best || String(b.day || "").localeCompare(String(a.day || "")));
}
