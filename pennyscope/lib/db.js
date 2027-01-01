import { DatabaseSync } from "node:sqlite";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS products(
  sku TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', item_id TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '', upc TEXT NOT NULL DEFAULT '',
  photo TEXT NOT NULL DEFAULT '', photo_source TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS items(
  store TEXT NOT NULL, sku TEXT NOT NULL REFERENCES products(sku),
  signal TEXT NOT NULL CHECK(signal IN('cent','fingerprint','price_gone','clearance','normal','elsewhere')),
  was INTEGER, now INTEGER, verified INTEGER NOT NULL DEFAULT 0, reported INTEGER,
  price_source TEXT NOT NULL DEFAULT '', price_at TEXT,
  aisle TEXT NOT NULL DEFAULT '', exact INTEGER NOT NULL DEFAULT 0,
  stock INTEGER, stock_at TEXT, last_seen TEXT, source TEXT NOT NULL,
  import_id INTEGER, PRIMARY KEY(store, sku),
  CHECK(verified = 0 OR (was > 0 AND now > 0 AND now < was AND price_source <> '' AND price_at IS NOT NULL)));
CREATE TABLE IF NOT EXISTS observations(
  id INTEGER PRIMARY KEY, store TEXT NOT NULL, sku TEXT NOT NULL, signal TEXT NOT NULL,
  was INTEGER, now INTEGER, observed_at TEXT NOT NULL, source TEXT NOT NULL, import_id INTEGER,
  UNIQUE(store, sku, observed_at, source));
CREATE TABLE IF NOT EXISTS labels(
  id INTEGER PRIMARY KEY, store TEXT NOT NULL, sku TEXT NOT NULL, type TEXT NOT NULL,
  price INTEGER, at TEXT, source TEXT NOT NULL, score INTEGER, voided_at TEXT);
CREATE INDEX IF NOT EXISTS labels_key ON labels(store, sku);
CREATE TABLE IF NOT EXISTS sales(
  id INTEGER PRIMARY KEY, sku TEXT NOT NULL DEFAULT '', name TEXT NOT NULL, category TEXT NOT NULL,
  retail INTEGER, sold INTEGER NOT NULL CHECK(sold > 0), qty INTEGER NOT NULL CHECK(qty > 0),
  at TEXT, source TEXT NOT NULL, voided_at TEXT);
CREATE TABLE IF NOT EXISTS imports(
  id INTEGER PRIMARY KEY, filename TEXT NOT NULL, sha256 TEXT NOT NULL UNIQUE,
  imported_at TEXT NOT NULL, summary TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
PRAGMA user_version = 1;`;

export function openDb(path) {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;");
  db.exec(SCHEMA);
  return db;
}
/** All or nothing. */
export function tx(db, fn) {
  db.exec("BEGIN IMMEDIATE");
  try { const out = fn(); db.exec("COMMIT"); return out; }
  catch (e) { db.exec("ROLLBACK"); throw e; }
}
export const one = (db, sql, ...a) => db.prepare(sql).get(...a);
export const count = (db, table) => one(db, `SELECT count(*) n FROM ${table}`).n;
