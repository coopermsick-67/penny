import test from "node:test";
import assert from "node:assert/strict";
import { addMark, dropsOf, clueOf, addClues, huntSkus, isLead } from "../penny.js";
import { stageOf, classifyTransition } from "../core.js";
const now = Date.parse("2027-01-02T12:00:00Z"), ago = d => new Date(now - d * 86400000).toISOString();
const row = o => ({ retailer: "homedepot", store: "3844", sku: "873577", name: "Lamp", price: 80, clearance: null, status: "ACTIVE", stockQty: null, pickupQty: null, availability: "unknown", observedAt: ago(0), ...o });
const stock = n => ({ stockQty: n, pickupQty: n, stockSource: "pickup_anchor", stockLocationId: "3844", availability: n ? "in_stock" : "out_of_stock" });

test("full price after a deep markdown is a trail, an ordinary price is not", () => {
  assert.equal(stageOf(row({ lastClearance: 20 })), "left_list");
  assert.equal(stageOf(row({ lastClearance: 60 })), "normal");
  assert.equal(stageOf(row({})), "normal");
  assert.equal(stageOf(row({ lastClearance: 20, status: "CLEARANCE" })), "price_gone");
  assert.equal(stageOf(row({ price: 20, lastClearance: 20 })), "normal", "the markdown simply became the price");
  const prev = { ...row({ clearance: 20 }), stage: "75" };
  assert.equal(classifyTransition(prev, row({ ...stock(3) })).type, "left_list");
  assert.equal(classifyTransition(prev, row({ ...stock(0) })).isNew, false, "a sold-out item is no alert");
  assert.equal(classifyTransition({ ...row({ lastClearance: 20 }), stage: "left_list" }, row({ lastClearance: 20, ...stock(3) })).isNew, false, "no second alert");
});
test("markdown history keeps each different price", () => {
  let prev = null;
  for (const [d, c] of [[60, 40], [50, 40], [30, 20], [10, 8], [1, null]]) { const r = row({ clearance: c, observedAt: ago(d) }); prev = { ...r, marks: addMark(prev, r) }; }
  assert.deepEqual(prev.marks.map(m => m[1]), [40, 20, 8]); assert.equal(dropsOf(prev.marks), 2);
  assert.deepEqual(addMark({ clearance: 9, observedAt: ago(3) }, row({ clearance: 5 })).map(m => m[1]), [9, 5], "older saved rows start with what they had");
});
test("clues add up, and sold-out or still-priced items are not called leads", () => {
  const gone = row({ lastClearance: 8, ...stock(2), marks: [[ago(60), 40], [ago(30), 20], [ago(9), 8]] });
  const full = clueOf(gone, { now, others: 2, reportedDay: "2026-12-30" }), plain = clueOf(row({ lastClearance: 30, ...stock(0) }), { now });
  assert.ok(full.clue > 80 && full.clue <= 95); assert.match(full.clues.join(), /90% off.*2 still on the shelf.*2 other stores.*2026-12-30/); assert.ok(plain.clue < 30);
  assert.equal(isLead({ ...gone, ...full }), true); assert.equal(isLead({ ...row({ lastClearance: 30 }), ...plain }), false);
  assert.ok(clueOf(row({ clearance: 0.8, ...stock(9), marks: gone.marks }), { now, others: 3, reportedDay: "", confirmedElsewhere: true }).clue < 50);
  assert.equal(clueOf(row({}), { now }).clue, 0);
  assert.equal(clueOf(gone, { now, feedback: "confirmed" }).clue, 99); assert.ok(clueOf(gone, { now, feedback: "rang_normal" }).clue < 5); assert.ok(clueOf(gone, { now, feedback: "not_found" }).clue <= 15);
});
test("other stores, reports and register checks reach the right rows", () => {
  const a = row({ lastClearance: 8 }), b = row({ store: "3812", lastClearance: 8, ...stock(1), stockLocationId: "3812" }), c = row({ store: "3832", sku: "111111", clearance: 10 });
  addClues([a, b, c], { now, lists: [{ key: "homedepot|873577", day: "2026-12-30" }, { key: "homedepot|111111", day: "2026-08-01" }], feedback: { "3812|873577": { type: "confirmed", at: ago(2) } } });
  assert.match(a.clues.join(), /1 other store.*reported.*confirmed it at another/); assert.equal(b.clue, 99); assert.doesNotMatch(c.clues.join(), /reported/);
});
test("each store is asked about its own trails first, then about other stores' finds", () => {
  const rows = [row({ sku: "100001", lastClearance: 30 }), row({ sku: "100002", lastClearance: 4 }), row({ sku: "100003", clearance: 30 }), row({ sku: "100004", lastClearance: 4 }),
    row({ store: "3812", sku: "200001", lastClearance: 8, ...stock(2), stockLocationId: "3812" }), row({ store: "3812", sku: "200002", lastClearance: 8 }), row({ store: "3812", sku: "200003", price: 50 }), row({ store: "L1664", retailer: "lowes", sku: "515933", clearance: 0.02 })];
  const feedback = { "3812|200003": { type: "confirmed" }, "3844|100004": { type: "rang_normal" } };
  assert.deepEqual(huntSkus(rows, "3844", { feedback }), ["100002", "100001", "200003", "200001"]);
  assert.deepEqual(huntSkus(rows, "3844", { feedback, skip: new Set(["100002"]), cap: 2 }), ["100001", "200003"]);
});
