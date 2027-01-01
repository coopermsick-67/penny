import seed from "../data/seed.mjs";
import patch, { PATCH } from "../data/patch.mjs";
import zipdb from "../data/zips.json" with { type: "json" };
import {
  nearby,
  normalize,
  reducePair,
  kOf,
  clean,
  listing,
  typed,
  gtin,
  idOK,
  score,
  DAY,
  radii,
  VERSION,
  outcomes,
  truth,
  storeOK,
  internetOK,
  isLowes,
  floorOf,
  isFloor,
  floorText,
  skuFor,
  linkOf,
  FLOOR_SQL,
} from "../lib/engine.mjs";
export const q = (db, sql, ...args) => db.prepare(sql).bind(...args);
export const all = async (db, sql, ...args) =>
  (await q(db, sql, ...args).all()).results;
export const one = (db, sql, ...args) => q(db, sql, ...args).first();
export const uuid = () => crypto.randomUUID();
export const notEmpty = (v, m) => {
  if (!v) throw new Error(m);
  return v;
};
export const tables = [
  "stores",
  "products",
  "product_identifiers",
  "price_observations",
  "inventory_observations",
  "penny_signals",
  "clearance_events",
  "store_products",
  "scan_jobs",
  "scan_queue",
  "scan_failures",
  "verifications",
  "watchlists",
  "notifications",
  "score_history",
  "preferences",
  "data_sources",
  "discovery_history",
  "monitor_runs",
];
export function put(db, table, rows, tail = "") {
  const keys = Object.keys(rows[0]);
  if (!tables.includes(table) || keys.some((k) => !/^[a-zA-Z]+$/.test(k)))
    throw Error("Bad schema");
  return q(
    db,
    "INSERT OR IGNORE INTO " +
      table +
      " (" +
      keys.map((k) => '"' + k + '"').join(",") +
      ") SELECT " +
      keys.map((_, i) => "json_extract(value,'$[" + i + "]')").join(",") +
      " FROM json_each(?) WHERE true " +
      tail,
    JSON.stringify(rows.map((v) => keys.map((k) => v[k] ?? null))),
  );
}
export function replace(db, t, items, pk) {
  const cols = Object.keys(items[0]).filter((k) => !pk.includes(k));
  return put(
    db,
    t,
    items,
    "ON CONFLICT(" +
      pk.join(",") +
      ") DO UPDATE SET " +
      cols.map((k) => '"' + k + '"=excluded."' + k + '"').join(","),
  );
}
export async function bootstrap(db, write) {
  let page = Number(
    (await one(db, "SELECT value FROM preferences WHERE key='seed'"))?.value ||
      0,
  );
  if (write && page < seed.length) {
    const stream = new Blob([
      Uint8Array.from(atob(seed[page]), (c) => c.charCodeAt(0)),
    ])
      .stream()
      .pipeThrough(new DecompressionStream("gzip"));
    const rows = await new Response(stream).json();
    const statements = rows.map(([t, keys, payload]) =>
      put(
        db,
        t,
        JSON.parse(payload).map((a) =>
          Object.fromEntries(keys.map((k, i) => [k, a[i]])),
        ),
      ),
    );
    statements.push(
      q(
        db,
        "INSERT INTO preferences(key,value) VALUES('seed',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE cast(value as integer)<cast(excluded.value as integer)",
        String(page + 1),
      ),
    );
    await db.batch(statements);
    page++;
  }
  const changed = write && page >= seed.length && await applyPatch(db);
  return { page, pages: seed.length, ready: page >= seed.length, changed: !!changed };
}
// Recovered register prices and photo locations. Runs once per patch version and
// only fills gaps, so nothing the owner recorded is replaced.
const productPhoto = (u) => (/^https:\/\/(images\.thdstatic\.com|mobileimages\.lowes\.com)\/[\w\/.%~-]+(\?[\w=&.%-]*)?$/.test(u ?? "") && u.length < 400 ? u : null);
async function applyPatch(db) {
  const done = await one(db, "SELECT value FROM preferences WHERE key='patch'");
  if (Number(done?.value || 0) >= PATCH) return false;
  const ops = [];
  for (let i = 0; i < patch.photos.length; i += 200)
    ops.push(q(db, `UPDATE products SET image=(SELECT json_extract(value,'$[1]') FROM json_each(?1) WHERE json_extract(value,'$[0]')=products.sku)
      WHERE sku IN (SELECT json_extract(value,'$[0]') FROM json_each(?1)) AND (image IS NULL OR image='/photos/'||sku||'.jpg')`, JSON.stringify(patch.photos.slice(i, i + 200))));
  ops.push(q(db, `INSERT OR IGNORE INTO stores(store,name,address,city,state,zip,lat,lon,hours,link,source)
    SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]'),json_extract(value,'$[2]'),json_extract(value,'$[3]'),json_extract(value,'$[4]'),json_extract(value,'$[5]'),
      json_extract(value,'$[6]'),json_extract(value,'$[7]'),NULL,'https://www.lowes.com/store/'||json_extract(value,'$[4]')||'-'||replace(json_extract(value,'$[3]'),' ','-')||'/'||substr(json_extract(value,'$[0]'),2),
      'Lowe''s store pages, January 2027' FROM json_each(?)`, JSON.stringify(patch.stores)));
  for (const c of patch.checks) {
    if (c.price != null)
      ops.push(q(db, "UPDATE verifications SET price=? WHERE store=? AND sku=? AND day=? AND outcome='other' AND price IS NULL", c.price, c.store, c.sku, c.day));
    ops.push(q(db, `INSERT OR IGNORE INTO verifications(id,store,sku,day,outcome,price,note,legacy)
      SELECT ?,?,?,?,?,?,?,1 WHERE EXISTS(SELECT 1 FROM products WHERE sku=?3) AND NOT EXISTS(SELECT 1 FROM verifications WHERE store=?2 AND sku=?3 AND outcome IN ('cent','bought','other'))`,
      ["label", c.store, c.sku, c.day].join("-"), c.store, c.sku, c.day, c.outcome, c.price, c.note));
  }
  ops.push(q(db, "INSERT INTO preferences(key,value) VALUES('patch',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", String(PATCH)));
  await db.batch(ops);
  return true;
}
export async function config(db) {
  const prefs = Object.fromEntries(
    (await all(db, "SELECT * FROM preferences WHERE key!='seed'")).map((x) => [
      x.key,
      JSON.parse(x.value),
    ]),
  );
  return {
    zip: "45150",
    radius: 50,
    favorites: [],
    cost: 0.14,
    increment: 0,
    ...prefs,
  };
}
// Background jobs only know Home Depot, so Lowe's stores are opt-in.
export async function locate(db, zipcode, radius, coords, all_ = false) {
  const hit = Object.hasOwn(zipdb, zipcode) ? zipdb[zipcode] : null;
  if (!/^\d{5}$/.test(zipcode) || !hit)
    throw Error(
      "ZIP absent from the directory. Enter a nearby residential ZIP.",
    );
  notEmpty(radii.includes(radius), "Select a valid radius");
  const [lat, lon, city, state, source] = hit;
  let center = { lat, lon, city, state, source, zip: zipcode };
  if (
    coords &&
    Number.isFinite(coords.lat) &&
    Number.isFinite(coords.lon) &&
    Math.abs(coords.lat) <= 90 &&
    Math.abs(coords.lon) <= 180
  )
    center = {
      ...center,
      lat: coords.lat,
      lon: coords.lon,
      city: "Device location",
      state: "",
      source: "GPS",
    };
  const list = nearby(
    await all(
      db,
      "SELECT * FROM stores WHERE lat between ? and ?" + (all_ ? "" : " AND store NOT GLOB 'L*'"),
      center.lat - radius / 68,
      center.lat + radius / 68,
    ),
    center,
    radius,
  );
  // The store list spells some areas in lower case, like "(colerain)".
  return { center, stores: list.map((s) => ({ ...s, name: s.name.replace(/\(([a-z])/g, (_, c) => "(" + c.toUpperCase()) })) };
}
export const productFields =
  "p.name,p.brand,p.dept,p.model,p.internet,p.upc,p.image,p.link,p.priority,p.online as web,p.webAt,p.valid";
// Count a fresh store price or a newer field price check, once per pair.
export async function recentPrices(db, stores, now) {
  const scope = JSON.stringify(stores);
  return all(db, `WITH checks AS (
    SELECT store,sku,at,outcome,price,
      row_number() OVER (PARTITION BY store,sku ORDER BY at DESC,rowid DESC) rn
    FROM verifications WHERE store IN (SELECT value FROM json_each(?))
      AND at BETWEEN ? AND ? AND outcome IN ('cent','bought','other','wrong')
  ), priced AS (
    SELECT a.store,a.sku,a.local cents,a.at observed,0 verified FROM store_products a
    LEFT JOIN checks c ON c.store=a.store AND c.sku=a.sku AND c.rn=1
    WHERE a.store IN (SELECT value FROM json_each(?)) AND a.at BETWEEN ? AND ?
      AND a.local>0 AND a.issue IS NULL AND (c.at IS NULL OR c.at<a.at)
    UNION
    SELECT c.store,c.sku,CASE WHEN c.outcome IN ('bought','cent') THEN ${FLOOR_SQL("c.store")} ELSE c.price END cents,c.at observed,1 verified FROM checks c
    LEFT JOIN store_products a ON a.store=c.store AND a.sku=c.sku
    WHERE c.rn=1 AND c.outcome IN ('cent','bought','other')
      AND (c.outcome!='other' OR c.price>1)
      AND (a.at IS NULL OR c.at>=a.at)
  ) SELECT store,sku,cents,observed,verified FROM priced`, scope, now-DAY, now, scope, now-DAY, now);
}
export async function snapshot(db, args) {
  const settings = await config(db);
  let g = await locate(
      db,
      args.zip || settings.zip,
      Number(args.radius || settings.radius),
      args.coords,
      true,
    ),
    stores = JSON.stringify(g.stores.map((s) => s.store));
  const now = Date.now();
  const rs = await db.batch([
    q(
      db,
      "SELECT count(*) n, sum(name IS NOT NULL AND internet IS NOT NULL) mapped FROM products",
    ),
    q(
      db,
      "SELECT store,count(*) covered,max(at) last,sum(at>=? AND at<=?) fresh,sum(first>=? AND first<=?) discovered,sum(stockAt>=? AND stockAt<=? AND qty>0) stocked FROM store_products WHERE store IN (select value from json_each(?)) group by store",
      now - DAY,
      now,
      now - DAY,
      now,
      now - 12 * 3600000,
      now,
      stores,
    ),
    q(
      db,
      "SELECT v.*,p.name,p.dept,p.brand FROM verifications v LEFT JOIN products p USING(sku) ORDER BY day DESC,at DESC,v.rowid DESC LIMIT 5000",
    ),
    q(db, "SELECT * FROM watchlists ORDER BY at DESC"),
    q(db, "SELECT * FROM notifications ORDER BY at DESC LIMIT 100"),
    q(db, "SELECT * FROM data_sources ORDER BY lastOk desc"),
    q(db, "SELECT * FROM scan_jobs ORDER BY start DESC LIMIT 20"),
    q(db, "SELECT * FROM scan_failures ORDER BY at DESC LIMIT 100"),
    q(db, "SELECT count(*) n FROM price_observations"),
    q(db, "SELECT count(*) n FROM discovery_history WHERE kind='pending'"),
    q(
      db,
      "SELECT * FROM discovery_history WHERE kind='web' ORDER BY at DESC LIMIT 150",
    ),
    q(
      db,
      "SELECT id,source,code FROM discovery_history WHERE kind='pending' ORDER BY at DESC LIMIT 100",
    ),
  ]);
  const [
    catalog,
    stats,
    visits,
    watch,
    notes,
    sources,
    jobs,
    failures,
    observed,
    pending,
    web,
    waiting,
  ] = rs.map((x) => x.results);
  const priced = await recentPrices(db, g.stores.map((s) => s.store), now);
  const priceCounts = {};
  for (const row of priced) priceCounts[row.store] = (priceCounts[row.store] || 0) + 1;
  for (const stat of stats) stat.prices = priceCounts[stat.store] || 0;
  return {
    ...g,
    settings,
    catalog: catalog[0],
    stats,
    visits,
    watch,
    notes,
    sources,
    jobs,
    failures,
    observed: observed[0].n,
    pending: pending[0].n,
    web,
    waiting,
    now,
  };
}
export async function pairs(db, args) {
  const limit = 1500,
    after = clean(args.after, 32);
  const scope = args.stores || [];
  notEmpty(Array.isArray(scope) && scope.length <= 500 && scope.every(s => typeof s === "string" && storeOK(s)), "Select up to 500 valid stores");
  const stores = JSON.stringify([...new Set(scope)]);
  const rows = await all(
    db,
    "SELECT a.*," +
      productFields +
      " FROM store_products a JOIN products p USING(sku) WHERE a.store IN (SELECT value from json_each(?)) AND (a.store,a.sku)>(?,?) AND (a.at>=? OR EXISTS(SELECT 1 FROM watchlists w WHERE w.sku=a.sku and w.store=a.store) OR EXISTS(SELECT 1 FROM verifications v WHERE v.sku=a.sku AND v.store=a.store AND v.at>=?)) ORDER BY a.store,a.sku LIMIT ?",
    stores,
    ...(after ? after.split("/") : ["", ""]),
    args.history ? 0 : Date.now() - DAY,
    Date.now() - DAY,
    limit,
  );
  return { rows, next: rows.length === limit ? kOf(rows.at(-1)) : null };
}
export async function lookup(db, args) {
  const value = clean(args.query, 350),
    parsed = typed(value, args.kind || "auto");
  const offset = Math.max(0, Math.trunc(+args.offset || 0));
  let list = [];
  if (parsed)
    list = await all(
      db,
      "SELECT p.* FROM product_identifiers i JOIN products p USING(sku) WHERE kind=? AND code=? LIMIT 51",
      ...parsed,
    );
  if (!list.length && args.kind && args.kind !== "auto") return { list };
  if (!list.length) {
    const pattern = "%" + value.replace(/[%_~]/g, "~$&") + "%";
    list = await all(
      db,
      "SELECT * FROM products WHERE sku LIKE ? escape '~' OR name LIKE ? escape '~' OR brand LIKE ? escape '~' OR model LIKE ? escape '~' OR internet=? ORDER BY name IS NULL,priority desc,valid desc,sku limit 51 offset ?",
      pattern,
      pattern,
      pattern,
      pattern,
      value,
      offset,
    );
  }
  return { list, ambiguous: !!parsed && list.length > 1 };
}
export async function detail(db, sku, store) {
  const sets = (
    await db.batch([
      q(db, "SELECT * FROM products WHERE sku=?", sku),
      q(
        db,
        "SELECT a.*,s.name storeName,s.city,s.state FROM store_products a LEFT JOIN stores s USING(store) WHERE sku=? ORDER BY at DESC",
        sku,
      ),
      q(
        db,
        "SELECT * FROM price_observations WHERE sku=? AND store=? ORDER BY at DESC LIMIT 150",
        sku,
        store,
      ),
      q(
        db,
        "SELECT * FROM verifications WHERE sku=? ORDER BY day DESC,at DESC,rowid DESC LIMIT 200",
        sku,
      ),
      q(
        db,
        "SELECT * FROM discovery_history WHERE sku=? AND kind NOT IN ('sale','held') ORDER BY at DESC LIMIT 20",
        sku,
      ),
      q(
        db,
        "SELECT * FROM score_history WHERE sku=? AND store=? ORDER BY at DESC LIMIT 50",
        sku,
        store,
      ),
    ])
  ).map((r) => r.results);
  const [[product], others, history, visits, reports, scores] = sets;
  return { product, others, history, visits, reports, scores };
}
export async function logFailure(db, job, source, err, attempt = 1) {
  const detail = clean(err?.message || err, 450);
  await put(db, "scan_failures", [
    { id: uuid(), job, source, detail, attempt, at: Date.now() },
  ]).run();
}
const digest = async (s) =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)),
    ),
  )
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
export const HELD_FIELDS = ["sku", "store", "itemId", "name", "price", "regularPrice", "clearance", "localPrice", "status", "penny", "flagPennyFingerprint", "aisle", "bay",
  "stockQty", "pickupQty", "availability", "stockSource", "stockLocationId", "deliveryFulfillable", "observedAt", "source", "aisleObservedAt"];
