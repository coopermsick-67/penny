// Opens the database, loads the starting data once, and owns every write.
import { readFileSync } from "node:fs";
import { openDb, tx, one, count } from "./db.js";
import { importCsv } from "./importer.js";
import { buildState } from "./state.js";
import { LABEL_TYPES, toCents } from "./rules.js";
import { categoryOf } from "./resale.js";
import { STORE, floorOf } from "./stores.js";

const read = (p) => readFileSync(new URL("../data/" + p, import.meta.url), "utf8");
export const SEED_SCAN = "seed-scan-2026-12-31.csv";
export class UserError extends Error {}

export function seed(db) {
  if (one(db, "SELECT 1 x FROM meta WHERE key='seeded'")) return;
  const s = JSON.parse(read("seed.json"));
  tx(db, () => {
    const p = db.prepare("INSERT INTO products(sku,name,item_id,upc,photo,photo_source) VALUES(?,?,?,?,?,?)");
    for (const r of s.products) p.run(r.sku, r.name, r.itemId, r.upc, r.photo, r.photo ? "Old tracker, matched by SKU" : "");
    const i = db.prepare("INSERT INTO items(store,sku,signal,was,now,verified,reported,price_source,price_at,aisle,exact,stock,stock_at,last_seen,source) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    for (const r of s.items) i.run(r.store, r.sku, r.signal, r.was, r.now, r.verified, r.reported, r.priceSource, r.priceAt, r.aisle, r.exact, r.stock, r.stockAt, r.lastSeen, r.source);
    const o = db.prepare("INSERT OR IGNORE INTO observations(store,sku,signal,was,now,observed_at,source) VALUES(?,?,?,?,?,?,?)");
    for (const r of s.observations) o.run(r.store, r.sku, r.signal, r.was, r.now, r.at, r.source);
    const l = db.prepare("INSERT INTO labels(store,sku,type,price,at,source) VALUES(?,?,?,?,?,?)");
    for (const r of s.labels) l.run(r.store, r.sku, r.type, r.price, r.at, r.source);
    const v = db.prepare("INSERT INTO sales(sku,name,category,retail,sold,qty,at,source) VALUES(?,?,?,?,?,?,?,?)");
    for (const r of s.sales) v.run(r.sku, r.name, r.category, r.retail, r.sold, r.qty, r.at, r.source);
    for (const [t, want] of [["products", s.products], ["items", s.items], ["labels", s.labels], ["sales", s.sales]]) if (count(db, t) !== want.length) throw new Error(`Starting data is incomplete: ${t}`);
    db.prepare("INSERT INTO meta VALUES('seeded', ?)").run(new Date().toISOString());
  });
  importCsv(db, { filename: SEED_SCAN, text: read(SEED_SCAN) });
}

export function openStore(path, clock = Date.now) {
  const db = openDb(path);
  seed(db);
  let cache = null, builtAt = 0;
  const changed = () => { cache = null; };
  const needItem = (store, sku) => {
    if (!STORE.has(store)) throw new UserError("Unknown store.");
    if (!one(db, "SELECT 1 x FROM items WHERE store=? AND sku=?", store, sku)) throw new UserError("That item is not tracked at that store.");
  };
  return {
    db,
    /** Ages move with the clock, so the cache lasts at most 10 minutes. */
    state() { if (!cache || clock() - builtAt > 600000) { builtAt = clock(); cache = buildState(db, builtAt); } return cache; },
    import(filename, text) { const r = importCsv(db, { filename: String(filename || "scan.csv").replace(/[^\w .()-]/g, "").slice(0, 120) || "scan.csv", text, nowMs: clock() }); changed(); return r; },
    label({ store, sku, type, price }) {
      needItem(store, sku);
      if (!LABEL_TYPES.includes(type)) throw new UserError("Unknown label.");
      let cents = type === "confirmed" || type.startsWith("associate") ? floorOf(store) : null;
      if (type === "rang_normal" || type === "tag_price") {
        cents = toCents(price);
        if (Number.isNaN(cents) || (cents != null && cents <= floorOf(store))) throw new UserError("Enter the price you saw, like 18.03.");
      }
      // The score before this label is what calibration grades.
      const before = this.state().items.find((i) => i.store === store && i.sku === sku).score;
      const id = Number(db.prepare("INSERT INTO labels(store,sku,type,price,at,source,score) VALUES(?,?,?,?,?,'You',?)").run(store, sku, type, cents, new Date(clock()).toISOString(), before).lastInsertRowid);
      changed(); return { id };
    },
    sale({ sku = "", sold, qty = 1 }) {
      const cents = toCents(sold), n = Number(qty), p = one(db, "SELECT name FROM products WHERE sku=?", sku);
      if (!p) throw new UserError("Unknown SKU.");
      if (!(cents > 0) || cents > 1e7) throw new UserError("Enter what it sold for, like 50.");
      if (!Number.isInteger(n) || n < 1 || n > 999) throw new UserError("Quantity must be 1 or more.");
      const retail = one(db, "SELECT max(was) w FROM items WHERE sku=? AND signal<>'elsewhere'", sku).w;
      const id = Number(db.prepare("INSERT INTO sales(sku,name,category,retail,sold,qty,at,source) VALUES(?,?,?,?,?,?,?,'You')").run(sku, p.name, categoryOf(p.name).label, retail, cents, n, new Date(clock()).toISOString()).lastInsertRowid);
      changed(); return { id };
    },
    undo({ kind, id }) {
      const table = { label: "labels", sale: "sales" }[kind];
      if (!table) throw new UserError("Nothing to undo.");
      const r = db.prepare(`UPDATE ${table} SET voided_at=? WHERE id=? AND voided_at IS NULL`).run(new Date(clock()).toISOString(), Number(id));
      if (!r.changes) throw new UserError("Nothing to undo.");
      changed(); return { ok: true };
    },
    photo(sku, path) {
      if (!db.prepare("UPDATE products SET photo=?, photo_source='Your photo, added for this SKU' WHERE sku=?").run(path, sku).changes) throw new UserError("Unknown SKU.");
      changed(); return { ok: true };
    },
    history(store, sku) { return db.prepare("SELECT signal, was, now, observed_at, source FROM observations WHERE store=? AND sku=? ORDER BY observed_at DESC, id DESC LIMIT 50").all(store, sku); },
    close() { db.close(); },
  };
}
