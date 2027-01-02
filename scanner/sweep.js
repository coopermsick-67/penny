// Home Depot In-Store Clearance sweep. Pure functions, no Chrome APIs.
// The retailer's own "In-Store Clearance" filter lists every item a store has
// on clearance, so a sweep finds SKUs nobody has put on a list yet. Checked
// against live responses for store 3844 on January 2, 2027: 249 items, 24 per page.

export const CLEARANCE_KEY = "bwo6v";
const ROOT = "5yc1v";
export const PAGE_SIZE = 24;   // 48 was refused with HTTP 403. Keep the size the site itself uses.
export const SPLIT_ABOVE = 600; // Larger result sets are read one department at a time.

export const SWEEP_QUERY = "query searchModel($navParam:String,$storeId:String,$pageSize:Int,$startIndex:Int,$storefilter:StoreFilter=ALL,$channel:Channel=DESKTOP){searchModel(navParam:$navParam,storeId:$storeId,storefilter:$storefilter,channel:$channel){searchReport{totalProducts pageSize startIndex} dimensions{label refinements{label refinementKey recordCount}} products(pageSize:$pageSize,startIndex:$startIndex){itemId identifiers{storeSkuNumber productLabel canonicalUrl brandName} pricing(storeId:$storeId){value original clearance{value dollarOff percentageOff}} fulfillment(storeId:$storeId){anchorStoreStatusType fulfillmentOptions{type fulfillable services{type locations{isAnchor locationId type inventory{quantity isInStock isOutOfStock isLimitedQuantity isUnavailable maxAllowedBopisQty}}}}}}}}";

export function navFor(category = "") {
  return ROOT + "Z" + (/^[a-z0-9]{2,12}$/i.test(category) ? category + "Z" : "") + CLEARANCE_KEY;
}

// One pass normally. A very large store is split by department so no pass
// runs into the depth limit that search result pages usually have.
export function sweepPlan(total, dimensions) {
  if (!(total > SPLIT_ABOVE)) return [navFor()];
  const cats = (dimensions || []).find(d => d && d.label === "Category");
  const keys = ((cats && cats.refinements) || []).map(r => String(r.refinementKey || "")).filter(k => /^[a-z0-9]{2,12}$/i.test(k));
  return keys.length ? [...new Set(keys)].map(navFor) : [navFor()];
}

const qty = v => (v == null || !Number.isFinite(Number(v)) || Number(v) < 0) ? null : Number(v);
const amount = v => (v == null || v === "" || !Number.isFinite(Number(v))) ? null : Number(v);

// Units on this store's own shelf. The same response also carries warehouse
// counts and neighbouring stores, and neither is shelf stock here.
export function shelfStock(options, store) {
  for (const o of options || []) {
    if (!o || o.type !== "pickup") continue;
    for (const sv of o.services || []) for (const loc of (sv && sv.locations) || []) {
      const kind = String(loc.type || "").toLowerCase();
      if (String(loc.locationId).padStart(4, "0") !== String(store).padStart(4, "0")) continue;
      if (/warehouse|distribution|online|dc/.test(kind) || !loc.inventory) continue;
      const raw = qty(loc.inventory.quantity), cap = qty(loc.inventory.maxAllowedBopisQty);
      return { raw, inv: loc.inventory, loc, quantity: raw != null && cap > 0 && cap < raw ? cap : raw };
    }
  }
  return null;
}

export function parseProduct(p, store, observedAt = new Date().toISOString()) {
  const ids = (p && p.identifiers) || {};
  const sku = String(ids.storeSkuNumber || "").trim();
  const itemId = String((p && p.itemId) || "").trim();
  if (!/^(?:\d{6}|\d{10})$/.test(sku) || !/^\d{9}$/.test(itemId)) return null;
  const pricing = p.pricing || {}, ful = p.fulfillment || {};
  const value = amount(pricing.value), original = amount(pricing.original);
  const clearance = amount(pricing.clearance && pricing.clearance.value);
  const options = ful.fulfillmentOptions || [];
  const shelf = shelfStock(options, store);
  const count = shelf ? shelf.quantity : null;
  const inv = shelf && shelf.inv;
  return {
    retailer: "homedepot", store: String(store), sku, itemId,
    name: String(ids.productLabel || "").trim().slice(0, 180), brand: String(ids.brandName || "").slice(0, 60),
    // "price" is the regular price. When a markdown already replaced the
    // current price, only "original" still shows what the item used to cost.
    price: Math.max(original ?? 0, value ?? 0) || value, clearance,
    status: ful.anchorStoreStatusType || "", stockQty: count, pickupQty: count,
    stockSource: count != null ? "pickup_anchor" : "unknown",
    stockLocationId: shelf ? String(shelf.loc.locationId) : "", rawPickupQty: shelf ? shelf.raw : null,
    deliveryFulfillable: options.some(o => o && o.type === "delivery" && o.fulfillable),
    pickupFulfillable: options.some(o => o && o.type === "pickup" && o.fulfillable),
    availability: !inv ? "unknown" : inv.isUnavailable ? "unavailable" : inv.isOutOfStock || count === 0 ? "out_of_stock" :
      inv.isLimitedQuantity ? "limited" : inv.isInStock ? "in_stock" : "unknown",
    isInStock: inv ? inv.isInStock ?? null : null, isLimitedQuantity: inv ? inv.isLimitedQuantity ?? null : null,
    penny: ful.anchorStoreStatusType === "CLEARANCE" && clearance == null && count > 0,
    observedAt, source: "homedepot_clearance_sweep"
  };
}

// Turns raw pages into unique rows and says whether the sweep saw everything.
// Only a complete sweep may be used to conclude that something disappeared.
export function collectSweep(products, total, store, observedAt) {
  const rows = new Map(), ids = new Set();
  let skipped = 0;
  for (const p of products || []) {
    if (!p || ids.has(String(p.itemId))) continue;
    ids.add(String(p.itemId));
    const row = parseProduct(p, store, observedAt);
    if (!row) { skipped++; continue; }
    if (!rows.has(row.sku)) rows.set(row.sku, row);
  }
  return { rows: [...rows.values()], seen: ids.size, skipped, total: Number(total) || 0,
    complete: ids.size > 0 && ids.size >= Math.ceil((Number(total) || 0) * 0.95) };
}

export function sweepSnapshot(sweep, at = Date.now()) {
  return { at, complete: !!sweep.complete, total: sweep.total,
    items: Object.fromEntries(sweep.rows.map(r => [r.sku, [r.clearance, r.price, r.stockQty]])) };
}

// SKUs that were in the last complete sweep and are missing from this one.
// An item that leaves the list was sold, pulled, or marked down to a penny,
// so each one is worth a direct price check.
export function vanished(previous, sweep) {
  if (!previous || !previous.complete || !sweep.complete) return [];
  const now = new Set(sweep.rows.map(r => r.sku));
  return Object.entries(previous.items || {}).filter(([sku]) => !now.has(sku))
    .map(([sku, [clearance, price, stock]]) => ({ sku, clearance, price, stock,
      pct: price > 0 && clearance != null ? Math.round((1 - clearance / price) * 100) : null }))
    .sort((a, b) => (b.pct ?? -1) - (a.pct ?? -1));
}
