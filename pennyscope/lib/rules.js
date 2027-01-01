// Classification and penny scoring. Pure functions, integer cents only.
//
// An item is the latest observation of one SKU at one store:
//   signal: "cent"         Home Depot showed $0.01 here
//           "fingerprint"  clearance status with no price shown
//           "price_gone"   a price with no earlier price beside it, or an old report of a missing one
//           "clearance"    a clearance price was shown here
//           "normal"       scanned, regular price
//           "elsewhere"    reported at another store only, never observed here
//   was/now: cents from ONE observation at this store. verified says so.
//   reported: cents from a report that is not proven at this store.
//   label: latest register label at this store, or null.

import { isLowes } from "./stores.js";

export const DAY = 86400000;
const floorText = (store) => (isLowes(store) ? "$0.02" : "$0.01");
export const MIN_HUNT_RETAIL = 2000;
export const HUNT_SCORE = 60;
export const FRESH_DAYS = 7;
export const CALIBRATION_MIN = 30;
export const LABEL_TYPES = ["confirmed", "rang_normal", "not_found", "pulled", "associate_cent", "associate_not_found", "tag_price"];

/** Dollars text or number to cents. null when blank, NaN when not a price. */
export function toCents(v) {
  if (v == null) return null;
  const s = String(v).trim().replace(/^\$/, "").replace(/,(?=\d{3}(\D|$))/g, "");
  if (s === "") return null;
  if (!/^\d+(\.\d+)?$/.test(s)) return NaN;
  const c = Number(s) * 100, r = Math.round(c);
  return Math.abs(c - r) < 1e-6 ? r : NaN; // fractions of a cent are not a shelf price
}

export const isPair = (was, now) => Number.isInteger(was) && Number.isInteger(now) && now > 0 && was > now;

/** Whole percent off, floored from cents. Never rounds up into a deal or to 100. */
export function pctOff(was, now) {
  return isPair(was, now) ? Math.floor(((was - now) * 100) / was) : null;
}
export const atLeastOff = (was, now, pct) => isPair(was, now) && (was - now) * 100 >= was * pct;

export const isPennySignal = (i) => i.signal === "cent" || i.signal === "fingerprint";

/** One primary band per item. */
export function bandOf(i) {
  if (i.label === "confirmed") return "penny";
  if (i.label === "rang_normal") return "not_penny";
  if (isPennySignal(i)) return "penny";
  if (i.verified && isPair(i.was, i.now)) {
    if (i.now < 100) return "under1";
    if (i.was >= 5000 && i.now < 200) return "dollar";
    if (atLeastOff(i.was, i.now, 75)) return "c75";
    if (atLeastOff(i.was, i.now, 50)) return "c50";
    return "none"; // below 50% is not a deal here
  }
  if (i.signal === "elsewhere") return i.reported > 1 ? "unverified" : "elsewhere";
  if (i.signal === "clearance" || i.signal === "price_gone" || i.reported > 1) return "unverified";
  return "none";
}
/** Every filter an item belongs to. A $60 item at $0.90 is under $1, a dollar deal and 75%+. */
export function bandsOf(i) {
  const b = new Set([bandOf(i)]);
  if (b.has("penny") || b.has("not_penny")) return [...b];
  if (i.verified && isPair(i.was, i.now)) {
    if (i.now < 100) b.add("under1");
    if (i.was >= 5000 && i.now < 200) b.add("dollar");
    if (atLeastOff(i.was, i.now, 75)) b.add("c75"); else if (atLeastOff(i.was, i.now, 50)) b.add("c50");
  }
  return [...b];
}
export const CLEARANCE_BANDS = ["under1", "dollar", "c75", "c50"];

const NAMED = { FW: "Front Wall", BW: "Back Wall", RW: "Right Wall", LW: "Left Wall", RT: "Racetrack", EC: "Endcap", AS: "Appliance Showroom", FS: "Flooring Showroom" };
/** EXACT only when Home Depot returned aisle and bay and the row was marked exact. */
export function locationOf(i) {
  const [a = "", b = ""] = String(i.aisle || "").split("/").map((x) => x.trim());
  if (!a || /search|rack/i.test(a)) return { exact: false, text: "SEARCH" };
  const where = NAMED[a.toUpperCase()] ?? (/^\d+$/.test(a) ? `Aisle ${Number(a)}` : `Area ${a}`);
  const text = b ? `${where}, ${/^\d+$/.test(b) ? `Bay ${Number(b)}` : b}` : where;
  return i.exact && b ? { exact: true, text: `EXACT ${text}` } : { exact: false, text: `SEARCH near ${text}` };
}

export function ageDays(i, now) {
  const t = Date.parse(i.lastSeen || "");
  return Number.isFinite(t) ? Math.max(0, (now - t) / DAY) : null;
}

const PULL = /refrigerator|freezer|(?<!pressure )\bwasher\b|\bdryer\b|dishwasher|wall oven|gas range|electric range|cooktop|water heater|air conditioner|furnace/i;

