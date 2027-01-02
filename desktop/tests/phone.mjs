// The automatic phone page without the program around it. Runs in plain Node.
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { unlock } from "../../app/model.js";
import { standInVercel } from "./vercel.mjs";
const { createPhone } = createRequire(import.meta.url)("../phone.cjs");
const root = fileURLToPath(new URL("../../", import.meta.url)), file = join(mkdtempSync(join(tmpdir(), "ps-phone-")), "phone.json");
const safe = { encryptString: s => Buffer.from(s).reverse(), decryptString: b => Buffer.from(b).reverse().toString() };
const v = standInVercel(createHash), host = "pennies.vercel.app", site = "https://" + host + "/";
const make = () => createPhone({ file, folder: join(root, "app"), config: join(root, "vercel.json"), version: "1", safe, fetch: v.fetch, pace: { poll: 1, polls: 5, retry: 30, gap: 80 } });
const deal = (sku, o = {}) => ({ r: "homedepot", store: "3844", sku, item: "", name: "Lamp " + sku, price: 80, now: 0.8, last: null, stage: "dollar", stock: 2, aisle: "", at: new Date().toISOString(), score: 5, clue: 40, why: "", unit: "", link: "", ...o });
const load = (at, ...rows) => ({ format: "pennyscope-export-v1", at, stores: { 3844: "Milford" }, lists: [], rows });
const online = async key => { const f = v.sites[host].files["deals.json"]; return f && unlock(JSON.parse(f), key); };
const wait = async (fn, text) => { for (let i = 0; i < 200; i++) { if (await fn()) return; await new Promise(r => setTimeout(r, 10)); } throw Error("timed out: " + text); };
const one = load("2027-01-02T10:00:00.000Z", deal("873577"));
let phone = make();

// Setup refuses what it should and changes nothing while doing so.
const fails = (setup, text) => assert.rejects(phone.connect({ site, key: v.key, payload: one, ...setup }), text);
await fails({ site: "http://pennies.vercel.app" }, /starting with https/);
await fails({ site: "https://nowhere.vercel.app" }, /did not open/);
await fails({ site: "https://other.vercel.app" }, /not PennyScope, so nothing was changed/);
await fails({ key: "vcp_wrong_key_0123456789abcdef" }, /did not accept the key/);
await fails({ key: "short" }, /does not look like/);
await fails({ payload: load("2027-01-02T10:00:00.000Z") }, /Run a scan first/);
v.protect = true; await fails({}, /Vercel Authentication/); v.protect = false;
assert.equal(v.deploys, 0); assert.equal(existsSync(file), false); assert.equal(phone.status().on, false);

const set = await phone.connect({ site, key: v.key, payload: one });
const key = new URL(set.link).searchParams.get("k");
assert.match(key, /^[\w-]{43}$/); assert.equal((await online(key)).rows[0].sku, "873577");
assert(!v.sites[host].files["deals.json"].includes("873577"), "deals are locked"); await assert.rejects(online("A".repeat(43)));
assert.match(v.sites[host].files["app.js"], /linkKey/); assert.equal(JSON.parse(v.sites[host].files["vercel.json"]).outputDirectory, ".");
assert(!readFileSync(file, "utf8").includes(v.key), "the key is not stored in plain text"); assert(!JSON.stringify(set).includes(v.key));

// The same deals are not sent twice. New ones wait for the gap, and only the newest go out.
assert.equal(phone.publish({ ...one, at: "2027-01-02T10:05:00.000Z", rows: one.rows.map(r => ({ ...r, score: 9, clue: 50 })) }).same, true);
const first = v.uploads;
assert.equal(phone.publish(load("2027-01-02T11:00:00.000Z", deal("111111"))).waiting, true);
phone.publish(load("2027-01-02T12:00:00.000Z", deal("222222")));
await wait(() => v.deploys === 2 && !phone.status().busy, "second update");
assert.equal((await online(key)).rows[0].sku, "222222"); assert.equal(v.uploads, first + 1, "only the deals file is uploaded again");

