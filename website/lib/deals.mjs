// Groups saved store evidence into one entry per product. Pure functions, integer cents.
// Percent off always comes from a regular and a clearance price in ONE store record.
import { DAY, floorOf, floorText, isFloor, isLowes } from "./engine.mjs";
import { learnFromSales, resaleEstimate } from "./resale.mjs";

export const FRESH_DAYS = 7;
export const MIN_PENNY_RETAIL = 2000;
export const UNKNOWN_CONFIRMED = 5000;
const GONE = { miss: "Not found", out: "Out of stock", removed: "Removed", wrong: "Wrong product", blocked: "Sale declined" };
const PRICED = ["cent", "bought", "other"];
const PENNY = ["confirmed", "cent", "flag", "removed"];
// Under this price a name match is a part or an accessory, not the appliance.
const APPLIANCE_RETAIL = 15000;
const PULLED = /refrigerator|freezer|(?<!pressure )\bwasher\b|\bdryer\b|dishwasher|wall oven|gas range|electric range|cooktop|water heater|air conditioner|furnace/i;
export const isPenny = (r) => PENNY.includes(r.kind);

// Older records only have a day. Noon Eastern keeps them on the right date.
export const checkTime = (c) => c.at || Date.parse(c.day + "T17:00:00Z") || 0;
export const pctOff = (was, now) => (now > 0 && was > now ? Math.floor((100 * (was - now)) / was) : null);

const WING = { FW: "Front Wall", BW: "Back Wall", RW: "Right Wall", LW: "Left Wall", RT: "Racetrack", AS: "Appliance Showroom", FS: "Flooring Showroom" };
export function placeText(r) {
  if (!r.aisle) return "Aisle unknown";
  const n = (v) => (/^\d+$/.test(v) ? String(Number(v)) : v);
  const where = WING[String(r.aisle).toUpperCase()] ?? (/^\d+$/.test(r.aisle) ? "Aisle " + n(r.aisle) : "Area " + r.aisle);
  return where + (r.bay ? ", Bay " + n(r.bay) : "");
}

/** What a scan showed: "flag" and "quiet" both mean clearance status with no price.
 *  Only "flag" was also open for delivery or pickup, which is what the scanner calls a penny. */
export function signalOf(s) {
  if (!s) return null;
  if (s.local != null) return "priced";
  if (s.status === "CLEARANCE") return s.flag ? "flag" : "quiet";
  return s.flag ? "flag" : "normal";
}
export const SIGNAL_TEXT = { flag: "Clearance, no price, could be ordered", quiet: "Clearance, no price, could not be ordered", priced: "A price was showing", normal: "Regular item, not on clearance" };
/** How your register checks turned out, by what the last scan before the visit showed.
 *  One result per store and product. Checks with no earlier scan are counted apart. */
export function signalRecord(checks) {
  const seen = new Set(), by = {}, all = { wins: 0, tries: 0 };
  let unscanned = 0;
  for (const c of [...checks].sort((a, b) => checkTime(b) - checkTime(a))) {
    const k = c.store + "/" + c.sku;
    if (!PRICED.includes(c.outcome) || seen.has(k)) continue;
    seen.add(k);
    const win = +(c.outcome !== "other"), sig = signalOf(c.before);
    all.wins += win; all.tries++;
    if (!sig) { unscanned++; continue; }
    by[sig] ??= { wins: 0, tries: 0 };
    by[sig].wins += win; by[sig].tries++;
  }
  return { by, all, unscanned };
}
/** Points for a signal from your own record. Few checks move it a little, many move it more. */
export function signalPoints(record, sig) {
  const r = record?.by[sig], all = record?.all;
  if (!r || r.tries < 2 || !all.tries) return 0;
  return Math.round(40 * (r.tries / (r.tries + 6)) * (r.wins / r.tries - all.wins / all.tries));
}

function kindOf(p, check) {
  const seen = p?.at || 0, checked = check ? checkTime(check) : 0;
  const priced = !p?.issue && p?.local > 0 && !isFloor(p.store, p.local) && p.base > p.local;
  if (check && ["cent", "bought"].includes(check.outcome) && !(priced && seen > checked)) return "confirmed";
  // The register beats a scanner flag. Only a newer visible price brings the item back.
  if (check?.outcome === "other" && !(priced && seen > checked)) return "rang_normal";
  if (!p || p.issue) return "none";
  if (isFloor(p.store, p.local)) return "cent";
  if (priced) return pctOff(p.base, p.local) >= 50 ? "clearance" : "none";
  if (p.local != null) return "none";
  if (!p.flag && p.status !== "CLEARANCE") return "none";
  return p.previous > 1 ? "removed" : "flag";
}

