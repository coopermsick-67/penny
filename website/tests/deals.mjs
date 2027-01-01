// Deals, sales, held rows, one-time patch, photos and the private guide, through the real API handler.
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { connect } from "./sqlite.mjs";
import { handle } from "../worker/api.mjs";
import { buildDeals, pickDeals, pctOff, isPenny, signalOf, signalRecord, signalPoints } from "../lib/deals.mjs";

const DB = connect(), sql = DB.sqlite, files = new Map();
const BUCKET = { put: async (k, v, o) => files.set(k, { body: v, httpMetadata: o.httpMetadata }), get: async (k) => files.get(k) ?? null };
async function post(route, body = {}, want = 200) {
  const res = await handle(new Request("https://local.invalid/api/" + route, { method: "POST", headers: { "Content-Type": "application/json", "X-MAC": "v8" }, body: JSON.stringify(body) }), { DB, BUCKET });
  const data = await res.json(); assert.equal(res.status, want, route + " " + (data.error ?? "")); return data;
}
for (let a = {}; !a.ready; ) a = await post("bootstrap");

// The patch runs once, fills gaps and keeps what the owner recorded.
const check = (store, sku) => sql.prepare("SELECT * FROM verifications WHERE store=? AND sku=? AND outcome='other'").get(store, sku);
assert.equal(check("3844", "1012594747").price, 1803);
assert.ok(sql.prepare("SELECT count(*) n FROM products WHERE image LIKE '/img/%'").get().n > 200);
assert.equal(sql.prepare("SELECT count(*) n FROM products WHERE image LIKE '/photos/%'").get().n, 0);
for (const { image } of sql.prepare("SELECT image FROM products WHERE image IS NOT NULL").all()) assert.ok(existsSync(new URL("../public" + image, import.meta.url)), image);
const total = sql.prepare("SELECT count(*) n FROM verifications").get().n;
sql.exec("DELETE FROM preferences WHERE key='patch'; UPDATE verifications SET price=999 WHERE sku='1012594747' AND store='3844'; UPDATE products SET image='/api/photo?sku=1012594747&v=1' WHERE sku='1012594747'");
await post("bootstrap");
assert.equal(check("3844", "1012594747").price, 999, "owner price kept");
assert.match(sql.prepare("SELECT image FROM products WHERE sku='1012594747'").get().image, /^\/api\/photo/, "owner photo kept");
assert.equal(sql.prepare("SELECT count(*) n FROM verifications").get().n, total, "no duplicate checks");
sql.exec("UPDATE verifications SET price=1803 WHERE sku='1012594747' AND store='3844'");
console.log("ok one-time patch");

// Prices arrive through the normal import.
const now = Date.now(), iso = (h) => new Date(now - h * 3600000).toISOString();
const at = (store, sku, o) => ({ store, sku, observedAt: iso(2), source: "scan", ...o });
const sku = "1099000001", fp = "1099000002", odd = "1099000003";
let saved = await post("import", { rows: [
  at("3844", sku, { name: "Test drill kit", itemId: "399000001", price: 100, clearance: 49.99, status: "CLEARANCE" }),
  at("3812", sku, { name: "Test drill kit", itemId: "399000001", price: 100, clearance: 20, status: "CLEARANCE" }),
  at("2323", sku, { name: "Test drill kit", itemId: "399000001", price: 100, clearance: 50.04, status: "CLEARANCE" }),
  at("3844", fp, { name: "Test faucet", itemId: "399000002", price: 184, clearance: null, status: "CLEARANCE", penny: true }),
] });
assert.equal(saved.issues.length, 0, JSON.stringify(saved.issues));
const load = async () => buildDeals(await post("deals"), now);
let built = await load();
const item = (s) => built.items.find((i) => i.sku === s), row = (s, store) => item(s)?.rows.find((r) => r.store === store);
assert.equal(pctOff(10000, 5004), 49); assert.equal(pctOff(10000, 5000), 50); assert.equal(pctOff(0, 1), null);
assert.equal(row(sku, "3844").pct, 50); assert.equal(row(sku, "3812").pct, 80); assert.equal(row(sku, "2323"), undefined, "49.96% off is not 50%");
assert.equal(row(sku, "3812").score, null, "clearance has no penny score");
assert.equal(row(fp, "3844").kind, "flag"); assert.ok(row(fp, "3844").score <= 90 && row(fp, "3844").pct === null);
let card = pickDeals(built.items, { q: sku, band: "all", sort: "profit" }).cards;
assert.equal(card.length, 1); assert.equal(card[0].rows.length, 2); assert.equal(card[0].best.store, "3812");
console.log("ok one card per product, exact 50% floor");

