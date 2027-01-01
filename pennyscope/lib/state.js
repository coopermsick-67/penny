import { readFileSync } from "node:fs";
import { STORES, STORE, floorOf, milesBetween } from "./stores.js";
import { ageDays, archiveReasons, bandOf, bandsOf, calibration, CLEARANCE_BANDS, isPennySignal, locationOf, pctOff, pennyScore, registerOutcome } from "./rules.js";
import { learnFromSales, resaleEstimate } from "./resale.js";
import { ITEMID_MAP } from "../scan-connector/catalog.js";

const CATALOG = readFileSync(new URL("../data/catalog-5433.txt", import.meta.url), "utf8").split(/\s+/).filter(Boolean);
const monthNow = (t) => Number(new Intl.DateTimeFormat("en-US", { month: "numeric", timeZone: "America/New_York" }).format(t));

const plain = (t) => String(t || "").replace(/\s*[\u2013\u2014]\s*/g, ", ");

/** Everything the screen needs, computed once per data change. */
export function buildState(db, nowMs = Date.now()) {
  const products = new Map(db.prepare("SELECT * FROM products").all().map((p) => [p.sku, p]));
  const rows = db.prepare("SELECT * FROM items").all();
  const labels = db.prepare("SELECT * FROM labels WHERE voided_at IS NULL ORDER BY coalesce(at,''), id").all();
  const sales = db.prepare("SELECT * FROM sales WHERE voided_at IS NULL ORDER BY id DESC").all();
  const learned = learnFromSales(sales), month = monthNow(nowMs);
  const current = new Map(labels.map((l) => [l.store + "|" + l.sku, l]));
  const hadPrice = new Set(db.prepare("SELECT DISTINCT store||'|'||sku k FROM observations WHERE signal='clearance'").all().map((r) => r.k));
  const bySku = Map.groupBy(rows, (r) => r.sku), labelsBySku = Map.groupBy([...current.values()], (l) => l.sku);

  const items = rows.map((r) => {
    const p = products.get(r.sku), lab = current.get(r.store + "|" + r.sku);
    const i = { store: r.store, sku: r.sku, name: p.name, signal: r.signal, was: r.was, now: r.now, verified: Boolean(r.verified), reported: r.reported,
      aisle: r.aisle, exact: Boolean(r.exact), stock: r.stock, lastSeen: r.last_seen, source: r.source, priceSource: r.price_source, priceAt: r.price_at, label: lab?.type ?? null };
    const others = bySku.get(r.sku).filter((o) => o.store !== r.store);
    const otherLabels = (labelsBySku.get(r.sku) ?? []).filter((l) => l.store !== r.store);
    const { score, why } = pennyScore(i, {
      pennyElsewhere: others.filter(isPennySignal).length,
      normalElsewhere: others.some((o) => o.signal === "normal"),
      confirmedElsewhere: otherLabels.some((l) => l.type === "confirmed"),
      rangNormalElsewhere: otherLabels.some((l) => l.type === "rang_normal"),
      hadClearancePrice: hadPrice.has(r.store + "|" + r.sku),
    }, nowMs);
    const band = bandOf(i), penny = band === "penny" || band === "not_penny";
    const loc = locationOf(i), age = ageDays(i, nowMs);
    return { ...i, source: plain(i.source), band, bands: bandsOf(i), score, why, loc: loc.text, locExact: loc.exact, age: age == null ? null : Math.floor(age),
      pct: i.verified ? pctOff(i.was, i.now) : null, archive: penny ? archiveReasons(i, score, nowMs) : [],
      fresh: age != null && age <= 7,
      // A penny's buy price is 1 cent (2 at Lowe's) only if the register agrees, so the estimate says so.
      resale: band === "penny" && r.signal !== "elsewhere" ? resaleEstimate({ sku: r.sku, name: p.name, retail: r.was, buy: floorOf(r.store) }, learned, month)
        : i.verified ? resaleEstimate({ sku: r.sku, name: p.name, retail: r.was, buy: r.now }, learned, month) : null };
  });

  const mapped = CATALOG.filter((s) => ITEMID_MAP[s] || products.get(s)?.item_id).length;
  const photo = (f) => { const b = items.filter(f); return { imaged: b.filter((i) => products.get(i.sku).photo).length, total: b.length }; };
  const isClr = (i) => CLEARANCE_BANDS.includes(i.band);
  return {
    builtAt: new Date(nowMs).toISOString(), stores: STORES, items,
    products: Object.fromEntries([...products.values()].filter((p) => bySku.has(p.sku)).map((p) => [p.sku, { itemId: p.item_id, model: p.model, upc: p.upc, photo: p.photo }])),
    labels: labels.map((l) => ({ ...l, source: plain(l.source), name: products.get(l.sku)?.name ?? "" })), calibration: calibration(labels), sales, route: buildRoute(items, labels),
    coverage: { catalog: CATALOG.length, mapped, photos: { "PENNY": photo((i) => i.bands.includes("penny")), "Under $1": photo((i) => i.bands.includes("under1")), "Dollar deals": photo((i) => i.bands.includes("dollar")), "Clearance 75%+": photo((i) => i.bands.includes("c75")), "Clearance 50-74%": photo((i) => i.bands.includes("c50")), "Unverified": photo((i) => i.bands.includes("unverified")), "All penny and clearance": photo((i) => i.band === "penny" || isClr(i)) },
      missingPhotos: [...new Set(items.filter((i) => (i.band === "penny" || isClr(i)) && !products.get(i.sku).photo).map((i) => i.sku))] },
    imports: db.prepare("SELECT id, filename, imported_at, summary FROM imports ORDER BY id DESC LIMIT 20").all().map((r) => ({ ...r, summary: JSON.parse(r.summary) })),
    lastSeen: items.reduce((m, i) => (i.signal !== "elsewhere" && i.lastSeen > m ? i.lastSeen : m), ""),
  };
}

