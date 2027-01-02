// Loads the real extension in Chromium and runs full scans against controlled
// stand-ins for both retailers. Nothing here contacts a retailer.
// Needs Playwright: node tests/browser/e2e.mjs [screenshot folder]
import { createRequire } from "node:module";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const ext = join(dirname(fileURLToPath(import.meta.url)), "../.."), shots = process.argv[2];
const live = JSON.parse(readFileSync(join(ext, "tests/clearance-3844.json")));

const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "ps-")), { channel: "chromium", headless: true,
  viewport: { width: 1180, height: 900 }, args: ["--disable-extensions-except=" + ext, "--load-extension=" + ext] });
const calls = { sweep: 0, price: 0, aisle: 0, lowes: [] };
let products = live.products;
await ctx.route(/^https?:\/\//, async route => {
  const url = new URL(route.request().url());
  if (url.hostname === "apionline.homedepot.com") {
    const cors = { "access-control-allow-origin": "https://www.homedepot.com", "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type,x-experience-name,x-hd-dc" };
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    const body = JSON.parse(route.request().postData()), v = body.variables;
    let data;
    if (body.operationName === "searchModel") { calls.sweep++; data = { searchModel: { searchReport: { totalProducts: products.length }, dimensions: live.dimensions, products: products.slice(v.startIndex, v.startIndex + v.pageSize) } }; }
    else if (body.operationName === "aislebay") { calls.aisle++; data = { aislebay: { storeSkus: v.storeSkuIds.map(id => ({ storeSkuId: id, aisleBayInfo: { aisle: "12", bay: "004" } })) } }; }
    else { calls.price++; data = { products: live.products.filter(p => v.itemIds.includes(p.itemId)).map(p => products.includes(p) ? p : { ...p, pricing: { ...p.pricing, clearance: null } }) }; }
    return route.fulfill({ status: 200, headers: cors, contentType: "application/json", body: JSON.stringify({ data }) });
  }
  if (url.hostname === "www.homedepot.com") return route.fulfill({ contentType: "text/html", body: "<title>HD</title><header>My Account</header><h1>Stand-in</h1>" });
  if (url.hostname === "www.lowes.com") {
    calls.lowes.push(url.pathname + url.search);
    const e = (id, n, name, now, was) => ({ product: { omniItemId: id, itemNumber: n, description: name, pdURL: "/pd/x/" + id }, location: { price: { sellingPrice: now, wasPrice: was }, itemInventory: { onHandQty: 6 }, aisle: "21", bay: "4" } });
    const term = url.searchParams.get("searchTerm") || "";
    const itemList = url.pathname === "/" ? [] : term === "515933" ? [e("5000000001", "515933", "Kobalt 106-piece bit set", 0.02, 19.98)] :
      [e("5000000003", "645220", "Satori mosaic tile", 4.5, 45), e("5000000004", "645221", "Regular item", 5, 5)];
    return route.fulfill({ contentType: "text/html", body: "<title>Lowe's</title><body><p>Stand-in</p><script>window['__PRELOADED_STATE__'] = " +
      JSON.stringify({ storeDetails: { id: "1664" }, itemList, pagination: { pageCount: 1 } }) + "</script>" });
  }
  return route.abort();
});
const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker", { timeout: 15000 });
const id = new URL(sw.url()).host, errors = [];
await sw.evaluate(() => chrome.storage.local.set({ pennytool_v6_settings: { settingsVersion: 7, areaMode: "manual", enabledStores: ["3844"], macSync: false, autoDownload: false, notifications: true, lowesPages: 2, lowesChecks: 9, siteUrl: "" } }));
const page = await ctx.newPage();
page.on("pageerror", e => errors.push(String(e)));
page.on("console", m => m.type() === "error" && errors.push(m.text()));
await page.goto("chrome-extension://" + id + "/dashboard.html");
const runs = async type => page.evaluate(async t => { const { dbGetAll } = await import("./db.js"); return (await dbGetAll("runs")).filter(r => r.type === t); }, type);
const done = async (type, n) => { for (let i = 0; i < 160; i++) { const r = await runs(type); if (r.length >= n) return r[r.length - 1]; await page.waitForTimeout(500); } throw Error(type + " did not finish: " + await page.textContent("#status")); };

await page.click("#runClearance");
let run = await done("clearance", 1);
assert.equal(run.status, "finished", run.reason); assert.equal(run.swept, 24); assert.equal(run.gaps, 0);
products = live.products.filter(p => p.identifiers.storeSkuNumber !== "977115");
await page.waitForTimeout(1500);
await page.click("#runClearance");
run = await done("clearance", 2);
assert.equal(run.findsCount, 1, "the item that lost its price is the only news");
console.log("home depot ok", calls.sweep, "sweep,", calls.price, "price,", calls.aisle, "aisle requests");
await page.waitForTimeout(1500);
await page.click("#runLowes");
run = await done("lowes", 1);
assert.equal(run.status, "finished", run.reason); assert.deepEqual(run.stores, ["L1664"]); assert.ok(run.findsCount >= 1);
console.log("lowes ok", run.pages, "pages");

await page.reload();
await page.waitForSelector(".card");
const text = await page.textContent("#list");
assert.match(text, /\$0\.02 LISTED/); assert.match(text, /clearance price gone \(was \$34\.65\)/); assert.match(text, /50% off/);
if (shots) await page.screenshot({ path: join(shots, "ext-deals.png") });
await page.click('[data-view="penny"]');
assert.match(await page.textContent("#list"), /SIGNAL AT YOUR STORE/);
if (shots) await page.screenshot({ path: join(shots, "ext-penny.png") });
await page.click('[data-view="import"]');
await page.fill("#listText", "SKU 1010-206-761 Moen faucet 12/30/2026"); await page.click("#listBtn");
await page.waitForFunction(() => /1 items added/.test(document.getElementById("listResult").textContent));
await page.fill("#lowesUrl", "https://www.lowes.com/pl/clearance/123?offset=24"); await page.click("#lowesUrlBtn");
await page.waitForFunction(() => /clearance/.test(document.getElementById("lowesSources").textContent));
await page.click('[data-view="settings"]');
await page.waitForFunction(() => /Milford-Miami Township 1664/.test(document.getElementById("lowesNear").textContent));
await page.click('#settingsForm button[type="submit"]');
await page.waitForFunction(() => /^Saved/.test(document.getElementById("settingsResult").textContent));
if (shots) await page.screenshot({ path: join(shots, "ext-settings.png"), fullPage: true });

const product = await ctx.newPage();
await product.goto("https://www.homedepot.com/p/Husky-Set/341370940");
await product.waitForSelector("#pennyscope-chip", { state: "attached", timeout: 8000 });
if (shots) await product.screenshot({ path: join(shots, "ext-chip.png") });
const popup = await ctx.newPage(); popup.on("pageerror", e => errors.push(String(e)));
await popup.setViewportSize({ width: 340, height: 480 });
await popup.goto("chrome-extension://" + id + "/popup.html"); await popup.waitForFunction(() => document.getElementById("status").textContent !== "Loading...");
if (shots) await popup.screenshot({ path: join(shots, "ext-popup.png") });
assert.deepEqual(errors, []);
const alarms = await sw.evaluate(async () => (await chrome.alarms.getAll()).map(a => a.name).sort()).catch(() => null);
console.log("alarms", alarms);
await ctx.close();
console.log("browser test passed");
