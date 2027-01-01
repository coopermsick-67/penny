import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore, SEED_SCAN } from "../lib/store.js";
import { parseCsv } from "../lib/csv.js";
import { toCents, CLEARANCE_BANDS } from "../lib/rules.js";
import { createApp } from "../server.js";
import * as core from "../scan-connector/core.js";

const clock = () => Date.parse("2027-01-01T12:00:00Z");
const fresh = () => openStore(":memory:", clock);
const H = "store,sku,name,price,clearance,status,penny,observedAt,stockQty,stockSource,stockLocationId\n";
const row = (o) => { const r = { store: "3844", sku: "1099000001", name: "Test", price: "100", clearance: "40", status: "CLEARANCE", penny: "false", at: "2027-01-01T10:00:00Z", stock: "", ss: "", sl: "", ...o }; return [r.store, r.sku, r.name, r.price, r.clearance, r.status, r.penny, r.at, r.stock, r.ss, r.sl].join(",") + "\n"; };
const get = (s, store, sku) => s.state().items.find((i) => i.store === store && i.sku === sku);
const counts = (s) => ["items", "observations", "products", "imports"].map((t) => s.db.prepare(`SELECT count(*) n FROM ${t}`).get().n).join();

test("the four named SKUs at Milford", () => {
  const s = fresh(), g = (k) => get(s, "3844", k);
  assert.deepEqual([g("1010206761").band, g("1010206761").label, g("1010206761").score], ["penny", "confirmed", 100]);
  const paige = g("1014896259"); assert.deepEqual([paige.band, paige.signal, paige.label], ["penny", "fingerprint", null]); assert.ok(paige.score <= 90 && !paige.archive.length);
  assert.deepEqual([g("1012594747").band, g("1012594747").score, g("1012594747").archive], ["not_penny", 5, ["rang normal"]]);
  const k = g("1012612078"); assert.deepEqual([k.band, k.verified, k.pct, k.reported, k.resale], ["unverified", false, null, 3725, null]);
});
test("every verified clearance price traces to a dated row, sample of 20 printed", () => {
  const s = fresh(), items = s.state().items.filter((i) => CLEARANCE_BANDS.includes(i.band));
  const ledger = JSON.parse(readFileSync(new URL("../data/source/ledger.json", import.meta.url)));
  const idx = new Set(ledger.map((r) => [r.store, r.sku, r.was, r.now, r.src].join("|")));
  for (const r of parseCsv(readFileSync(new URL("../data/" + SEED_SCAN, import.meta.url), "utf8")).rows) idx.add([r.store, r.sku, toCents(r.price), toCents(r.clearance), SEED_SCAN].join("|"));
  for (const i of items) {
    assert.ok(idx.has([i.store, i.sku, i.was, i.now, i.priceSource].join("|")), `${i.store} ${i.sku} has no source row`);
    assert.equal(i.pct, Number(((BigInt(i.was) - BigInt(i.now)) * 100n) / BigInt(i.was)));
    assert.ok(i.pct >= 50 && i.pct < 100);
  }
  const step = Math.floor(items.length / 20);
  for (let n = 0; n < 20; n++) { const i = items[n * step]; console.log(`trace ${i.store} ${i.sku} was ${i.was} now ${i.now} = ${i.pct}% from ${i.priceSource} ${i.priceAt}`); }
  console.log(`${items.length} verified clearance rows traced, 0 errors`);
});
test("nothing outside a verified pair carries a percent", () => {
  for (const i of fresh().state().items) if (i.pct != null) assert.ok(i.verified && i.priceSource && i.priceAt);
});
test("import rejects unusable files and changes nothing", () => {
  const s = fresh(), before = counts(s);
  for (const [text, re] of [["", /empty/], [H, /header but no rows/], ["a,b\n1,2\n", /Missing columns/], [H + row({ at: "" }), /no scan time/], [H + row({ at: "2027-02-01T00:00:00Z" }), /future/], [H + row({ clearance: "0.00" }), /\$0\.00/], [H + row({ store: "0121" }), /not one of your stores/], [H + row({ clearance: "120" }), /above the regular/], [H + '"broken', /damaged/]]) assert.throws(() => s.import("x.csv", text), re);
  assert.equal(counts(s), before);
});
test("import classifies, keeps the newest repeat and refuses the same file", () => {
  const s = fresh(), text = H + row({}) + row({ clearance: "30", at: "2027-01-01T11:00:00Z" }) + row({ sku: "1099000002", clearance: "", penny: "true" }) + row({ sku: "1099000003", clearance: "60" }) + row({ sku: "1099000004", clearance: "0.01" }) + row({ sku: "1099000005", clearance: "", penny: "false" });
  const r = s.import("a.csv", text);
  assert.deepEqual([r.added, r.penny, r.clearance50, r.clearance75, r.priceGone, r.notDeals, r.duplicates], [4, 3, 1, 0, 0, 1, 1]);
  assert.equal(get(s, "3844", "1099000001").now, 3000); assert.equal(get(s, "3844", "1099000001").pct, 70);
  const before = counts(s); assert.throws(() => s.import("renamed.csv", text), /already imported/); assert.equal(counts(s), before);
});
test("a later regular price retires a lead, an older file does not overwrite", () => {
  const s = fresh();
  s.import("a.csv", H + row({ sku: "1014896259", price: "165", clearance: "", status: "ACTIVE" }));
  assert.equal(get(s, "3844", "1014896259").band, "none");
  const r = s.import("b.csv", H + row({ sku: "1014896259", price: "165", clearance: "20", at: "2026-12-29T00:00:00Z" }));
  assert.equal(r.older, 1); assert.equal(get(s, "3844", "1014896259").signal, "normal");
});
test("was and now always come from the same row", () => {
  const s = fresh(); s.import("a.csv", H + row({}));
  s.import("b.csv", H + row({ price: "", clearance: "20", at: "2027-01-01T11:30:00Z" }));
  const i = get(s, "3844", "1099000001"); assert.deepEqual([i.was, i.verified, i.pct, i.band], [null, false, null, "unverified"]);
});
test("a failed write undoes the whole file", async () => {
  const { importCsv } = await import("../lib/importer.js"); const s = fresh(), before = counts(s);
  assert.throws(() => importCsv(s.db, { filename: "f.csv", text: H + row({}) + row({ sku: "1099000009" }), nowMs: clock(), fault: (db) => db.exec("DELETE FROM items WHERE sku='1099000009'") }), /undone/);
  assert.equal(counts(s), before);
});
test("stock shows only when it belongs to this store", () => {
  const s = fresh(), st = { stock: "4", ss: "pickup_anchor" };
  s.import("a.csv", H + row({ ...st, sl: "3844" }) + row({ sku: "1099000002", ...st, sl: "3812" }) + row({ sku: "1099000003", stock: "527", ss: "pickup_anchor", sl: "3844" }) + row({ sku: "1099000004", stock: "4" }));
  assert.deepEqual(["1", "2", "3", "4"].map((n) => get(s, "3844", "109900000" + n).stock), [4, null, null, null]);
});
test("labels keep the score they were made at, and undo", () => {
  const s = fresh(), score = get(s, "3844", "1014896259").score;
  assert.throws(() => s.label({ store: "3844", sku: "1014896259", type: "rang_normal", price: "abc" }), /price/);
  const { id } = s.label({ store: "3844", sku: "1014896259", type: "rang_normal", price: "165.00" });
  assert.equal(s.state().calibration.scored, 1); assert.equal(s.db.prepare("SELECT score FROM labels WHERE id=?").get(id).score, score);
  assert.equal(get(s, "3844", "1014896259").score, 5); const other = s.state().items.find((i) => i.sku === "1014896259" && i.store !== "3844" && i.signal === "fingerprint"); assert.ok(other.score > 30 && other.band === "penny", "other stores keep their own status");
  s.undo({ kind: "label", id }); assert.equal(get(s, "3844", "1014896259").score, score);
});
test("sales move estimates", () => {
  const s = fresh(); s.sale({ sku: "1014896259", sold: "61", qty: 1 });
  assert.equal(get(s, "3844", "1014896259").resale.price, 6100);
  assert.throws(() => s.sale({ sku: "1014896259", sold: "0" }));
});
test("route uses three stores, counts match the Hunt list", () => {
  const st = fresh().state(), r = st.route; assert.equal(r.stops.length, 3);
  for (const x of r.stops) assert.equal(x.hunt, st.items.filter((i) => i.store === x.store && i.band === "penny" && i.label !== "confirmed" && !i.archive.length && i.resale.profit > 0).length);
  assert.equal(r.wins, 5);
});
test("photos on disk are the ones claimed, and no exact photo is shared except one known pair", () => {
  const dir = new URL("../public/products/", import.meta.url), s = fresh().state(), seen = new Map(), twins = [];
  for (const f of readdirSync(dir)) { const h = createHash("sha256").update(readFileSync(new URL(f, dir))).digest("hex"); if (seen.has(h)) twins.push([seen.get(h), f]); seen.set(h, f); }
  assert.deepEqual(twins, [["1005492729.jpg", "1008088959.jpg"]]);
  for (const p of Object.values(s.products)) if (p.photo.startsWith("products/")) assert.ok(readdirSync(dir).includes(p.photo.slice(9)));
});
test("server refuses other sites and bad uploads, serves the phone copy", async () => {
  const app = createApp({ dataDir: mkdtempSync(join(tmpdir(), "ps-")), clock }); await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
  const port = app.server.address().port, u = `http://127.0.0.1:${port}`, post = (p, body, h = {}) => fetch(u + p, { method: "POST", body, headers: { "x-pennyscope": "1", ...h } });
  const host = await new Promise((r) => request({ port, path: "/api/state", headers: { host: "evil.example" } }, (x) => { x.resume(); r(x.statusCode); }).end());
  assert.equal(host, 403);
  assert.equal((await fetch(u + "/api/label", { method: "POST", body: "{}" })).status, 403);
  assert.equal((await post("/api/label", "{}", { origin: "https://evil.example" })).status, 403);
  assert.equal((await post("/api/photo?sku=1014896259", "<script>")).status, 400);
  assert.equal((await post("/api/photo?sku=..%2Fx", "x")).status, 400);
  for (const p of ["/products/..%2f..%2fserver.js", "/photos/../pennyscope.db", "/server.js", "/userdata/pennyscope.db"]) assert.equal((await fetch(u + p)).status, 404, p);
  const phone = await (await fetch(u + "/phone.html")).text(); assert.ok(phone.includes("window.__STATE__") && !phone.includes('src="app.js"'));
  const bad = await post("/api/import", H); assert.equal(bad.status, 400); assert.match((await bad.json()).error, /no rows/);
  app.server.close(); app.store.close();
});
test("scanner rules agree with the app", () => {
  const r = (price, clearance) => ({ price, clearance, status: "CLEARANCE" });
  assert.equal(core.bandOf(r(100, 50.04)), "clearance_under_50"); assert.equal(core.bandOf(r(100, 50)), "clearance_50_74"); assert.equal(core.bandOf(r(100, 25.01)), "clearance_50_74"); assert.equal(core.bandOf(r(100, 25)), "clearance_75_plus");
  assert.equal(core.pctOff(r(135.38, 0.01)), 99);
  assert.deepEqual(["confirmed", "associate_cent", "associate_not_found", "tag_price", "rang_normal"].map(core.labelOutcome), ["hit", "excluded", "excluded", "excluded", "miss"]);
});
test("no em dashes reach the screen or the code people read", () => {
  assert.ok(!/[\u2013\u2014]/.test(JSON.stringify(fresh().state().items)));
  for (const f of ["public/app.js", "public/index.html", "public/app.css", "scan-connector/popup.html", "scan-connector/popup.js", "scan-connector/background.js"]) assert.ok(!/[\u2013\u2014]/.test(readFileSync(new URL("../" + f, import.meta.url), "utf8")), f);
});
