import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyTransition, scoreRow, scoreRows, stageOf, rowsToCsv, CSV_HEADER,
  notificationSummary, nextDaily, nextWeekly, nextWatch, schedulePlan,
  DEFAULT_SETTINGS, parseSkuText, locationLabel, compareAisleBay, categoryOf,
  isHotRow, registerEstimate
} from "../core.js";

const base = { store: "3844", sku: "1010206761", name: "Moen Doherty Faucet", price: 135.38,
  clearance: null, status: "ACTIVE", penny: false, aisle: "37/014", stockQty: 2,
  stockSource: "pickup_anchor", availability: "in_stock", observedAt: new Date().toISOString() };

test("new penny fingerprint alerts", () => {
  const prev = { ...base, stage: "normal" };
  const curr = { ...base, status: "CLEARANCE", penny: true, deliveryFulfillable: true };
  const t = classifyTransition(prev, curr);
  assert.equal(t.isNew, true);
  assert.equal(t.type, "new_penny_fingerprint");
});

test("refreshed penny fingerprint stays silent", () => {
  const prev = { ...base, status: "CLEARANCE", penny: true, stage: "penny" };
  const curr = { ...base, status: "CLEARANCE", penny: true };
  assert.equal(classifyTransition(prev, curr).isNew, false);
});

test("price gone transition alerts", () => {
  const prev = { ...base, status: "CLEARANCE", clearance: 37.12, stage: "75" };
  const curr = { ...base, status: "CLEARANCE", clearance: null, penny: false };
  const t = classifyTransition(prev, curr);
  assert.equal(t.isNew, true);
  assert.equal(t.type, "price_gone");
});

test("stage deepen to .03 alerts, same price does not", () => {
  const prev = { ...base, price: 100, status: "CLEARANCE", clearance: 25.06, stage: "75" };
  const curr = { ...base, price: 100, status: "CLEARANCE", clearance: 10.03 };
  assert.equal(classifyTransition(prev, curr).type, "stage_deepen_0203");
  const same = { ...base, price: 100, status: "CLEARANCE", clearance: 10.03, stage: "90" };
  assert.equal(classifyTransition(same, { ...same }).isNew, false);
});

test("fifty plus under two alerts once", () => {
  const prev = { ...base, price: 99, status: "CLEARANCE", clearance: 9.9, stage: "90" };
  const curr = { ...base, price: 99, status: "CLEARANCE", clearance: 1.2 };
  assert.equal(classifyTransition(prev, curr).type, "fifty_plus_under2");
  assert.equal(classifyTransition({ ...curr, stage: "dollar" }, curr).isNew, false);
});

test("no change stays silent and zero finds make no notification", () => {
  const prev = { ...base, stage: "normal" };
  assert.equal(classifyTransition(prev, { ...base }).isNew, false);
  assert.equal(notificationSummary([], {}), null);
});

test("conflict and invalid data go to review, never alert", () => {
  const prev = { ...base, stage: "normal" };
  const conflict = { ...base, status: "CLEARANCE", penny: true, conflict: true };
  assert.equal(classifyTransition(prev, conflict).type, "review");
  assert.equal(classifyTransition(prev, conflict).isNew, false);
  const invalid = { ...base, price: -5, status: "CLEARANCE", penny: true };
  assert.equal(stageOf(invalid), "review");
  const inactive = { ...base, status: "INACTIVE", penny: true };
  assert.equal(stageOf(inactive), "review");
});

test("first sighting penny alerts, first sighting normal does not", () => {
  assert.equal(classifyTransition(null, { ...base, status: "CLEARANCE", penny: true }).isNew, true);
  assert.equal(classifyTransition(null, { ...base }).isNew, false);
});