/** 0 to 100 ranking, not a chance. 100 only for a register check at this store. */
export function pennyScore(r, peers, now) {
  const floor = floorText(r.store);
  if (r.kind === "confirmed") return [100, ["Rang " + floor + " at this store's register"]];
  if (r.kind === "rang_normal") return [5, ["Rang a normal price at this store's register"]];
  if (!isPenny(r)) return [null, []];
  const [start, text] = { cent: [78, floor + " listed here"], flag: [55, "Clearance status with no price shown here"], removed: [55, "Clearance price disappeared here"] }[r.kind];
  let s = start;
  const why = [text + ": starts at " + start];
  const add = (n, t) => { s += n; why.push((n > 0 ? "+" : "") + n + " " + t); };
  const learned = signalPoints(peers.record, r.signal), own = peers.record?.by[r.signal];
  if (learned) add(learned, "your checks: items like this rang " + floor + " " + own.wins + " of " + own.tries + " times");
  if (r.aisle && r.bay) add(7, "aisle and bay known");
  if (r.qty > 0) add(6, r.qty + " in stock"); else if (r.qty === 0) add(-4, "stock shows 0");
  if (peers.confirmed) add(9, "rang " + floor + " at another store");
  if (peers.normal) add(peers.confirmed ? -12 : -25, "rang normal at " + (peers.normal > 1 ? peers.normal + " other stores" : "another store"));
  if (peers.signals) add(peers.signals > 1 ? 8 : 4, "same signal at " + peers.signals + " other store" + (peers.signals > 1 ? "s" : ""));
  if (r.previous > 1) add(8, "had a clearance price here before");
  const age = (now - r.at) / DAY;
  if (age <= 1) add(5, "seen within a day"); else if (age > 3) add(-Math.min(25, Math.round((age - 3) * 3)), "last seen " + Math.floor(age) + " days ago");
  const cap = (n, t) => { if (s > n) { s = n; why.push("Limited to " + n + ": " + t); } };
  if (r.gone) cap(15, r.gone.toLowerCase() + " on your last visit");
  if (r.appliance) cap(55, "large items are usually pulled first");
  cap(90, "no register check at this store");
  return [Math.max(0, Math.round(s)), why];
}

/** Share of your own penny checks that rang $0.01 (Lowe's $0.02), one result per store and product. */
export function hitRate(checks) {
  const seen = new Map();
  for (const c of [...checks].sort((a, b) => checkTime(b) - checkTime(a))) {
    const k = c.store + "/" + c.sku;
    if (!seen.has(k) && [...PRICED, "miss", "out", "removed"].includes(c.outcome)) seen.set(k, c.outcome);
  }
  const wins = [...seen.values()].filter((o) => o === "cent" || o === "bought").length;
  return { wins, tries: seen.size, rate: seen.size >= 10 ? Math.max(0.02, wins / seen.size) : 0.1 };
}

/** data: { stores, pairs, products, checks, sales, watch }. */
export function buildDeals(data, now = Date.now()) {
  const stores = new Map(data.stores.map((s) => [s.store, s]));
  const learned = learnFromSales(data.sales || []), month = new Date(now).getMonth() + 1, hits = hitRate(data.checks), record = data.record ?? signalRecord(data.checks);
  const items = new Map(), key = (x) => x.store + "/" + x.sku;
  for (const p of data.products) items.set(p.sku, { ...p, rows: [] });
  const checks = new Map(), visits = new Map();
  for (const c of [...data.checks].sort((a, b) => checkTime(b) - checkTime(a))) {
    if (!stores.has(c.store)) continue;
    if (!visits.has(key(c)) && (GONE[c.outcome] || PRICED.includes(c.outcome) || c.outcome === "found")) visits.set(key(c), c);
    if (!checks.has(key(c)) && PRICED.includes(c.outcome)) checks.set(key(c), c);
  }
  const pairs = new Map(data.pairs.filter((p) => stores.has(p.store)).map((p) => [key(p), p]));
  for (const k of new Set([...pairs.keys(), ...checks.keys()])) {
    const p = pairs.get(k), check = checks.get(k), visit = visits.get(k), [store, sku] = k.split("/"), item = items.get(sku);
    if (!item) continue;
    const kind = kindOf(p, check), atRegister = kind === "confirmed" || kind === "rang_normal";
    const gone = visit && GONE[visit.outcome] && now - checkTime(visit) < 14 * DAY && checkTime(visit) >= (p?.at || 0) - DAY ? GONE[visit.outcome] : null;
    item.rows.push({
      store, sku, name: item.name, kind, mi: stores.get(store).mi, at: atRegister ? checkTime(check) : p?.at || 0,
      was: p?.base > 1 ? p.base : null, now: kind === "confirmed" ? floorOf(store) : kind === "cent" ? p.local : kind === "rang_normal" ? check.price : kind === "none" && p?.issue ? null : p?.local ?? null,
      pct: kind === "clearance" ? pctOff(p.base, p.local) : null, previous: p?.previous ?? null, issue: p?.issue ?? null,
      aisle: p?.aisle ?? null, bay: p?.bay ?? null, markdown: p?.status === "MARKDOWN", qty: p?.qty != null && now - p.stockAt < DAY / 2 ? p.qty : null,
      lastQty: p?.qty ?? null, stockAt: p?.qty != null ? p.stockAt : null, signal: signalOf(p),
      gone, visit: visit?.outcome ?? null, source: p?.source ?? null,
    });
  }
  for (const item of items.values()) {
    // A regular price from another store is used for estimates only, never for a percent.
    const retail = item.rows.filter((r) => r.was).sort((a, b) => b.at - a.at)[0]?.was ?? null;
    for (const r of item.rows) {
      const others = item.rows.filter((x) => x !== r), won = others.some((x) => x.kind === "confirmed"), normal = others.filter((x) => x.kind === "rang_normal").length;
      r.appliance = (r.was ?? retail) >= APPLIANCE_RETAIL && PULLED.test(item.name || "");
      [r.score, r.why] = pennyScore(r, { record, confirmed: won, normal, signals: others.filter((x) => ["cent", "flag", "removed"].includes(x.kind)).length }, now);
      const buy = isPenny(r) ? floorOf(r.store) : r.kind === "clearance" ? r.now : null;
      r.resale = resaleEstimate({ sku: r.sku, name: item.name, retail: r.was ?? retail, buy }, learned, month);
      // Ranking value in cents. A penny lead counts at your own success rate.
      // Older sightings count for less, down to half after a week.
      const age = Math.max(0, (now - r.at) / DAY), fresh = r.kind === "confirmed" ? 1 : Math.max(0.5, 1 - 0.08 * Math.max(0, age - 1));
      const weight = fresh * (r.kind === "clearance" ? 1 : r.kind === "confirmed" || r.kind === "cent" ? 0.5 : (hits.rate * (r.score ?? 0)) / 60);
      r.rank = r.resale ? Math.round(r.resale.profit > 0 ? r.resale.profit * weight : r.resale.profit) : 0;
      // A confirmed penny with no known regular price still belongs near the top.
      if (r.kind === "confirmed" && !r.resale) r.rank = UNKNOWN_CONFIRMED;
      r.aside = r.kind === "rang_normal" ? "Rang normal" : r.gone ? r.gone : now - r.at > FRESH_DAYS * DAY ? "Older than " + FRESH_DAYS + " days"
        : isPenny(r) && r.kind !== "confirmed" && r.kind !== "cent" && r.appliance ? "Large appliance, usually pulled"
        : isPenny(r) && r.kind !== "confirmed" && r.kind !== "cent" && normal > 1 && !won ? "Rang normal at " + normal + " stores"
        : isPenny(r) && r.kind !== "confirmed" && (r.was ?? retail ?? Infinity) < MIN_PENNY_RETAIL ? "Regular price under $20" : null;
    }
    item.retail = retail;
  }
  return { items: [...items.values()].filter((i) => i.rows.length), hits, record, now };
}

