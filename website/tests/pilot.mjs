import { connect } from "./sqlite.mjs";
import { handle } from "../worker/api.mjs";
import {
  summarize,
  nearby,
  score,
  normalize,
  typed,
  gtin,
  idOK,
  DAY,
  miles,
  reducePair,
} from "../lib/engine.mjs";
import {
  bootstrap,
  all,
  one,
  ingest,
  record,
  locate,
} from "../worker/store.mjs";
import { start, advance } from "../worker/jobs.mjs";
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
const runStart = Date.now(),
  pilotTime = Date.parse("2026-12-31T08:00:00Z");
const runtime = Date.now;
Date.now = () => pilotTime + runtime() - runStart;
const dir = mkdtempSync(tmpdir() + "/mac8-"),
  path = dir + "/test.db";
let db = connect(path);
const api = async (url, body) => {
  let r = await handle(
    new Request("https://qa.invalid/api/" + url, {
      method: "POST",
      body: JSON.stringify(body),
      headers: { "X-MAC": "v8", "Content-Type": "application/json" },
    }),
    { DB: db },
  );
  let data = await r.json();
  if (!r.ok) throw Error(data.error);
  return data;
};
const started = performance.now();
while (!(await bootstrap(db, true)).ready) {}
console.log("Local seed ms", Math.round(performance.now() - started));
const counts = {
  45150: 19,
  10001: 98,
  90210: 77,
  "02108": 49,
  98101: 29,
  "00901": 9,
  96913: 1,
  "00501": 57,
  99501: 4,
  96815: 4,
  33101: 37,
  63101: 22,
};
for (let [zip, n] of Object.entries(counts)) {
  const r = await locate(db, zip, 50);
  assert.equal(r.stores.length, n, zip);
  assert.equal(new Set(r.stores.map((x) => x.store)).size, n);
}
console.log("12 ZIP checks passed");
const snapshot = await api("snapshot", {}),
  stores = snapshot.stores.map((x) => x.store);
let rows = [],
  after = null;
do {
  const page = await api("pairs", { stores, after });
  rows.push(...page.rows);
  after = page.next;
} while (after);
const missing = await api("scan-list", {stores:stores.filter(s=>!s.startsWith("L"))});
assert.equal(missing.skus.length, snapshot.catalog.n);
assert.equal(new Set(missing.skus).size, missing.skus.length);
const single = await api("scan-list", {stores:["3844","3844"]});
const priced = await one(db, "SELECT count(*) n FROM store_products WHERE store='3844' AND at>=? AND local>0 AND coalesce(issue,'')=''", Date.now()-DAY);
assert.equal(single.gaps, snapshot.catalog.n-priced.n);
assert.equal(single.skus.length, single.gaps);
await assert.rejects(api("scan-list",{stores:["0000"]}));
console.log("Scan list checks passed", missing.gaps, single.gaps, priced.n);
const lead = summarize(rows, snapshot.visits, snapshot.stores);
console.log(
  "pilot",
  snapshot.catalog,
  snapshot.observed,
  snapshot.visits.length,
  rows.length,
  Array.from({ length: 8 }, (_, i) => lead.filter((x) => x.label === i).length),
);
assert.equal(snapshot.catalog.n, 5465);
assert.equal(rows.length, 4246);
assert.equal(lead.filter((x) => x.label === 1).length, 0);
assert.equal(lead.filter((x) => x.label === 5).length, 29);
console.log(
  "lead order",
  lead
    .filter((x) => x.image && x.label === 3)
    .sort((a, b) => b.trip - a.trip)
    .slice(0, 3)
    .map((x) => [x.name, x.sku, x.trip]),
);
let job = await start(db, { stores });
assert.equal((await start(db, { stores })).id, job.id);
job = await advance({ DB: db }, job.id);
assert.equal(job.stores, 4);
db.sqlite.close();
db = connect(path);
for (let i = 0; i < 12 && job.state === "running"; i++)
  job = await advance({ DB: db }, job.id);
console.log(job);
assert.equal(job.state, "complete");
assert.equal(job.covered, 4246);
assert.equal(job.stores, 38);
assert.equal((await api("scan", { mode: "scheduled" })).state, "skipped");
const sku = "0000012345",
  store = "3844",
  stamp = Date.now();
const x = {
  sku,
  store,
  name: "QA only",
  upc: "012345678905",
  price: "10",
  clearance: "0.01",
  observedAt: new Date(stamp - 200).toISOString(),
  source: "Fixture",
};
const trigger = async (r, attest = true) =>
  api("import", { rows: [r], attest });