// Register truth per store.
assert.deepEqual([row("1010206761", "3844").kind, row("1010206761", "3844").score], ["confirmed", 100]);
assert.deepEqual([row("1012594747", "3844").kind, row("1012594747", "3844").score, row("1012594747", "3844").now], ["rang_normal", 5, 1803]);
for (const i of built.items) for (const r of i.rows) {
  if (r.kind !== "confirmed" && r.score != null) assert.ok(r.score <= 90);
  if (r.pct != null) assert.ok(r.kind === "clearance" && r.pct >= 50 && r.now * 2 <= r.was);
}
const shown = pickDeals(built.items, { band: "all", sort: "profit" });
assert.equal(new Set(shown.cards.map((c) => c.item.sku)).size, shown.cards.length);
assert.ok(shown.cards.every((c) => !c.rows.some((r) => r.aside)) && shown.aside > 0);
for (let i = 1; i < shown.cards.length; i++) assert.ok(shown.cards[i - 1].best.rank >= shown.cards[i].best.rank);
assert.ok(pickDeals(built.items, { band: "clearance", sort: "discount" }).cards.every((c) => !isPenny(c.best)));
// The same rows two weeks later are set aside, never erased.
const later = buildDeals(await post("deals"), now + 9 * 86400000);
assert.match(later.items.find((i) => i.sku === sku).rows[0].aside, /Older/);
assert.equal(pickDeals(later.items, { q: "Test drill", band: "all", sort: "profit" }).cards.length, 1, "search still finds older items");
// A miss sets the item aside, a normal ring drops it to 5, and a newer visible price brings it back.
await post("verify", { store: "3844", sku: fp, outcome: "miss" }); built = await load();
assert.ok(row(fp, "3844").aside === "Not found" && row(fp, "3844").score <= 15);
await post("verify", { store: "3844", sku: fp, outcome: "other", price: 4400 }); built = await load();
assert.deepEqual([row(fp, "3844").kind, row(fp, "3844").score, row(fp, "3844").now], ["rang_normal", 5, 4400]);
console.log("ok register results and aging");

// Sales live in the account, teach other items, and survive a repeated move.
const move = { sales: [1, 2, 3].map((n) => ({ sku, sold: 9000, retail: 10000, at: now - n * 1000 })) };
const before = row(sku, "3812").resale.price;
assert.equal((await post("sales", move)).sales.length, 3); assert.equal((await post("sales", move)).sales.length, 3);
built = await load(); assert.ok(row(sku, "3812").resale.price > before);
const moved = built.items.some((i) => i.sku !== sku && i.rows.some((r) => r.resale && !r.resale.soldBased && r.resale.why.some((w) => /^3 recorded .* sales/.test(w))));
assert.ok(moved, "own sales change other items");
assert.ok(!(await post("product", { sku, store: "3844" })).reports?.some((r) => r.kind === "sale"));
await post("sales", { sales: [{ sku, sold: -5 }] }, 400);
let list = (await post("sales")).sales; for (const s of list) list = (await post("sales", { remove: s.id })).sales;
assert.equal(list.length, 0);
console.log("ok sales");

