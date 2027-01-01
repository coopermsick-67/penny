// Reads Lowe's pages the way a person would: one normal page at a time, in the
// person's own browser, with a pause between pages. No hidden requests. A refusal
// stops the scan. The page data layout was taken from public write-ups, so an
// unreadable page is reported and never guessed at.
export const LOWES_STORES = {
  "L1664": "Lowe's Milford",
  "L1160": "Lowe's Eastgate",
  "L0542": "Lowe's Mason",
  "L1585": "Lowe's Norwood",
  "L2853": "Lowe's South Lebanon",
  "L0760": "Lowe's Springdale",
  "L2649": "Lowe's West Chester",
  "L1071": "Lowe's Highland Heights",
  "L0534": "Lowe's Colerain",
  "L2338": "Lowe's Western Hills",
  "L0303": "Lowe's Middletown",
  "L0554": "Lowe's Florence",
  "L0168": "Lowe's Hamilton",
  "L0298": "Lowe's Wilmington",
  "L2343": "Lowe's Hillsboro",
  "L0203": "Lowe's Dayton Mall",
  "L2522": "Lowe's Lawrenceburg",
  "L0089": "Lowe's Beavercreek",
  "L0781": "Lowe's Huber Heights"
};
export const LOWES_PAGES = [
  { title: "Clearance items", url: "https://www.lowes.com/pl/Clearance-items/4294684028" },
  { title: "Pro clearance", url: "https://www.lowes.com/pl/Pro-clearance/646326598" }
];
export const LOWES_MAX_PAGES = 15; // per list, per scan
export const LOWES_MAX_ITEMS = 60; // single item lookups per scan
const ORIGIN = "https://www.lowes.com";

