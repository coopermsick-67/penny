import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { collectSweep, sweepPlan, sweepSnapshot, vanished, parseProduct, navFor } from "../sweep.js";
import { stageOf, pctOff, classifyTransition, sanitizeSettings, resumeAt, cleanSiteUrl, schedulePlan, scoreRows } from "../core.js";
import { readPage, normalizeEntry, rowsFromState, rowsFromCards, isTwoCent, worthKeeping, cleanSource, pageUrl, price } from "../lowes.js";
import { parsePennyText, mergeLists, activeEntries, pennyBoard, STARTER, findDay } from "../lists.js";

const live = JSON.parse(readFileSync(new URL("./clearance-3844.json", import.meta.url)));
const rows = collectSweep(live.products, 24, "3844", "2027-01-02T12:00:00Z").rows;
const by = sku => rows.find(r => r.sku === sku);

test("live clearance page: every product parses with its store shelf count", () => {
  assert.equal(rows.length, 24);
  assert.equal(by("1015475504").stockQty, 84);           // shelf, not the 2,240 at the warehouse
  assert.equal(by("1006603236").stockQty, 0);            // 1 unit at store 3813 is not stock here
  assert.equal(by("1009837121").stockQty, null);         // an online location using this store's number
});
test("markdowns use the original price", () => {
  assert.equal(by("1015475504").price, 199);
  assert.equal(pctOff(by("1015475504")), 50);
  assert.equal(pctOff(by("977115")), 75);
  assert.equal(stageOf(by("977115")), "75");
  assert.equal(stageOf(by("1005067396")), "50"); // $22.74 of $45.47 is 49.99 percent
});
test("ship-to-home clearance items without a price are not penny leads", () => {
  const missing = rows.filter(r => r.clearance == null);
  assert.equal(missing.length, 4);
  for (const r of missing) { assert.equal(r.penny, false); assert.equal(stageOf(r), "unpriced"); assert.equal(classifyTransition(null, r).isNew, false); }
  const shelf = { ...missing[0], stockQty: 3, pickupQty: 3, stockLocationId: "3844", availability: "in_stock" };
  assert.equal(stageOf(shelf), "penny");
  assert.equal(stageOf({ ...missing[0], lastClearance: 4.02 }), "price_gone");
});
test("a store price that disappears is reported once", () => {
  const before = by("977115"), after = { ...before, clearance: null };
  const first = classifyTransition(before, after);
  assert.equal(first.type, "price_gone");
  assert.equal(classifyTransition({ ...after, lastClearance: 34.65, stage: "price_gone" }, { ...after, lastClearance: 34.65 }).isNew, false);
});
test("disappearance needs two complete sweeps", () => {
  const all = collectSweep(live.products, 24, "3844"), part = collectSweep(live.products.slice(1), 23, "3844");
  const cut = collectSweep(live.products.slice(0, 10), 24, "3844");
  assert.equal(cut.complete, false);
  assert.deepEqual(vanished(sweepSnapshot(all), cut), []);
  assert.deepEqual(vanished(sweepSnapshot(cut), part), []);
  const gone = vanished(sweepSnapshot(all), part);
  assert.deepEqual(gone.map(g => [g.sku, g.pct]), [["1015475504", 50]]);
});
test("large stores are read by department", () => {
  assert.deepEqual(sweepPlan(249, live.dimensions), ["5yc1vZbwo6v"]);
  const plan = sweepPlan(900, live.dimensions);
  assert.ok(plan.length > 15 && plan.includes("5yc1vZc1xyZbwo6v"));
  assert.equal(navFor("bad key;"), "5yc1vZbwo6v");
  assert.equal(parseProduct({ itemId: "1", identifiers: { storeSkuNumber: null } }, "3844"), null);
});

const item = (id, number, now, was, extra = {}) => ({ product: { omniItemId: id, itemNumber: number, description: "Tile " + number, brand: "Satori", pdURL: "/pd/Tile/" + id },
  location: { price: { sellingPrice: now, wasPrice: was, ...extra.price }, ...extra.location } });
