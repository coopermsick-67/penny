import {
  sqliteTable as table,
  text,
  integer as int,
  real,
  index,
  uniqueIndex,
  primaryKey,
} from "drizzle-orm/sqlite-core";
const id = () => text().primaryKey(),
  str = () => text().notNull(),
  num = () => int().notNull();
const pair = () => ({ store: str(), sku: str() });
export const products = table(
  "products",
  {
    sku: id(),
    name: text(),
    brand: text(),
    dept: text(),
    model: text(),
    internet: text(),
    upc: text(),
    image: text(),
    source: str(),
    priority: int().default(0),
    link: text(),
    online: int(),
    webAt: int(),
    valid: int().default(0),
  },
  (t) => [
    index("p_name").on(t.name),
    index("p_priority").on(t.priority, t.sku),
  ],
);
export const identifiers = table(
  "product_identifiers",
  { sku: str(), kind: str(), code: str() },
  (t) => [
    primaryKey({ columns: [t.kind, t.code, t.sku] }),
    index("ident_sku").on(t.sku),
  ],
);
export const stores = table(
  "stores",
  {
    store: id(),
    name: str(),
    address: str(),
    city: str(),
    state: str(),
    zip: str(),
    lat: real().notNull(),
    lon: real().notNull(),
    hours: text(),
    link: text(),
    source: str(),
  },
  (t) => [index("geo").on(t.lat, t.lon)],
);
export const price = table(
  "price_observations",
  {
    id: id(),
    ...pair(),
    at: num(),
    source: str(),
    local: int(),
    base: int(),
    online: int(),
    status: text(),
    flag: int(),
    aisle: text(),
    bay: text(),
    locationObservedAt: int(),
    qty: int(),
    stock: text(),
    note: text(),
    trust: str(),
  },
  (t) => [
    index("obs_by_pair").on(t.store, t.sku, t.at),
    index("obs_by_time").on(t.at),
    index("obs_by_sku").on(t.sku, t.at),
  ],
);
export const pairs = table(
  "store_products",
  {
    ...pair(),
    first: num(),
    at: num(),
    local: int(),
    base: int(),
    online: int(),
    flag: num(),
    aisle: text(),
    bay: text(),
    qty: int(),
    stock: text(),
    source: str(),
    status: text(),
    issue: text(),
    drops: num(),
    corroboration: num(),
    previous: int(),
    stockAt: int(),
    locationAt: int(),
    note: text(),
  },
  (t) => [
    primaryKey({ columns: [t.store, t.sku] }),
    index("store_date").on(t.store, t.at),
    index("pair_sku").on(t.sku, t.store),
    index("signal_date").on(t.flag, t.at),
  ],
);
export const inventory = table(
  "inventory_observations",
  { id: id(), ...pair(), at: num(), qty: int(), status: text(), source: str() },
  (t) => [index("inventory_pair").on(t.store, t.sku, t.at)],
);
export const signals = table(
  "penny_signals",
  { id: id(), ...pair(), at: num(), kind: str(), source: str() },
  (t) => [index("sig_pair").on(t.store, t.sku, t.at)],
);
export const clearance = table(
  "clearance_events",
  { id: id(), ...pair(), at: num(), local: num(), base: num(), source: str() },
  (t) => [index("sale_pair").on(t.store, t.sku, t.at)],
);
export const checks = table(
  "verifications",
  {
    id: id(),
    ...pair(),
    at: int(),
    day: str(),
    outcome: str(),
    price: int(),
    note: text(),
    file: text(),
    legacy: num(),
    forecast: text(),
  },
  (t) => [
    index("v_pair").on(t.store, t.sku, t.at),
    index("v_order").on(t.day, t.at),
  ],
);
export const jobs = table(
  "scan_jobs",
  {
    id: id(),
    start: num(),
    updated: num(),
    state: str(),
    mode: str(),
    scope: str(),
    total: num(),
    done: num(),
    stores: num(),
    ok: num(),
    failed: num(),
    flags: num(),
    deals: num(),
    covered: num(),
    lease: num(),
    info: text(),
  },
  (t) => [index("jobs_by_date").on(t.start)],
);
export const queue = table(
  "scan_queue",
  {
    id: id(),
    job: str(),
    store: str(),
    priority: num(),
    attempt: num(),
    ready: num(),
    state: str(),
    total: num(),
    checked: num(),
  },
  (t) => [index("next_work").on(t.job, t.state, t.ready, t.priority)],
);
export const errors = table(
  "scan_failures",
  {
    id: id(),
    job: str(),
    at: num(),
    source: str(),
    detail: str(),
    attempt: int(),
  },
  (t) => [index("err_date").on(t.at)],
);
export const watch = table("watchlists", { ...pair(), at: num() }, (t) => [
  primaryKey({ columns: [t.store, t.sku] }),
]);
export const notes = table(
  "notifications",
  { id: id(), at: num(), ...pair(), message: str(), seen: int().default(0) },
  (t) => [index("n_date").on(t.at)],
);
export const scores = table(
  "score_history",
  {
    id: id(),
    ...pair(),
    at: num(),
    version: str(),
    penny: num(),
    availability: num(),
    trip: num(),
    label: str(),
    evidenceAt: int(),
  },
  (t) => [index("score_pair").on(t.store, t.sku, t.at)],
);
export const prefs = table("preferences", { key: id(), value: str() });
export const sources = table("data_sources", {
  id: id(),
  name: str(),
  kind: str(),
  lastOk: int(),
  lastTry: int(),
  status: str(),
  note: text(),
});
export const discoveries = table(
  "discovery_history",
  {
    id: id(),
    sku: text(),
    kind: str(),
    code: str(),
    at: int(),
    source: str(),
    payload: str(),
  },
  (t) => [index("discover_sku").on(t.sku, t.at)],
);

// One owner-private queue. Waiting requests expire, and claims are conditional.
export const monitorRuns = table("monitor_runs", {
  id: id(), created: num(), updated: num(), state: str(), mode: str(),
  zip: str(), radius: num(), scope: str(), done: int().notNull().default(0),
  skus: int().notNull().default(0), rows: int().notNull().default(0),
  discovered: int().notNull().default(0), detail: text(),
}, t => [index("monitor_by_state").on(t.state,t.updated)]);