/**
 * Penny score 0 to 100 at one store. A ranking, not a measured probability.
 * ctx: { pennyElsewhere, confirmedElsewhere, rangNormalElsewhere, normalElsewhere, hadClearancePrice }
 */
export function pennyScore(i, ctx, now) {
  const floor = floorText(i.store), chain = isLowes(i.store) ? "Lowe's" : "Home Depot";
  if (i.label === "confirmed") return { score: 100, why: ["Rang " + floor + " at this store's register"] };
  if (i.label === "rang_normal") return { score: 5, why: ["Rang normal price at this store's register"] };
  const why = [];
  let s = { cent: 78, fingerprint: 55, price_gone: 35, elsewhere: 10, normal: 1, clearance: 8 }[i.signal] ?? 1;
  const names = { cent: `${chain} showed ${floor} here`, fingerprint: "Clearance status with no price shown here", price_gone: "Price record incomplete, weak signal", elsewhere: "Reported at another store only", normal: "Regular price here", clearance: "Clearance price still shown, not a penny now" };
  why.push(`${names[i.signal] ?? "No signal"}: start at ${s}`);
  const add = (n, t) => { if (n) { s += n; why.push(`${n > 0 ? "+" : ""}${n} ${t}`); } };
  if (i.signal === "clearance" && isPair(i.was, i.now)) add(Math.floor(pctOff(i.was, i.now) / 5), `${pctOff(i.was, i.now)}% off already`);
  if (i.signal !== "normal") {
    if (locationOf(i).exact) add(7, "exact aisle and bay");
    if (i.stock > 0) add(6, `store stock ${i.stock}`);
    else if (i.stock === 0) add(-4, "store stock shows 0");
    if (ctx.confirmedElsewhere) add(9, "confirmed penny at another tracked store");
    if (ctx.rangNormalElsewhere) add(ctx.confirmedElsewhere ? -12 : -25, "rang normal at another tracked store");
    if (ctx.pennyElsewhere >= 2) add(8, `same signal at ${ctx.pennyElsewhere} other stores`);
    else if (ctx.pennyElsewhere === 1) add(4, "same signal at 1 other store");
    if (ctx.normalElsewhere) add(-4, "regular price at another store");
    if (ctx.hadClearancePrice && isPennySignal(i)) add(8, "had a clearance price here before it vanished");
  }
  const age = ageDays(i, now);
  if (age == null) add(-10, "no scan date");
  else if (age <= 1) add(5, "seen within a day");
  else if (age > 3) { const d = Math.min(25, Math.round((age - 3) * 3)); add(-d, `last seen ${Math.floor(age)} days ago`); }
  const cap = (n, t) => { if (s > n) { s = n; why.push(`Capped at ${n}: ${t}`); } };
  if (i.label === "not_found" || i.label === "associate_not_found") cap(15, "not found at this store");
  if (i.label === "pulled") cap(10, "pulled from the shelf at this store");
  if (i.label === "tag_price") cap(35, "a tag price was showing");
  if (i.label === "associate_cent") add(15, "an associate lookup showed " + floor);
  if (PULL.test(i.name || "")) cap(55, "large items are usually pulled before sale");
  if (!isPennySignal(i) && i.label !== "associate_cent") cap(i.signal === "elsewhere" ? 40 : 50, "no penny signal at this store");
  cap(90, "no register confirmation at this store");
  return { score: Math.max(0, Math.round(s)), why };
}

/** Why a penny item is not in the default Hunt list. Empty means it is. */
export function archiveReasons(i, score, now) {
  const out = [], age = ageDays(i, now);
  if (i.label === "rang_normal") out.push("rang normal");
  if (i.label === "not_found" || i.label === "associate_not_found") out.push("not found");
  if (i.label === "pulled") out.push("pulled");
  if (i.label === "confirmed") return out; // a confirmed penny stays visible
  if (age == null || age > FRESH_DAYS) out.push("stale");
  if (i.was != null && i.was < MIN_HUNT_RETAIL) out.push("low retail");
  if (i.was == null) out.push("retail unknown");
  if (!out.length && score < HUNT_SCORE) out.push("low score");
  return out;
}

/** Register outcomes only. Lookups, tags, missing and pulled items prove no register price. */
export const registerOutcome = (type) => (type === "confirmed" ? "hit" : type === "rang_normal" ? "miss" : null);

export function calibration(labels) {
  const bands = [[0, 49], [50, 59], [60, 69], [70, 79], [80, 90]].map(([lo, hi]) => ({ lo, hi, hits: 0, misses: 0 }));
  let scored = 0, hits = 0, misses = 0;
  for (const l of labels) {
    const o = registerOutcome(l.type);
    if (!o) continue;
    o === "hit" ? hits++ : misses++;
    if (l.score == null) continue;
    const b = bands.find((x) => l.score >= x.lo && l.score <= x.hi);
    if (!b) continue;
    scored++;
    o === "hit" ? b.hits++ : b.misses++;
  }
  return { total: labels.length, hits, misses, scored, needed: CALIBRATION_MIN, measured: scored >= CALIBRATION_MIN, bands };
}