// A listing mismatch waits for a decision instead of vanishing.
await post("import", { rows: [at("3844", odd, { name: "Odd light", itemId: "399000003", price: 119, status: "ACTIVE" })] });
const clash = ["3844", "3812"].map((s) => at(s, odd, { name: "Odd light", itemId: "399000004", price: 119, clearance: 1.1, status: "CLEARANCE", observedAt: iso(1) }));
saved = await post("import", { rows: clash }); assert.match(saved.issues[0].reason, /Held for review/); assert.equal(saved.held, 2);
await post("import", { rows: clash });
let held = (await post("held")).held; assert.equal(held.length, 1); assert.deepEqual([held[0].n, held[0].current, held[0].internet], [2, "399000003", "399000004"]);
built = await load(); assert.equal(row(odd, "3844"), undefined, "held prices are not shown as deals");
held = (await post("held", { sku: odd, internet: "399000004", action: "accept" })).held; assert.equal(held.length, 0);
built = await load(); assert.deepEqual([row(odd, "3844").pct, row(odd, "3812").now], [99, 110]);
saved = await post("import", { rows: [at("3844", odd, { itemId: "399000009", price: 119, clearance: 2, status: "CLEARANCE", observedAt: iso(0.5) })] });
held = (await post("held", { sku: odd, internet: "399000009", action: "discard" })).held; assert.equal(held.length, 0);
built = await load(); assert.equal(row(odd, "3844").now, 110);
console.log("ok held prices");

// Private files go through the gated API.
const get = (p) => handle(new Request("https://local.invalid/api/" + p, { headers: { "X-MAC": "v8" } }), { DB, BUCKET });
const guide = await get("refresh-guide"); assert.equal(guide.status, 200); assert.ok((await guide.text()).length > 500);
assert.ok(!existsSync(new URL("../public/refresh-guide.txt", import.meta.url)) && !existsSync(new URL("../public/photos", import.meta.url)));
const upload = (bytes) => handle(new Request("https://local.invalid/api/photo?sku=" + sku, { method: "POST", headers: { "X-MAC": "v8", "content-type": "image/png", "content-length": String(bytes.length) }, body: bytes }), { DB, BUCKET });
assert.equal((await upload(new Uint8Array([1, 2, 3, 4, 5]))).status, 400);
const up = await upload(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])); assert.equal(up.status, 200);
assert.equal((await get((await up.json()).image.slice(5))).headers.get("content-type"), "image/png");
console.log("ok private files and photos");

