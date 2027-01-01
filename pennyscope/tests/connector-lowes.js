// Lowe's scanning and continuous mode: the real extension in Chromium against fake store sites.
// The fake pages follow public descriptions of Lowe's page data. Live pages may differ.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { openStore } from "../lib/store.js";
import { TRACKER_ORIGIN } from "../scan-connector/website.js";
import { connect } from "../../website/tests/sqlite.mjs";
import { handle } from "../../website/worker/api.mjs";
import { buildDeals } from "../../website/lib/deals.mjs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const ext = fileURLToPath(new URL("../scan-connector", import.meta.url));
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "ps-")), { channel: "chromium", headless: true, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
const DB = connect();
const website = async (route, body = {}) => (await handle(new Request(TRACKER_ORIGIN + "/api/" + route, { method: "POST", headers: { "Content-Type": "application/json", "X-MAC": "v8" }, body: JSON.stringify(body) }), { DB })).json();
for (let a = {}; !a.ready; ) a = await website("bootstrap");

const L = { mode: "ok", store: "1664", seen: [], lampGone: false }, HD = { status: 200, calls: 0 };
const product = (n, title) => ({ omniItemId: "1000" + n, itemNumber: n, modelId: "M" + n, title, brand: "Brand", pdURL: "/pd/Thing/1000" + n, imageUrl: "/productimages/" + n + ".jpg" });
const entry = (n, title, price) => ({ product: product(n, title), location: { price } });
const filler = (from) => Array.from({ length: 4 }, (_, i) => entry(String(from + i), "Plain item " + (from + i), { sellingPrice: 9, pricingDataList: [{ basePrice: 10, finalPrice: 9 }] }));
const page = (state) => `<title>Lowe's Test Page | Lowe's</title><body>Products<script>window['__PRELOADED_STATE__'] = ${JSON.stringify({ storeDetails: { id: L.store }, ...state })}</script></body>`;
function lowes(url) {
  L.seen.push(url.pathname + url.search);
  if (L.mode === "403") return { status: 403, body: "<title>Access Denied</title>" };
  if (L.mode === "odd") return { body: "<title>Lowe's</title><body>New layout</body>" };
  const term = url.searchParams.get("searchTerm"), offset = Number(url.searchParams.get("offset") || 0);
  if (term === "555001") return { body: page({ productId: "1000555001", productDetails: { 1000555001: { product: { ...product("555001", "Single vanity"), imageUrls: [{ value: "/productimages/v.jpg" }] }, location: { storeNumber: L.store, price: { pricingDataList: [{ basePrice: 400, finalPrice: 160 }] } }, mfePrice: { price: { additionalData: { retailPrice: 400, sellingPrice: 150, wasPrice: 400 } } } } } }) };
  if (term) return { body: page({ itemList: [entry("999999", "A different product", { sellingPrice: 1 })], pageSize: 24, pagination: { pageCount: 1 } }) };
  if (!/Clearance-items/.test(url.pathname)) return { body: page({ itemList: filler(700001), pageSize: 4, pagination: { pageCount: 1 } }) };
  const first = [entry("111001", "Pendant lamp", { sellingPrice: 20, wasPrice: 80 }), entry("111002", "Saw blade", { sellingPrice: 0.02, wasPrice: 30 }), entry("111003", "Rug, no earlier price", { sellingPrice: 5 })].filter((e) => !(L.lampGone && e.product.itemNumber === "111001"));
  return { body: page({ itemList: offset === 0 ? [...first, ...filler(600001)] : offset === 7 ? filler(600101) : [], pageSize: 7, pagination: { pageCount: 2 } }) };
}
const cors = { "access-control-allow-origin": "https://www.homedepot.com", "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type,x-experience-name" };
await ctx.route("**/*", async (route) => {
  const url = new URL(route.request().url());
  if (url.protocol === "chrome-extension:") return route.continue();
  if (url.hostname === "www.lowes.com") return route.request().resourceType() === "document" ? route.fulfill({ contentType: "text/html", ...lowes(url) }) : route.abort();
  if (url.hostname === "www.homedepot.com") return route.fulfill({ contentType: "text/html", body: "<header>Hi, Tester My Account</header>" });
  if (url.origin === TRACKER_ORIGIN) {
    if (!url.pathname.startsWith("/api/")) return route.fulfill({ contentType: "text/html", body: "<title>PennyScope</title>" });
    const res = await handle(new Request(url, { method: "POST", headers: { "Content-Type": "application/json", "X-MAC": route.request().headers()["x-mac"] }, body: route.request().postData() }), { DB });
    return route.fulfill({ status: res.status, contentType: "application/json", body: await res.text() });
  }
  if (url.hostname !== "apionline.homedepot.com") return route.abort();
  if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
  HD.calls++;
  if (HD.status !== 200) return route.fulfill({ status: HD.status, headers: cors });
  const { operationName: op, variables: v } = route.request().postDataJSON();
  const { ITEMID_MAP } = await import("../scan-connector/catalog.js"); HD.sku ??= Object.fromEntries(Object.entries(ITEMID_MAP).map(([s, i]) => [i, s]));
  const data = op === "mediaPriceInventory" ? { products: v.itemIds.map((id) => ({ itemId: id, identifiers: { productLabel: "Item", storeSkuNumber: HD.sku[id] }, pricing: { value: 25, clearance: null }, fulfillment: { anchorStoreStatusType: "ACTIVE", fulfillmentOptions: [] } })) } : { searchModel: { products: [] }, aislebay: { storeSkus: [] } };
  return route.fulfill({ status: 200, headers: cors, contentType: "application/json", body: JSON.stringify({ data }) });
});
const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent("serviceworker"), popup = await ctx.newPage();
await popup.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html`);
const send = (m) => popup.evaluate((x) => chrome.runtime.sendMessage(x), m);
const settle = async (want) => { let s; for (let i = 0; i < 260; i++) { await popup.waitForTimeout(250); s = await send({ action: "getStatus" }); if (!s.running && !["running", "sending"].includes(s.progress.state) && want(s)) return s; } throw new Error("did not settle: " + JSON.stringify([s.running, s.progress, s.auto])); };
const state = (key) => sw.evaluate((k) => new Promise((ok) => { const r = indexedDB.open("pennytool_simple"); r.onsuccess = () => { const q = r.result.transaction("state").objectStore("state").get(k); q.onsuccess = () => { r.result.close(); ok(q.result); }; }; }), key);
await sw.evaluate(async () => { await chrome.storage.local.set({ pennyscope_scan_settings: { enabledStores: ["3844"], deepLookupCap: 0, notifications: false, autoDownload: false, lowesGapMs: 20 } }); });

// 1. A scan reads every list page once, then the item numbers that were added.
assert.deepEqual(await send({ action: "importLowes", text: "#555001, L555001 $19.99" }), { ok: true, added: 1, total: 1 });
await send({ action: "runLowes" });
let s = await settle((x) => /Lowe's/.test(x.progress.text) && /Done|topped/.test(x.progress.text));
assert.match(s.progress.text, /Done\. Lowe's scan finished at Lowe's Milford/);
assert.deepEqual(L.seen, ["/pl/Clearance-items/4294684028", "/pl/Clearance-items/4294684028?offset=7", "/pl/Pro-clearance/646326598", "/search?searchTerm=555001"]);
const lamp = await state("L1664|L111001"), saw = await state("L1664|L111002"), rug = await state("L1664|L111003"), vanity = await state("L1664|L555001");
assert.deepEqual([lamp.price, lamp.clearance, lamp.status, lamp.stage], [80, 20, "CLEARANCE", "75"]);
assert.equal(saw.stage, "cent"); assert.deepEqual([rug.price, rug.clearance], [null, 5], "no earlier price, no percent");
assert.deepEqual([vanity.price, vanity.clearance, vanity.status], [400, 150, "MARKDOWN"], "both prices from one record");
assert.ok(!ctx.pages().some((p) => p.url().includes("lowes.com")), "its own tab is closed again");
console.log("ok Lowe's scan:", s.progress.text);

// 2. The results reach the website and the local app.
const site = await ctx.newPage(); await site.goto(TRACKER_ORIGIN + "/"); await popup.bringToFront();
const sent = await send({ action: "sendToWebsite" }); assert.ok(sent.ok && !sent.rejected, JSON.stringify(sent));
let built = buildDeals(await website("deals")), row = (sku) => built.items.find((i) => i.sku === sku)?.rows[0];
assert.deepEqual([row("L111001").pct, row("L111001").kind, row("L111002").kind, row("L555001").pct, row("L555001").markdown], [75, "clearance", "cent", 62, true]);
assert.equal(row("L111003")?.pct ?? null, null); assert.equal(row("L600001"), undefined);
await sw.evaluate(() => { chrome.downloads.download = async (o) => { globalThis.__csv = o.url; return 1; }; });
assert.ok((await send({ action: "downloadCsv", kind: "full" })).ok);
const app = openStore(":memory:"); app.import("l.csv", Buffer.from((await sw.evaluate(() => globalThis.__csv)).split(",")[1], "base64").toString("utf8"));
const mine = (sku) => app.state().items.find((i) => i.sku === sku);
assert.deepEqual([mine("L111001").band, mine("L111001").pct, mine("L111002").band, mine("L555001").pct], ["c75", 75, "penny", 62]);
app.label({ store: "L1664", sku: "L111002", type: "confirmed" }); assert.deepEqual([mine("L111002").score, mine("L111002").why[0]], [100, "Rang $0.02 at this store's register"]);
console.log("ok Lowe's results in the website and the app");

// 3. Continuous mode starts at once, runs both stores, sends by itself and books the next scan.
L.lampGone = true; HD.calls = 0;
await send({ action: "setAuto", value: { hd: true, lowes: true, send: true, hours: 2 } });
s = await settle((x) => x.auto.next.lowes > Date.now() && x.auto.next.hd > Date.now() && /Sent/.test(x.progress.text));
assert.ok(HD.calls > 100); for (const k of ["hd", "lowes"]) assert.ok(Math.abs(s.auto.next[k] - Date.now() - 2 * 3600000) < 120000);
assert.equal((await sw.evaluate(() => chrome.alarms.get("pennyscope-auto"))).periodInMinutes, 5);
built = buildDeals(await website("deals")); assert.equal(row("L111001").kind, "removed", "a clearance price that vanished becomes a lead");
assert.ok(row("L111001").score <= 90 && row("L111001").pct === null);
const quiet = L.seen.length; await popup.waitForTimeout(700); assert.equal(L.seen.length, quiet, "nothing runs before it is due");
console.log("ok continuous mode:", s.progress.text);

// 4. A refusal turns that store off. A slow-down only waits longer. Resume turns it back on.
const due = (k) => sw.evaluate(async (c) => { const a = (await chrome.storage.local.get("pennyscope_auto")).pennyscope_auto; a.next[c] = 0; await chrome.storage.local.set({ pennyscope_auto: a }); await chrome.alarms.create("pennyscope-auto", { when: Date.now() + 50 }); }, k);
const before = L.seen.length; L.mode = "403"; await due("lowes");
s = await settle((x) => x.auto.stop.lowes);
assert.equal(s.auto.stop.lowes, "HTTP 403"); assert.equal(L.seen.length, before + 1, "one refusal, no second try");
await due("lowes"); await popup.waitForTimeout(1500); assert.equal(L.seen.length, before + 1, "stays off");
HD.status = 429; await due("hd");
s = await settle((x) => x.auto.next.hd > Date.now() + 5.5 * 3600000); assert.ok(!s.auto.stop.hd);
await popup.reload(); await popup.waitForFunction(() => document.getElementById("autoState").textContent === "needs you", null, { timeout: 10000 });
L.mode = "ok"; HD.status = 200; await send({ action: "resume" });
s = await settle((x) => !x.auto.stop.lowes && x.auto.next.lowes > Date.now() && x.auto.next.hd > Date.now());
assert.ok(L.seen.length > before + 1);
console.log("ok refusals stop, slow-downs wait, Resume restarts");

// 5. Turning it off stops it, and clear messages for a wrong store and an unreadable page.
await send({ action: "setAuto", value: { hd: false, lowes: false, send: true, hours: 2 } });
assert.equal(await sw.evaluate(() => chrome.alarms.get("pennyscope-auto")), undefined);
for (const [set, text] of [[{ store: "0007" }, /store #0007, which is not on your list/], [{ store: "1664", mode: "odd" }, /held no prices this scanner can read/]]) { Object.assign(L, set); await send({ action: "runLowes" }); s = await settle((x) => text.test(x.progress.text)); }
L.mode = "ok";
console.log("ok clear messages");

// 6. Saving one page and adding a list, from the tab the person has open.
const shop = await ctx.newPage(); await shop.goto("https://www.lowes.com/pl/Ceiling-fans/123?refinement=9&offset=24"); await shop.bringToFront();
const kept = await send({ action: "savePage" }); assert.deepEqual([kept.ok, kept.products, kept.store], [true, 4, "Lowe's Milford"], JSON.stringify(kept));
assert.ok((await send({ action: "addLowesPage" })).ok); assert.match((await send({ action: "addLowesPage" })).message, /already/);
assert.equal((await send({ action: "getStatus" })).lowes.pages.at(-1).url, "https://www.lowes.com/pl/Ceiling-fans/123?refinement=9");
await shop.goto("https://www.lowes.com/pd/Thing/1"); assert.match((await send({ action: "addLowesPage" })).message, /list, category or search/);
console.log("ok page capture and scan list");
if (process.env.SHOT) { await popup.setViewportSize({ width: 372, height: 1150 }); await popup.bringToFront(); await popup.evaluate(() => document.querySelectorAll("details").forEach((d, i) => { d.open = i < 2; })); await popup.screenshot({ path: process.env.SHOT, fullPage: true }); }
await ctx.close();
