// Builds data/seed.json from the old tracker's exported rows plus the dated CSV
// ledger. A price is verified only when a dated CSV row for the same store and
// SKU holds both numbers. Run: node tools/build-seed.js
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { parseCsv } from "../lib/csv.js";
import { isPair, toCents } from "../lib/rules.js";
import { ITEMID_MAP } from "../scan-connector/catalog.js";

const at = (p) => new URL("../" + p, import.meta.url), json = (f) => JSON.parse(readFileSync(at("data/source/" + f)));
const deals = json("snapshot-deals.json"), skus = json("snapshot-skus.json");
// The Dec 31 scan is not taken from the ledger. The app imports its real CSV.
const ledger = json("ledger.json").filter((r) => !r.src.startsWith("pennytool_simple_full"));
const key = (r) => r.store + "|" + r.sku, group = Map.groupBy(ledger, key);
const photos = new Set(readdirSync(at("public/products")).map((f) => f.replace(/\.jpg$/, "")));

const products = new Map();
const note = (sku, name = "", itemId = "", upc = "") => {
  const p = products.get(sku) ?? { sku, name: "", itemId: ITEMID_MAP[sku] ?? "", upc: "", photo: photos.has(sku) ? `products/${sku}.jpg` : "" };
  p.name ||= name || ""; p.itemId ||= itemId || ""; p.upc ||= upc || "";
  products.set(sku, p);
};
const items = [], observations = [], stats = { verified: 0, fingerprint: 0, elsewhere: 0, unbacked: 0 };
const online = new Map();
for (const d of deals) if (d.pickup_qty >= 10) { const k = d.sku + ":" + d.pickup_qty; online.set(k, (online.get(k) ?? 0) + 1); }

for (const d of deals) {
  const src = d.source, rows = (group.get(key(d)) ?? []).sort((a, b) => a.date.localeCompare(b.date));
  const last = rows.at(-1);
  note(d.sku, d.name, last?.itemId, d.upc);
  for (const r of rows) observations.push({ store: r.store, sku: r.sku, signal: r.now == null ? "fingerprint" : "clearance", was: r.was || null, now: r.now, at: r.date, source: r.src });
  const register = /^(Confirmed penny|Not penny at this store)/.test(src);
  const it = { store: d.store, sku: d.sku, signal: "elsewhere", was: d.msrp_cents || null, now: null, verified: 0, reported: null, priceSource: "", priceAt: null,
    aisle: d.aisle || "", exact: d.location_type === "EXACT" ? 1 : 0, stock: null, stockAt: null, lastSeen: null, source: src.slice(0, 240) };
  // Shelf stock only when anchored to this store and not copied across stores.
  const shared = online.get(d.sku + ":" + d.pickup_qty) ?? 0;
  if (d.stock_source === "pickup_anchor" && d.stock_location_id === d.store && d.pickup_qty != null && d.pickup_qty <= 250 && !(shared >= 3 || (shared >= 2 && d.pickup_qty >= 20))) { it.stock = d.pickup_qty; it.stockAt = d.stock_updated_at; }
  if (last) {
    it.was = last.was || it.was; it.now = last.now; it.signal = last.now == null ? "fingerprint" : "clearance"; it.lastSeen = last.date; it.source = last.src;
    if (isPair(last.was, last.now)) { it.verified = 1; it.priceSource = last.src; it.priceAt = last.date; stats.verified++; } else stats.fingerprint++;
  } else if (/^(PennyTool|Final PennyTool)/.test(src) || register) {
    it.lastSeen = d.last_seen_at || d.added_at;
    if (d.clearance_cents > 1) { it.signal = "clearance"; it.reported = d.clearance_cents; stats.unbacked++; } // no CSV row backs this price
    else { it.signal = /unavailable/i.test(src) ? "price_gone" : "fingerprint"; stats.fingerprint++; }
  } else {
    // Elsewhere, watch lists and social reports were never seen at this store.
    it.reported = d.clearance_cents > 1 ? d.clearance_cents : null; it.exact = 0; stats.elsewhere++;
  }
  items.push(it);
}
for (const s of skus) if (products.has(s.sku)) note(s.sku, s.name, s.item_id, s.upc);

const labels = parseCsv(readFileSync(at("data/source/register-labels.csv"), "utf8")).rows.map((r) => ({ store: r.store, sku: r.sku, type: r.type, price: toCents(r.price), at: r.at, source: r.source }));
const labelled = new Set(labels.map(key));
for (const d of deals) if (d.status === "not_found" && !labelled.has(key(d))) labels.push({ store: d.store, sku: d.sku, type: "not_found", price: null, at: null, source: "Marked not found in the old tracker, date not recorded" });
const sales = [
  { sku: "1010206761", name: "Moen Doherty kitchen faucet", category: "Faucet and fixture", retail: 13538, sold: 5000, qty: 2, at: "2026-12-31", source: "Your recorded sale: two at $50 each" },
  { sku: "1011608956", name: "Aspirations 2-piece toilet", category: "Faucet and fixture", retail: 26900, sold: 15000, qty: 1, at: "2026-12-31", source: "Your recorded sale: one at $150" },
  { sku: "", name: "Husky sprinkler", category: "Garden and outdoor", retail: null, sold: 500, qty: 2, at: "2026-12-30", source: "Your recorded sale: two at $5 each, retail not recorded" },
];
for (const l of labels) if (!products.has(l.sku)) note(l.sku);
writeFileSync(at("data/seed.json"), JSON.stringify({ products: [...products.values()], items, observations, labels, sales }));
console.log({ ...stats, items: items.length, products: products.size, withPhoto: [...products.values()].filter((p) => p.photo).length, observations: observations.length, labels: labels.length });