// The backup carries sales, and radar search and sort work.
const radar = await post("cloud-status", { filter: "half", sort: "discount", term: "drill" });
assert.ok(radar.page.rows.length && radar.page.rows.every((r) => r.half));
assert.ok((await post("cloud-status", { filter: "all", sort: "price" })).page.rows.length);
await post("cloud-status", { sort: "constructor" }, 400);
const big = pickDeals(built.items, { q: "", band: "all", sort: "profit" }); assert.ok(big.cards.length > 50);
console.log("ok radar; deals tests passed,", big.cards.length, "current cards");
// Lowe's: its own stores and numbers, a $0.02 floor, and no mixing with Home Depot.
{
  const L = "L1664", HD = "3844", n = Date.now(), t = new Date(n - 3600000).toISOString();
  const lowes = (sku, o) => ({ store: L, sku, itemId: "L100" + sku.slice(1), url: "https://www.lowes.com/pd/Thing/100" + sku.slice(1), observedAt: t, source: "lowes_page", ...o });
  const r = await post("import", { scanner: "pennytool-6.3", rows: [
    lowes("L1234501", { name: "Lowes lamp", price: 80, clearance: 20, status: "CLEARANCE", photoUrl: "https://mobileimages.lowes.com/productimages/a/b.jpg?size=pdhi" }),
    lowes("L1234502", { name: "Lowes saw", price: 120, clearance: 0.02, status: "CLEARANCE" }),
    lowes("L1234503", { name: "Lowes rug", price: 100, clearance: 40, status: "MARKDOWN", photoUrl: "https://evil.example/x.jpg" }),
    { ...lowes("L1234504", { name: "Wrong chain", price: 10 }), store: HD },
    { ...lowes("L1234505", { name: "Wrong listing", price: 10 }), itemId: "399000009", url: undefined },
    { store: HD, sku: "1099000077", itemId: "399000077", name: "HD two cents", price: 50, clearance: 0.02, status: "CLEARANCE", observedAt: t, source: "homedepot_graphql_mediaPriceInventory" },
  ] });
  assert.deepEqual(r.issues.map((i) => i.line), [4, 5], JSON.stringify(r.issues));
  const data = await post("deals"), made = buildDeals(data, n), get = (sku) => made.items.find((i) => i.sku === sku);
  assert.equal(data.stores.filter((s) => s.store.startsWith("L")).length, 19);
  const [lamp, saw, rug] = ["L1234501", "L1234502", "L1234503"].map(get);
  assert.deepEqual([lamp.rows[0].kind, lamp.rows[0].pct, lamp.link, lamp.image], ["clearance", 75, "https://www.lowes.com/pd/Thing/1001234501", "https://mobileimages.lowes.com/productimages/a/b.jpg?size=pdhi"]);
  assert.deepEqual([saw.rows[0].kind, saw.rows[0].now, saw.rows[0].score <= 90], ["cent", 2, true]);
  assert.match(saw.rows[0].why[0], /\$0\.02/);
  assert.deepEqual([rug.rows[0].markdown, rug.image], [true, null]);
  assert.equal(get("1099000077").rows[0].kind, "clearance", "$0.02 at Home Depot is not a penny");
  const only = (store) => pickDeals(made.items, { q: "", band: "all", sort: "profit", store }).cards;
  assert.ok(only("lowes").length >= 3 && only("lowes").every((c) => c.rows.every((x) => x.store.startsWith("L"))));
  assert.ok(only("homedepot").every((c) => c.rows.every((x) => !x.store.startsWith("L"))));
  // A plain item number typed at a Lowe's store is understood, and $0.02 at the register confirms it.
  const s = (await post("snapshot")).settings;
  const log = await post("field-check", { zip: s.zip, radius: s.radius, store: L, sku: "1234501", method: "register", amount: "0.02", confirm: true });
  assert.deepEqual([log.sku, log.cents], ["L1234501", 2]);
  const after = buildDeals(await post("deals"), Date.now()).items.find((i) => i.sku === "L1234501").rows[0];
  assert.deepEqual([after.kind, after.now, after.score], ["confirmed", 2, 100]);
  assert.ok((await post("lookup", { query: "1234502", kind: "auto" })).list.some((p) => p.sku === "L1234502"));
  const list = await post("scan-list", { stores: [L] }); assert.ok(list.skus.every((x) => x.startsWith("L")));
  // A clearance price that disappears is a lead, never a claim.
  await post("import", { scanner: "pennytool-6.3", rows: [lowes("L1234503", { name: "Lowes rug", price: null, clearance: null, status: "CLEARANCE", observedAt: new Date(n - 60000).toISOString() })] });
  const gone = buildDeals(await post("deals"), Date.now()).items.find((i) => i.sku === "L1234503").rows[0];
  assert.deepEqual([gone.kind, gone.pct], ["removed", null]); assert.ok(gone.score <= 90);
}
console.log("ok Lowe's stores, $0.02 floor, chain filter and register check");


// A missing clearance price counts the same whether or not the item can be ordered.
const quiet = "1099000011", oven = "1099000012", twice = "1099000013", noted = "1099000014";
saved = await post("import", { rows: [
  at("3844", quiet, { name: "Quiet lamp", itemId: "399000011", price: 90, clearance: null, status: "CLEARANCE" }),
  at("3844", oven, { name: "30 in. Double Wall Oven", itemId: "399000012", price: 4229, clearance: null, status: "CLEARANCE", penny: true }),
  at("3844", noted, { name: "Electric Pressure Washer", itemId: "399000014", price: 400, clearance: null, status: "CLEARANCE", penny: true }),
  ...["3844", "3812", "2323"].map((s) => at(s, twice, { name: "Rang twice", itemId: "399000013", price: 90, clearance: null, status: "CLEARANCE" })),
] });
assert.equal(saved.issues.length, 0, JSON.stringify(saved.issues)); built = await load();
assert.equal(row(quiet, "3844").kind, "flag"); assert.ok(row(quiet, "3844").score >= 50 && row(quiet, "3844").score <= 90);
assert.match(row(oven, "3844").aside, /appliance/); assert.equal(row(noted, "3844").aside ?? null, null, "a pressure washer is not an appliance");
const prior = row(twice, "3844").score;
await post("verify", { store: "3812", sku: twice, outcome: "other", price: 9000 }); built = await load();
const once = row(twice, "3844"); assert.ok(once.score < prior && !once.aside, "one normal price elsewhere lowers it");
await post("verify", { store: "2323", sku: twice, outcome: "other", price: 9000 }); built = await load();
assert.match(row(twice, "3844").aside, /Rang normal at 2 stores/);
console.log("ok signals, appliances and normal prices elsewhere");

