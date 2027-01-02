// Checks the web version of the interface: node tools/test-app.mjs [screenshot folder] [live address]
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { join, extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import * as model from "../app/model.js";
const { lock } = createRequire(import.meta.url)("../desktop/phone.cjs");
const { chromium } = createRequire(import.meta.url)("playwright");
const root = fileURLToPath(new URL("../app/", import.meta.url)), shots = process.argv[2];

// Copies must match the scanner's own file.
assert(readFileSync(root + "lists.js", "utf8").endsWith(readFileSync(new URL("../scanner/lists.js", import.meta.url), "utf8")), "run node tools/build-app.mjs");

const now = new Date().toISOString();
const row = (o = {}) => ({ r: "homedepot", store: "3844", sku: "1010206761", item: "312345678", name: "Brass faucet", price: 100, now: 25, last: null, stage: "75", stock: 3, aisle: "12/004", at: now, score: 50, unit: "", link: "", ...o });
assert.equal(model.cleanRow(row({ store: "L1664" })), null, "store and retailer must agree");
assert.equal(model.cleanRow(row({ stage: "<b>" })), null);
assert.equal(model.cleanRow(row({ link: "javascript:alert(1)" })).link, "");
assert.equal(model.cleanRow(row({ link: "https://evil.example/?homedepot.com" })).link, "");
assert.equal(model.money(0.02), "2¢"); assert.equal(model.money(1.5), "$1.50"); assert.equal(model.pct(row({ price: 45.47, now: 22.74 })), 50);
assert.equal(model.mergeRows([row({ at: new Date(Date.now() - 864e5).toISOString(), now: 50 })].map(model.cleanRow), [model.cleanRow(row())])[0].now, 25);
assert.deepEqual(model.readNumber("1010-206-761").kinds, ["homedepot"]); assert.deepEqual(model.readNumber("515933").kinds, ["homedepot", "lowes"]); assert.deepEqual(model.readNumber("abc").kinds, []);
const many = Array.from({ length: 250 }, (_, i) => model.cleanRow(row({ sku: String(1010206000 + i), name: "Item number " + i })));
const back = await model.unpackRows(await model.packRows(many, { 3844: "Milford" }));
const weak = model.cleanRow(row({ stage: "left_list", now: null, last: 10, clue: 33 })), strong = { ...weak, clue: 60 };
assert.equal(model.isSignal(weak), false); assert.equal(model.isSignal(strong), true);
assert.deepEqual([weak, strong, model.cleanRow(row({ sku: "1010206764", stage: "cent", now: 0.01 }))].sort(model.compare("best")).map(x => x.clue), [0, 60, 33]);
assert.equal((await model.unpackRows(await model.packRows([strong], {}))).rows[0].stage, "left_list");
assert.equal(back.rows.length, 250); assert.equal(back.stores[3844], "Milford"); assert.equal(back.rows[7].name, "Item number 7");

const types = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".txt": "text/plain", ".png": "image/png", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json" };
const headers = Object.fromEntries(JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url))).headers[0].headers.map(h => [h.key, h.value]));
let sent = "";
const server = createServer(async (req, res) => {
  if (sent && req.url.startsWith("/deals.json")) { res.writeHead(200, { ...headers, "content-type": "application/json" }); return res.end(sent); }
  const path = normalize(new URL(req.url, "http://x").pathname).replace(/^\/$/, "/index.html");
  try { const body = await readFile(join(root, path)); res.writeHead(200, { ...headers, "content-type": types[extname(path)] || "application/octet-stream" }); res.end(body); } catch { res.writeHead(404); res.end(); }
}).listen(0, "127.0.0.1");
await new Promise(r => server.once("listening", r));
const base = process.argv[3] || "http://127.0.0.1:" + server.address().port + "/";
const browser = await chromium.launch(), errors = [];
const open = async (name, options) => {
  const ctx = await browser.newContext(options), page = await ctx.newPage();
  page.on("pageerror", e => errors.push(name + ": " + e)); page.on("console", m => m.type() === "error" && errors.push(name + ": " + m.text()));
  const shot = async view => {
    await page.evaluate(() => document.fonts.ready);
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth); assert(wide <= 0, name + " " + view + " scrolls sideways by " + wide);
    if (shots) await page.screenshot({ path: join(shots, "web-" + name + "-" + view + ".png") });
  };
  return { page, shot };
};
const rows = [row({ name: '<img src=x onerror="window.pwned=1"> Faucet' }), row({ sku: "1010206762", stage: "price_gone", now: null, last: 12.5, name: "Vanity light 3-light brushed nickel" }), row({ r: "lowes", store: "L1664", sku: "515933", item: "5000000001", stage: "cent", now: 0.02, price: 19.98, name: "Kobalt 106-piece bit set" }),
  ...Array.from({ length: 30 }, (_, i) => row({ sku: String(1010300000 + i), name: "Clearance item " + i, now: 20 + i, price: 1299 }))];
const payload = { format: "pennyscope-export-v1", at: now, stores: { 3844: "Milford", L1664: "Milford-Miami Township" }, lists: [], rows };

