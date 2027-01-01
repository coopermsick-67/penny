import test from "node:test";
import assert from "node:assert/strict";
import * as R from "../lib/rules.js";
import { learnFromSales, resaleEstimate, FEE_PCT } from "../lib/resale.js";
import { parseCsv, toCsv } from "../lib/csv.js";

const now = Date.parse("2027-01-01T12:00:00Z"), ctx = { pennyElsewhere: 0 };
const base = { signal: "fingerprint", was: 16500, now: null, verified: false, reported: null, label: null, aisle: "10/009", exact: true, stock: null, lastSeen: "2026-12-31T20:00:00Z", name: "Faucet" };

test("percent off is floored from cents and never reaches 100", () => {
  assert.equal(R.pctOff(13538, 1), 99);
  assert.equal(R.pctOff(10000, 5004), 49);
  assert.equal(R.atLeastOff(10000, 5004, 50), false);
  assert.equal(R.atLeastOff(10000, 5000, 50), true);
  assert.equal(R.atLeastOff(9999, 2500, 75), false);
  for (const [w, n] of [[0, 5], [100, 100], [100, 0], [100, 200], [null, 5]]) assert.equal(R.pctOff(w, n), null);
});
test("prices parse strictly", () => {
  assert.equal(R.toCents("1,299.00"), 129900); assert.equal(R.toCents("$18.03"), 1803); assert.equal(R.toCents(""), null);
  for (const bad of ["abc", "-5", "1.999", "1e3"]) assert.ok(Number.isNaN(R.toCents(bad)), bad);
});
test("bands", () => {
  const v = (was, n) => R.bandOf({ ...base, signal: "clearance", verified: true, was, now: n });
  assert.deepEqual([v(2247, 30), v(9997, 100), v(10000, 2500), v(10000, 2501), v(10000, 5000), v(10000, 5001)], ["under1", "dollar", "c75", "c50", "c50", "none"]);
  assert.equal(R.bandOf(base), "penny");
  assert.equal(R.bandOf({ ...base, label: "rang_normal" }), "not_penny");
  assert.equal(R.bandOf({ ...base, signal: "elsewhere", reported: 3725 }), "unverified");
  assert.deepEqual(R.bandsOf({ ...base, signal: "clearance", verified: true, was: 8997, now: 80 }), ["under1", "dollar", "c75"]);
});
test("100 only when confirmed here, 90 cap otherwise, rang normal is 5", () => {
  const best = { pennyElsewhere: 9, confirmedElsewhere: true, hadClearancePrice: true };
  assert.equal(R.pennyScore({ ...base, signal: "cent", stock: 5, label: "associate_cent" }, best, now).score, 90);
  assert.equal(R.pennyScore({ ...base, label: "confirmed" }, ctx, now).score, 100);
  assert.equal(R.pennyScore({ ...base, label: "rang_normal" }, best, now).score, 5);
  assert.ok(R.pennyScore({ ...base, label: "not_found" }, best, now).score <= 15);
});
test("archive rules", () => {
  const a = (o, s = 80) => R.archiveReasons({ ...base, ...o }, s, now);
  assert.deepEqual(a({}), []); assert.deepEqual(a({ lastSeen: "2026-12-20" }), ["stale"]); assert.deepEqual(a({ was: 1999 }), ["low retail"]);
  assert.deepEqual(a({ label: "pulled" }), ["pulled"]); assert.deepEqual(a({}, 20), ["low score"]); assert.deepEqual(a({ label: "confirmed", lastSeen: null }, 100), []);
});
test("aisle is exact only with aisle and bay", () => {
  assert.equal(R.locationOf(base).text, "EXACT Aisle 10, Bay 9");
  assert.equal(R.locationOf({ aisle: "43/014", exact: false }).text, "SEARCH near Aisle 43, Bay 14");
  assert.equal(R.locationOf({ aisle: "", exact: true }).text, "SEARCH");
  assert.equal(R.locationOf({ aisle: "RT/008", exact: true }).text, "EXACT Racetrack, Bay 8");
});
test("calibration counts register scans only and needs 30", () => {
  const l = (type, n) => Array(n).fill({ type, score: 70 });
  const c = R.calibration([...l("confirmed", 10), ...l("rang_normal", 19), ...l("associate_cent", 9), ...l("not_found", 9), ...l("tag_price", 9)]);
  assert.deepEqual([c.scored, c.measured, c.hits, c.misses], [29, false, 10, 19]);
  assert.equal(R.calibration(l("confirmed", 30)).measured, true);
  assert.equal(R.calibration(Array(40).fill({ type: "confirmed", score: null })).measured, false);
});
test("resale arithmetic and sale learning", () => {
  const sales = [{ sku: "1", category: "Tools", retail: 10000, sold: 3000, qty: 1 }, { sku: "1", category: "Tools", retail: 10000, sold: 5000, qty: 2 }];
  const own = resaleEstimate({ sku: "1", name: "DeWalt drill", retail: 10000, buy: 1000 }, learnFromSales(sales), 1);
  assert.equal(own.price, 5000); assert.equal(own.profit, 5000 - 5000 * FEE_PCT / 100 - 1000); assert.ok(own.soldBased);
  const none = learnFromSales([]);
  assert.ok(resaleEstimate({ sku: "2", name: "DeWalt drill", retail: 10000, buy: 1000 }, learnFromSales(sales), 1).price < resaleEstimate({ sku: "2", name: "DeWalt drill", retail: 10000, buy: 1000 }, none, 1).price);
  assert.equal(resaleEstimate({ sku: "2", name: "x", retail: null, buy: 1 }, none, 1), null);
  assert.ok(resaleEstimate({ sku: "2", name: "drill", retail: 10000, buy: 9000 }, none, 1).score <= 20);
});
test("csv quotes, damage and formula safety", () => {
  assert.deepEqual(parseCsv('a,b\r\n"x, ""y""","1\n2"\r\n').rows, [{ a: 'x, "y"', b: "1\n2" }]);
  assert.throws(() => parseCsv('a\n"x'));
  assert.equal(toCsv(["a"], [{ a: "=1+1" }]), "a\n'=1+1\n");
});
