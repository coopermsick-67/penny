export const VERSION = "8.3.0";
export const H = 3600000,
  DAY = 24 * H;
export const radii = [5, 10, 15, 25, 35, 50, 75, 100];
export const labels = [
  "Insufficient evidence",
  "Register verified",
  "Explicit penny price",
  "Penny flag detected",
  "High-potential candidate",
  "Deep clearance",
  "Standard clearance",
  "Expired or contradicted",
];
export const outcomes = {
  bought: "Purchased for $0.01",
  cent: "Price checked at $0.01",
  other: "Found at a different price",
  blocked: "Found, sale declined",
  out: "Out of stock",
  miss: "Could not locate",
  aisle: "Incorrect aisle or bay",
  wrong: "Incorrect product match",
  removed: "Previously removed",
  found: "Found on shelf",
  receipt: "Receipt uploaded",
};
export const clean = (s, n = 220) =>
  String(s ?? "")
    .trim()
    .replace(/[\x00-\x1F]/g, " ")
    .slice(0, n);
// Lowe's stores and item numbers carry an L, so they can never mix with Home Depot's.
export const idOK = (s) => /^(\d{6}|\d{10}|L\d{3,8})$/.test(s);
export const storeOK = (s) => /^(\d{4}|L\d{4})$/.test(s);
export const internetOK = (s) => /^(\d{9}|L\d{3,12})$/.test(s);
export const isLowes = (s) => /^L/.test(s ?? "");
export const plainId = (s) => String(s ?? "").replace(/^L(?=\d)/, "");
/** Lowest clearance price each chain usually reaches: $0.01 at Home Depot, $0.02 at Lowe's. */
export const floorOf = (store) => (isLowes(store) ? 2 : 1);
export const isFloor = (store, c) => c > 0 && c <= floorOf(store);
export const floorText = (store) => (isLowes(store) ? "$0.02" : "$0.01");
export const outcomeText = (k, store) => String(outcomes[k] ?? k).replace("$0.01", floorText(store));
export const FLOOR_SQL = (col) => `(CASE WHEN ${col} GLOB 'L*' THEN 2 ELSE 1 END)`;
/** What a person typed, as the number used at that store. */
export function skuFor(store, v) {
  const s = clean(v).toUpperCase().replace(/^(\d{4})-(\d{3})-(\d{3})$/, "$1$2$3");
  return isLowes(store) && /^#?\d+$/.test(s) ? "L" + s.replace(/^#?0*/, "") : s;
}
export const storeId = (v) => {
  const s = clean(v).toUpperCase().replace(/^#/, "");
  return isLowes(s) ? "L" + s.slice(1).padStart(4, "0") : s.padStart(4, "0");
};
export const linkOf = (id) => (isLowes(id) ? "https://www.lowes.com/pd/item/" + plainId(id) : "https://www.homedepot.com/p/" + id);
export function gtin(s) {
  s = clean(s).replace(/[ -]/g, "");
  return /^(\d{8}|\d{12,14})$/.test(s) &&
    !/^0+$/.test(s) &&
    [...s].reverse().reduce((v, x, i) => v + Number(x) * (i % 2 ? 3 : 1), 0) %
      10 ===
      0
    ? s.padStart(14, "0")
    : "";
}
export function listing(v) {
  try {
    let u = new URL(v);
    if (u.protocol === "https:" && /^(www\.)?lowes\.com$/.test(u.hostname) && /^\/pd\//.test(u.pathname)) {
      const id = u.pathname.match(/\/(\d{3,12})\/?$/)?.[1];
      return id ? "L" + id : "";
    }
    if (
      u.protocol === "https:" &&
      /^(www\.)?homedepot\.com$/.test(u.hostname) &&
      /^\/p\//.test(u.pathname)
    )
      return u.pathname.match(/\/(\d{9})\/?$/)?.[1] || "";
  } catch {}
  return "";
}
export function typed(value, kind = "auto") {
  const s = clean(value, 500);
  let k = kind.toLowerCase();
  if (k === "auto")
    k = listing(s)
      ? "url"
      : idOK(s)
        ? "sku"
        : /^\d{9}$/.test(s)
          ? "internet"
          : /^\d+$/.test(s)
            ? "upc"
            : "model";
  if (k === "url") return listing(s) ? ["internet", listing(s)] : null;
  if (k === "upc") return gtin(s) ? [k, gtin(s)] : null;
  if ((k === "internet" && /^\d{9}$/.test(s)) || (k === "sku" && idOK(s)))
    return [k, s];
  if (
    k === "model" &&
    /^[a-zA-Z0-9][a-zA-Z0-9. _+\/-]{1,69}$/.test(s) &&
    !/^(sku|model|store sku)$/i.test(s)
  )
    return [k, s.toUpperCase()];
  return null;
}
export function miles(a, b) {
  const t = Math.PI / 180,
    dl = (b.lat - a.lat) * t,
    dg = (b.lon - a.lon) * t;
  return (
    7917.5226 *
    Math.asin(
      Math.min(
        1,
        Math.sqrt(
          Math.sin(dl / 2) ** 2 +
            Math.cos(a.lat * t) * Math.cos(b.lat * t) * Math.sin(dg / 2) ** 2,
        ),
      ),
    )
  );
}
export function nearby(stores, center, r) {
  return stores
    .map((s) => ({ ...s, mi: miles(center, s) }))
    .filter((s) => s.mi <= r + 1e-9)
    .sort((a, b) => a.mi - b.mi);
}
export function cents(v) {
  if (v == null || v === "") return null;
  let s = clean(v).replace(/^\$/, "");
  if (!/^(?:\d+|\d*\.\d{1,2})$/.test(s) || Number(s) > 1e7)
    throw Error("Invalid dollar amount");
  return Math.round(Number(s) * 100);
}
export const truth = (v) =>
  ["true", "yes", "1"].includes(clean(v).toLowerCase());
export function normalize(x, now = Date.now(), allowed = false) {
  const store = storeId(x.store),
    sku = skuFor(store, x.sku),
    at = Date.parse(x.observedAt);
  if (!idOK(sku) || !storeOK(store) || /^L?0000$/.test(store) || isLowes(sku) !== isLowes(store))
    throw Error("Invalid SKU or store");
  if (
    !Number.isFinite(at) ||
    at > now + 60000 ||
    !/(?:Z|[+-]\d\d:\d\d)$/i.test(x.observedAt)
  )
    throw Error("Provide the original ISO time with zone");
  let base = cents(x.regularPrice ?? x.price),
    local = cents(x.localPrice ?? x.clearance),
    online = cents(x.onlinePrice);
  let status = clean(x.status, 40).toUpperCase(),
    flag = +(truth(x.penny) || truth(x.flagPennyFingerprint));
  const origin = clean(x.source, 180) || "Owner import";
  let [aisle, bay] = clean(x.aisle, 50).split("/");
  bay = clean(x.bay || bay, 20) || null;
  if (!aisle || /^(unknown|search|n\/a|na|none|null|-)$/i.test(aisle)) {
    aisle = null;
    bay = null;
  }
  let locationObservedAt = null;
  if (aisle) {
    if (x.aisleObservedAt) {
      const locAt = Date.parse(x.aisleObservedAt);
      if (!Number.isFinite(locAt) || !/(?:Z|[+-]\d\d:\d\d)$/i.test(x.aisleObservedAt) || locAt > now + 60000)
        throw Error("Aisle time must be an actual ISO timestamp with zone");
      locationObservedAt = locAt;
    } else locationObservedAt = at;
  }
  const anchored =
    x.stockSource === "pickup_anchor" &&
    storeId(x.stockLocationId) === store;
  const explicit =
    allowed &&
    x.stockSource === "store" &&
    storeId(x.stockLocationId) === store;
  const raw = x.stockQty ?? x.pickupQty;
  let qty =
    (anchored || explicit) && /^\d{1,5}$/.test(raw ?? "") ? Number(raw) : null;
  let stock = anchored || explicit ? clean(x.availability, 45) || null : null;
  const note = [
    x.note,
    raw != null && raw !== "" && qty === null
      ? "Stock lacks exact-store provenance"
      : null,
    flag ? "Reported flag only" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  let trust = allowed ? "local" : "import";
  if (/INACTIVE|RECALLED|DELETED|BLOCKED|DISCONTINUED/.test(status))
    trust = "review";
  if (isFloor(store, local) && !allowed) trust = "review";
  return {
    sku,
    store,
    at,
    local,
    base,
    online,
    flag,
    aisle,
    bay,
    locationObservedAt,
    qty,
    stock,
    source: origin,
    status,
    note: clean(note, 400),
    trust,
  };
}
export function reducePair(events) {
  const rows = events
    .filter((x) => x.trust !== "context")
    .sort(
      (a, b) =>
        b.at - a.at ||
        (b.local != null) - (a.local != null) ||
        String(b.id).localeCompare(String(a.id)),
    );
  if (!rows.length) return null;
  const a = rows.find(x=>x.status !== "AISLEBAY") || rows[0],
    loc = rows.filter((x) => x.aisle).sort((x,y) => (y.locationObservedAt ?? y.at) - (x.locationObservedAt ?? x.at))[0],
    inv = rows.find((x) => x.qty != null || (x.stock && x.stock !== "unknown"));
  const latest = new Map();
  for (const x of rows)
    if (a.at >= x.at && a.at - x.at <= DAY && x.local != null && !latest.has(x.source))
      latest.set(x.source, x.local);
  const prior = rows.filter(
    (x) => x.at < a.at && x.local != null && x.trust !== "review",
  );
  let drops = 0,
    last = a.local;
  for (const x of prior) {
    if (last != null && x.local > last) drops++;
    last = x.local;
  }
  let issue = a.trust === "review" ? "Review source or inactive listing" : null;
  if (
    (a.flag && a.local != null && !isFloor(a.store, a.local)) ||
    rows.some(
      (x) =>
        x.at === a.at &&
        x.local != null &&
        (a.local !== x.local || (x.flag && !isFloor(x.store, x.local))),
    ) ||
    new Set(latest.values()).size > 1
  )
    issue = "Conflicting local amounts or flag";
  if (
    a.local > floorOf(a.store) &&
    rows.some(
      (x) => x.at < a.at && a.at - x.at <= 2 * DAY && (x.flag || isFloor(x.store, x.local)),
    )
  )
    issue = "Later price contradicts prior lead";
  return {
    store: a.store,
    sku: a.sku,
    at: a.at,
    first: rows.at(-1).at,
    local: a.local,
    base: a.base,
    online: a.online,
    flag: +!!a.flag,
    aisle: loc?.aisle ?? null,
    bay: loc?.bay ?? null,
    qty: inv?.qty ?? null,
    stock: inv?.stock ?? null,
    source: a.source,
    status: a.status,
    issue,
    drops,
    corroboration: latest.size,
    previous: prior[0]?.local ?? null,
    stockAt: inv?.at ?? null,
    locationAt: loc ? (loc.locationObservedAt ?? loc.at) : null,
    note: a.note || null,
  };
}
export const kOf = (x) => x.store + "/" + x.sku;
const clamp = (x) => Math.round(Math.max(0, Math.min(100, x)));
export function score(row, ctx = {}, now = Date.now()) {
  const { check, visit, mi = 0, near = 0, wins = 0, losses = 0 } = ctx;
  const age = (now - (row.at || 0)) / H,
    recent = age >= 0 && age <= 24 && row.at > 0;
  const freshCheck =
    check?.at > 0 &&
    check.at <= now &&
    now - check.at <= DAY &&
    check.at >= (row.at || 0);
  const cent = freshCheck && ["bought", "cent"].includes(check.outcome);
  const conflict =
    check?.outcome === "wrong" ||
    (check?.outcome === "other" &&
      (check.at
        ? now - check.at <= 7 * DAY
        : check.day &&
          now - Date.parse(check.day + "T23:59:59-05:00") <= 7 * DAY) &&
      (row.local == null || freshCheck || row.flag));
  const local =
    freshCheck && check.price != null ? check.price : recent ? row.local : null;
  const discount =
    local > 0 && row.base > local
      ? Math.floor((100 * (row.base - local)) / row.base)
      : null;
  const liveQty =
    row.stockAt > 0 && row.stockAt <= now && now - row.stockAt <= 12 * H && !["out_of_stock","unavailable"].includes(row.stock) ? row.qty : null;
  const located = !!(
    row.aisle &&
    row.bay &&
    row.locationAt && row.locationAt <= now &&
    now - row.locationAt <= 7 * DAY &&
    visit?.outcome !== "aisle"
  );
  const recentVisit = visit?.at > 0 && now - visit.at < 12 * H;
  const badStock =
    liveQty === 0 ||
    (row.stockAt &&
      now - row.stockAt <= 12 * H &&
      ["out_of_stock", "unavailable"].includes(row.stock));
  let label = 0,
    why = [],
    avWhy = [],
    tripWhy = [],
    p = 0,
    av = 0;
  if (cent) {
    label = 1;
    p = 98;
    why.push("Exact store and SKU checked at " + floorText(row.store) + " within 24 hours");
  } else if (
    conflict ||
    row.issue ||
    (!recent && row.at && (row.flag || row.local != null))
  ) {
    label = 7;
    why.push(
      conflict
        ? "A field check disputed this product or price"
        : row.issue || "Local price evidence over 24 hours old",
    );
  } else if (recent && isFloor(row.store, local)) {
    label = 2;
    p = 88;
    why.push(/^(One cent|Two cents) listed by Penny/.test(row.note || "") ? "The scanner returned " + floorText(row.store) + " for this store and SKU. Check at the register." : "An authorized local source reported " + floorText(row.store));
  } else if (recent && row.flag && row.local == null) {
    label = 3;
    p = 36;
    why.push("Store flag +36. It may reflect delivery eligibility alone");
    if (row.note?.includes("based on delivery")) {
      p -= 8;
      why.push("Delivery alone triggered this flag. No positive pickup count −8");
    }
  } else if (
    recent &&
    ((row.drops >= 2 && discount >= 90) ||
      (row.status === "CLEARANCE" &&
        row.drops >= 2 &&
        row.previous > 0 &&
        row.base > 0 &&
        row.previous <= row.base * 0.1 &&
        local == null))
  ) {
    label = 4;
    p = 29;
    why.push("Repeated cuts and a markdown of at least 90% +29");
  } else if (recent && discount > 0) {
    label = discount >= 75 ? 5 : 6;
    p = label === 5 ? 14 : 4;
    why.push(
      "Local markdown " +
        discount +
        "%. A discount alone is weak penny evidence",
    );
  } else why.push("No qualifying local price evidence");
  if (p && label !== 1 && age <= 8) {
    p += 4;
    why.push("Observed in the last eight hours +4");
  }
  if (
    label === 3 &&
    row.previous > 1 &&
    row.base > row.previous &&
    row.previous <= row.base / 4
  ) {
    p += 6;
    why.push("Prior local markdown of at least 75% +6");
  }
  if (label === 3 && row.stockAt && liveQty > 0) {
    p += 2;
    why.push("Recent matching pickup record +2");
  }
  if (p && row.drops > 0 && label !== 1) {
    p += Math.min(6, 2 * row.drops);
    why.push(row.drops + " recorded local price cuts");
  }
  if (cent && row.issue)
    why.push("Latest field check supersedes conflicting feed data");
  if (!cent) why.push("No newer " + floorText(row.store) + " register check");
  if (local == null) why.push("Current store amount unknown");
  if (row.online != null) why.push("Online amount excluded from local price");
  if (liveQty != null && liveQty > 0) {
    av = 64;
    avWhy.push("Positive local quantity within 12 hours +64");
  } else if (badStock) {
    av = 0;
    avWhy.push("Pickup unavailable or zero. Shelf count unconfirmed");
  } else
    avWhy.push(
      row.stockAt
        ? "Inventory older than 12 hours"
        : "No store-matched inventory evidence",
    );
  if (located && !badStock) {
    av += 14;
    avWhy.push("Aisle and bay within seven days +14");
  } else if (!located) avWhy.push("No reliable recent aisle and bay");
  if (
    recentVisit &&
    ["out", "removed", "miss", "wrong", "blocked"].includes(visit.outcome)
  ) {
    av = 0;
    avWhy.push("Recent unsuccessful visit overrides availability");
  }
  if (recentVisit && ["cent", "other", "found"].includes(visit.outcome)) {
    av = 90;
    avWhy.push("Recently seen in store");
  }
  if (recentVisit && visit.outcome === "bought") {
    av = 0;
    avWhy.push("Purchased. Remaining units unknown");
  }
  let retail = Math.min(10, (row.base || 0) / 1500),
    distance = Math.min(26, mi * 0.58),
    cluster = Math.min(8, Math.log2(1 + near) * 2),
    past = ((wins - losses) / (5 + wins + losses)) * 8;
  let trip = p
    ? clamp(
        0.46 * p +
          0.3 * av +
          retail +
          cluster +
          (age <= 8 || cent ? 6 : 0) +
          past -
          distance,
      )
    : 0;
  if (badStock || (recentVisit && av === 0)) trip = Math.min(trip, 8);
  tripWhy.push(
    "Price evidence × 0.46 and availability × 0.30",
    "Reference value +" +
      retail.toFixed(1) +
      " · nearby leads +" +
      cluster.toFixed(1),
    "Distance −" + distance.toFixed(1) + " · store checks " + past.toFixed(1),
    age <= 8 || cent ? "Fresh +6" : "No freshness bonus",
  );
  if (!row.base) tripWhy.push("Reference price missing");
  if (!wins && !losses) tripWhy.push("No past store price outcomes");
  if (!p) tripWhy.push("No actionable price signal");
  if (badStock || (recentVisit && av === 0))
    tripWhy.push("Availability warning limits priority to 8");
  return {
    label,
    penny: clamp(p),
    availability: clamp(av),
    trip,
    local: label === 7 && !freshCheck ? null : local,
    discount: label === 7 ? null : discount,
    liveQty,
    located,
    why,
    avWhy,
    tripWhy,
    version: VERSION,
  };
}
export function summarize(products, visits, stores, now = Date.now()) {
  const seen = {},
    checks = {},
    stats = {},
    byStore = Object.fromEntries(stores.map((s) => [s.store, s]));
  for (const c of visits) {
    const k = kOf(c);
    seen[k] ??= c;
    if (["cent", "bought", "other", "wrong"].includes(c.outcome)) {
      checks[k] ??= c;
      let s = (stats[c.store] ??= { wins: 0, losses: 0 });
      if (checks[k] === c && c.outcome !== "wrong")
        s[c.outcome === "other" ? "losses" : "wins"]++;
    }
  }
  let counts = {};
  for (const r of products)
    if ((r.flag || isFloor(r.store, r.local)) && r.at >= now - DAY && r.aisle && !r.issue)
      counts[r.store] = (counts[r.store] || 0) + 1;
  return products.map((r) => {
    let key = kOf(r),
      s = byStore[r.store];
    return {
      ...r,
      mi: s?.mi ?? 0,
      visit: seen[key],
      check: checks[key],
      ...score(
        r,
        {
          mi: s?.mi,
          near: Math.max(0, (counts[r.store] || 0) - 1),
          visit: seen[key],
          check: checks[key],
          ...stats[r.store],
        },
        now,
      ),
    };
  });
}