export async function ingest(
  db,
  rows,
  mode = "auto",
  authorized = false,
  channel = "import",
) {
  notEmpty(
    Array.isArray(rows) && rows.length && rows.length <= 250,
    "Provide 1–250 records per batch",
  );
  const catalog = new Map(),
    ids = new Map(),
    incoming = new Map(),
    web = [],
    issues = [],
    at = Date.now(),
    pending = [],
    storeSet = new Set(),
    lineBySku = new Map();
  const storeIds = new Set(
    (await all(db, "select store from stores")).map((r) => r.store),
  );
  for (const [i, r] of rows.entries()) {
    try {
      const raw = typeof r === "string" ? { raw: r } : r;
      const x = Object.fromEntries(
        Object.entries(raw).map(([k, v]) => [
          k.trim().toLowerCase().replace(/[ _-]/g, ""),
          v,
        ]),
      );
      const sku = skuFor(x.store ?? x.storenumber, x.sku ?? x.storesku ?? "");
      const barcode = clean(x.upc ?? x.gtin),
        url = clean(x.url ?? x.link, 450),
        internet = clean(
          x.itemid ?? x.internet ?? x.internetnumber ?? listing(url),
        );
      const model = clean(x.model ?? x.modelnumber, 70);
      if (barcode && !gtin(barcode)) throw Error("Invalid UPC checksum");
      if (url && (!listing(url) || listing(url) !== internet))
        throw Error("Listing URL or Internet number mismatch");
      if (internet && !internetOK(internet))
        throw Error("Invalid Internet number");
      if (internet && sku && isLowes(internet) !== isLowes(sku))
        throw Error("The SKU and listing are from different stores");
      const parsed = sku
        ? typed(sku, "sku")
        : x.raw
          ? typed(x.raw, mode)
          : barcode
            ? typed(barcode, "upc")
            : internet
              ? typed(internet, "internet")
              : typed(model, "model");
      if (!parsed || (parsed[0]==="sku" && /^0+$/.test(parsed[1]))) throw Error("Ambiguous or invalid identifier");
      if (parsed[0] !== "sku") {
        if (x.store || x.storenumber)
          throw Error("A store observation needs an exact SKU");
        pending.push({
          id: "pending-" + parsed.join("-"),
          sku: null,
          kind: "pending",
          code: parsed[1],
          at,
          source: parsed[0],
          payload: JSON.stringify(raw).slice(0, 700),
        });
        continue;
      }
      const s = parsed[1];
      const product = {
        sku: s,
        name: clean(x.name ?? x.productname) || null,
        brand: clean(x.brand, 70) || null,
        dept: clean(x.department ?? x.dept ?? x.category, 60) || null,
        model: model || null,
        upc: barcode || null,
        internet: internet || null,
        link: internet ? (isLowes(internet) && url) || linkOf(internet) : null,
        image: productPhoto(x.photourl),
        source: clean(x.source, 200) || "Owner import",
        valid: +!!(x.name && internet),
        online: null,
        webAt: null,
      };
      if (x.store || x.storenumber) {
        if (!x.observedat || !clean(x.source))
          throw Error(
            "Local observations require an exact timestamp and source",
          );
        const event = normalize(
          {
            ...raw,
            sku: s,
            store: x.store ?? x.storenumber,
            observedAt: x.observedat,
            price: x.price,
            regularPrice: x.regularprice==="" ? undefined : x.regularprice,
            clearance: x.clearance,
            localPrice: x.localprice==="" ? undefined : x.localprice,
            onlinePrice: x.onlineprice,
            penny: x.penny,
            flagPennyFingerprint: x.flagpennyfingerprint,
            status: x.status,
            aisle: x.aisle,
            bay: x.bay,
            aisleObservedAt: x.aisleobservedat,
            source: x.source,
            stockQty: x.stockqty==="" ? undefined : x.stockqty,
            pickupQty: x.pickupqty,
            stockSource: x.stocksource,
            stockLocationId: x.stocklocationid,
            availability: x.availability,
          },
          at,
          authorized,
        );
        notEmpty(storeIds.has(event.store), "Unknown store");
        if (channel === "web") throw Error("Store data blocked on web channel");
        // Only an explicitly returned one-cent amount can qualify. The
        // scanner never attests to a register check, even with an exact match.
        // Lowe's shows its final price as $0.02, and almost never online.
        if (internet && channel === "scanner" && x.source === "lowes_page" && isLowes(event.store) && isFloor(event.store, event.local)) {
          event.trust = "scanner";
          event.note = "Two cents listed by PennyScope. Register unverified.";
        }
        if (internet && !isLowes(event.store) && ((channel === "cloud" && x.source === "PennyScope store lookup") || (channel === "scanner" && x.source === "homedepot_graphql_mediaPriceInventory")) &&
            !/INACTIVE|RECALLED|DELETED|BLOCKED|DISCONTINUED|REVIEW/.test(event.status) &&
            (event.local === 1 || (event.base === 1 && event.local == null && x.price != null && !x.regularprice && !x.onlineprice))) {
          event.local = 1;
          if (event.base === 1) event.base = null;
          event.trust = "scanner";
          event.note = channel==="cloud"?"One cent listed by PennyScope. Register unverified.":"One cent listed by PennyTool. Register unverified.";
        }
        if (event.local === 0 || event.base === 0 || (event.base != null && event.local > event.base) || event.status === "REVIEW")
          event.trust = "review";
        if (event.flag && event.local == null && truth(x.deliveryfulfillable) && !(event.qty > 0))
          event.note = "Penny flag based on delivery. No positive store pickup count.";
        event.line = i + 1;
        event.id = await digest(
          JSON.stringify([
            s,
            event.store,
            event.at,
            event.source,
            event.local,
            event.base,
            event.stock,
            event.qty,
            event.flag,
            event.status,
            event.aisle,
            event.bay,
            event.locationObservedAt,
            event.online,
          ]),
        );
        incoming.set(event.id, event);
        storeSet.add(event.store);
      } else if (x.localprice != null || x.clearance != null || truth(x.penny))
        throw Error("Local evidence needs a store");
      if (channel === "web") {
        notEmpty(
          internet &&
            url &&
            x.name &&
            x.source &&
            Date.parse(x.observedat) <= at &&
            /Z$|[+-]\d\d:\d\d$/.test(x.observedat) &&
            Number.isSafeInteger(x.pricecents) &&
            x.pricecents > 1,
          "Web listing needs priceCents, time and source",
        );
        product.online = x.pricecents;
        product.webAt = Date.parse(x.observedat);
        web.push({
          id: "web-" + internet + "-" + product.webAt,
          sku: s,
          kind: "web",
          code: internet,
          at: product.webAt,
          source: product.source,
          payload: JSON.stringify({
            ...raw,
            price: product.online,
            link: product.link,
          }),
        });
      }
      if (!catalog.has(s) || product.name) catalog.set(s, product);
      for (let kind of ["sku", "upc", "internet", "model"]) {
        let code =
          kind === "upc" ? gtin(barcode) : product[kind]?.toUpperCase();
        if (code) ids.set([s, kind, code].join("|"), { sku: s, kind, code });
      }
      if (!lineBySku.has(s)) lineBySku.set(s, []);
      lineBySku.get(s).push(i + 1);
    } catch (err) {
      issues.push({ line: i + 1, reason: err.message });
    }
  }
  const mismatches = new Set();
  // Quarantine variant collisions in either direction. Other rows proceed.
  const byInternet = new Map();
  for(const val of ids.values()) if(val.kind === "internet"){
    const first = byInternet.get(val.code);
    if(first && first!==val.sku) { mismatches.add(first); mismatches.add(val.sku); }
    byInternet.set(val.code,val.sku);
  }
  if(byInternet.size) {
    const claimed=await all(db,"SELECT code,sku FROM product_identifiers WHERE kind='internet' AND code IN (SELECT value FROM json_each(?))",JSON.stringify([...byInternet.keys()]));
    for(const pair of claimed) if(byInternet.get(pair.code)!==pair.sku) mismatches.add(byInternet.get(pair.code));
  }
  for (let value of catalog.values()) {
    for (let typ of ["internet", "upc"]) {
      const links = [...ids.values()].filter(
        (i) => i.sku === value.sku && i.kind === typ,
      );
      if (links.length > 1)
        mismatches.add(value.sku);
    }
  }
  let allowed = JSON.stringify([...catalog.keys()]);
  const known = await all(
    db,
    "select sku,upc,internet from products where sku in (select value from json_each(?))",
    allowed,
  );
  for (const sku of known
      .filter((x) => {
        let r = catalog.get(x.sku);
        return (
          (r.internet && x.internet && x.internet !== r.internet) ||
          (x.upc && r.upc && gtin(r.upc) !== gtin(x.upc))
        );
      })
      .map((x) => x.sku)) mismatches.add(sku);
  const held = [];
  for (const sku of mismatches) {
    // Only an exact-store price can wait for review. Everything else is refused.
    const events = new Set([...incoming.values()].filter((e) => e.sku === sku).map((e) => e.line));
    for (const line of events) {
      const raw = rows[line - 1], row = Object.fromEntries(HELD_FIELDS.filter((k) => raw[k] != null && raw[k] !== "").map((k) => [k, raw[k]]));
      const code = clean(row.itemId ?? raw.internet);
      if (["scanner", "import"].includes(channel) && known.some((k) => k.sku === sku) && internetOK(code))
        held.push({ id: "held-" + (await digest(JSON.stringify(row))), sku, kind: "held", code, at, source: clean(raw.source, 200), payload: JSON.stringify({ channel, row: { ...row, itemId: code } }) });
    }
    for (const line of lineBySku.get(sku) || [])
      issues.push({ line, reason: "Conflicting identifier for SKU " + sku + ". " + (held.some((h) => h.sku === sku) ? "Held for review." : "Check the product variant.") });
    catalog.delete(sku);
    for (const [key, id] of ids) if (id.sku === sku) ids.delete(key);
    for (const [key, event] of incoming) if (event.sku === sku) incoming.delete(key);
    for (let i = web.length - 1; i >= 0; i--) if (web[i].sku === sku) web.splice(i, 1);
  }
  const data = [...catalog.values()];
  let events = [...incoming.values()].map(({ line, ...e }) => e);
  storeSet.clear();
  for (const event of events) storeSet.add(event.store);
  allowed = JSON.stringify([...catalog.keys()]);
  let statements = [],
    result = {},
    changed = 0;
  function add(t, values, tail = "") {
    if (!values.length) return;
    result[t] = [statements.length, 0];
    for (let j = 0; j < values.length; j += 55) {
      statements.push(put(db, t, values.slice(j, j + 55), tail));
      result[t][1]++;
    }
  }
  const priorProducts = new Map(known.map(p=>[p.sku,p]));
  const entries = data.flatMap(p=>{
    const before = priorProducts.get(p.sku);
    const kind = !before ? "catalog" : !before.internet && p.internet ? "mapping" : null;
    return kind ? [{id:kind+"-"+p.sku,sku:p.sku,kind,code:p.internet||p.sku,at,
      source:p.source,payload:JSON.stringify({name:p.name,link:p.link})}] : [];
  });
  add("products", data);
  if (entries.length) {
    for (let off=0;off<entries.length;off+=50)
      statements.push(put(db,"discovery_history",entries.slice(off,off+50)));
  }
  if (data.some((p) => p.name || p.internet || p.upc || p.model)) {
    const fields = [
      "name",
      "brand",
      "dept",
      "model",
      "upc",
      "internet",
      "link",
      "image",
    ];
    for (let j = 0; j < data.length; j += 50)
      statements.push(
        put(
          db,
          "products",
          data.slice(j, j + 50),
          "ON CONFLICT(sku) DO UPDATE SET " +
            fields
              .map(
                (k) => k + "=coalesce(products." + k + ",excluded." + k + ")",
              )
              .join(",") +
            ",valid=max(products.valid,excluded.valid),online=case when excluded.webAt>coalesce(products.webAt,0) then excluded.online else products.online end, webAt=coalesce(max(coalesce(products.webAt,0),excluded.webAt),products.webAt)",
        ),
      );
  }
  for (let i = 0; i < held.length; i += 40) statements.push(put(db, "discovery_history", held.slice(i, i + 40)));
  add("product_identifiers", [...ids.values()]);
  let webCodes = web.length
    ? await all(
        db,
        "SELECT code,at FROM discovery_history WHERE kind='web' AND code IN (SELECT value from json_each(?))",
        JSON.stringify(web.map((w) => w.code)),
      )
    : [];
  add(
    "discovery_history",
    pending.concat(
      web.filter(
        (w) => !webCodes.some((v) => v.code === w.code && v.at === w.at),
      ),
    ),
  );
  if (ids.size || pending.length)
    statements.push(
      q(
        db,
        `UPDATE discovery_history SET sku=(select min(sku) from product_identifiers i where i.kind=discovery_history.source and i.code=discovery_history.code),kind='matched' WHERE kind='pending' AND (select count(*) from product_identifiers i where i.kind=discovery_history.source and i.code=discovery_history.code)=1`,
      ),
    );
  if (events.length) {
    const existing = await all(
      db,
      "SELECT * FROM price_observations WHERE sku in (SELECT value FROM json_each(?)) AND store IN (SELECT value FROM json_each(?)) AND trust!='context' ORDER BY at desc LIMIT 12001",
      allowed,
      JSON.stringify([...storeSet]),
    );
    if (existing.length > 12000)
      throw Error("Split this history-heavy batch by store.");
    const repeated = new Set(existing.map((x) => x.id));
    events = events.filter(
      (x) =>
        !repeated.has(x.id) &&
        !existing.some(
          (y) =>
            x.store === y.store &&
            x.sku === y.sku &&
            x.at === y.at &&
            (y.source===x.source || (y.source.startsWith("PennyTool · ") && y.note?.endsWith(" · "+x.source))) &&
            y.local === x.local &&
            y.base === x.base &&
            y.flag === x.flag &&
            y.qty === x.qty &&
            y.aisle === x.aisle &&
            y.bay === x.bay &&
            y.status === x.status && y.stock === x.stock && y.online === x.online &&
            (!x.aisle || (y.locationObservedAt ?? y.at) === x.locationObservedAt ||
              // The original seed predates the separate aisle timestamp. The
              // price, store, exact instant and location must already match.
              (y.locationObservedAt == null && y.source.startsWith("PennyTool · ") &&
                x.source==="homedepot_graphql_mediaPriceInventory" &&
                Math.abs(x.locationObservedAt-y.at)<3600000)),
        ),
    );
    const groups = {};
    for (const e of events) (groups[kOf(e)] ??= []).push(e);
    const pairs = [],
      notes = [];
    for (const [k, items] of Object.entries(groups)) {
      const hist = existing.filter((x) => kOf(x) === k),
        prev = reducePair(hist),
        next = reducePair(hist.concat(items));
      pairs.push(next);
      const diff =
        next.at >= at - DAY &&
        (!prev || next.at >= prev.at) &&
        ((next.flag && !prev?.flag) ||
          (next.local != null && next.local !== prev?.local) ||
          (prev?.local != null && next.local == null));
      if (diff && next.source !== "Owner register reading") {
        notes.push({
          id: items[0].id,
          at,
          store: next.store,
          sku: next.sku,
          message:
            next.issue ||
            (isFloor(next.store, next.local) ? floorText(next.store) + " reported · check in store" : next.flag
              ? "New flag"
              : next.local == null
                ? "Local price removed"
                : "Local amount " + (next.local / 100).toFixed(2)),
        });
        changed++;
      }
    }
    add("price_observations", events);
    add(
      "inventory_observations",
      events
        .filter((e) => e.qty != null || e.stock)
        .map(({ id, store, sku, at, qty, stock, source }) => ({
          id,
          store,
          sku,
          at,
          qty,
          status: stock,
          source,
        })),
    );
    add(
      "penny_signals",
      events
        .filter((e) => e.flag || isFloor(e.store, e.local))
        .map(({ id, store, sku, at, local, source }) => ({
          id,
          store,
          sku,
          at,
          kind: isFloor(store, local) ? "price" : "flag",
          source,
        })),
    );
    add(
      "clearance_events",
      events
        .filter((e) => e.local > 0 && e.local < e.base && e.trust !== "review")
        .map(({ id, store, sku, at, local, base, source }) => ({
          id,
          store,
          sku,
          at,
          local,
          base,
          source,
        })),
    );
    for (let i = 0; i < pairs.length; i += 45) {
      let batch = pairs.slice(i, i + 45);
      statements.push(
        put(
          db,
          "store_products",
          batch,
          "ON CONFLICT(store,sku) DO UPDATE SET " +
            Object.keys(batch[0])
              .filter((k) => !["store", "sku"].includes(k))
              .map((k) => k + "=excluded." + k)
              .join(",") +
            " WHERE excluded.at>=store_products.at",
        ),
      );
    }
    add("notifications", notes);
  }
  if (issues.length)
    statements.push(
      put(db, "scan_failures", [
        {
          id: uuid(),
          at,
          source: "Bulk import",
          job: channel,
          detail: JSON.stringify(issues).slice(0, 6000),
          attempt: 1,
        },
      ]),
    );
  if (data.length || pending.length)
    statements.push(
      replace(
        db,
        "data_sources",
        [
          {
            id: channel,
            name:
              channel === "web"
                ? "MAC Clearance Intelligence"
                : channel === "feed"
                  ? "Authorized price feed"
                  : channel === "field" ? "Owner price checks" : channel === "community" ? "Penny Recon reports" : channel === "cloud" ? "PennyScope store lookup" : channel === "national" ? "National SKU reports" : channel === "scanner" ? "PennyTool observations" : "Owner imports",
            kind: channel,
            lastOk: at,
            lastTry: at,
            status: issues.length ? "Partial" : "Processed",
            note:
              events.length +
              " new observations · " +
              web.length +
              " web rows · " +
              pending.length +
              " identifiers to match",
          },
        ],
        ["id"],
      ),
    );
  const batch = statements.length ? await db.batch(statements) : [];
  const count = (t) =>
    result[t]
      ? batch
          .slice(result[t][0], result[t][0] + result[t][1])
          .reduce((n, r) => n + r.meta.changes, 0)
      : 0;
  return {
    accepted: rows.length - issues.length,
    added: count("products"),
    mapped: entries.filter(x=>x.kind==="mapping").length,
    observed: count("price_observations"),
    discoveries: count("discovery_history"),
    changed,
    held: held.length,
    issues,
  };
}
export async function record(db, x) {
  const { store, sku, outcome } = x;
  notEmpty(
    Object.hasOwn(outcomes, outcome) && idOK(sku) && storeOK(store) && isLowes(sku) === isLowes(store),
    "Invalid field check",
  );
  notEmpty(
    await one(
      db,
      "SELECT 1 FROM stores,products WHERE store=? AND sku=?",
      store,
      sku,
    ),
    "Choose an existing SKU and store",
  );
  const price = ["cent", "bought"].includes(outcome)
    ? floorOf(store)
    : outcome === "other"
      ? x.price
      : null;
  if (outcome === "other")
    notEmpty(
      Number.isSafeInteger(price) && price > floorOf(store) && price < 1e9,
      "Enter the actual price above " + floorText(store),
    );
  if (outcome === "receipt") notEmpty(x.file, "Attach a receipt");
  const file = x.file
    ? notEmpty(/^[a-f0-9-]{36}$/.test(x.file), "Invalid receipt") && x.file
    : null;
  // A result saved without a signal arrives later, with its own id and time.
  const now = Date.now(), id = x.id ?? uuid(), at = x.at ?? now, day = new Date(at).toISOString().slice(0, 10);
  notEmpty(/^[a-f0-9-]{36}$/.test(id) && Number.isSafeInteger(at) && at <= now + 300000 && at > now - 30 * 86400000, "Invalid result time");
  if (await one(db, "SELECT 1 FROM verifications WHERE id=?", id)) return { id, saved: false };
  const p = await one(
    db,
    "SELECT * FROM store_products WHERE store=? AND sku=?",
    store,
    sku,
  );
  const previous = await one(
    db,
    "SELECT * FROM verifications WHERE store=? AND sku=? AND outcome IN ('other','cent','bought','wrong') ORDER BY day DESC,at DESC,rowid DESC",
    store,
    sku,
  );
  const s = score(
    p || { store, sku },
    { check: previous, mi: Math.max(0, Math.min(100, +x.mi || 0)) },
    at,
  );
  const forecast = JSON.stringify({
    version: VERSION,
    label: s.label,
    penny: s.penny,
    availability: s.availability,
    trip: s.trip,
    source: p?.source,
    evidenceAt: p?.at,
    age: p?.at ? (at - p.at) / 3600000 : null,
    prior: !!previous,
  });
  const ops = [
    put(db, "verifications", [
      {
        id,
        store,
        sku,
        at,
        day,
        outcome,
        price,
        note: clean(x.note, 500),
        file,
        legacy: 0,
        forecast,
      },
    ]),
    put(db, "score_history", [
      {
        id,
        store,
        sku,
        at,
        version: VERSION,
        label: String(s.label),
        penny: s.penny,
        availability: s.availability,
        trip: s.trip,
        evidenceAt: p?.at,
      },
    ]),
  ];
  if (outcome==="cent" || outcome==="bought")
    ops.push(put(db,"notifications",[{ id:"checked-"+store+"-"+sku+"-"+at,store,sku,at,message:"Register check · "+floorText(store) }]));
  if (!p)
    ops.push(
      put(db, "store_products", [
        {
          store,
          sku,
          at: 0,
          first: at,
          flag: 0,
          source: "Field check only",
          status: "CHECK",
          drops: 0,
          corroboration: 0,
        },
      ]),
    );
  await db.batch(ops);
  return { id };
}