const state = { storeDetails: { id: "1664" }, pagination: { pageCount: 5 }, itemList: [
  item("5001234567", "1359842", 0.02, 6.98, { location: { itemInventory: { onHandQty: 7 }, aisle: "21", bay: "4" } }),
  item("5001234568", "5081759", "12.50", "50.00"), item("5001234569", "828488", 9.99), item("5001234570", "72516", 0.06, 1.2, { price: { uom: "ft" } })] };

test("Lowe's list page: prices, store, stock, aisle and 2 cent items", () => {
  const page = readPage({ title: "Clearance", head: "", state: JSON.stringify(state), cards: [] }, "2027-01-02T12:00:00Z");
  assert.equal(page.store, "L1664"); assert.equal(page.pages, 5); assert.equal(page.rows.length, 4);
  const [cent, deal, normal, foot] = page.rows;
  assert.ok(isTwoCent(cent)); assert.equal(stageOf(cent), "cent"); assert.equal(cent.stockQty, 7); assert.equal(cent.aisle, "21/4");
  assert.equal(stageOf(deal), "75"); assert.equal(deal.stockQty, null);
  assert.equal(normal.clearance, null); assert.equal(worthKeeping(normal), false); assert.equal(worthKeeping(normal, new Set(["828488"])), true);
  assert.equal(isTwoCent(foot), false);
  assert.equal(stageOf({ ...cent, retailer: "homedepot", store: "1664" }) === "cent", false);
});
test("per-foot prices never count as 2 cent items", () => {
  const r = normalizeEntry(item("5001234571", "72517", 0.02, 1.2, { price: { uom: "ft" } }), { store: "1664" });
  assert.equal(isTwoCent(r), false); assert.notEqual(stageOf(r), "cent");
});
test("Lowe's product page and unfamiliar layouts", () => {
  const detail = { productId: "1000552693", storeDetails: { id: "16" }, productDetails: { 1000552693: { product: { omniItemId: "1000552693", itemNumber: "515933", title: "Bit set" },
    location: { storeNumber: "16" }, mfePrice: { price: { additionalData: { retailPrice: 19.98, sellingPrice: 0.02 } } } } } };
  const [row] = rowsFromState(detail);
  assert.deepEqual([row.store, row.sku, row.clearance, row.price], ["L0016", "515933", 0.02, 19.98]);
  const odd = rowsFromState({ a: { b: [{ c: item("5009999999", "645220", 3, 30) }] } }, { store: "620" });
  assert.deepEqual([odd[0].sku, odd[0].store, odd[0].clearance], ["645220", "L0620", 3]);
});
test("Lowe's blocks, missing stores and card text", () => {
  assert.equal(readPage({ title: "Access Denied", head: "" }).blocked, "Access denied");
  const cards = rowsFromCards([{ href: "https://www.lowes.com/pd/Lamp/5014444444", name: "Lamp", text: "Clearance Lamp Item #1499927 $ 4 . 98 Was $49.98 Save $45.00" },
    { href: "https://www.lowes.com/pd/Rug/5014444445", text: "Rug Save $10.00" }], { store: "1664" });
  assert.equal(cards.length, 1);
  assert.deepEqual([cards[0].sku, cards[0].clearance, cards[0].price, stageOf(cards[0])], ["1499927", 4.98, 49.98, "90"]);
  assert.equal(worthKeeping({ ...cards[0], store: "" }), false);
  for (const bad of ["", null, 0, -1, "free", NaN]) assert.equal(price(bad), null);
});
test("Lowe's sources stay on lowes.com listing pages", () => {
  assert.equal(cleanSource("https://www.lowes.com.evil.test/search?searchTerm=x"), null);
  assert.equal(cleanSource("https://www.lowes.com/account"), null);
  const s = cleanSource("https://www.lowes.com/pl/clearance-tile/123?offset=48&inStock=1");
  assert.equal(pageUrl(s.url, 2), "https://www.lowes.com/pl/clearance-tile/123?inStock=1&offset=48");
});

