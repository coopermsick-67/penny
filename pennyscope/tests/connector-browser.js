// Loads the real extension in Chromium and runs it against a fake Home Depot.
// Proves the scan logic. It does not prove the live site answers the same way.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { openStore } from "../lib/store.js";
import { ITEMID_MAP, STORES } from "../scan-connector/catalog.js";
import { TRACKER_ORIGIN } from "../scan-connector/website.js";
import { connect } from "../../website/tests/sqlite.mjs";
import { handle } from "../../website/worker/api.mjs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ext = fileURLToPath(new URL("../scan-connector", import.meta.url));
const ctx = await chromium.launchPersistentContext(mkdtempSync(join(tmpdir(), "ps-")), { channel: "chromium", headless: true, acceptDownloads: true, args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
const cors = { "access-control-allow-origin": "https://www.homedepot.com", "access-control-allow-credentials": "true", "access-control-allow-headers": "content-type,x-experience-name,x-hd-dc" };
const skuOf = Object.fromEntries(Object.entries(ITEMID_MAP).map(([s, i]) => [i, s]));
const [A, B, C, D] = Object.keys(ITEMID_MAP);
// The four kinds of row that matter, by SKU. Everything else is regular price.
const special = { [A]: [100, null, "CLEARANCE"], [B]: [100, 49.99, "CLEARANCE"], [C]: [100, 50.04, "CLEARANCE"], [D]: [200, 20, "CLEARANCE"] };
// The real website server code, on an empty in-memory database.
const DB = connect(); let siteDown = false;
const website = async (route, body = {}) => (await handle(new Request(TRACKER_ORIGIN + "/api/" + route, { method: "POST", headers: { "Content-Type": "application/json", "X-MAC": "v8" }, body: JSON.stringify(body) }), { DB })).json();
for (let a = {}; !a.ready; ) a = await website("bootstrap");
const calls = { price: 0, aisle: [], search: 0, photo: 0 };
// A fake clearance list: page 1 and 2 hold different products, page 3 repeats page 2.
const lists = { seen: [], mode: "ok" };
function listPage(url) {
  lists.seen.push(url.pathname + url.search);
  if (lists.mode === "403") return { status: 403, contentType: "text/html", body: "<title>Access Denied</title>" };
  const n = Math.min(1, Number(url.searchParams.get("Nao") || 0) / 24);
  const p = (k) => [k, { itemId: "88888880" + k, identifiers: { storeSkuNumber: "108888880" + k, productLabel: "List item " + k }, 'pricing({"storeId":"3844"})': { value: 50, clearance: { value: 12.5 } }, 'fulfillment({"storeId":"3844"})': { anchorStoreStatusType: "CLEARANCE", fulfillmentOptions: [] } }];
  return { contentType: "text/html", body: `<title>Clearance Tools - The Home Depot</title><script>window.__APOLLO_STATE__=${JSON.stringify(Object.fromEntries([p(n * 2), p(n * 2 + 1)]))}</script>` };
}
let refuseAfter = Infinity, refuseSearch = false;
await ctx.route("**/*", async (route) => {
  const url = new URL(route.request().url());
  if (/^\/b\//.test(url.pathname)) return route.fulfill(listPage(url));
  if (url.hostname === "www.homedepot.com") return route.fulfill({ contentType: "text/html", body: `<header>Hi, Tester My Account</header><script>window.__APOLLO_STATE__={"p":{itemId:"999999901",identifiers:{storeSkuNumber:"1099999901",productLabel:"Page only faucet",modelNumber:"M1"},media:{images:[{url:"https://images.thdstatic.com/x_<SIZE>.jpg"}]},'pricing({"storeId":"3844"})':{value:80,clearance:{value:30}},'fulfillment({"storeId":"3844"})':{anchorStoreStatusType:"CLEARANCE",fulfillmentOptions:[]}}}</script>` });
  if (url.origin === TRACKER_ORIGIN) {
    if (!url.pathname.startsWith("/api/")) return route.fulfill({ contentType: "text/html", body: "<title>PennyScope</title>" });
    if (siteDown) return route.fulfill({ status: 403, body: "no" });
    const res = await handle(new Request(url, { method: "POST", headers: { "Content-Type": "application/json", "X-MAC": route.request().headers()["x-mac"] }, body: route.request().postData() }), { DB });
    return route.fulfill({ status: res.status, contentType: "application/json", body: await res.text() });
  }
  if (url.hostname !== "apionline.homedepot.com") return route.abort();
  if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
  const { operationName: op, variables: v, query } = route.request().postDataJSON();
  const ok = (data) => route.fulfill({ status: 200, headers: cors, contentType: "application/json", body: JSON.stringify({ data }) });
  if (op === "searchModel") { calls.search++; return refuseSearch ? route.fulfill({ status: 403, headers: cors }) : ok({ searchModel: { products: [] } }); }
  if (op === "aislebay") { calls.aisle.push(...v.storeSkuIds); return ok({ aislebay: { storeSkus: v.storeSkuIds.map((s) => ({ storeSkuId: s, aisleBayInfo: { aisle: "12", bay: "003" } })) } }); }
  if (query.includes("media{")) { calls.photo++; return ok({ products: v.itemIds.map((id) => ({ itemId: id, identifiers: { storeSkuNumber: id === ITEMID_MAP[B] ? "1000000000" : skuOf[id], modelNumber: "MODEL" }, media: { images: [{ url: `https://images.thdstatic.com/${id}_<SIZE>.jpg` }] } })) }); }
  if (calls.price++ >= refuseAfter) return route.fulfill({ status: 403, headers: cors });
  return ok({ products: v.itemIds.map((id) => { const [p, c, st] = special[skuOf[id]] ?? [25, null, "ACTIVE"]; return { itemId: id, identifiers: { productLabel: "Item " + skuOf[id], storeSkuNumber: skuOf[id] }, pricing: { value: p, clearance: c == null ? null : { value: c } }, fulfillment: { anchorStoreStatusType: st, fulfillmentOptions: [{ type: "delivery", fulfillable: true }] } }; }) });
});
const sw = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent("serviceworker");
const popup = await ctx.newPage();
await popup.goto(`chrome-extension://${new URL(sw.url()).host}/popup.html`);
const send = (m) => popup.evaluate((x) => chrome.runtime.sendMessage(x), m);
const settle = async () => { for (let i = 0; i < 300; i++) { await popup.waitForTimeout(400); const s = await send({ action: "getStatus" }); if (!s.running && s.progress.state !== "running") return s; } throw new Error("scan did not end"); };
// Two stores keep the test short. The file the person gets is read back from the downloads call.
await sw.evaluate(async () => { await chrome.storage.local.set({ pennyscope_scan_settings: { enabledStores: ["3844", "3812"], deepLookupCap: 3, notifications: false } }); globalThis.__csv = []; chrome.downloads.download = async (o) => { globalThis.__csv.push(o.url); return 1; }; });
const fullCsv = async () => { const r = await send({ action: "downloadCsv", kind: "full" }); assert.ok(r.ok, JSON.stringify(r)); return Buffer.from((await sw.evaluate(() => globalThis.__csv.at(-1))).split(",")[1], "base64").toString("utf8"); };
const tab = await ctx.newPage(); await tab.goto("https://www.homedepot.com/");

const mapped = Object.keys(ITEMID_MAP).length, chunks = Math.ceil(mapped / 12);
// 1. Refused part way through the second store: nothing already priced is lost.
refuseAfter = chunks + 40;
await send({ action: "runDeep" });
let s = await settle();
assert.match(s.progress.text, /blocked the scan \(HTTP 403\).*including \d+ rows here/s);
assert.equal(calls.search, 0, "no SKU search before prices");
const afterStop = calls.price;
await popup.waitForTimeout(1500);
assert.equal(calls.price, afterStop, "a refusal is a full stop");
const partial = await fullCsv();
assert.ok(partial.includes(`3844,${B},`), "first store survived");
console.log("ok refusal keeps finished prices:", s.progress.text);

// 2. Resume asks only for what is missing, then finishes even if search is refused.
refuseAfter = Infinity; refuseSearch = true; const before = calls.price;
await send({ action: "resume" });
s = await settle();
assert.match(s.progress.text, /Done/);
assert.ok(calls.price - before <= chunks - 30, `resume re-asked too much: ${calls.price - before} of ${chunks}`);
assert.equal(s.checkpoint.status, "finished");
console.log(`ok resume used ${calls.price - before} price requests, a full store is ${chunks}`);

// 3. Aisles are looked up for 50%+ and penny rows only.
assert.deepEqual([...new Set(calls.aisle)].sort(), [A, B, D].sort());
console.log("ok aisle lookups only for deals, including 50-74%");

// 4. Products on a page the person opened, including a SKU outside the catalog.
await tab.bringToFront();
const saved = await sw.evaluate(async () => { const t = (await chrome.tabs.query({ url: "https://www.homedepot.com/*" }))[0]; await chrome.tabs.update(t.id, { active: true }); return t.id; }); assert.ok(saved);
const page = await send({ action: "savePage" });
assert.deepEqual([page.ok, page.products, page.deals, page.added], [true, 1, 1, 1], JSON.stringify(page));
console.log("ok page capture");

// 5. The exact file goes into the app.
const csv = await fullCsv();
const app = openStore(":memory:"); const r = app.import("scan.csv", csv);
assert.deepEqual([r.penny, r.clearance50, r.clearance75], [2, 3, 2], JSON.stringify(r));
const st = app.state(), get = (sku) => st.items.find((i) => i.store === "3844" && i.sku === sku);
assert.equal(get(B).pct, 50); assert.equal(get(C), undefined, "49.96% off is not 50%"); assert.equal(get(A).signal, "fingerprint");
assert.match(st.products[A].photo, /thdstatic/); assert.equal(get(B).loc, "EXACT Aisle 12, Bay 3");
assert.ok(!/1000000000/.test(csv) && !st.products[B].photo.includes("thdstatic"), "a photo whose SKU differs is refused");
assert.equal(st.products["1099999901"].photo, "https://images.thdstatic.com/x_600.jpg");
console.log("ok scanner CSV imports into the app:", r.verifiedRows, "rows");

// 5b. The same results go straight to the website. A failure keeps them here.
const shut = await send({ action: "sendToWebsite" }); assert.match(shut.message, /opening/);
const site = await ctx.waitForEvent("page", { timeout: 1000 }).catch(() => ctx.pages().find((p) => p.url().startsWith(TRACKER_ORIGIN)));
await site.waitForLoadState(); siteDown = true;
assert.match((await send({ action: "sendToWebsite" })).message, /Stopped after 0/); siteDown = false;
const unnamed = () => DB.sqlite.prepare("SELECT count(*) n FROM products WHERE name IS NULL").get().n, blank = unnamed();
const sent = await send({ action: "sendToWebsite" }); assert.ok(sent.ok && sent.sent > 1000, JSON.stringify(sent));
const deals = await website("deals"), got = (sku) => deals.pairs.find((p) => p.store === "3844" && p.sku === sku);
assert.deepEqual([got(B).local, got(B).base, got(A).flag, got(D).local], [4999, 10000, 1, 2000]);
assert.ok(unnamed() < blank, "scans fill in missing names");
console.log(`ok sent ${sent.sent} rows to the website, ${sent.rejected} held or refused, ${blank - unnamed()} missing names filled`);

// 6. Clearance only leaves pennies out of the file.
await send({ action: "setMode", value: "clearance" });
const only = await fullCsv();
assert.ok(only.includes(`3844,${B},`) && !only.includes(`3844,${A},`));
console.log("ok clearance only mode");
// 7. List pages add products the scanner did not know, then those are priced at every store.
await send({ action: "setMode", value: "all" });
refuseSearch = false; await sw.evaluate(async () => { const k = "pennyscope_scan_settings", v = (await chrome.storage.local.get(k))[k]; await chrome.storage.local.set({ [k]: { ...v, hdPageGapMs: 20 } }); });
const shop = await ctx.newPage(); await shop.goto("https://www.homedepot.com/b/Tools/Clearance/N-1?Nao=48#x"); await shop.bringToFront();
assert.deepEqual(await send({ action: "addPage" }), { ok: true, store: "Home Depot" }); assert.match((await send({ action: "addPage" })).message, /already/);
await shop.goto("https://www.homedepot.com/p/Thing/1"); assert.match((await send({ action: "addPage" })).message, /list, category or search/);
lists.seen = []; for (const k of [0, 1, 2, 3]) { skuOf["88888880" + k] = "108888880" + k; special["108888880" + k] = [50, 12.5, "CLEARANCE"]; }
const known = (await send({ action: "getStatus" })).catalogCount; await send({ action: "runDeep" }); s = await settle();
assert.match(s.progress.text, /Done/); assert.deepEqual(lists.seen, ["/b/Tools/Clearance/N-1", "/b/Tools/Clearance/N-1?Nao=24", "/b/Tools/Clearance/N-1?Nao=48"]);
assert.equal(s.catalogCount, known + 4); assert.equal(s.hd.found.added, 4);
const found = await fullCsv(); for (const store of ["3844", "3812"]) assert.ok(found.includes(`${store},1088888803,`), "new item priced at " + store);
assert.ok(!ctx.pages().some((p) => /\/b\//.test(p.url())), "its own tab is closed again");
console.log("ok list pages add", s.hd.found.added, "new items");
lists.mode = "403"; lists.seen = []; const quiet = calls.price; await send({ action: "runDeep" }); s = await settle();
assert.match(s.progress.text, /Home Depot answered with HTTP 403/); assert.equal(lists.seen.length, 1, "no second try"); assert.equal(calls.price, quiet, "no price requests after a refusal");
console.log("ok a refused list page stops the whole scan");
console.log(`requests per full scan: ${chunks * STORES.length} price (was the same), 0 aisle calls for unpriceable SKUs (was ${Math.ceil((5433 - mapped) / 20) * STORES.length}), up to 300 searches, last (was 1200, first)`);
await ctx.close();