test("scoring caps: unconfirmed max 90, confirmed 100, rang normal 5", () => {
  const penny = { ...base, status: "CLEARANCE", penny: true, deliveryFulfillable: true };
  const s = scoreRow(penny, { otherPenny: 5 });
  assert.ok(s.score <= 90);
  assert.equal(scoreRow(penny, { feedback: "confirmed" }).score, 100);
  assert.equal(scoreRow(penny, { feedback: "rang_normal" }).score, 5);
  assert.ok(scoreRow(penny, { feedback: "not_found" }).score <= 15);
  assert.ok(Number.isInteger(s.score));
});

test("shown clearance at $2 or more caps score at 65", () => {
  const row = { ...base, price: 200, status: "CLEARANCE", clearance: 10.03 };
  assert.ok(scoreRow(row, { otherPenny: 3 }).score <= 65);
});

test("scoreRows applies feedback per store only", () => {
  const rows = [
    { ...base, status: "CLEARANCE", penny: true },
    { ...base, store: "3812", status: "CLEARANCE", penny: true }
  ];
  scoreRows(rows, { "3844|1010206761": { type: "rang_normal" } });
  assert.equal(rows[0].score, 5);
  assert.ok(rows[1].score > 5);
});

test("location labels never invent aisle or bay", () => {
  assert.equal(locationLabel({ aisle: "37/014" }), "EXACT Aisle 37 Bay 014");
  assert.equal(locationLabel({ aisle: "" }), "SEARCH");
  assert.equal(locationLabel({ aisle: "37/" }), "SEARCH");
  assert.equal(locationLabel({}), "SEARCH");
});

test("aisle then bay sort, SEARCH last", () => {
  const rows = [
    { sku: "1", aisle: "" },
    { sku: "2", aisle: "37/014" },
    { sku: "3", aisle: "10/009" },
    { sku: "4", aisle: "37/002" },
    { sku: "5", aisle: "RT/008" }
  ];
  assert.deepEqual([...rows].sort(compareAisleBay).map(r => r.sku), ["3", "4", "2", "5", "1"]);
});

test("category and hot rules flag faucets and lights on clearance", () => {
  assert.equal(categoryOf("Glacier Bay Kitchen Faucet"), "faucet");
  assert.equal(categoryOf("Hampton Bay Pendant Light"), "light");
  assert.equal(isHotRow({ ...base, status: "CLEARANCE", clearance: 40 }), true);
  assert.equal(isHotRow({ ...base, name: "Plain Box", status: "ACTIVE", clearance: null }), false);
});

test("register estimate separates fingerprint from confirmation", () => {
  const penny = { ...base, status: "CLEARANCE", penny: true };
  assert.match(registerEstimate(penny), /Possible penny/);
  assert.match(registerEstimate(penny, "confirmed"), /Register confirmed/);
  const stale = { ...penny, observedAt: new Date(Date.now() - 48 * 3600000).toISOString() };
  assert.match(registerEstimate(stale), /over 24 hours/);
});

test("csv keeps v5 header first and quotes names", () => {
  const csv = rowsToCsv([{ ...base, name: 'Faucet, "Chrome"', status: "CLEARANCE", penny: true }]);
  const lines = csv.trim().split("\n");
  assert.equal(lines[0], CSV_HEADER);
  assert.ok(lines[0].startsWith("store,sku,itemId,name,price,clearance,status,penny,aisle"));
  assert.match(lines[1], /"Faucet, ""Chrome"""/);
});

test("schedule math: daily, weekly, watch slots", () => {
  const wed = new Date(2026, 11, 30, 18, 0, 0);
  assert.equal(nextDaily("07:00", wed).getDate(), 31);
  assert.equal(nextDaily("22:00", wed).getDate(), 30);
  const sun = nextWeekly(0, "22:00", wed);
  assert.equal(sun.getDay(), 0);
  assert.ok(sun > wed);
  const mon = nextWeekly(1, "05:30", wed);
  assert.equal(mon.getDay(), 1);
  const watch = nextWatch(DEFAULT_SETTINGS, wed);
  assert.equal(watch.getHours(), 21);
  const plan = schedulePlan(DEFAULT_SETTINGS, wed);
  assert.deepEqual(plan.map(p => p.alarm), ["clearance", "lowes", "deep-sun", "deep-mon", "morning", "watch"]);
});