test("penny lists: pasted text, dates and look-alike numbers", () => {
  const text = "Home Depot list 12/28/2026\nMoen faucet\nSKU: 1010-206-761 was $135.38\n1001-222-707 M18 battery 12/30/2026\nCall 513-555-1234\nUPC 012345678905\n929291, Shingles\n";
  const out = parsePennyText(text, { today: "2027-01-02", source: "paste" });
  assert.deepEqual(out.map(e => [e.id, e.day]), [["1010206761", "2026-12-28"], ["1001222707", "2026-12-30"], ["929291", "2026-12-28"]]);
  assert.match(out[0].name, /Moen faucet|was/);
  const lowes = parsePennyText("ITEM #515933, Kobalt bit set: 2¢ at Hoover, AL (#620) Dec 31, 2026\nItem # 1359842 Satori tile", { retailer: "lowes", today: "2027-01-02" });
  assert.deepEqual(lowes.map(e => [e.id, e.cents, e.day]), [["515933", 2, "2026-12-31"], ["1359842", 2, ""]]);
  assert.equal(findDay("13/45/2026"), "");
});
test("penny lists merge, age out and never invent a local price", () => {
  const now = Date.parse("2027-01-02T12:00:00Z");
  let { list, added } = mergeLists([], STARTER, now);
  assert.equal(added, STARTER.length);
  ({ list, added } = mergeLists(list, [{ ...STARTER[0], day: "2027-01-01" }, { key: "x", retailer: "target", id: "1" }], now));
  assert.equal(added, 0); assert.equal(list.length, STARTER.length); assert.equal(list[0].day, "2027-01-01");
  assert.equal(activeEntries(list, "lowes", now + 90 * 86400000).length, 0);
  const local = normalizeEntry(item("5001234567", "1359842", 0.02, 6.98), { store: "1664", observedAt: "2027-01-02T10:00:00Z" });
  const board = pennyBoard(list, [local, { ...by("1015475504") }], stageOf);
  assert.equal(board[0].id, "1359842"); assert.equal(board[0].local.length, 1);
  assert.ok(board.slice(1).every(e => e.local.length === 0));
  assert.ok(!board.some(e => e.id === "1015475504"));
});
test("the same number at both retailers stays two items", () => {
  const a = { retailer: "lowes", store: "L1664", sku: "929291", price: 10, clearance: 0.02, observedAt: new Date().toISOString() };
  const b = { retailer: "homedepot", store: "3844", sku: "929291", price: 41.47, clearance: 20.74, observedAt: new Date().toISOString() };
  scoreRows([a, b]);
  assert.doesNotMatch(b.confidenceReasons, /other store/);
});
test("settings, schedule and self-healing waits", () => {
  const s = sanitizeSettings({ requireSignIn: true, lowesStores: "1664, 99999 x 16", lowesPages: 9999, siteUrl: "https://a.vercel.app/x?y" });
  assert.equal(s.requireSignIn, false); assert.equal(s.lowesStores, "1664, 0016"); assert.equal(s.lowesPages, 120); assert.equal(s.siteUrl, "https://a.vercel.app/");
  assert.equal(sanitizeSettings({ ...s, requireSignIn: true }).requireSignIn, true);
  assert.equal(cleanSiteUrl("javascript:alert(1)"), ""); assert.equal(cleanSiteUrl("http://evil.test"), "");
  const plan = schedulePlan(s, new Date(2027, 0, 2, 10, 0));
  const due = Object.fromEntries(plan.map(p => [p.type, p.when]));
  assert.ok(due.clearance > new Date(2027, 0, 2, 10, 0) && due.lowes > new Date(2027, 0, 2, 10, 0));
  assert.equal(resumeAt({ status: "running" }), null);
  assert.equal(resumeAt({ status: "blocked", blockedAt: 0 + 1000, blockCount: 1 }), 1000 + 6 * 3600000);
  assert.equal(resumeAt({ status: "blocked", blockedAt: 1000, blockCount: 9 }), 1000 + 24 * 3600000);
});