// After a restart it carries on with the same link. Lost files and a lost connection repair themselves.
phone = make(); assert.equal(phone.status().link, set.link);
v.forget = true; assert.equal((await phone.update(load("2027-01-02T13:00:00.000Z", deal("333333")))).ok, true);
v.down = true; assert.match((await phone.update(load("2027-01-02T14:00:00.000Z", deal("444444")))).reason, /could not be reached/); assert.match(phone.status().error, /reached/);
v.down = false; await wait(async () => (await online(key)).rows[0].sku === "444444" && !phone.status().error, "retry");
// A deleted key is reported and not retried.
const good = v.key; v.key = "vcp_replaced_0123456789abcdefgh"; assert.match((await phone.update(load("2027-01-02T15:00:00.000Z", deal("555555")))).reason, /did not accept/);
assert.equal(phone.status().waiting, false); v.key = good;
assert.equal((await phone.disconnect()).removed, true); assert.equal(v.sites[host].files["deals.json"], undefined); assert(v.sites[host].files["index.html"]); assert.equal(existsSync(file), false);

// The temporary address never shows a new version: setup moves to the lasting one.
for (const nodomains of [false, true]) {
  v.nodomains = nodomains;
  const moved = await phone.connect({ site: "https://first-try.tmp.now/", key: v.key, payload: one }), to = new URL(moved.link);
  assert.equal(to.host, host); assert.equal((await online(to.searchParams.get("k"))).rows[0].sku, "873577"); assert.equal(v.sites["first-try.tmp.now"].files["deals.json"], undefined);
  assert.equal((await phone.disconnect()).removed, true);
}
// Versions held back after a rollback are promoted.
v.staged = true; const held = await phone.connect({ site, key: v.key, payload: one }); assert.equal(v.held, null);
assert.equal((await online(new URL(held.link).searchParams.get("k"))).rows[0].sku, "873577"); v.staged = false;
// After setup the address in people's phones is never swapped, and a stuck page is reported by name.
v.sites[host].pinned = true; assert.equal((await phone.update(load("2027-01-02T15:30:00.000Z", deal("888888")))).ok, true, "a page that stays behind is pointed at the new version");
v.noalias = true; assert.match((await phone.update(load("2027-01-02T16:00:00.000Z", deal("666666")))).reason, /do not show at pennies\.vercel\.app\./);
assert.equal(phone.status().link, held.link); v.sites[host].pinned = v.noalias = false; await phone.disconnect();

// A claimed site: a temporary address that stays old and a lasting one behind Vercel's login.
// Setup adds one open address, points it at the new version if needed, and keeps using it.
v.sites = { "first-try.tmp.now": v.sites["first-try.tmp.now"], "pennies-owner.vercel.app": { project: "prj_1", login: true, files: {} } };
const claimed = { site: "https://first-try.tmp.now/", key: v.key, payload: one };
v.noadd = true; await assert.rejects(phone.connect(claimed), /turn off Vercel Authentication/); v.noadd = false;
for (const lag of [false, true]) {
  v.lag = lag; for (const k of v.added.splice(0)) delete v.sites[k];
  const open = new URL((await phone.connect(claimed)).link), read = async () => (await unlock(JSON.parse(v.sites[open.host].files["deals.json"]), open.searchParams.get("k"))).rows[0].sku;
  assert.match(open.host, /^pennyscope-[0-9a-f]{8}\.vercel\.app$/); assert.equal(await read(), "873577"); assert.equal(v.added.length, 1);
  assert.equal((await phone.update(load("2027-01-02T17:00:00.000Z", deal("777777")))).ok, true); assert.equal(await read(), "777777");
  assert.equal(new URL(phone.status().link).host, open.host); assert.equal(v.added.length, 1);
  v.sites[open.host].pinned = false; assert.equal((await phone.disconnect()).removed, true);
}
console.log("Phone page: setup checks, locked deals, updates, repair and turning off passed");