/** A Lowe's list page a person can add. Filters stay, paging goes. "" when it is not one. */
export function listUrl(v) {
  try {
    const u = new URL(v);
    if (u.origin !== ORIGIN || !/^\/(pl|search|c|l)(\/|$)/.test(u.pathname)) return "";
    if (u.pathname.startsWith("/search") && !u.searchParams.get("searchTerm")) return "";
    u.searchParams.delete("offset"); u.hash = "";
    return u.href;
  } catch { return ""; }
}
export const pageUrl = (url, offset) => { const u = new URL(url); if (offset) u.searchParams.set("offset", String(offset)); return u.href; };
export const itemUrl = item => ORIGIN + "/search?searchTerm=" + encodeURIComponent(item);
/** Lowe's item numbers from pasted text, with or without the L or #. */
export const parseItems = text => [...new Set((String(text || "").match(/(?<![\w.$])[L#]?\d{3,8}(?![\w.])/gi) || []).map(s => s.replace(/^[L#]/i, "").replace(/^0+/, "")).filter(s => s.length >= 3))];

// Runs inside the lowes.com page. Reads what the page already holds.
export function readLowesPage() {
  const nav = performance.getEntriesByType("navigation")[0], httpStatus = (nav && nav.responseStatus) || 0;
  const title = document.title || "", text = ((document.body && document.body.innerText) || "").slice(0, 1500);
  const blocked = httpStatus === 403 || httpStatus === 429 ? "HTTP " + httpStatus
    : /access denied|pardon our interruption|are you a robot|verify you are (a )?human|unusual traffic/i.test(title + " " + text) ? "a check page" : "";
  const out = { blocked, httpStatus, title, url: location.href, kind: "none", store: "", total: 0, pageSize: 0, pageCount: 0, products: [] };
  if (blocked) return out;
  let state = window.__PRELOADED_STATE__;
  if (!state || typeof state !== "object") {
    try {
      const s = [...document.scripts].find(x => x.textContent.includes("__PRELOADED_STATE__"));
      state = s ? JSON.parse(s.textContent.slice(s.textContent.indexOf("{", s.textContent.indexOf("__PRELOADED_STATE__")), s.textContent.lastIndexOf("}") + 1)) : null;
    } catch { state = null; }
  }
  if (!state) { try { state = JSON.parse(document.getElementById("__NEXT_DATA__").textContent).props.pageProps; } catch { state = null; } }
  if (!state) return out;
  const amount = (...list) => { for (const v of list) { const n = typeof v === "string" ? Number(v.replace(/[$,]/g, "")) : v; if (v !== "" && v != null && Number.isFinite(n) && n > 0) return n; } return null; };
  const storeNo = (...list) => { for (const v of list) if (/^\d{1,4}$/.test(String(v ?? "")) && Number(v) > 0) return String(v).padStart(4, "0"); return ""; };
  const abs = (u, host) => { try { return u ? new URL(u, host).href : ""; } catch { return ""; } };
  const cookie = (document.cookie.match(/(?:^|;\s*)sn=(\d{1,4})(?:;|$)/) || [])[1];
  const pageStore = storeNo(state.storeDetails && state.storeDetails.id, state.store && state.store.id, cookie);
  const add = (p, loc, prices, flag) => {
    if (!p || !p.itemNumber || !p.omniItemId) return;
    const images = p.imageUrls || [];
    out.products.push({ item: String(p.itemNumber).replace(/\D/g, "").replace(/^0+/, ""), id: String(p.omniItemId), name: p.title || p.description || "", brand: p.brand || "", model: p.modelId || "",
      upc: String(p.barcode || ""), url: abs(p.pdURL, "https://www.lowes.com"), photo: abs((images[0] && images[0].value) || p.alternateImageUrl || p.imageUrl, "https://mobileimages.lowes.com"),
      store: storeNo(loc && loc.storeNumber) || pageStore, now: prices.now, was: prices.was, clearance: flag });
  };
  // Both prices must come from the same price record.
  const pair = list => { for (const r of list) { if (!r) continue; const now = amount(r.sellingPrice, r.finalPrice, r.retailPrice, r.basePrice), was = amount(r.wasPrice, r.retailPrice, r.basePrice); if (now != null) return { now, was: was != null && was >= now ? was : null }; } return { now: null, was: null }; };
  const marked = o => /clearance/i.test(JSON.stringify([o && o.priceType, o && o.badges, o && o.badge, o && o.promotionType, o && o.type]));
  const records = loc => { const p = (loc && loc.price) || {}; return [p, ...(p.pricingDataList || [])]; };
  if (state.productDetails && Object.keys(state.productDetails).length) {
    out.kind = "product";
    const inUrl = (location.pathname.match(/\/(\d{3,12})\/?$/) || [])[1];
    const d = state.productDetails[inUrl || state.productId];
    // After an in-page click the data can belong to the previous product.
    if (!d) { out.kind = "stale"; return out; }
    const mfe = (d.mfePrice && d.mfePrice.price && d.mfePrice.price.additionalData) || null, list = [mfe, ...records(d.location)];
    add({ ...d.product, pdURL: d.product && d.product.pdURL || location.pathname, omniItemId: d.product && d.product.omniItemId || inUrl || state.productId }, d.location, pair(list), list.some(marked));
  } else if (Array.isArray(state.itemList)) {
    out.kind = "list";
    out.pageSize = Number(state.pageSize) || state.itemList.length; out.pageCount = Number(state.pagination && state.pagination.pageCount) || 0;
    for (const i of state.itemList) { const list = records(i.location); add(i.product, i.location, pair(list), list.some(marked)); }
  }
  out.store = pageStore || (out.products.find(p => p.store) || {}).store || "";
  return out;
}

/** Page products to scan rows. Anything without a known store or a price is counted, not kept. */
export function lowesRows(page, at, { clearancePage = false } = {}) {
  const rows = [], skipped = { store: 0, price: 0 };
  for (const p of page.products) {
    const store = "L" + p.store;
    if (!/^\d{3,8}$/.test(p.item) || !/^\d{3,12}$/.test(p.id)) continue;
    if (!LOWES_STORES[store]) { skipped.store++; continue; }
    if (p.now == null) { skipped.price++; continue; }
    const flagged = clearancePage || p.clearance, final = Math.round(p.now * 100) <= 2, cut = p.was != null && p.was > p.now;
    // Without an earlier price on the same record there is no percent to claim.
    rows.push({ store, sku: "L" + p.item, itemId: "L" + p.id, name: p.name, brand: p.brand, model: p.model, upc: p.upc, url: p.url, photoUrl: p.photo,
      price: cut ? p.was : flagged || final ? null : p.now, clearance: cut || flagged || final ? p.now : null, status: flagged ? "CLEARANCE" : cut ? "MARKDOWN" : "OBSERVED", penny: false,
      stockQty: null, pickupQty: null, stockSource: "unknown", availability: "unknown", observedAt: at, source: "lowes_page" });
  }
  return { rows, skipped };
}
/** The page for one item loaded fine, but its clearance price is gone at this store. */
export const goneRow = (prev, at) => ({ ...prev, price: null, clearance: null, status: "CLEARANCE", penny: false, observedAt: at, source: "lowes_page" });
export const isClearanceList = url => /clearance/i.test(decodeURIComponent(url));
