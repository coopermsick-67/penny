// Lowe's page reading. Pure functions, no Chrome APIs and no network.
//
// The extension opens ordinary lowes.com pages in your own tab and reads the
// product data the page already carries. Lowe's publishes no schema, so the
// field names below come from public write-ups of that data and several
// alternatives are accepted for each value. Anything that cannot be read
// stays unknown. A price is never guessed.

export const LOWES_ORIGIN = "https://www.lowes.com";
export const LOWES_CENTS = 0.02; // Shoppers report both 1 cent and 2 cent removal prices at Lowe's.
export const LOWES_PAGE = 24;

export const DEFAULT_SOURCES = [
  "clearance", "clearance tools", "clearance lighting", "clearance tile", "clearance flooring", "clearance faucets",
  "clearance vanities", "clearance hardware", "clearance paint", "clearance appliances", "clearance outdoor",
  "clearance holiday", "clearance electrical", "clearance plumbing", "clearance blinds", "clearance storage"
].map(term => ({ name: term, url: LOWES_ORIGIN + "/search?searchTerm=" + encodeURIComponent(term) }));
// Only the deep scan reads these as well.
export const DEEP_SOURCES = [
  "clearance power tools", "clearance hand tools", "clearance tool storage", "clearance ceiling fans", "clearance light bulbs",
  "clearance doors", "clearance windows", "clearance door hardware", "clearance cabinets", "clearance countertops", "clearance sinks",
  "clearance showers", "clearance bathroom accessories", "clearance toilets", "clearance rugs", "clearance curtains", "clearance furniture",
  "clearance patio furniture", "clearance grills", "clearance garden", "clearance lawn mowers", "clearance heaters",
  "clearance air conditioners", "clearance smart home", "clearance safety", "clearance building materials", "clearance moulding",
  "clearance automotive", "clearance cleaning", "clearance home decor", "clearance wallpaper", "closeout"
].map(term => ({ name: term, url: LOWES_ORIGIN + "/search?searchTerm=" + encodeURIComponent(term) }));

export const lowesStoreKey = id => /^\d{1,4}$/.test(String(id ?? "").trim()) && Number(id) > 0 ? "L" + String(id).trim().padStart(4, "0") : "";
export const isLowesStore = store => /^L\d{4}$/.test(String(store || ""));
export const lowesItemOK = v => /^[1-9]\d{3,7}$/.test(String(v || ""));
export const searchUrl = term => LOWES_ORIGIN + "/search?searchTerm=" + encodeURIComponent(String(term).slice(0, 80));
export const storeUrl = (id, state = "", city = "") => LOWES_ORIGIN + "/store/" +
  (state && city ? encodeURIComponent(state + "-" + city.replace(/[^A-Za-z]+/g, "-")) + "/" : "") + String(id).padStart(4, "0");

// Only product listing pages on lowes.com can be swept.
export function cleanSource(url, name = "") {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.origin !== LOWES_ORIGIN || !/^\/(search|pl|c|l|b|savings|collections)(\/|$)/.test(u.pathname)) return null;
  u.searchParams.delete("offset"); u.hash = "";
  return { name: String(name || u.searchParams.get("searchTerm") || u.pathname.split("/").filter(Boolean)[1] || "Lowe's page").slice(0, 80), url: u.href };
}
export function pageUrl(source, page) {
  const u = new URL(source);
  if (page > 0) u.searchParams.set("offset", String(page * LOWES_PAGE));
  return u.href;
}

const isObj = v => v && typeof v === "object" && !Array.isArray(v);
export function price(v) {
  if (isObj(v)) v = v.value ?? v.amount ?? v.price;
  if (typeof v === "string") v = v.replace(/[$,\s]/g, "");
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n < 1e6 ? n : null;
}
function first(objects, keys, map = x => x) {
  for (const o of objects) if (isObj(o)) for (const k of keys) {
    const v = map(o[k]);
    if (v != null && v !== "") return v;
  }
  return null;
}
// Bounded search for a named field. Stops early on deep or cyclic input.
function find(root, test, map, depth = 7) {
  const stack = [[root, 0]], seen = new Set();
  let steps = 0;
  while (stack.length && steps++ < 4000) {
    const [o, d] = stack.pop();
    if (!o || typeof o !== "object" || seen.has(o)) continue;
    seen.add(o);
    for (const [k, v] of Object.entries(o)) {
      if (!Array.isArray(o) && test(k)) { const r = map(v, o); if (r != null && r !== "") return r; }
      if (d < depth && v && typeof v === "object") stack.push([v, d + 1]);
    }
  }
  return null;
}

