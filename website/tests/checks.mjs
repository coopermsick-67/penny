import { strict as assert } from "node:assert";
import { connect } from "./sqlite.mjs";
import { handle } from "../worker/api.mjs";
import {
  bootstrap,
  ingest,
  one,
  all,
  record,
  snapshot,
  tables,
  locate,
} from "../worker/store.mjs";
import {
  score,
  normalize,
  reducePair,
  DAY,
  H,
  gtin,
  typed,
} from "../lib/engine.mjs";
import { start, advance } from "../worker/jobs.mjs";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
const db = connect();
while (!(await bootstrap(db, true)).ready) {}
const t = Date.now(),
  a = {
    sku: "0000012345",
    store: "3844",
    price: 100,
    observedAt: new Date(t - 6 * H).toISOString(),
    source: "Isolated fixture",
  };
const normalizeAt = (row) => normalize({ ...a, ...row }, t, true);
for (const [r, expected] of [
  [{ status: "INACTIVE", clearance: 0.01 }, 7],
  [{ stockQty: 0, aisle: "02/008" }, 0],
  [{ clearance: "0.01" }, 2],
  [{ clearance: 25 }, 5],
  [{ clearance: 25.01 }, 6],
  [{ clearance: 0 }, 0],
  [{ penny: true, clearance: 12 }, 7],
  [{ penny: true, observedAt: new Date(t - 25 * H).toISOString() }, 7],
]) {
  const x = reducePair([normalizeAt(r)]);
  assert.equal(score(x, {}, t).label, expected);
}
const multi = reducePair(
  [60, 30, 9].map((price, i) =>
    normalizeAt({
      observedAt: new Date(t - (18 - i * 4) * H).toISOString(),
      clearance: price,
    }),
  ),
);
assert.equal(score(multi).label, 4);
const f = reducePair([normalizeAt({ penny: true })]);
assert.equal(
  score(f, { check: { outcome: "cent", at: t - 500, price: 1 } }).label,
  1,
);
assert.equal(
  score(f, { check: { outcome: "other", at: t - 500, price: 200 } }).label,
  7,
);
assert.equal(score(f, { visit: { outcome: "miss", at: t - 500 } }).label, 3);
assert.equal(
  normalizeAt({
    stockQty: 25,
    stockLocationId: "3812",
    stockSource: "pickup_anchor",
  }).qty,
  null,
);
assert.equal(
  normalizeAt({
    stockQty: 25,
    stockLocationId: "3844",
    stockSource: "pickup_anchor",
  }).qty,
  25,
);
assert.equal(
  normalizeAt({
    stockQty: 2500,
    stockLocationId: "3844",
    stockSource: "suspect_online_aggregate",
  }).qty,
  null,
);
assert.equal(typed("https://www.homedepot.com/p/123456789")[0], "internet");
assert.equal(typed("123456789")[0], "internet");
assert.equal(typed("0012345678905")[1], gtin("012345678905"));
const web = {
  sku: a.sku,
  itemId: "999999999",
  name: "Controlled fixture",
  link: "https://www.homedepot.com/p/999999999",
  priceCents: 15000,
  source: "isolated fixture",
  observedAt: a.observedAt,
};
assert.equal((await ingest(db, [web], "auto", false, "web")).added, 1);
assert.equal((await ingest(db, [web], "auto", false, "web")).discoveries, 0);
assert.equal(
  (
    await ingest(
      db,
      [{ ...web, store: "3844", penny: true }],
      "auto",
      false,
      "web",
    )
  ).issues.length,
  1,
);
assert.equal(
  await one(db, "select * from store_products where sku=?", a.sku),
  null,
);
let feedCalls = 0;
const base = globalThis.fetch;
try {
  globalThis.fetch = async () => {
    feedCalls++;
    return feedCalls === 1
      ? new Response("Temporary", { status: 503 })
      : Response.json({ rows: [{ ...a, localPrice: 0.01 }] });
  };
  const job = await start(db, { stores: ["3844"] });
  const done = await advance(
    { DB: db, MAC_FEED_URL: "https://example.invalid" },
    job.id,
  );
  assert.equal(feedCalls, 2);
  assert.equal(done.ok, 1);
  assert.equal(done.failed, 1);
  assert.equal(
    (await one(db, "select local from store_products where sku=?", a.sku))
      .local,
    1,
  );
} finally {
  globalThis.fetch = base;
}
let objects = new Map();
const env = {
  DB: db,
  BUCKET: {
    put: async (k, body, meta) => objects.set(k, { body, ...meta }),
    get: async (k) => objects.get(k),
  },
};
const media = fs.readFileSync("tests/receipt-fixture.png");
const req = (path, body) =>
  new Request(
    "https://example.invalid/api/" + path,
    body
      ? {
          method: "POST",
          headers: { "x-mac": "v8", "Content-Type": "image/png" },
          body,
        }
      : undefined,
  );
const receipt = await (await handle(req("receipt", media), env)).json();
assert(receipt.file);
assert.equal(
  (await handle(req("receipt?id=" + receipt.file), env)).status,
  404,
);
await record(db, {
  sku: a.sku,
  store: a.store,
  outcome: "receipt",
  file: receipt.file,
});
const download = await handle(req("receipt?id=" + receipt.file), env);
assert.equal(download.status, 200);
assert.deepEqual(Buffer.from(await download.arrayBuffer()), media);
const temp = fs.mkdtempSync(tmpdir() + "/recovery-mac8-");
fs.writeFileSync(
  temp + "/export.json",
  JSON.stringify(
    Object.fromEntries(
      tables.map((t) => [t, db.sqlite.prepare("select * from " + t).all()]),
    ),
  ),
);
execFileSync(process.execPath, [
  "scripts/restore.mjs",
  temp + "/export.json",
  temp + "/restore.db",
]);
const restored = connect(temp + "/restore.db");
for (let table of tables)
  assert.equal(
    (await one(db, "select count(*) n from " + table)).n,
    (await one(restored, "select count(*) n from " + table)).n,
  );
restored.sqlite.close();
db.sqlite.close();
fs.rmSync(temp, { recursive: true });
console.log(
  "Classifications, conflicts, provenance, barcode, discovery, feed retry, receipt mock and 18-table recovery passed",
);