assert.equal((await trigger(x)).observed, 1);
assert.equal((await trigger(x)).observed, 0);
assert.equal((await api("lookup", { query: "012345678905" })).list[0].sku, sku);
assert.equal((await trigger({ ...x, sku: "0000012346" })).observed, 1);
assert.equal((await api("lookup", { query: "012345678905" })).ambiguous, true);
assert.equal(
  (await trigger({ ...x, store: "3812", clearance: "5.00" })).observed,
  1,
);
let p = await api("product", { sku, store });
assert.equal(p.history.length, 1);
assert.equal(p.others.length, 2);
assert.equal(score(p.others.find((x) => x.store === store)).label, 2);
assert.equal(score(p.others.find((x) => x.store === "3812")).label, 6);
await trigger({ ...x, source: "Another", clearance: "3.20" });
p = await api("product", { sku, store });
assert.equal(score(p.others.find((x) => x.store === store)).label, 7);
await api("watch", { sku, store, save: true });
await api("verify", { sku, store, outcome: "miss" });
assert.equal((await api("snapshot", {})).watch.length, 1);
const v = (await api("product", { sku, store })).visits[0];
assert.equal(v.price, null);
await api("verify", { sku, store, outcome: "cent" });
assert.equal((await api("product", { sku, store })).visits[0].price, 1);
await assert.rejects(() => locate(db, "00000", 50));
await assert.rejects(() => locate(db, "45150", 80));
const point = { lat: 0, lon: 0 };
assert.equal(
  nearby(
    [0, 1, -1].map((z) => ({
      lat: (((50 + z * 0.00001) / 3958.7613) * 180) / Math.PI,
      lon: 0,
    })),
    point,
    50,
  ).length,
  2,
);
assert.equal(typed("0012345678")[1], "0012345678");
assert.equal(typed("012345678906"), null);
for (let [key, val] of [
  ["observedAt", ""],
  ["store", "0000"],
  ["price", "1.111"],
  ["upc", "012345678906"],
])
  assert.equal((await trigger({ ...x, [key]: val })).issues.length, 1);
assert.equal(
  score(normalize({ ...x, clearance: null, status: "CLEARANCE", penny: false }))
    .label,
  0,
);
assert.equal(
  score(normalize({ ...x, clearance: null, status: "CLEARANCE", penny: true }))
    .label,
  3,
);
assert.equal(score(reducePair([normalize(x)])).label, 7);
assert.equal(
  score({ ...normalize(x, Date.now(), true), at: stamp - 2 * DAY }).label,
  7,
);
assert.equal(score({ at: stamp, qty: 4, stockAt: stamp - DAY }).liveQty, null);
assert.equal(
  score({ at: stamp, qty: 0, stockAt: stamp, flag: true }).availability,
  0,
);
const saved = await api("settings", { favorites: ["3844"], cost: 0.16 });
assert.deepEqual(saved.favorites, ["3844"]);
const exported = await handle(
  new Request("https://qa.invalid/api/export?table=products"),
  { DB: db },
);
assert.equal((await exported.json()).rows.length, 500);
assert.equal(
  (
    await handle(
      new Request("https://qa.invalid/api/import", {
        method: "POST",
        headers: { origin: "https://example.org" },
      }),
      { DB: db },
    )
  ).status,
  403,
);
const originalFetch = globalThis.fetch;
try {
  globalThis.fetch = async () => new Response("offline", { status: 403 });
  let f = await start(db, { stores: [store] });
  f = await advance({ DB: db, MAC_FEED_URL: "https://example.invalid" }, f.id);
  assert.equal(f.failed, 1);
  assert.equal(f.stores, 1);
  assert(f.covered > 0);
} finally {
  globalThis.fetch = originalFetch;
}
if (process.argv[2]) {
  const ids = readFileSync(process.argv[2], "utf8").trim().split(/\s+/);
  let accepted = 0,
    added = 0;
  for (let i = 0; i < ids.length; i += 250) {
    let b = await ingest(db, ids.slice(i, i + 250));
    accepted += b.accepted;
    added += b.added;
  }
  assert.equal(accepted, 5431);
  assert.equal(added, 0);
  console.log("Master re-import", accepted, added);
}
db.sqlite.close();
rmSync(dir, { recursive: true });
console.log("Pilot + isolated tests passed");
