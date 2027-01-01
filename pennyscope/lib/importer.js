import { createHash } from "node:crypto";
import { parseCsv } from "./csv.js";
import { tx, one } from "./db.js";
import { STORE, isFloor, isLowes } from "./stores.js";
import { atLeastOff, isPair, toCents } from "./rules.js";

export class ImportError extends Error {}
export const MAX_ROWS = 100000;

// The scanner's own CSV comes first. The other names let an export from another
// price feed work, as long as every row has a store, a SKU, both prices and a time.
const ALIASES = {
  store: ["store", "storeId", "store_id", "storeNumber", "store_number"],
  sku: ["sku", "storeSku", "storeSkuNumber", "store_sku", "identifiers/storeSkuNumber", "identifiers.storeSkuNumber"],
  was: ["price", "was", "wasPrice", "originalPrice", "original_price", "retail", "pricing/originalPrice", "pricing.originalPrice"],
  now: ["clearance", "now", "clearancePrice", "clearance_price", "pricing/clearancePrice", "pricing.clearancePrice"],
  at: ["observedAt", "scrapedAt", "scraped_at", "timestamp", "observed_at", "fetchedAt"],
  name: ["name", "title", "productName", "product_name"],
  itemId: ["itemId", "item_id", "internetNumber"],
  model: ["model", "modelNumber", "model_number", "identifiers/modelNumber", "identifiers.modelNumber"],
  upc: ["upc", "identifiers/upc"],
  status: ["status"], penny: ["penny", "flagPennyFingerprint"], aisle: ["aisle"],
  stock: ["stockQty"], stockSource: ["stockSource"], stockStore: ["stockLocationId"], photo: ["photoUrl"],
};
const isTrue = (v) => /^(true|1|yes)$/i.test(v || "");

/** Home Depot and Lowe's picture hosts only, and the SKU row it came with. */
export const safePhotoUrl = (u) => { try { const x = new URL(u); return x.protocol === "https:" && ["images.thdstatic.com", "mobileimages.lowes.com"].includes(x.hostname) ? x.href : ""; } catch { return ""; } };

