import { readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import {
  normalize,
  reducePair,
  gtin,
  kOf,
  nearby,
  summarize,
} from "../lib/engine.mjs";
const { scanner, old, ...d } = JSON.parse(readFileSync("work/inputs.json"));
const groups = new Map(),
  ids = new Map();
d.product_identifiers = [];
d.penny_signals = [];
d.clearance_events = [];
for (const p of d.products)
  for (const kind of ["sku", "upc", "internet", "model"]) {
    if (!p[kind]) continue;
    const code = kind === "upc" ? gtin(p.upc) : p[kind].toUpperCase();
    d.product_identifiers.push({ sku: p.sku, kind, code });
    if (!ids.has(kind + code)) ids.set(kind + code, new Set());
    ids.get(kind + code).add(p.sku);
  }
let bad = 0;
for (const [j, rows] of [old, scanner].entries())
  for (const [i, x] of rows.entries()) {
    const o = normalize(x, Date.now(), true);
    if (
      j &&
      o.flag !==
        +(
          x.status === "CLEARANCE" &&
          !x.clearance &&
          (x.deliveryFulfillable === "true" || Number(x.pickupQty) > 0)
        )
    )
      bad++;
    const id = (j ? "dec30-" : "dec26-") + (i + 1);
    const r = {
      ...o,
      id,
      source: j ? "PennyTool · Dec 30 export" : "PennyTool · Dec 26 export",
      note: o.note + " · " + x.source,
    };
    if (!groups.has(kOf(o))) groups.set(kOf(o), []);
    groups.get(kOf(o)).push(r);
    d.price_observations.push(r);
    const { store, sku, at, source, local, base, qty, stock } = r;
    let t = { id, store, sku, at, source };
    if (qty != null)
      d.inventory_observations.push({ ...t, qty, status: stock });
    if (r.flag || r.local === 1)
      d.penny_signals.push({ ...t, kind: r.local === 1 ? "price" : "flag" });
    if (local > 0 && base > local)
      d.clearance_events.push({ ...t, local, base });
  }
d.store_products = Array.from(groups.values(), reducePair);
const byTime = (rs) => Math.max(...rs.map((r) => Date.parse(r.observedAt)));
d.data_sources = [
  [
    "dec30",
    "PennyTool · Dec 30",
    "File",
    byTime(scanner),
    "4,246 store rows. Flags are inferred.",
  ],
  [
    "dec26",
    "PennyTool · Dec 26",
    "File",
    byTime(old),
    "10,196 rows from the V7 archive.",
  ],
  [
    "muse",
    "Penny Tracker",
    "History",
    null,
    "Legacy checks, names, UPCs, photos and price history.",
  ],
  [
    "web",
    "MAC Clearance Intelligence",
    "Web catalog",
    Math.max(
      ...d.discovery_history.filter((x) => x.kind === "web").map((x) => x.at),
    ),
    "Online only. Cross-store prices excluded.",
  ],
  [
    "feed",
    "Authorized price feed",
    "Local prices",
    null,
    "No direct retailer or register access.",
  ],
  [
    "geo",
    "US store directory",
    "Directory",
    null,
    d.stores.length + " branches. Snapshot, confirm hours before travel.",
  ],
].map(([id, name, kind, lastOk, note]) => ({
  id,
  name,
  kind,
  lastOk,
  lastTry: lastOk,
  status: id === "feed" ? "Unconfigured" : "Imported",
  note,
}));
const pages = [];
let parts = [],
  length = 0;
function emit(f, cols, rows) {
  let payload = JSON.stringify(rows);
  if (parts.length >= 22 || length + payload.length > 720000) {
    pages.push(parts);
    length = 0;
    parts = [];
  }
  parts.push([f, cols, payload]);
  length += payload.length;
}
for (let [f, rs] of Object.entries(d)) {
  if (!rs.length) continue;
  let cols = Object.keys(rs[0]),
    chunk = [],
    len = 0;
  for (let r of rs) {
    const row = cols.map((k) => r[k] ?? null);
    let bytes = Buffer.byteLength(JSON.stringify(row)) + 1;
    if (len + bytes > 63000) {
      emit(f, cols, chunk);
      chunk = [];
      len = 0;
    }
    len += bytes;
    chunk.push(row);
  }
  if (chunk.length) emit(f, cols, chunk);
}
if (parts.length) pages.push(parts);
writeFileSync(
  "data/seed.mjs",
  "export default " +
    JSON.stringify(
      pages.map((a) => gzipSync(JSON.stringify(a)).toString("base64")),
    ),
);
let stores = nearby(d.stores, { lat: 39.166469, lon: -84.230391 }, 50);
let results = summarize(d.store_products, d.verifications, stores);
let report = {
  flagLogicMismatches: bad,
  pages: pages.length,
  counts: Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v.length])),
  conflicts: [...ids.values()].filter((s) => s.size > 1).length,
  valid: d.products.filter((p) => p.valid).length,
  stores: stores.map((s) => [
    s.store,
    s.name,
    s.mi.toFixed(2),
    results.filter((x) => x.store === s.store).length,
  ]),
  classes: Array.from(
    { length: 8 },
    (_, i) => results.filter((r) => r.label === i).length,
  ),
};
console.log(report);
writeFileSync("work/report.json", JSON.stringify(report, null, 2));