export const ROUTE = { roadFactor: 1.3, mph: 30, minutesPerLead: 5, maxLeads: 12, startMinutes: 5 };

/** Best 3 stores by estimated dollars per hour, in the order that drives least. */
export function buildRoute(items, labels) {
  const n = (f) => labels.filter(f).length;
  const wins = n((l) => l.type === "confirmed");
  const tries = wins + n((l) => ["rang_normal", "not_found", "associate_not_found", "pulled"].includes(l.type));
  const rate = (wins + 1) / (tries + 2);
  const stores = STORES.map((s) => {
    const leads = items.filter((i) => i.store === s.id && i.band === "penny" && i.label !== "confirmed" && !i.archive.length && i.resale?.profit > 0)
      .sort((a, b) => b.score - a.score || b.resale.profit - a.resale.profit);
    const work = leads.slice(0, ROUTE.maxLeads);
    return { store: s.id, hunt: leads.length, skus: work.map((i) => i.sku), dollars: work.reduce((t, i) => t + i.resale.profit * rate, 0), minutes: ROUTE.startMinutes + work.length * ROUTE.minutesPerLead };
  }).filter((s) => s.hunt);
  const drive = (miles) => (miles * ROUTE.roadFactor * 60) / ROUTE.mph;
  let best = null;
  const perms = (pool, k, pick = []) => (k === 0 ? [pick] : pool.flatMap((x) => (pick.includes(x) ? [] : perms(pool, k - 1, [...pick, x]))));
  for (const p of perms(stores, Math.min(3, stores.length))) {
    if (!p.length) break;
    const miles = STORE.get(p[0].store).miles + p.slice(1).reduce((t, s, k) => t + milesBetween(p[k].store, s.store), 0) + STORE.get(p.at(-1).store).miles;
    const minutes = drive(miles) + p.reduce((t, s) => t + s.minutes, 0);
    const dollars = p.reduce((t, s) => t + s.dollars, 0), perHour = (dollars * 60) / minutes;
    if (!best || perHour > best.perHour + 1e-9 || (Math.abs(perHour - best.perHour) < 1e-9 && miles < best.miles)) best = { stops: p, miles, minutes, dollars, perHour };
  }
  return best && { stops: best.stops.map((s) => ({ ...s, dollars: Math.round(s.dollars) })), miles: Math.round(best.miles * ROUTE.roadFactor), minutes: Math.round(best.minutes), dollars: Math.round(best.dollars), perHour: Math.round(best.perHour), rate, wins, tries };
}