// A flag can prioritize a check but never supplies the missing local price.
export async function scanList(db, { stores }) {
  notEmpty(Array.isArray(stores) && stores.length && stores.length <= 2033 &&
    stores.every(s => typeof s === "string" && storeOK(s)), "Choose stores");
  const ids = [...new Set(stores)], scope = JSON.stringify(ids);
  const found = await one(db, "SELECT count(*) n FROM stores WHERE store IN (SELECT value FROM json_each(?))", scope);
  notEmpty(found.n === ids.length, "Unknown store");
  const lowes = isLowes(ids[0]);
  notEmpty(ids.every((s) => isLowes(s) === lowes), "Choose stores from one chain");
  const now = Date.now();
  const priceCounts = {};
  for (const row of await recentPrices(db, ids, now)) priceCounts[row.sku] = (priceCounts[row.sku] || 0) + 1;
  const rows = await all(db, `
    WITH observations AS (
      SELECT sku,
        max(CASE WHEN local>0 AND local<=${FLOOR_SQL("store")} THEN 3 WHEN flag=1 THEN 2
          WHEN local>0 AND local*4<=base THEN 1 ELSE 0 END) urgency
      FROM store_products WHERE store IN (SELECT value FROM json_each(?))
        AND at BETWEEN ? AND ? GROUP BY sku
    )
    SELECT p.sku
    FROM products p LEFT JOIN observations o USING(sku) WHERE p.sku ${lowes ? "" : "NOT"} GLOB 'L*'
    ORDER BY coalesce(o.urgency,0) DESC,p.priority DESC,p.valid DESC,p.sku
    LIMIT 100001`, scope, now-7*DAY, now);
  notEmpty(rows.length <= 100000, "Catalog exceeds export limit");
  const missing = rows.map(r=>({sku:r.sku, missing: ids.length-(priceCounts[r.sku] || 0)})).filter(r=>r.missing>0);
  return { skus: missing.map(r=>r.sku), gaps: missing.reduce((n,r)=>n+r.missing,0) };
}