function priceObjects(entry) {
  const loc = entry.location || {}, lp = loc.price || {}, mfe = (entry.mfePrice && entry.mfePrice.price) || {};
  return [lp, ...[].concat(lp.pricingDataList || []), mfe.additionalData, mfe, ...[].concat(mfe.pricingDataList || []),
    entry.price, entry.pricing, entry.product && entry.product.price, entry.product && entry.product.pricing, entry];
}

export function normalizeEntry(entry, ctx = {}) {
  if (!isObj(entry)) return null;
  const p = isObj(entry.product) ? entry.product : entry;
  const webId = String(p.omniItemId ?? entry.omniItemId ?? entry.productId ?? "").trim();
  const itemNumber = String(p.itemNumber ?? entry.itemNumber ?? "").trim();
  const sku = lowesItemOK(itemNumber) ? itemNumber : "";
  if (!sku && !/^\d{5,12}$/.test(webId)) return null;
  const objs = priceObjects(entry);
  const selling = first(objs, ["sellingPrice", "finalPrice", "currentPrice", "itemPrice", "salePrice"], price);
  const was = first(objs, ["retailPrice", "wasPrice", "basePrice", "regularPrice", "originalPrice", "listPrice"], price);
  if (selling == null && was == null) return null;
  const now = selling ?? was, base = Math.max(was ?? 0, now);
  const priceText = JSON.stringify([entry.location && entry.location.price, entry.mfePrice, p.badges, entry.badges, p.itemBadge, entry.promotion])
    .slice(0, 20000);
  const flagged = /clearance/i.test(priceText) || entry.isClearance === true || p.isClearance === true;
  const scope = [entry.location, entry.itemInventory, entry.inventory, p.itemInventory].filter(Boolean);
  const onHand = find(scope, k => /^(storeQuantity|onHandQty|onHandQuantity|availableQuantity|totalAvailableQty|availableQty|pickupQuantity)$/i.test(k),
    v => (v === "" || v == null || !Number.isFinite(Number(v)) || Number(v) < 0 ? null : Number(v)));
  const aisle = find(scope, k => /^(aisle|aisleNumber|aisleNbr)$/i.test(k), v => /^[\w -]{1,12}$/.test(String(v ?? "")) ? String(v).trim() : null);
  const bay = find(scope, k => /^(bay|bayNumber|bayNbr)$/i.test(k), v => /^[\w -]{1,12}$/.test(String(v ?? "")) ? String(v).trim() : null);
  const storeId = lowesStoreKey(first([entry.location, entry], ["storeNumber", "storeId", "storeNbr"]) ?? ctx.store);
  const unit = first(objs, ["sellingUom", "uom", "unitOfMeasure", "priceUnit"], v => typeof v === "string" && /^(sq|lin|ft|foot|yd|per)/i.test(v) ? v.slice(0, 20) : null);
  const link = typeof p.pdURL === "string" && p.pdURL.startsWith("/pd/") ? LOWES_ORIGIN + p.pdURL : webId ? LOWES_ORIGIN + "/pd/item/" + webId : "";
  const marked = now < base;
  return {
    retailer: "lowes", store: storeId, sku: sku || "W" + webId, itemId: webId, name: String(p.title || p.description || p.name || "").replace(/<[^>]*>/g, "").trim().slice(0, 180),
    brand: String(p.brand || "").slice(0, 60), model: String(p.modelId || p.modelNumber || "").slice(0, 60),
    price: base, clearance: marked || flagged || now <= LOWES_CENTS ? now : null, status: flagged ? "CLEARANCE" : marked ? "MARKDOWN" : "",
    unit: unit || "", stockQty: onHand, pickupQty: onHand, stockSource: onHand == null ? "unknown" : "lowes_page",
    stockLocationId: "", availability: onHand == null ? "unknown" : onHand > 0 ? "in_stock" : "out_of_stock",
    aisle: aisle && bay ? aisle + "/" + bay : "", penny: false, link,
    observedAt: ctx.observedAt || new Date().toISOString(), source: ctx.source || "lowes_page_data"
  };
}

