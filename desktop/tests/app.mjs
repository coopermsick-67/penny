// Starts the real desktop program and runs full scans against controlled
// stand-ins for both retailers. Nothing here contacts a retailer.
// node tests/app.mjs [screenshot folder] [path to a packaged program]
import { createRequire } from "node:module";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
const require = createRequire(import.meta.url);
const { _electron } = require("playwright");
const here = join(dirname(fileURLToPath(import.meta.url)), ".."), shots = process.argv[2];
const live = JSON.parse(readFileSync(join(here, "../scanner/tests/clearance-3844.json")));
const profile = mkdtempSync(join(tmpdir(), "ps-app-")), packaged = process.argv[3];
const start = () => _electron.launch({ executablePath: packaged || require("electron"), args: [...(packaged ? [] : [here]), "--no-sandbox", "--user-data-dir=" + profile], timeout: 30000 });
const errors = [];

async function standIns(app) {
  await app.evaluate(({ session }, live) => {
    const g = globalThis.__test = globalThis.__test || { hidden: [], lowes: [], sweep: 0, outside: [], refuse: false };
    const s = session.fromPartition("persist:retail");
    try { s.protocol.unhandle("https"); } catch { /* first time */ }
    s.protocol.handle("https", async request => {
      const url = new URL(request.url), html = body => new Response(body, { headers: { "content-type": "text/html" } });
      if (url.hostname === "apionline.homedepot.com") {
        const headers = { "access-control-allow-origin": "https://www.homedepot.com", "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type,x-experience-name,x-hd-dc", "content-type": "application/json" };
        if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
        if (g.refuse) return new Response("{}", { status: 403, headers });
        const { operationName, variables: v } = JSON.parse(await request.text());
        const products = g.gone ? live.products.filter(p => p.identifiers.storeSkuNumber !== g.gone) : live.products;
        let data;
        if (operationName === "searchModel") { g.sweep++; data = { searchModel: { searchReport: { totalProducts: products.length }, dimensions: live.dimensions, products: products.slice(v.startIndex, v.startIndex + v.pageSize) } }; }
        else if (operationName === "aislebay") data = { aislebay: { storeSkus: v.storeSkuIds.map(id => ({ storeSkuId: id, aisleBayInfo: { aisle: "12", bay: "004" } })) } };
        else data = { products: live.products.filter(p => v.itemIds.includes(p.itemId)).map(p => products.includes(p) ? p : { ...p, pricing: { ...p.pricing, clearance: null } }) };
        return new Response(JSON.stringify({ data }), { headers });
      }
      if (url.hostname === "www.homedepot.com") return html("<title>HD</title><h1>Stand-in</h1>");
      if (url.hostname === "www.lowes.com") {
        g.lowes.push(url.pathname + url.search);
        const e = (id, n, name, now, was) => ({ product: { omniItemId: id, itemNumber: n, description: name, pdURL: "/pd/x/" + id }, location: { price: { sellingPrice: now, wasPrice: was }, itemInventory: { onHandQty: 6 }, aisle: "21", bay: "4" } });
        const term = url.searchParams.get("searchTerm") || "";
        const itemList = url.pathname === "/" ? [] : term === "515933" ? [e("5000000001", "515933", "Kobalt 106-piece bit set", 0.02, 19.98)] : [e("5000000003", "645220", "Satori mosaic tile", 4.5, 45), e("5000000004", "645221", "Regular item", 5, 5)];
        return html("<title>Lowe's</title><body><p>Stand-in</p><script>window['__PRELOADED_STATE__'] = " + JSON.stringify({ storeDetails: { id: "1664" }, itemList, pagination: { pageCount: 1 } }) + "</" + "script>");
      }
      g.outside.push(url.href); return new Response("", { status: 404 });
    });
  }, live);
}
async function mainPage(app) {
  for (let i = 0; i < 100; i++) { const p = app.windows().find(w => w.url().startsWith("pennyscope://app/index.html")); if (p) return p; await new Promise(r => setTimeout(r, 200)); }
  throw Error("The main window did not open");
}
let app = await start();
await standIns(app);
let page = await mainPage(app);
const watch = p => { p.on("pageerror", e => errors.push(String(e))); p.on("console", m => m.type() === "error" && errors.push(m.text())); };
watch(page);
const shot = async name => { if (shots) await page.screenshot({ path: join(shots, name + ".png"), fullPage: true }); };
const ask = msg => page.evaluate(m => window.pennyscopeApp.sendMessage(m), msg);
const runs = type => page.evaluate(async t => { const { dbGetAll } = await import("/scanner/db.js"); return (await dbGetAll("runs")).filter(r => r.type === t); }, type);
const done = async (type, n) => { for (let i = 0; i < 200; i++) { const r = await runs(type); if (r.length >= n) return r.sort((a, b) => a.finishedAt.localeCompare(b.finishedAt)).at(-1); await page.waitForTimeout(400); } throw Error(type + " did not finish: " + JSON.stringify((await ask({ action: "getStatus" })).progress)); };