/** A store number, or every store of one chain. */
export const inStore = (pick, store) => !pick || pick === store || (pick === "lowes" && isLowes(store)) || (pick === "homedepot" && !isLowes(store));
export const SORTS = { profit: "Best estimated profit", discount: "Biggest discount", price: "Lowest price", near: "Nearest store", recent: "Newest", score: "Penny score" };
const order = {
  profit: (a, b) => b.rank - a.rank, discount: (a, b) => (b.pct ?? (isPenny(b) ? 99.5 : -1)) - (a.pct ?? (isPenny(a) ? 99.5 : -1)),
  price: (a, b) => (isPenny(a) ? 1 : a.now ?? 1e9) - (isPenny(b) ? 1 : b.now ?? 1e9), near: (a, b) => a.mi - b.mi, recent: (a, b) => b.at - a.at, score: (a, b) => (b.score ?? -1) - (a.score ?? -1),
};
/** One card per product: the best matching store plus every other matching store. */
export function pickDeals(items, f) {
  const words = (f.q || "").toLowerCase().split(/\s+/).filter(Boolean), cards = [], by = order[f.sort] ?? order.profit;
  const tie = (a, b) => by(a, b) || b.rank - a.rank || a.mi - b.mi || a.sku.localeCompare(b.sku);
  let aside = 0;
  for (const item of items) {
    const text = [item.name, item.sku, isLowes(item.sku) ? "lowes lowe's" : "home depot", item.internet, item.upc, item.model, item.brand].join(" ").toLowerCase();
    if (!words.every((w) => text.includes(w))) continue;
    const fits = item.rows.filter((r) => inStore(f.store, r.store)
      && (r.kind === "rang_normal" ? f.band !== "clearance" : isPenny(r) ? f.band !== "clearance" : r.kind === "clearance" && f.band !== "penny")
      && (!f.pct || isPenny(r) || r.pct >= f.pct) && (!f.profit || (r.resale?.profit ?? -1) >= f.profit)
      && (!f.under1 || isPenny(r) || r.now < 100) && (!f.aisle || (r.aisle && r.bay)) && (!f.register || r.kind === "confirmed") && (!f.small || !r.resale?.bulky));
    const live = fits.filter((r) => !r.aside);
    if (fits.length && !live.length) aside++;
    const rows = (f.aside || words.length ? fits : live).sort(tie);
    if (rows.length) cards.push({ item, best: rows[0], rows });
  }
  return { cards: cards.sort((a, b) => tie(a.best, b.best)), aside };
}
