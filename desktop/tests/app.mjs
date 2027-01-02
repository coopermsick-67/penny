// Starts the real desktop program and runs full scans against controlled
// stand-ins for both retailers. Nothing here contacts a retailer.
// node tests/app.mjs [screenshot folder] [path to a packaged program]
import { createRequire } from "node:module";
import { readFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { standInVercel } from "./vercel.mjs";
import { unlock } from "../../app/model.js";
const require = createRequire(import.meta.url);
const { _electron } = require("playwright");
const here = join(dirname(fileURLToPath(import.meta.url)), ".."), shots = process.argv[2];
const live = JSON.parse(readFileSync(join(here, "../scanner/tests/clearance-3844.json")));
const profile = mkdtempSync(join(tmpdir(), "ps-app-")), packaged = process.argv[3];
const start = () => _electron.launch({ executablePath: packaged || require("electron"), args: [...(packaged ? [] : [here]), "--no-sandbox", "--user-data-dir=" + profile], env: { ...process.env, PENNYSCOPE_TEST: "1" }, timeout: 30000 });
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
        // Like the real flow, the store only changes when its button is pressed.
        if (url.pathname.startsWith("/store/")) return html("<title>Store</title><button onclick=\"document.cookie='sn=" + url.pathname.split("/").pop() + ";path=/'\">Set as My Store</button>");
        const e = (id, n, name, now, was) => ({ product: { omniItemId: id, itemNumber: n, description: name, pdURL: "/pd/x/" + id }, location: { price: { sellingPrice: now, wasPrice: was }, itemInventory: { onHandQty: 6 }, aisle: "21", bay: "4" } });
        const term = url.searchParams.get("searchTerm") || "";
        const itemList = url.pathname === "/" ? [] : term === "515933" ? [e("5000000001", "515933", "Kobalt 106-piece bit set", 0.02, 19.98)] : [e("5000000003", "645220", "Satori mosaic tile", 4.5, 45), e("5000000004", "645221", "Regular item", 5, 5)];
        return html("<title>Lowe's</title><body><p>Stand-in</p><script>window['__PRELOADED_STATE__'] = " + JSON.stringify({ itemList, pagination: { pageCount: 1 } }) + "</" + "script><script>if (!/sn=/.test(document.cookie)) document.cookie = 'sn=1664;path=/'</" + "script>");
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
await page.waitForFunction(() => /Every Lowe's scan reads this store/.test(document.querySelector("#area").textContent));
await page.evaluate(async () => { const k = "pennytool_v6_settings", s = (await chrome.storage.local.get(k))[k]; await chrome.storage.local.set({ [k]: { ...s, areaMode: "manual", enabledStores: ["3844"], lowesPages: 2, lowesChecks: 1, notifications: true } }); });
assert.equal(await page.locator('[data-run="deep-both"]').count(), 1);
await shot("app-scan-ready");

// The schedule: standard at first, then changed, added to and switched off.
assert.equal(await page.locator(".plans li").count(), 2); assert.match(await page.textContent(".plans"), /every 6 hours: 12:00\sAM, 6:00\sAM, 12:00\sPM, 6:00\sPM/); assert.match(await page.textContent(".plans"), /Sundays: 10:00\sPM/);
await page.click('[data-edit="deep"]'); await shot("app-plan-times"); await page.locator("[data-day='3'] + span").click(); await page.fill("[data-time='0']", "21:30"); await page.click('[data-act="addtime"]'); await page.fill("[data-time='1']", "04:15");
assert.match(await page.textContent("#e-preview"), /Sun, Wed: 4:15\sAM, 9:30\sPM/); await page.click("#planForm .button:not(.quiet)"); await page.waitForFunction(() => /9:30/.test(document.querySelector(".plans").textContent));
await page.click('[data-edit=""]'); await page.selectOption("#e-what", "lowes"); await page.fill("#e-every", "2"); await page.fill("#e-start", "08:00"); await page.click("#e-window"); await page.fill("#e-end", "14:00"); await shot("app-plan-every");
assert.match(await page.textContent("#e-preview"), /every day: 8:00\sAM, 10:00\sAM, 12:00\sPM, 2:00\sPM/); await page.click("#planForm .button:not(.quiet)"); await page.waitForFunction(() => document.querySelectorAll(".plans li").length === 3);
await page.waitForFunction(() => document.querySelectorAll(".plans .when").length === 3 && ![...document.querySelectorAll(".plans .when")].some(x => x.textContent === "Off"));
await page.locator(".plans [data-on]").nth(2).click(); await page.waitForFunction(() => document.querySelectorAll(".plans .when")[2].textContent === "Off");
await page.click("#autoScans"); await page.waitForFunction(() => [...document.querySelectorAll(".plans .when")].every(x => x.textContent === "Off"));
assert(!(await ask({ action: "getStatus" })).alarms.some(a => a.name.startsWith("scan:")), "nothing is scheduled while automatic scans are off");
await page.click("#autoScans"); await page.waitForFunction(() => document.querySelectorAll(".plans .when")[0].textContent !== "Off");
await shot("app-schedule");
const kept = (await ask({ action: "getStatus" })).settings;
assert.deepEqual([kept.lowesPages, kept.lowesChecks, kept.enabledStores], [2, 1, ["3844"]], "saving a schedule leaves the other settings alone");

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
// The automatic phone page: one setup, then a scan updates it with no click.
await app.evaluate(({ session }, source) => {
  const v = globalThis.__vercel = (0, eval)("(" + source + ")")(process.getBuiltinModule("node:crypto").createHash);
  session.defaultSession.protocol.handle("https", async r => v.fetch(r.url, { method: r.method, headers: Object.fromEntries(r.headers), body: Buffer.from(await r.arrayBuffer()) }));
}, standInVercel.toString());
const online = () => app.evaluate(() => globalThis.__vercel.sites["pennies.vercel.app"].files["deals.json"] || "");
await page.click('#nav a[href="#scan"]'); await page.click('#main [data-act="phonesetup"]');
await page.fill("#ph-site", "https://other.vercel.app"); await page.fill("#ph-key", "vcp_test_key_0123456789abcdef"); await page.click("#phoneForm button");
await page.waitForFunction(() => /nothing was changed there/.test(document.querySelector("#ph-out")?.textContent)); await shot("app-phone-setup");
await page.fill("#ph-site", "https://pennies.vercel.app"); await page.fill("#ph-key", "vcp_test_key_0123456789abcdef"); await page.click("#phoneForm button");
await page.waitForSelector(".qr svg"); await shot("app-phone-code");
const link = new URL(await page.getAttribute("[data-copy]", "data-copy")); assert.equal(link.origin, "https://pennies.vercel.app");
const firstSent = await online(), opened = await unlock(JSON.parse(firstSent), link.searchParams.get("k"));
assert(opened.rows.length > 10); assert(opened.rows.some(r => r.stage === "left_list" || r.stage === "price_gone"), "the vanished item goes along");
await page.click('[data-act="close"]'); await ask({ action: "runNow", type: "clearance" }); await done("clearance", 3);
for (let i = 0; i < 50 && await online() === firstSent; i++) await page.waitForTimeout(200);
assert.notEqual(await online(), firstSent, "a finished scan updates the phone by itself");
await page.waitForFunction(() => /Up to date/.test(document.querySelector("main").textContent)); await shot("app-phone-on");
await page.click('[data-act="phoneoff"]'); await page.waitForSelector('#main [data-act="phonesetup"]'); assert.equal(await online(), "");
await page.click('#nav a[href="#deals"]'); await page.waitForSelector("[data-trip]");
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

// The deep Lowe's scan still runs while Home Depot waits, and reads each store.
await page.evaluate(async () => { const k = "pennytool_v6_settings", s = (await chrome.storage.local.get(k))[k]; await chrome.storage.local.set({ [k]: { ...s, lowesStores: "1664, 1160", lowesDeepPages: 10, lowesDeepChecks: 1 } }); });
await app.windows().find(w => w.url().endsWith("/desktop/engine.html")).evaluate(async () => { Object.assign((await import("/scanner/background.js")).lowesPace, { settle: 150, min: 60, spread: 40 }); });
await page.click('[data-run="lowes-deep"]');
await page.waitForFunction(() => /store 2 of 2/.test(document.querySelector(".progress").textContent), null, { timeout: 30000 }); await shot("app-deep-lowes");
run = await done("lowes-deep", 1);
assert.equal(run.status, "finished", run.reason); assert.deepEqual(run.completedStores, ["L1664", "L1160"], run.reason); assert.equal(run.pages, 22);

await page.goto("pennyscope://app/scanner/dashboard.html"); await page.waitForSelector(".card"); await shot("app-advanced");
assert.match(await page.textContent("header"), /Back to PennyScope/);

// Settings, finds and the schedule survive a restart, and nothing outside the two retailers was called.
assert.deepEqual(await app.evaluate(() => globalThis.__test.outside), []);
await app.evaluate(({ app }) => app.quit()).catch(() => {}); await app.close().catch(() => {});
app = await start(); await standIns(app); page = await mainPage(app); watch(page);
await page.waitForSelector(".deal");
const again = await ask({ action: "getStatus" });
assert(again.alarms.some(a => a.name === "scan:both") && again.alarms.some(a => a.name === "scan:deep"));
assert.equal(again.settings.schedule.length, 3); assert.deepEqual(again.settings.schedule[1].times, ["04:15", "21:30"]); assert.equal(again.settings.schedule[2].on, false);
assert.equal(again.checkpoint.status, "blocked");
await app.evaluate(({ app }) => app.quit()).catch(() => {}); await app.close().catch(() => {});
assert.deepEqual(errors, []);
console.log("Desktop program: scans, vanished price, 2 cent find, lists, trip results, refusal and restart passed");