// Accepts the page's embedded state in any of the shapes seen so far.
export function rowsFromState(state, ctx = {}) {
  const out = new Map();
  if (!isObj(state)) return [];
  const root = isObj(state.props && state.props.pageProps) ? { ...state, ...state.props.pageProps } : state;
  const store = ctx.store || first([root.storeDetails, root.store, root.storeInfo, root], ["id", "storeNumber", "storeId", "number"], v => lowesStoreKey(v) ? String(v) : null);
  const context = { ...ctx, store };
  const add = entry => {
    const row = normalizeEntry(entry, context);
    if (!row) return;
    const old = out.get(row.sku);
    if (!old || (old.clearance == null && row.clearance != null)) out.set(row.sku, row);
  };
  for (const list of [root.itemList, root.productList, root.items, root.products]) if (Array.isArray(list)) list.forEach(add);
  if (isObj(root.productDetails)) for (const [id, d] of Object.entries(root.productDetails)) if (isObj(d)) add({ productId: id, ...d });
  if (!out.size) {
    // Unknown layout: look for anything that carries a Lowe's product id.
    const stack = [[root, 0]], seen = new Set();
    let steps = 0;
    while (stack.length && steps++ < 20000 && out.size < 200) {
      const [o, d] = stack.pop();
      if (!o || typeof o !== "object" || seen.has(o)) continue;
      seen.add(o);
      if (isObj(o) && ((isObj(o.product) && (o.product.omniItemId || o.product.itemNumber)) || (o.omniItemId && (o.location || o.price || o.pricing)))) add(o);
      if (d < 8) for (const v of Object.values(o)) if (v && typeof v === "object") stack.push([v, d + 1]);
    }
  }
  return [...out.values()];
}
export function pagesIn(state) {
  const root = (state && state.props && state.props.pageProps) || state || {};
  const count = Number(root.pagination && root.pagination.pageCount);
  if (count > 0) return Math.min(count, 200);
  const items = Number(root.itemCount ?? root.productCount ?? root.totalCount);
  return items > 0 ? Math.min(200, Math.ceil(items / LOWES_PAGE)) : null;
}

// Last resort when the page has no readable data block: product cards as text.
export function rowsFromCards(cards, ctx = {}) {
  const rows = new Map();
  for (const c of cards || []) {
    const id = String(c.href || "").match(/\/pd\/[^/?#]+\/(\d{5,12})/)?.[1];
    const text = String(c.text || "").replace(/\s+/g, " ").replace(/\$\s+/g, "$").replace(/(\d)\s*\.\s*(\d\d)\b/g, "$1.$2");
    if (!id) continue;
    const item = text.match(/\bitem\s*#?\s*:?\s*(\d{4,8})\b/i)?.[1] || "";
    const was = text.match(/\b(?:was|reg(?:ular)?\.?)\s*:?\s*\$([\d,]+\.\d\d)/i)?.[1];
    const rest = text.replace(/\b(?:was|reg(?:ular)?\.?|save|savings of|under|over|from|up to)\s*:?\s*\$[\d,]+(?:\.\d\d)?/gi, " ");
    const now = rest.match(/\$([\d,]+\.\d\d)/)?.[1];
    if (!now) continue;
    const row = normalizeEntry({ omniItemId: id, itemNumber: item, title: c.name || "", isClearance: /\bclearance\b/i.test(text), price: { sellingPrice: now, wasPrice: was } },
      { ...ctx, source: "lowes_page_text" });
    if (row && !rows.has(row.sku)) rows.set(row.sku, row);
  }
  return [...rows.values()];
}

export function readPage(page, now = new Date().toISOString()) {
  const text = String((page && page.title) || "") + " " + String((page && page.head) || "");
  if (!page || /access denied|you don't have permission|pardon our interruption|verify you are (?:a )?human/i.test(text))
    return { blocked: page ? "Access denied" : "No page", rows: [], pages: null, store: "" };
  const ctx = { observedAt: now, store: "" };
  let state = page.state;
  if (typeof state === "string") { try { state = JSON.parse(state); } catch { state = null; } }
  ctx.store = first([state && state.storeDetails], ["id", "storeNumber"], v => lowesStoreKey(v) ? String(v) : null) || (lowesStoreKey(page.cookieStore) ? page.cookieStore : "");
  let rows = state ? rowsFromState(state, ctx) : [];
  if (!rows.length) rows = rowsFromCards(page.cards, ctx);
  return { blocked: "", rows, pages: pagesIn(state), store: lowesStoreKey(ctx.store) || (rows.find(r => r.store) || {}).store || "" };
}

// Regular-priced items are only kept when they are being tracked.
export function worthKeeping(row, tracked = new Set()) {
  return !!row && !!row.store && (row.clearance != null || row.status === "CLEARANCE" || tracked.has(row.sku) || tracked.has(row.itemId));
}
export const isTwoCent = row => !!row && row.retailer === "lowes" && !row.unit && row.clearance != null && Number(row.clearance) > 0 && Number(row.clearance) <= LOWES_CENTS;