test("import parsing cleans dashes and dedupes", () => {
  const parsed = parseSkuText("1014-896-259\n1014896259\n1000206761,326123456\njunk");
  assert.deepEqual(parsed.skus, ["1014896259", "1000206761"]);
  assert.equal(parsed.map["1000206761"], "326123456");
});

test("notification summary groups stores and names top item", () => {
  const finds = [
    { ...base, score: 82 },
    { ...base, store: "3812", sku: "1007212038", name: "Pendant Light", score: 70 }
  ];
  const summary = notificationSummary(finds, { "3844": "Milford", "3812": "Beechmont" });
  assert.match(summary.title, /2 new clearance or penny leads/);
  assert.match(summary.message, /Milford 1/);
  assert.match(summary.message, /Scan decides/);
});

import {
  sanitizeSettings, storeHasPricedState, staleBaselineDays, overdueAlarm,
  enqueueRun, dequeueRun, pruneSelection, displayStock
} from "../core.js";

test("penny fingerprint upgrading to 1 cent alerts even under $50 retail", () => {
  const prev = { ...base, price: 30, status: "CLEARANCE", penny: true, stage: "penny" };
  const curr = { ...base, price: 30, status: "CLEARANCE", penny: false, clearance: 0.01 };
  const t = classifyTransition(prev, curr);
  assert.equal(t.isNew, true);
  assert.equal(t.type, "new_cent");
  assert.equal(classifyTransition({ ...curr, stage: "cent" }, curr).isNew, false);
});

test("same .03 ending cheaper does not re-alert, rank deepen does", () => {
  const prev = { ...base, price: 100, status: "CLEARANCE", clearance: 10.03, stage: "90" };
  assert.equal(classifyTransition(prev, { ...prev, clearance: 5.03 }).isNew, false);
  const shallow = { ...base, price: 100, status: "CLEARANCE", clearance: 30.03, stage: "50" };
  assert.equal(classifyTransition(shallow, { ...shallow, clearance: 10.03 }).type, "stage_deepen_0203");
});

test("shown $0 clearance and clearance above retail are review, never alerts", () => {
  const zero = { ...base, price: 100, status: "CLEARANCE", clearance: 0 };
  assert.equal(stageOf(zero), "review");
  assert.equal(classifyTransition(null, zero).isNew, false);
  const above = { ...base, price: 100, status: "CLEARANCE", clearance: 150 };
  assert.equal(stageOf(above), "review");
});

test("penny flag with a shown clearance price is not a fingerprint", () => {
  const row = { ...base, price: 100, status: "CLEARANCE", penny: true, clearance: 37.12 };
  assert.equal(stageOf(row), "review");
});

test("suspect aggregate stock is unknown in score, display, and CSV", () => {
  const row = { ...base, status: "CLEARANCE", penny: true, stockQty: 999, pickupQty: 999,
    stockSource: "suspect_online_aggregate" };
  assert.equal(displayStock(row), null);
  assert.ok(!scoreRow(row).reasons.includes("store stock reported 999"));
  const cells = rowsToCsv([{ ...row }]).trim().split("\n")[1].split(",");
  assert.equal(cells[9], "");
  assert.equal(cells[10], "");
});

test("named area location is exact but never a numbered aisle", () => {
  assert.equal(locationLabel({ aisle: "FS/F1" }), "EXACT Area FS Bay F1 (no numbered aisle)");
  assert.equal(locationLabel({ aisle: "RT/008" }), "EXACT Area RT Bay 008 (no numbered aisle)");
});

test("category catches showerhead and desk lamp", () => {
  assert.equal(categoryOf("Moen Showerhead Chrome"), "faucet");
  assert.equal(categoryOf("LED Desk Lamp"), "light");
  assert.equal(categoryOf("Lightweight Drill"), "");
});