// What past checks teach the score. A few results barely move it, and never past 90.
let serial = 0;
const seen = (before, outcome, n) => Array.from({ length: n }, () => ({ store: "3844", sku: "x" + serial++, at: now, outcome, before }));
const flagged = { status: "CLEARANCE", flag: 1, local: null }, off = { status: "CLEARANCE", flag: 0, local: null };
assert.deepEqual([signalOf(flagged), signalOf(off), signalOf({ status: "ACTIVE", flag: 0, local: null })], ["flag", "quiet", "normal"]);
const learned = signalRecord([...seen(off, "cent", 2), ...seen(flagged, "other", 2), ...seen(null, "cent", 3), ...seen(off, "miss", 4)]);
assert.deepEqual([learned.by.quiet.wins, learned.by.flag.wins, learned.by.flag.tries, learned.unscanned], [2, 0, 2, 3]);
const few = signalPoints(signalRecord([...seen(off, "cent", 2), ...seen(flagged, "other", 2)]), "quiet"), many = signalPoints(signalRecord([...seen(off, "cent", 30), ...seen(flagged, "other", 30)]), "quiet");
assert.ok(few > 0 && many > few && few <= 15, few + " then " + many);
console.log("ok learning from register results:", few, "points after 4,", many, "after 60");

// A result kept on the phone is saved once, however often it is sent.
const id = crypto.randomUUID(), late = { id, at: now - 3 * 3600000, store: "3844", sku: quiet, outcome: "cent" };
await post("verify", late); await post("verify", late);
assert.deepEqual({ ...sql.prepare("SELECT count(*) n, max(at) at FROM verifications WHERE id=?").get(id) }, { n: 1, at: late.at });
await post("verify", { ...late, id: crypto.randomUUID(), at: now + 86400000 }, 400); await post("verify", { ...late, id: "x" }, 400);
console.log("ok late results are saved once");

// Backup and restore: what was lost comes back, what changed since stays.
const dump = async (table) => { const rows = []; for (;;) { const r = await (await handle(new Request("https://local.invalid/api/export?table=" + table + "&offset=" + rows.length), { DB, BUCKET })).json(); rows.push(...r.rows); if (r.rows.length < 500) return rows; } };
const checksKept = await dump("verifications"), productsKept = await dump("products");
const allChecks = sql.prepare("SELECT * FROM verifications ORDER BY id").all();
sql.exec("DELETE FROM verifications WHERE store='3844'"); sql.prepare("UPDATE products SET name='Newer name' WHERE sku=?").run(quiet);
let back = 0; for (const [table, rows] of [["verifications", checksKept], ["products", productsKept]]) for (let i = 0; i < rows.length; i += 200) back += (await post("restore", { table, rows: rows.slice(i, i + 200) })).added;
assert.ok(back > 0); assert.deepEqual(sql.prepare("SELECT * FROM verifications ORDER BY id").all(), allChecks);
assert.equal(sql.prepare("SELECT name FROM products WHERE sku=?").get(quiet).name, "Newer name");
await post("restore", { table: "sqlite_master", rows: [{}] }, 400); await post("restore", { table: "verifications", rows: [] }, 400);
console.log("ok backup and restore:", back, "rows back");
sql.close();