await page.waitForSelector("#areaForm");
await page.waitForFunction(() => /Home Depot store/.test(document.querySelector("#area").textContent));
// A small area keeps the test short. Store 1664 and one Home Depot store are nearby.
await page.fill("#azip", "45150"); await page.selectOption("#aradius", "5"); await page.click("#areaForm button");
await page.waitForFunction(() => /one per scan/.test(document.querySelector("#area").textContent));
await page.evaluate(async () => { const k = "pennytool_v6_settings", s = (await chrome.storage.local.get(k))[k]; await chrome.storage.local.set({ [k]: { ...s, areaMode: "manual", enabledStores: ["3844"], lowesPages: 2, lowesChecks: 1, notifications: true } }); });
await shot("app-scan-ready");

await page.click('[data-act="scanall"]');
await page.waitForSelector(".scanner.live"); await shot("app-scan-live");
let run = await done("clearance", 1);
assert.equal(run.status, "finished", run.reason); assert.equal(run.swept, 24);
run = await done("lowes", 1);
assert.equal(run.status, "finished", run.reason); assert(run.rows >= 2);
assert.deepEqual(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter(w => w.isVisible()).length), 1, "retailer pages stay in the background");

// The next scan notices a clearance price that vanished.
await app.evaluate(() => { globalThis.__test.gone = "977115"; });
await page.waitForTimeout(1200);
await ask({ action: "runNow", type: "clearance" });
run = await done("clearance", 2);
assert.equal(run.findsCount, 1, "the vanished price is the only news");

await page.waitForTimeout(3000);
await page.click('#nav a[href="#deals"]');
await page.waitForSelector(".deal");
const text = await page.textContent("main");
assert.match(text, /2¢/); assert.match(text, /Price disappeared/); assert.match(text, /Kobalt 106-piece/);
await shot("app-deals");
await page.click('[data-act="phone"]'); await page.fill("#siteAddress", "https://deals.example"); await page.click("#siteForm button");
await page.waitForSelector(".qr svg"); assert.match(await page.getAttribute("[data-copy]", "data-copy"), /^https:\/\/deals\.example\/#d=/); await shot("app-phone");
await page.click('[data-act="close"]');
await page.locator("[data-trip]").first().click();
await page.click('#nav a[href="#trip"]');
await page.click('[data-result="confirmed"]');
await page.waitForTimeout(500);
assert.equal(await page.evaluate(async () => (await (await import("/scanner/db.js")).dbGetAll("feedback")).length), 1, "results reach the scanner");
await page.click('#nav a[href="#list"]'); await shot("app-list");
await page.click('[data-act="paste"]'); await page.fill("#p-t", "SKU 1010-206-761 Moen faucet 12/30/2026"); await page.click("#pasteForm .button");
await page.waitForTimeout(500);
assert(await page.evaluate(async () => (await (await import("/scanner/db.js")).metaGet("pennyLists", [])).some(e => e.id === "1010206761")), "pasted items reach the scanner");

// A refusal ends the scan at once.
await app.evaluate(() => { globalThis.__test.refuse = true; globalThis.__test.sweep = 0; });
await ask({ action: "runNow", type: "clearance" });
for (let i = 0; i < 60; i++) { const s = await ask({ action: "getStatus" }); if (s.progress.state === "blocked") break; await page.waitForTimeout(400); }
const state = await ask({ action: "getStatus" });
assert.equal(state.progress.state, "blocked", state.progress.text);
await page.click('#nav a[href="#scan"]'); await page.waitForSelector(".scanner.stopped"); await shot("app-scan-stopped");

await page.goto("pennyscope://app/scanner/dashboard.html"); await page.waitForSelector(".card"); await shot("app-advanced");
assert.match(await page.textContent("header"), /Back to PennyScope/);

// Settings, finds and the schedule survive a restart, and nothing outside the two retailers was called.
assert.deepEqual(await app.evaluate(() => globalThis.__test.outside), []);
await app.evaluate(({ app }) => app.quit()).catch(() => {}); await app.close().catch(() => {});
app = await start(); await standIns(app); page = await mainPage(app); watch(page);
await page.waitForSelector(".deal");
const again = await ask({ action: "getStatus" });
assert(again.alarms.some(a => a.name === "clearance") && again.alarms.some(a => a.name === "lowes"));
assert.equal(again.checkpoint.status, "blocked");
await app.evaluate(({ app }) => app.quit()).catch(() => {}); await app.close().catch(() => {});
assert.deepEqual(errors, []);
console.log("Desktop program: scans, vanished price, 2 cent find, lists, trip results, refusal and restart passed");