/** One CSV row to an observation, or { reject: reason }. */
export function classify(raw, col, nowMs) {
  const g = (k) => (col[k] ? raw[col[k]] ?? "" : "");
  const id = g("store").replace(/^#/, "").toUpperCase(), lowes = isLowes(id), store = lowes ? "L" + id.slice(1).padStart(4, "0") : id.padStart(4, "0");
  if (!STORE.has(store)) return { reject: "not one of your stores" };
  const digits = g("sku").toUpperCase().replace(/[-\s]/g, "").replace(/^(L?)0+(?=\d)/, "$1"), sku = lowes && /^\d/.test(digits) ? "L" + digits : digits;
  if (!(lowes ? /^L\d{3,8}$/ : /^(\d{6}|\d{10})$/).test(sku)) return { reject: lowes ? "not a Lowe's item number" : "SKU is not 6 or 10 digits" };
  const t = Date.parse(g("at"));
  if (!g("at") || !Number.isFinite(t)) return { reject: "no scan time" };
  if (t > nowMs + 3600000) return { reject: "scan time is in the future" };
  const status = g("status").toUpperCase();
  if (status === "AISLEBAY") return { reject: "aisle only, no price check" };
  if (/^(DELETED|INACTIVE|DISCONTINUED|RECALLED|BLOCKED)$/.test(status)) return { reject: `status ${status.toLowerCase()}` };
  const was = toCents(g("was")), now = toCents(g("now"));
  if (Number.isNaN(was) || Number.isNaN(now)) return { reject: "price is not a number" };
  if (was === 0 || now === 0) return { reject: "$0.00 is bad data, not a penny" };
  if (was != null && now != null && now > was) return { reject: "clearance is above the regular price" };

  let signal;
  if (isFloor(store, now) || isFloor(store, was)) signal = "cent";
  else if (now != null) signal = isPair(was, now) ? "clearance" : was == null ? "price_gone" : "normal";
  else if (status === "CLEARANCE") signal = isTrue(g("penny")) ? "fingerprint" : "price_gone";
  else if (was != null) signal = "normal";
  else return { reject: "no price and no clearance status" };

  // Shelf stock only when the count is anchored to this exact store.
  const stockRaw = g("stock");
  const stock = /^\d+$/.test(stockRaw) && g("stockSource") === "pickup_anchor" && g("stockStore").padStart(4, "0") === store
    && Number(stockRaw) < 1000 && !(Number(stockRaw) > 250 && was >= 2500) ? Number(stockRaw) : null;
  const aisle = g("aisle");
  return {
    store, sku, signal, was: isFloor(store, was) ? null : was, now, at: new Date(t).toISOString(), stock,
    aisle, exact: /^[^/]+\/[^/]+$/.test(aisle) && !/search/i.test(aisle) ? 1 : 0,
    name: g("name").slice(0, 300), itemId: (lowes ? /^L\d{3,12}$/ : /^\d{9}$/).test(g("itemId")) ? g("itemId") : "",
    model: g("model").slice(0, 60), upc: /^\d{12,13}$/.test(g("upc")) ? g("upc") : "", photo: safePhotoUrl(g("photo")),
    // A new row earns a place only as a penny signal, a lost clearance price, or a verified 50%+ drop.
    deal: ["cent", "fingerprint", "price_gone"].includes(signal) || atLeastOff(was, now, 50),
  };
}

/** Same count at many stores is Home Depot's online total, not shelf stock. */
export function dropSharedStock(rows) {
  const seen = new Map();
  for (const r of rows) if (r.stock >= 10) { const k = r.sku + ":" + r.stock; seen.set(k, (seen.get(k) ?? 0) + 1); }
  for (const r of rows) { const n = seen.get(r.sku + ":" + r.stock) ?? 0; if (n >= 3 || (n >= 2 && r.stock >= 20)) r.stock = null; }
}

export function importCsv(db, { filename, text, nowMs = Date.now(), fault }) {
  const sha = createHash("sha256").update(text).digest("hex");
  const dup = one(db, "SELECT filename, imported_at FROM imports WHERE sha256=?", sha);
  if (dup) throw new ImportError(`This exact file was already imported as ${dup.filename}. Nothing changed.`);
  let parsed;
  try { parsed = parseCsv(text); } catch (e) { throw new ImportError(e.message); }
  const { columns, rows } = parsed;
  if (!columns.length) throw new ImportError("The file is empty.");
  const col = Object.fromEntries(Object.entries(ALIASES).map(([k, names]) => [k, names.find((n) => columns.includes(n))]));
  const missing = ["store", "sku", "was", "now", "at"].filter((k) => !col[k]);
  if (missing.length) throw new ImportError(`Missing columns: ${missing.map((k) => ALIASES[k][0]).join(", ")}. Use the scanner's CSV, or a feed export with store, SKU, both prices and a time.`);
  if (!rows.length) throw new ImportError("The file has a header but no rows. Nothing was imported.");
  if (rows.length > MAX_ROWS) throw new ImportError(`Too many rows. The limit is ${MAX_ROWS}.`);

  const rejected = {}, best = new Map();
  let duplicates = 0;
  for (const raw of rows) {
    const o = classify(raw, col, nowMs);
    if (o.reject) { rejected[o.reject] = (rejected[o.reject] ?? 0) + 1; continue; }
    const k = o.store + "|" + o.sku, prev = best.get(k);
    if (prev) duplicates++;
    if (!prev || o.at > prev.at) best.set(k, o);
  }
  if (!best.size) throw new ImportError(`No usable rows. ${Object.entries(rejected).map(([r, n]) => `${n}: ${r}`).join("; ")}.`);
  const obs = [...best.values()];
  dropSharedStock(obs);

  return tx(db, () => {
    const sum = { rows: rows.length, added: 0, updated: 0, penny: 0, clearance50: 0, clearance75: 0, priceGone: 0, backToNormal: 0, notDeals: 0, older: 0, alreadySeen: 0, duplicates, rejected };
    const id = Number(db.prepare("INSERT INTO imports(filename, sha256, imported_at, summary) VALUES(?,?,?,'{}')").run(filename, sha, new Date(nowMs).toISOString()).lastInsertRowid);
    const find = db.prepare("SELECT signal, last_seen, verified FROM items WHERE store=? AND sku=?");
    const product = db.prepare(`INSERT INTO products(sku,name,item_id,model,upc,photo,photo_source) VALUES(?,?,?,?,?,?,?) ON CONFLICT(sku) DO UPDATE SET
      name=CASE WHEN products.name='' THEN excluded.name ELSE products.name END,
      item_id=CASE WHEN products.item_id='' THEN excluded.item_id ELSE products.item_id END,
      model=CASE WHEN products.model='' THEN excluded.model ELSE products.model END,
      upc=CASE WHEN products.upc='' THEN excluded.upc ELSE products.upc END,
      photo_source=CASE WHEN products.photo='' THEN excluded.photo_source ELSE products.photo_source END,
      photo=CASE WHEN products.photo='' THEN excluded.photo ELSE products.photo END`);
    const log = db.prepare("INSERT OR IGNORE INTO observations(store,sku,signal,was,now,observed_at,source,import_id) VALUES(?,?,?,?,?,?,?,?)");
    // was, now, their source and their date are always replaced together.
    const put = db.prepare(`INSERT INTO items(store,sku,signal,was,now,verified,reported,price_source,price_at,aisle,exact,stock,stock_at,last_seen,source,import_id)
      VALUES(?,?,?,?,?,?,NULL,?,?,?,?,?,?,?,?,?) ON CONFLICT(store,sku) DO UPDATE SET
      signal=excluded.signal, was=excluded.was, now=excluded.now, verified=excluded.verified, reported=NULL,
      price_source=excluded.price_source, price_at=excluded.price_at,
      aisle=CASE WHEN excluded.exact=1 OR items.aisle='' THEN excluded.aisle ELSE items.aisle END,
      exact=CASE WHEN excluded.exact=1 OR items.aisle='' THEN excluded.exact ELSE items.exact END,
      stock=excluded.stock, stock_at=excluded.stock_at, last_seen=excluded.last_seen, source=excluded.source, import_id=excluded.import_id`);
    const written = [];
    for (const o of obs) {
      const prev = find.get(o.store, o.sku);
      if (!prev && !o.deal) { sum.notDeals++; continue; }
      product.run(o.sku, o.name, o.itemId, o.model, o.upc, o.photo, o.photo ? (isLowes(o.sku) ? "Lowe's" : "Home Depot") + " product photo for this SKU" : "");
      if (!log.run(o.store, o.sku, o.signal, o.was, o.now, o.at, filename, id).changes) { sum.alreadySeen++; continue; }
      if (prev?.last_seen && Date.parse(prev.last_seen) > Date.parse(o.at)) { sum.older++; continue; }
      const verified = isPair(o.was, o.now) ? 1 : 0;
      put.run(o.store, o.sku, o.signal, o.was, o.now, verified, verified ? filename : "", verified ? o.at : null, o.aisle, o.exact, o.stock, o.stock == null ? null : o.at, o.at, filename, id);
      prev ? sum.updated++ : sum.added++;
      if (o.signal === "cent" || o.signal === "fingerprint") sum.penny++;
      if (o.signal === "price_gone") sum.priceGone++;
      if (o.signal === "normal") sum.backToNormal++;
      if (o.signal === "clearance" && atLeastOff(o.was, o.now, 50)) atLeastOff(o.was, o.now, 75) ? sum.clearance75++ : sum.clearance50++;
      written.push(o);
    }
    fault?.(db);
    // Read back what was written. Any difference undoes the whole file.
    const expected = sum.added + sum.updated;
    const got = one(db, "SELECT count(*) n, coalesce(sum(now),0) c FROM items WHERE import_id=?", id);
    const cents = written.reduce((n, o) => n + (o.now ?? 0), 0);
    if (got.n !== expected || got.c !== cents) throw new ImportError(`Saved rows did not match the file (${got.n} of ${expected}). The import was undone.`);
    sum.verifiedRows = got.n;
    db.prepare("UPDATE imports SET summary=? WHERE id=?").run(JSON.stringify(sum), id);
    return { id, ...sum };
  });
}