const run = async (name, options) => {
  const { page, shot } = await open(name, options);
  await page.goto(base); await page.waitForSelector(".deal"); await shot("first");
  assert.match(await page.textContent("h1"), /Penny list/); assert.equal(await page.locator(".deal").count(), 9);
  // Same hand-off the scanner uses.
  await page.evaluate(p => { localStorage.setItem("pennyscope.inbox", JSON.stringify(p)); dispatchEvent(new Event("pennyscope-inbox")); }, payload);
  await page.goto(base + "#deals"); await page.waitForFunction(() => /33 deals, 2 penny leads/.test(document.querySelector("h1").textContent)); await shot("deals");
  assert.equal(await page.evaluate(() => window.pwned), undefined); assert.match(await page.textContent(".deals"), /<img src=x/);
  await page.fill("#f-q", "kobalt"); assert.equal(await page.locator(".deal").count(), 1); assert.equal(await page.evaluate(() => document.activeElement.id), "f-q"); await page.fill("#f-q", "");
  await page.locator("[data-trip]").nth(0).click(); await page.locator("[data-trip]").nth(1).click();
  await page.click('[data-act="phone"]'); await page.waitForSelector(".qr svg"); await shot("phone");
  const link = await page.getAttribute("[data-copy]", "data-copy");
  await page.click('[data-act="close"]');
  await page.click('#nav a[href="#trip"]'); await page.locator('[data-result="confirmed"]').first().click(); assert.equal(await page.locator('[data-result][aria-pressed="true"]').count(), 1); await shot("trip");
  await page.click('#nav a[href="#check"]'); await page.fill("#code", "515933"); await page.press("#code", "Enter"); assert.match(await page.textContent("main"), /On the penny list for Lowe's/); await shot("check");
  await page.click('#nav a[href="#stores"]'); await page.fill("#zip", "45150"); await page.press("#zip", "Enter"); await page.waitForSelector(".stores li"); assert.match(await page.textContent(".stores"), /Home Depot Milford/); assert.match(await page.textContent(".stores"), /Lowe's Milford/); await shot("stores");
  await page.click('#nav a[href="#learn"]'); await shot("learn");
  await page.click('#nav a[href="#list"]'); await page.click('[data-act="paste"]'); await page.fill("#p-t", "SKU 1010-206-799 Moen faucet 12/30/2026"); await page.click("#pasteForm .button"); await page.waitForFunction(() => /Moen faucet/.test(document.querySelector("main").textContent));
  await page.reload(); await page.waitForSelector(".deal"); assert.match(await page.textContent("main"), /Moen faucet/, "lists are remembered");
  // A second device opens the link and sees the deals.
  const other = await open(name + "-receiver", options); await other.page.goto(link); await other.page.waitForFunction(() => /33 deals/.test(document.querySelector("h1").textContent)); assert.equal(new URL(other.page.url()).hash, "#deals");
  await other.page.goto(base + "#d=broken"); await other.page.waitForFunction(() => /damaged/.test(document.querySelector("#toast").textContent));
};
await Promise.all([run("desktop", { viewport: { width: 1280, height: 860 } }), run("phone", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: "dark" })]);
// A phone opens the private link once. After that the plain address is enough and new deals appear by themselves.
if (!process.argv[3]) {
  const key = "k".repeat(42) + "A", later = new Date(Date.now() + 60000).toISOString();
  const signs = [row({ sku: "1010206770", name: "Pendant light", price: 80, now: null, last: 8, stage: "left_list", clue: 74, why: "off the clearance list, full price showing again, was 90% off, 2 still on the shelf" }), row({ sku: "1010206771", name: "Wall sconce", stage: "left_list", now: null, last: 20, clue: 33, why: "was 75% off" }), row({ clue: 18, why: "marked down 2 times" })];
  sent = lock({ ...payload, rows: [...signs, ...rows.slice(1)] }, key);
  const { page, shot } = await open("linked", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await page.goto(base + "?k=" + key); await page.waitForFunction(() => /penny leads/.test(document.querySelector("h1").textContent)); await shot("deals");
  assert.match(await page.textContent("#fresh"), /updates by itself/); assert.match(await page.textContent(".deals"), /2 still on the shelf/);
  assert.equal(await page.locator('link[rel="manifest"]').count(), 0); assert.equal(await page.locator('[data-act="phone"]').count(), 0);
  await page.click('#nav a[href="#list"]'); await page.waitForFunction(() => /^Penny list/.test(document.querySelector("h1").textContent)); const body = await page.textContent("main"); await shot("list");
  assert(body.indexOf("Pendant light") < body.indexOf("Close to a penny") && body.indexOf("Wall sconce") > body.indexOf("Close to a penny"), "weak trails are not called leads");
  await page.goto(base); await page.waitForFunction(() => /penny leads/.test(document.querySelector("h1").textContent));
  sent = lock({ ...payload, at: later, rows: [row({ sku: "1010206780", name: "Fresh find" })] }, key);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); await page.waitForFunction(() => /^1 deal/.test(document.querySelector("h1").textContent));
  sent = lock({ ...payload, at: now }, "z".repeat(42) + "A");
  await page.reload(); await page.waitForFunction(() => /out of date/.test(document.querySelector("main").textContent));
}
await browser.close(); server.close();
assert.deepEqual(errors, []);
console.log("Web version: data cleaning, hand-off, phone link, trip, check, stores and lists passed at " + (process.argv[3] || "local server"));