test("sanitizeSettings clamps bad values and drops unknown stores", () => {
  const s = sanitizeSettings({
    concurrency: 99, watchEveryHours: 0, watchCap: 5, deepLookupCap: -4,
    morningTime: "25:99", morningScope: "everything",
    enabledStores: ["3844", "3844", "9999"], radiusPreset: "25"
  }, ["3844", "3812"]);
  assert.equal(s.concurrency, 6);
  assert.equal(s.watchEveryHours, 1);
  assert.equal(s.watchCap, 50);
  assert.equal(s.deepLookupCap, 0);
  assert.equal(s.morningTime, "07:00");
  assert.equal(s.morningScope, "full");
  assert.deepEqual(s.enabledStores, ["3844"]);
  assert.equal("radiusPreset" in s, false);
});

test("watch window crossing midnight schedules slots", () => {
  const settings = { ...DEFAULT_SETTINGS, watchStart: "21:00", watchEnd: "03:00", watchEveryHours: 3 };
  const evening = new Date(2026, 11, 30, 20, 0, 0);
  assert.equal(nextWatch(settings, evening).getHours(), 21);
  const late = new Date(2026, 11, 30, 23, 30, 0);
  const next = nextWatch(settings, late);
  assert.equal(next.getDate(), 31);
  assert.equal(next.getHours(), 0);
});

test("baseline store detection ignores aisle-only state", () => {
  const rows = [{ store: "3844", status: "AISLEBAY" }, { store: "3812", status: "ACTIVE" }];
  assert.equal(storeHasPricedState(rows, "3844"), false);
  assert.equal(storeHasPricedState(rows, "3812"), true);
  assert.equal(storeHasPricedState(rows, "3832"), false);
});

test("stale baseline days only past threshold", () => {
  const now = Date.parse("2026-12-31T12:00:00Z");
  assert.equal(staleBaselineDays("2026-12-30T12:00:00Z", now), null);
  assert.equal(staleBaselineDays("2026-12-20T12:00:00Z", now), 11);
  assert.equal(staleBaselineDays("", now), null);
});

test("overdue alarm picks deep over morning over watch", () => {
  const now = 1000000;
  const alarms = [
    { name: "watch", scheduledTime: now - 1000 },
    { name: "morning", scheduledTime: now - 2000 },
    { name: "deep-sun", scheduledTime: now - 3000 },
    { name: "deep-mon", scheduledTime: now + 5000 }
  ];
  assert.equal(overdueAlarm(alarms, now).type, "deep");
  assert.equal(overdueAlarm([{ name: "watch", scheduledTime: now + 1 }], now), null);
});

test("run queue dedupes and orders deep first", () => {
  let q = enqueueRun([], "watch");
  q = enqueueRun(q, "deep");
  q = enqueueRun(q, "watch");
  assert.deepEqual(q, ["deep", "watch"]);
  const { type, rest } = dequeueRun(q);
  assert.equal(type, "deep");
  assert.deepEqual(rest, ["watch"]);
  assert.equal(dequeueRun([]).type, null);
});

test("prune keeps unseen finds and newest 200 runs", () => {
  const now = Date.parse("2026-12-31T00:00:00Z");
  const finds = [
    { id: 1, seen: true, foundAt: "2026-08-01T00:00:00Z" },
    { id: 2, seen: false, foundAt: "2026-08-01T00:00:00Z" },
    { id: 3, seen: true, foundAt: "2026-12-30T00:00:00Z" }
  ];
  const runs = Array.from({ length: 205 }, (_, i) => ({
    id: "run-" + i, finishedAt: new Date(now - i * 3600000).toISOString()
  }));
  const sel = pruneSelection(finds, runs, now);
  assert.deepEqual(sel.findIds, [1]);
  assert.equal(sel.runIds.length, 5);
  assert.ok(!sel.runIds.includes("run-0"));
});

test("notification summary carries stale baseline warning", () => {
  const summary = notificationSummary([{ ...base, score: 82 }], { "3844": "Milford" }, { staleDays: 11 });
  assert.match(summary.message, /Baseline was 11 days old/);
});
