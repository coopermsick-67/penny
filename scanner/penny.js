// The penny hunt. Plain functions, no browser APIs.
// Neither retailer shows an item at 1 cent online before it is pulled. What a
// scan can see is the trail: deep markdowns, then the clearance price vanishes
// or the full price comes back while the item is being removed. Shoppers
// describe exactly that, and only the register settles it. So each clue adds
// to a clue score, and every clue is named. The score is not a probability.
import { stageOf, displayStock, num } from "./core.js";

const DAY = 86400000;
export const GONE = ["cent", "penny", "price_gone", "left_list"];
const CLOSE = ["dollar", "90", "75"];
export const SIGNAL_FROM = 50; // A weaker trail is kept in the list but is not called a lead.
const BASE = { cent: 85, penny: 40, price_gone: 42, left_list: 30, dollar: 30, "90": 24, "75": 14 };

// Every different clearance price this store has shown, oldest first.
export function addMark(prev, row) {
  const marks = prev && Array.isArray(prev.marks) ? prev.marks.slice() : prev && num(prev.clearance) != null ? [[prev.observedAt, num(prev.clearance)]] : [];
  const now = num(row.clearance);
  if (now != null && (!marks.length || marks[marks.length - 1][1] !== now)) marks.push([row.observedAt, now]);
  return marks.slice(-12);
}
export const dropsOf = marks => (marks || []).filter((m, i) => i && m[1] < marks[i - 1][1]).length;

export function isLead(row) {
  const stage = row.stage || stageOf(row);
  return ["cent", "penny", "price_gone"].includes(stage) || (stage === "left_list" && (row.clue || 0) >= SIGNAL_FROM);
}

// context: { others, reportedDay, confirmedElsewhere, feedback, now }
export function clueOf(row, context = {}) {
  const now = context.now || Date.now(), stage = row.stage || stageOf(row);
  if (!(stage in BASE)) return { clue: 0, clues: [] };
  const clues = [];
  let score = BASE[stage];
  const add = (n, text) => { score += n; if (text) clues.push(text); };
  const last = num(row.clearance) ?? num(row.lastClearance), price = num(row.price);
  const off = price > 0 && last != null ? Math.round((1 - last / price) * 100) : null;
  const gone = stage !== "cent" && GONE.includes(stage);
  if (stage === "left_list") clues.push("off the clearance list, full price showing again");
  if (stage === "price_gone") clues.push("still marked clearance, price removed");
  if (stage === "penny") clues.push("marked clearance with no price");
  if (gone && off >= 75) add(off >= 90 ? 15 : 10, "was " + off + "% off");
  else if (gone && off != null) clues.push("was " + off + "% off");
  const stock = displayStock(row);
  if (stock > 0) add(gone ? 15 : 4, stock + " still on the shelf");
  else if (gone && (stock === 0 || ["out_of_stock", "unavailable"].includes(row.availability))) add(-12, "shown as out of stock, may be sold out");
  const drops = dropsOf(row.marks);
  if (drops >= 2) add(drops >= 3 ? 8 : 4, "marked down " + drops + " times");
  const first = row.marks && row.marks[0] && Date.parse(row.marks[0][0]);
  const weeks = first ? Math.floor((now - first) / (7 * DAY)) : 0;
  if (weeks >= 7) add(8, "on clearance " + weeks + " weeks");
  if (context.others) add(6 * Math.min(3, context.others), "same clue at " + context.others + (context.others === 1 ? " other store" : " other stores"));
  if (context.reportedDay != null) add(15, "shoppers reported it" + (context.reportedDay ? " " + context.reportedDay : ""));
  if (context.confirmedElsewhere) add(20, "you confirmed it at another store");
  const age = (now - Date.parse(row.observedAt || "")) / 3600000;
  if (age > 48) add(-15, "last checked over 2 days ago"); else if (age > 24) add(-6);
  // An item that still shows a clearance price is close, not a lead.
  score = Math.max(1, Math.min(CLOSE.includes(stage) ? SIGNAL_FROM - 1 : 95, Math.round(score)));
  const fb = context.feedback;
  if (fb === "confirmed") return { clue: 99, clues: ["you confirmed it at this store"] };
  if (fb === "rang_normal") return { clue: 2, clues: ["rang at a normal price here"] };
  if (fb === "not_found") { score = Math.min(score, 15); clues.unshift("you could not find it here"); }
  return { clue: score, clues };
}

// Adds clue and clues to every row that has any. feedback is keyed store|sku.
export function addClues(rows, { lists = [], feedback = {}, now = Date.now() } = {}) {
  const key = r => (r.retailer || "homedepot") + "|" + r.sku;
  const reported = new Map(), stores = new Map(), confirmed = new Map();
  for (const e of lists) if (now - (Date.parse(e.day || "") || e.addedAt || 0) <= 60 * DAY) reported.set(e.key, e.day || "");
  const recent = fb => fb && now - Date.parse(fb.at || "") <= 21 * DAY ? fb.type : "";
  for (const r of rows) {
    r.stage = stageOf(r);
    if (GONE.includes(r.stage) && now - Date.parse(r.observedAt || "") <= 14 * DAY) stores.set(key(r), [...(stores.get(key(r)) || []), String(r.store)]);
    if (recent(feedback[r.store + "|" + r.sku]) === "confirmed") confirmed.set(key(r), [...(confirmed.get(key(r)) || []), String(r.store)]);
  }
  for (const r of rows) {
    const k = key(r), here = String(r.store);
    Object.assign(r, clueOf(r, { now, others: (stores.get(k) || []).filter(s => s !== here).length, reportedDay: reported.has(k) ? reported.get(k) : null,
      confirmedElsewhere: (confirmed.get(k) || []).some(s => s !== here), feedback: recent(feedback[here + "|" + r.sku]) }));
  }
  return rows;
}

// Home Depot SKUs that deserve a direct price check at this store even though
// its clearance list no longer shows them: this store's own trails first, then
// items that look pulled, or that you confirmed, at any other store.
export function huntSkus(rows, store, { skip = new Set(), feedback = {}, cap = 150 } = {}) {
  const own = [], other = new Map();
  for (const r of rows) {
    if ((r.retailer || "homedepot") !== "homedepot" || skip.has(r.sku)) continue;
    const stage = stageOf(r), fb = (feedback[r.store + "|" + r.sku] || {}).type;
    const trail = GONE.includes(stage) && fb !== "rang_normal";
    if (String(r.store) === String(store)) { if (trail) own.push(r); }
    else if (fb === "confirmed" || (trail && (stage !== "left_list" || displayStock(r) > 0))) other.set(r.sku, (other.get(r.sku) || 0) + (fb === "confirmed" ? 5 : 1));
  }
  own.sort((a, b) => (num(a.lastClearance) ?? 1e9) / (num(a.price) || 1) - (num(b.lastClearance) ?? 1e9) / (num(b.price) || 1));
  const shared = [...other].sort((a, b) => b[1] - a[1]).map(x => x[0]);
  return [...new Set([...own.map(r => r.sku), ...shared])].slice(0, cap);
}
