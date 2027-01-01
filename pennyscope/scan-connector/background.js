// PennyScope Scan Connector service worker. Popup only, no dashboard.
// Continuous mode starts the next scan a set time after the last one ends. A
// refusal from a store turns that store off until the person presses Resume.
// One job: import SKUs, run a deep scan in Cooper's signed-in
// homedepot.com tab, download a tracker-compatible CSV.
// Accuracy engine is PennyTool v6.2: trajectory scoring, Monday cycle
// freshness, Hunt gate, register labels. No server, no bot bypass.
// Baseline first scan per store is silent. Later scans alert only
// genuinely new finds. Zero-new stays silent.

import { CATALOG_SKUS, ITEMID_MAP, STORES, STORE_NAME } from "./catalog.js";
import {
  classifyTransition, enteredClearance, isHotRow, hotReason,
  stageOf, categoryOf, scoreRows, rowsToCsv, notificationSummary, validateSkuImport, csvExportGuard, isFlagged, bandCounts,
  mergeCatalog, exactAisle, num, sanitizeSettings, storeHasPricedState,
  staleBaselineDays, pruneSelection
, appendHistory, SEED_LABELS, exportRows, readPageProducts, pageRefusal, hdListUrl, hdPageUrl } from "./core.js";
import { TRACKER_ORIGIN, rowsToSend, transferRows, uploadBatchInPage } from "./website.js";
import { LOWES_MAX_ITEMS, LOWES_MAX_PAGES, LOWES_PAGES, LOWES_STORES, goneRow, isClearanceList, itemUrl, listUrl, lowesRows, pageUrl, parseItems, readLowesPage } from "./lowes.js";
import { dbGetAll, dbPut, dbPutMany, dbPutManyMulti, dbDeleteMany, metaGet, metaSet, stateMap, feedbackMap, historyMap, seedLabels } from "./db.js";

const SETTINGS_KEY = "pennyscope_scan_settings";
const CHECKPOINT_KEY = "pennyscope_scan_checkpoint";
const MAP_KEY = "pennytool_imported_map_v3";
const NEG_KEY = "pennytool_itemid_notfound_v3";
const PAUSE_KEY = "pennyscope_scan_paused";
const BLOCK_NOTIFY_KEY = "pennyscope_scan_block_notified";
const STATUS_KEY = "pennyscope_scan_status";
const HD_MAX_PAGES = 10;
const AUTO_KEY = "pennyscope_auto";
const AUTO_ALARM = "pennyscope-auto";
const HOUR = 3600000;
const NAMES = { ...STORE_NAME, ...LOWES_STORES };

let running = false;
let progress = { state: "idle", text: "Idle. Import SKUs or run a deep scan.", updatedAt: null, percent: 0, store: "", storeIdx: 0, storeTotal: 18, newFinds: 0 };
let keepAliveTimer = null;
let heartbeatTimer = null;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const stamp = () => {
  const d = new Date(), p = n => String(n).padStart(2, "0");
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "-" + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
};

async function getSettings() {
  const got = await chrome.storage.local.get(SETTINGS_KEY);
  return sanitizeSettings(got[SETTINGS_KEY] || {}, STORES.map(x => x.id));
}

// Fire and forget with a recorded failure, never an unhandled rejection
// that leaves the popup guessing.
function launch(promise) {
  Promise.resolve(promise).catch(async e => {
    try { await setProgress("Scan failed to start: " + String(e.message || e).slice(0, 160), "blocked"); } catch (err) { /* status only */ }
  });
}


async function setProgress(text, state = "running", extra = {}) {
  progress = { ...progress, ...extra, state, text, updatedAt: new Date().toISOString() };
  try { await chrome.storage.local.set({ [STATUS_KEY]: progress }); } catch (e) { /* status only */ }
}

async function updateBadge() {
  try {
    const finds = await dbGetAll("finds");
    const unseen = finds.filter(f => !f.seen).length;
    await chrome.action.setBadgeText({ text: unseen ? String(Math.min(unseen, 999)) : "" });
    if (unseen) await chrome.action.setBadgeBackgroundColor({ color: "#b45309" });
    return unseen;
  } catch (e) { return 0; }
}

async function notifyOnceBlocked(reason, category = "blocked") {
  const settings = await getSettings();
  if (!settings.notifications) return;
  const today = new Date().toDateString();
  const got = await chrome.storage.local.get(BLOCK_NOTIFY_KEY);
  // Once per day per category, so a block at three stores is one
  // notification, not three.
  if (got[BLOCK_NOTIFY_KEY] === today + "|" + category) return;
  await chrome.storage.local.set({ [BLOCK_NOTIFY_KEY]: today + "|" + category });
  chrome.notifications.create("pennytool-blocked", {
    type: "basic",
    iconUrl: "icon128.png",
    title: "PennyScope Scan Connector stopped",
    message: reason + " Open the PennyScope popup and hit Resume when ready."
  });
}

async function ensureHomedepotTab() {
  const tabs = await chrome.tabs.query({ url: "https://www.homedepot.com/*" });
  // A discarded or still-loading tab cannot run injected scans. Prefer a
  // complete, live tab, then wait for whichever tab we pick to finish
  // loading before probing or scanning it.
  let tab = tabs.find(t => t.active && !t.discarded && t.status === "complete") ||
    tabs.find(t => !t.discarded && t.status === "complete") ||
    tabs.find(t => !t.discarded) || tabs[0] || null;
  if (!tab) {
    tab = await chrome.tabs.create({ url: "https://www.homedepot.com/", pinned: true, active: false });
  }
  if (tab.discarded) await chrome.tabs.reload(tab.id).catch(() => {});
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    const current = await chrome.tabs.get(tab.id).catch(() => null);
    if (!current) return null;
    if (current.status === "complete" && !current.discarded) return current;
    await sleep(1000);
  }
  const last = await chrome.tabs.get(tab.id).catch(() => null);
  return last && last.status === "complete" ? last : null;
}

async function signInProbe(tabId) {
  try {
    const res = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        // Header account area only. Footer and help links say Sign In and
        // My Account whether or not anyone is signed in, and scanning the
        // whole page text false-positives on them.
        const header = document.querySelector("header, [role='banner']");
        const scope = header || document.body;
        const text = (scope && scope.innerText || "").slice(0, 4000);
        const signInLink = scope ? scope.querySelector("a[href*='sign-in'], a[href*='signin'], button[data-testid*='sign-in']") : null;
        const accountVisible = /\bhi,\s*\S|\bmy account\b|\bsign out\b/i.test(text);
        const signInVisible = !!signInLink || /\bsign in\b/i.test(text);
        return { signInVisible, accountVisible };
      }
    });
    return res[0].result || {};
  } catch (e) {
    return { error: String(e.message || e).slice(0, 120) };
  }
}

async function setPauseFlag(tabId, value) {
  await chrome.storage.local.set({ [PAUSE_KEY]: !!value });
  if (!tabId) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: v => { document.documentElement.dataset.pennytoolPause = v ? "1" : "0"; },
      args: [!!value]
    });
  } catch (e) { /* tab may be navigating */ }
}

async function waitWhilePaused(tabId) {
  while (true) {
    const got = await chrome.storage.local.get(PAUSE_KEY);
    if (!got[PAUSE_KEY]) return;
    await setProgress("Paused. Hit Resume in PennyScope to continue.", "paused");
    await sleep(2000);
  }
}

// One store scan, injected into the signed-in Home Depot tab.
// Same GraphQL operations, chunk sizes, stock rules, and penny fingerprint
// definition as PennyTool v5. v6 change: HTTP 403 or 429 is a full stop.
async function runOneStore(tabId, store, skus, mapped, concurrency, aisleMode, storeIdx, storeTotal, knownAisleSkus = [], clearanceOnly = false) {
  const res = await chrome.scripting.executeScript({
    target: { tabId },
    func: async (store, skus, MAPPED, concurrency, aisleMode, storeIdx, storeTotal, knownAisle, clearanceOnly) => {
      const ids = skus.map(s => MAPPED[s]).filter(Boolean);
      const unmapped = skus.filter(s => !MAPPED[s]);
      let totalChunks = Math.ceil(ids.length / 12) + 10;
      let doneChunks = 0, lastTick = 0;
      const tick = phase => {
        doneChunks++;
        const now = Date.now();
        if (now - lastTick < 500 && doneChunks < totalChunks) return;
        lastTick = now;
        try {
          localStorage.setItem("pennyscope_progress",
            "Store " + store + " (" + storeIdx + "/" + storeTotal + ") " + phase +
            " - chunk " + doneChunks + "/" + totalChunks);
        } catch (e) { /* progress only */ }
      };
      const Q = `query mediaPriceInventory($itemIds:[String!]!,$storeId:String!){products(itemIds:$itemIds){itemId identifiers{productLabel storeSkuNumber} pricing(storeId:$storeId){value clearance{value}} fulfillment(storeId:$storeId){anchorStoreStatusType fulfillmentOptions{type fulfillable services{type locations{isAnchor locationId type inventory{quantity isInStock isOutOfStock isLimitedQuantity isUnavailable maxAllowedBopisQty} storeName}}}}}}`;
      const QOLD = `query mediaPriceInventory($itemIds:[String!]!,$storeId:String!){products(itemIds:$itemIds){itemId identifiers{productLabel storeSkuNumber} pricing(storeId:$storeId){value clearance{value}} fulfillment(storeId:$storeId){anchorStoreStatusType fulfillmentOptions{type fulfillable}}}}`;
      const QA = "query aislebay($storeId:String!,$storeSkuIds:[String!]!){aislebay(storeId:$storeId,storeSkuIds:$storeSkuIds){storeSkus{storeSkuId aisleBayInfo{aisle bay}}}}";
      let useRich = true;
      const rows = [], aisleMap = {}, pricedSkus = new Set();
      const stats = { priceChunks: 0, priceChunksOk: 0, priceChunksHttpOk: 0, aisleChunks: 0, aisleChunksOk: 0,
        aisleRows: 0, httpErrors: 0, failedChunks: 0, throttles: 0, blocked: "", firstError: "" };
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const waitPause = async () => {
        while (document.documentElement.dataset.pennytoolPause === "1" && !stats.blocked) {
          try { localStorage.setItem("pennyscope_progress", "PAUSED at store " + store + " - hit Resume in PennyScope"); } catch (e) { /* progress only */ }
          await sleep(500);
        }
      };
      let limit = Math.max(1, concurrency || 4), active = 0, okStreak = 0;
      const gate = async () => { while (active >= limit && !stats.blocked) await sleep(60); active++; };
      const post = async (op, variables, query) => {
        await gate();
        try {
          if (stats.blocked) return { data: null, blocked: true };
          const ctl = new AbortController();
          const to = setTimeout(() => ctl.abort(), 25000);
          let r;
          try {
            r = await fetch("https://apionline.homedepot.com/federation-gateway/graphql?opname=" + op,
              { method: "POST", credentials: "include", signal: ctl.signal,
                headers: { "Content-Type": "application/json", "x-experience-name": "general-merchandise" },
                body: JSON.stringify({ operationName: op, variables, query }) });
          } finally { clearTimeout(to); }
          if (r.status === 403 || r.status === 429) {
            stats.blocked = "HTTP " + r.status;
            if (!stats.firstError) stats.firstError = stats.blocked;
            return { data: null, blocked: true, status: r.status };
          }
          const d = await r.json().catch(() => ({}));
          if (r.status === 206 || r.status >= 500) {
            stats.throttles++; limit = Math.max(1, limit - 1); okStreak = 0;
            if (!stats.firstError) stats.firstError = "HTTP " + r.status;
            return { data: null, throttle: true, status: r.status };
          }
          if (!r.ok) { stats.httpErrors++; if (!stats.firstError) stats.firstError = "HTTP " + r.status; }
          else if (d.errors && !d.data) { stats.httpErrors++; if (!stats.firstError) stats.firstError = String((d.errors[0] && d.errors[0].message) || "GraphQL error").slice(0, 120); }
          else if (++okStreak >= 40 && limit < (concurrency || 4)) { limit++; okStreak = 0; }
          if (r.ok && d.data) d._httpOk = true;
          return d;
        } catch (e) {
          stats.httpErrors++;
          if (!stats.firstError) stats.firstError = (e.name === "AbortError" ? "timeout 25s" : String(e.message || e)).slice(0, 120);
          return { data: null, error: true };
        } finally { active--; }
      };
      const pool = async (count, worker) => {
        let next = 0;
        const runners = Array.from({ length: Math.min(concurrency || 4, Math.max(1, count)) }, async () => {
          while (true) {
            if (stats.blocked) return;
            const i = next++;
            if (i >= count) return;
            await waitPause();
            if (stats.blocked) return;
            await worker(i);
          }
        });
        await Promise.all(runners);
      };
      const priceChunkCount = Math.ceil(ids.length / 12);
      let richFallbackMisses = 0;
      await pool(priceChunkCount, async ci => {
        const chunk = ids.slice(ci * 12, ci * 12 + 12);
        stats.priceChunks++;
        let d = {};
        for (let attempt = 0; attempt < 3; attempt++) {
          d = await post("mediaPriceInventory", { itemIds: chunk, storeId: store }, useRich ? Q : QOLD);
          if (d.blocked) return;
          if (useRich && richFallbackMisses < 3 && !(d.data && d.data.products && d.data.products.length) && attempt === 0 && !d.throttle) {
            // Rich query returned nothing. Try the old query a few times
            // to tell a broken rich query from deleted products. After 3
            // misses where the old query is also empty, stop paying a
            // second request for every empty chunk.
            const dOld = await post("mediaPriceInventory", { itemIds: chunk, storeId: store }, QOLD);
            if (dOld.blocked) return;
            if (dOld.data && dOld.data.products && dOld.data.products.length) { useRich = false; d = dOld; }
            else richFallbackMisses++;
          }
          if (d.data && d.data.products && d.data.products.length) break;
          if (d._httpOk) break;
          if (attempt < 2) await sleep((d.throttle ? 6000 : 2000) * (attempt + 1) + Math.random() * 1000);
        }
        if (d._httpOk) stats.priceChunksHttpOk++;
        if (d.data && d.data.products && d.data.products.length) stats.priceChunksOk++;
        else if (!d._httpOk) stats.failedChunks++;
        for (const p of (d.data && d.data.products) || []) {
          const sku = p.identifiers && p.identifiers.storeSkuNumber;
          if (!sku || pricedSkus.has(sku)) continue;
          pricedSkus.add(sku);
          const ful = p.fulfillment || {}, opts = ful.fulfillmentOptions || [];
          const cl = p.pricing && p.pricing.clearance;
          let pickupInv = null, pickupLoc = null;
          const deliveryFulfillable = opts.some(o => o.type === "delivery" && o.fulfillable);
          const pickupFulfillable = opts.some(o => o.type === "pickup" && o.fulfillable);
          for (const o of opts) for (const sv of o.services || []) for (const loc of sv.locations || []) {
            const locType = String(loc.type || sv.type || "").toLowerCase();
            if (o.type === "pickup" && String(loc.locationId) === String(store) && loc.inventory && pickupInv == null &&
                !/warehouse|distribution|online|dc/.test(locType)) { pickupInv = loc.inventory; pickupLoc = loc; }
          }
          const cleanQty = q => (q == null || !isFinite(Number(q)) || Number(q) < 0) ? null : Number(q);
          const rawPickupQty = cleanQty(pickupInv && pickupInv.quantity);
          const bopisCap = cleanQty(pickupInv && pickupInv.maxAllowedBopisQty);
          let pickupQty = rawPickupQty;
          if (pickupQty != null && bopisCap != null && bopisCap > 0 && bopisCap < pickupQty) pickupQty = bopisCap;
          const suspectAggregate = pickupQty != null && pickupQty > 250 && (Number(p.pricing && p.pricing.value) || 0) >= 25 &&
            !(bopisCap != null && bopisCap > 0 && bopisCap < rawPickupQty);
          if (suspectAggregate) pickupQty = null;
          const inv = pickupInv;
          const availability = !inv ? "unknown" : inv.isUnavailable ? "unavailable" : inv.isOutOfStock ? "out_of_stock" :
            inv.isLimitedQuantity ? "limited" : inv.isInStock ? "in_stock" : "unknown";
          rows.push({ store, sku, itemId: p.itemId, name: p.identifiers && p.identifiers.productLabel,
            price: p.pricing && p.pricing.value, clearance: cl && cl.value,
            status: ful.anchorStoreStatusType, stockQty: pickupQty, pickupQty,
            stockSource: suspectAggregate ? "suspect_online_aggregate" : pickupQty != null ? "pickup_anchor" : "unknown",
            stockLocationId: pickupLoc ? String(pickupLoc.locationId) : "", rawPickupQty,
            deliveryFulfillable, pickupFulfillable, observedAt: new Date().toISOString(),
            source: "homedepot_graphql_mediaPriceInventory", availability,
            isInStock: inv ? inv.isInStock : null, isLimitedQuantity: inv ? inv.isLimitedQuantity : null,
            penny: ful.anchorStoreStatusType === "CLEARANCE" && (!cl || cl.value == null) &&
              (deliveryFulfillable || (pickupQty != null && pickupQty > 0)) });
        }
        tick("Prices");
      });
      if (!stats.blocked) {
        const flagged = rows.filter(r => {
          if (clearanceOnly && (r.clearance == null || Number(r.clearance) === 0.01)) return false;
          const p = Number(r.price), c = r.clearance == null ? null : Number(r.clearance);
          const ending = c == null ? null : Math.round(c * 100) % 100;
          return r.penny || c === 0.01 || (p >= 50 && c != null && c < 2) ||
            (p > 0 && c != null && c * 2 <= p) || (r.status === "CLEARANCE" && c == null) ||
            ending === 2 || ending === 3;
        }).map(r => r.sku);
        const known = new Set(knownAisle || []);
        const aisleSkus = aisleMode === "all" ? skus :
          aisleMode === "flagged_unmapped" ? [...new Set([...flagged, ...unmapped.filter(x => !known.has(x))])] :
          [...new Set(flagged)];
        totalChunks = priceChunkCount + Math.ceil(aisleSkus.length / 20);
        doneChunks = priceChunkCount;
        const aisleChunkCount = Math.ceil(aisleSkus.length / 20);
        await pool(aisleChunkCount, async ci => {
          stats.aisleChunks++;
          let d = {};
          for (let attempt = 0; attempt < 3; attempt++) {
            d = await post("aislebay", { storeId: store, storeSkuIds: aisleSkus.slice(ci * 20, ci * 20 + 20) }, QA);
            if (d.blocked) return;
            if (d.data && d.data.aislebay) break;
            if (attempt < 2) await sleep((d.throttle ? 6000 : 2000) * (attempt + 1) + Math.random() * 1000);
          }
          if (d.data && d.data.aislebay) stats.aisleChunksOk++; else stats.failedChunks++;
          for (const s of (d.data && d.data.aislebay && d.data.aislebay.storeSkus) || []) {
            const aisle = (s.aisleBayInfo && s.aisleBayInfo.aisle) || "";
            const bay = (s.aisleBayInfo && s.aisleBayInfo.bay) || "";
            if (!aisle || !bay) continue;
            const a = aisle + "/" + bay;
            const aisleObservedAt = new Date().toISOString();
            aisleMap[s.storeSkuId] = { aisle: a, aisleObservedAt, aisleSource: "homedepot_graphql_aislebay" };
            stats.aisleRows++;
            if (!pricedSkus.has(s.storeSkuId)) {
              rows.push({ store, sku: s.storeSkuId, aisle: a, aisleObservedAt,
                aisleSource: "homedepot_graphql_aislebay", observedAt: aisleObservedAt,
                source: "homedepot_graphql_aislebay", stockQty: null, pickupQty: null,
                stockSource: "unknown", stockLocationId: "", rawPickupQty: null,
                availability: "unknown", status: "AISLEBAY", penny: false });
            }
          }
          tick("Aisle/bay");
        });
        for (const r of rows) {
          const am = aisleMap[r.sku];
          if (am) {
            if (!r.aisle) r.aisle = am.aisle;
            r.aisleObservedAt = am.aisleObservedAt;
            r.aisleSource = am.aisleSource;
          }
        }
      }
      try {
        localStorage.setItem("pennyscope_progress", "Store " + store + " (" + storeIdx + "/" + storeTotal + ") done - " +
          rows.filter(r => r.penny).length + " penny hits, " + stats.failedChunks + " failed chunks" +
          (stats.blocked ? ", BLOCKED " + stats.blocked : ""));
      } catch (e) { /* progress only */ }
      return { rows, useRich, stats };
    },
    args: [store, skus, mapped, concurrency || 4, aisleMode, storeIdx, storeTotal, knownAisleSkus, clearanceOnly]
  });
  return res[0].result;
}

function normSku(v) { return String(v || "").replace(/\D/g, "").replace(/^0+/, "") || "0"; }
function pickExactItemId(products, sku) {
  for (const pr of products || []) {
    if (pr && pr.itemId && normSku(pr.storeSku) === normSku(sku)) return String(pr.itemId);
  }
  return null;
}

// Auto itemId lookup, same method as v5, capped per run so monitoring does
// not spend every run searching thousands of unmapped SKUs. Exact store SKU
// match only. Found mappings save permanently. Not-found cached 7 days.
async function lookupUnmapped(tabId, skus, mapped, cap, storeId, prioritySkus = new Set()) {
  const stats = { tried: 0, found: 0, notFound: 0, errors: 0, skippedCached: 0, blocked: "", degraded: "" };
  if (!cap || cap <= 0) return stats;
  const got = await chrome.storage.local.get([MAP_KEY, NEG_KEY]);
  const importedMap = got[MAP_KEY] || {};
  let neg = got[NEG_KEY] || {};
  const weekAgo = Date.now() - 7 * 24 * 3600 * 1000;
  // SKUs already seen on a shelf (exact aisle in state) or on the hot
  // list go first. They are the unmapped SKUs most likely to still exist
  // and to matter, so the per-run cap buys the most coverage there.
  const ordered = [...skus].sort((a, b) => (prioritySkus.has(b) ? 1 : 0) - (prioritySkus.has(a) ? 1 : 0));
  const todo = [];
  for (const sku of ordered) {
    if (mapped[sku]) continue;
    if (neg[sku] && neg[sku] > weekAgo) { stats.skippedCached++; continue; }
    if (todo.length < cap) todo.push(sku);
  }
  if (!todo.length) return stats;
  await setProgress("Auto itemId lookup: " + todo.length + " unmapped SKUs (cap " + cap + " this run), 3 at once.");
  for (let off = 0; off < todo.length; off += 90) {
    await waitWhilePaused(tabId);
    const chunk = todo.slice(off, off + 90);
    let res;
    try {
      res = await chrome.scripting.executeScript({
        target: { tabId },
        func: async (skusIn, storeIdIn, offset, total) => {
          const sleep = ms => new Promise(r => setTimeout(r, ms));
          const Q = "query searchModel($keyword:String,$storeId:String,$pageSize:Int,$startIndex:Int,$storefilter:StoreFilter=ALL,$channel:Channel=DESKTOP){searchModel(keyword:$keyword,storeId:$storeId,storefilter:$storefilter,channel:$channel){products(pageSize:$pageSize,startIndex:$startIndex){itemId identifiers{storeSkuNumber productLabel canonicalUrl}}}}";
          const out = [];
          let consecErr = 0, blocked = "";
          const search = async keyword => {
            for (let attempt = 0; attempt < 3; attempt++) {
              try {
                const r = await fetch("https://apionline.homedepot.com/federation-gateway/graphql?opname=searchModel", {
                  method: "POST", credentials: "include",
                  signal: AbortSignal.timeout(20000),
                  headers: { "Content-Type": "application/json", "x-experience-name": "search-desktop", "x-hd-dc": "origin" },
                  body: JSON.stringify({ operationName: "searchModel",
                    variables: { keyword, storeId: storeIdIn, pageSize: 24, startIndex: 0, storefilter: "ALL", channel: "DESKTOP" }, query: Q }) });
                if (r.status === 403 || r.status === 429) return { blocked: "HTTP " + r.status, products: [] };
                if (r.status === 206 || r.status >= 500) {
                  if (attempt < 2) { await sleep([5000, 15000][attempt]); continue; }
                  return { error: "HTTP " + r.status, products: [] };
                }
                const d = await r.json().catch(() => ({}));
                const prods = d.data && d.data.searchModel && d.data.searchModel.products;
                if (!r.ok || !Array.isArray(prods)) {
                  const msg = String((d.errors && d.errors[0] && d.errors[0].message) || ("HTTP " + r.status)).slice(0, 120);
                  if (attempt < 2) { await sleep([5000, 15000][attempt]); continue; }
                  return { error: msg, products: [] };
                }
                return { error: "", products: prods.map(pr => ({ itemId: pr.itemId, storeSku: (pr.identifiers && pr.identifiers.storeSkuNumber) || "" })) };
              } catch (e) {
                if (attempt < 2) { await sleep([5000, 15000][attempt]); continue; }
                return { error: String(e.message || e).slice(0, 120), products: [] };
              }
            }
            return { error: "lookup failed", products: [] };
          };
          let nextI = 0;
          const worker = async () => {
            while (true) {
              if (blocked) return;
              const i = nextI++;
              if (i >= skusIn.length) return;
              while (document.documentElement.dataset.pennytoolPause === "1" && !blocked) await sleep(500);
              const sku = skusIn[i];
              try { localStorage.setItem("pennyscope_progress", "Auto itemId lookup " + (offset + i + 1) + "/" + total + " SKU " + sku); } catch (e) { /* progress only */ }
              const r = await search(sku);
              if (r.blocked) { blocked = r.blocked; out.push({ sku, blocked: r.blocked, products: [] }); return; }
              if (r.error && !(r.products || []).length) { consecErr++; out.push({ sku, error: r.error, products: [] }); }
              else { consecErr = 0; out.push({ sku, error: "", products: r.products || [] }); }
              if (consecErr >= 8) { blocked = "lookup-degraded"; return; }
              await sleep(250);
            }
          };
          await Promise.all([worker(), worker(), worker()]);
          return { out, blocked };
        },
        args: [chunk, storeId, off, todo.length]
      });
    } catch (e) {
      // A lookup failure must not kill the price scan. Degrade lookup,
      // keep scanning what is already mapped.
      stats.degraded = String(e.message || e).slice(0, 120);
      break;
    }
    const gotChunk = res[0].result || { out: [] };
    for (const item of gotChunk.out || []) {
      stats.tried++;
      if (item.blocked) { stats.blocked = item.blocked; continue; }
      if (item.error) { stats.errors++; continue; }
      const itemId = pickExactItemId(item.products, item.sku);
      if (itemId) {
        mapped[item.sku] = itemId;
        importedMap[item.sku] = itemId;
        delete neg[item.sku];
        stats.found++;
      } else {
        neg[item.sku] = Date.now();
        stats.notFound++;
      }
    }
    await chrome.storage.local.set({ [MAP_KEY]: importedMap, [NEG_KEY]: neg });
    await setProgress("Auto itemId lookup " + Math.min(off + chunk.length, todo.length) + "/" + todo.length +
      ": " + stats.found + " mapped, " + stats.notFound + " not found, " + stats.errors + " errors.");
    if (gotChunk.blocked === "lookup-degraded") { stats.degraded = "search errors"; break; }
    if (gotChunk.blocked) { stats.blocked = gotChunk.blocked; break; }
  }
  return stats;
}

const PHOTO_META = "photos";
// Photo address, model and UPC for flagged SKUs, by exact Internet number.
// One try per SKU. Any refusal or unknown field ends it quietly.
async function fetchPhotos(tabId, flaggedRows, mapped) {
  const photos = await metaGet(PHOTO_META, {});
  const byId = {};
  for (const r of flaggedRows) if (!photos[r.sku] && mapped[r.sku]) byId[mapped[r.sku]] = r.sku;
  const ids = Object.keys(byId);
  const out = { asked: ids.length, found: 0, blocked: "" };
  if (!ids.length) return out;
  await setProgress("Getting exact photos for " + ids.length + " items.");
  try {
    const res = await chrome.scripting.executeScript({ target: { tabId }, args: [ids], func: async all => {
      const query = "query mediaPriceInventory($itemIds:[String!]!){products(itemIds:$itemIds){itemId identifiers{storeSkuNumber modelNumber upc} media{images{url}}}}";
      const got = [];
      for (let i = 0; i < all.length; i += 12) {
        const r = await fetch("https://apionline.homedepot.com/federation-gateway/graphql?opname=mediaPriceInventory", { method: "POST", credentials: "include", signal: AbortSignal.timeout(20000),
          headers: { "Content-Type": "application/json", "x-experience-name": "general-merchandise" }, body: JSON.stringify({ operationName: "mediaPriceInventory", variables: { itemIds: all.slice(i, i + 12) }, query }) });
        if (r.status === 403 || r.status === 429) return { got, blocked: "HTTP " + r.status };
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !d.data || !Array.isArray(d.data.products)) return { got, blocked: "" };
        for (const p of d.data.products) got.push({ itemId: String(p.itemId), sku: p.identifiers && p.identifiers.storeSkuNumber, model: p.identifiers && p.identifiers.modelNumber, upc: p.identifiers && p.identifiers.upc, url: p.media && p.media.images && p.media.images[0] && p.media.images[0].url });
        await new Promise(r => setTimeout(r, 400));
      }
      return { got, blocked: "" };
    } });
    const r = res[0].result || { got: [] };
    out.blocked = r.blocked || "";
    for (const p of r.got) {
      // The SKU on the product must be the SKU asked for. Never a lookalike.
      if (!p.url || !byId[p.itemId] || normSku(p.sku) !== normSku(byId[p.itemId])) continue;
      photos[byId[p.itemId]] = { photoUrl: String(p.url).replace("<SIZE>", "600"), model: p.model || "", upc: p.upc || "" };
      out.found++;
    }
    await metaSet(PHOTO_META, photos);
  } catch (e) { /* photos are an extra */ }
  return out;
}

// Saves the products on the page the person has open. No request is sent.
async function savePage() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && /^https:\/\/www\.lowes\.com\//.test(tab.url || "")) return saveLowesPage(tab);
  if (!tab || !/^https:\/\/www\.homedepot\.com\//.test(tab.url || "")) return { ok: false, message: "Open a Home Depot or Lowe's product or clearance page first." };
  const res = await chrome.scripting.executeScript({ target: { tabId: tab.id }, world: "MAIN", func: readPageProducts });
  const found = (res[0] && res[0].result) || [];
  if (!found.length) return { ok: false, message: "No product details found on this page." };
  return { ok: true, ...await keepHdProducts(found) };
}

// New SKUs join the scan. A price is saved only with the store the page showed it for.
async function keepHdProducts(found) {
  const got = await chrome.storage.local.get(MAP_KEY), map = got[MAP_KEY] || {};
  const photos = await metaGet(PHOTO_META, {}), at = new Date().toISOString(), rows = [];
  for (const p of found) {
    const sku = normSku(p.sku);
    map[sku] = p.itemId;
    if (p.photoUrl) photos[sku] = { photoUrl: p.photoUrl, model: p.model || "", upc: p.upc || "" };
    const store = String(p.store || "");
    if (STORE_NAME[store] && p.price != null) rows.push({ store, sku, itemId: p.itemId, name: p.name || "", price: p.price, clearance: p.clearance ?? null,
      status: p.status || "", penny: !!p.penny, stockQty: null, pickupQty: null, stockSource: "unknown", availability: "unknown", observedAt: at, source: "homedepot_page" });
  }
  await chrome.storage.local.set({ [MAP_KEY]: map });
  await metaSet(PHOTO_META, photos);
  const { catalog, extraSkus } = await loadCatalogAndMap();
  const fresh = found.map(p => normSku(p.sku)).filter(s => !catalog.includes(s));
  if (fresh.length) await metaSet("extraSkus", mergeCatalog(extraSkus, fresh));
  if (rows.length) await applyStoreRows(rows, "page-" + Date.now(), await stateMap(), await loadHot(), await feedbackMap(), true, await historyMap());
  return { products: found.length, priced: rows.length, added: new Set(fresh).size, deals: rows.filter(r => isFlagged(r)).length };
}

async function loadCatalogAndMap() {
  const extraSkus = await metaGet("extraSkus", []);
  const catalog = mergeCatalog(CATALOG_SKUS, extraSkus);
  const got = await chrome.storage.local.get(MAP_KEY);
  const mapped = { ...ITEMID_MAP, ...(got[MAP_KEY] || {}) };
  return { catalog, mapped, extraSkus };
}

async function loadHot() {
  const hot = await metaGet("hotList", {});
  const cutoff = Date.now() - 60 * 24 * 3600 * 1000;
  let changed = false;
  for (const sku of Object.keys(hot)) {
    if (!hot[sku].lastHotAt || hot[sku].lastHotAt < cutoff) { delete hot[sku]; changed = true; }
  }
  if (changed) await metaSet("hotList", hot);
  return hot;
}

function hotPriority(row) {
  const rank = { cent: 90, penny: 80, price_gone: 70, dollar: 65, "90": 60, "75": 50 };
  let p = rank[stageOf(row)] || 30;
  p += Math.min(20, Math.floor((num(row.price) || 0) / 25));
  const cat = categoryOf(row.name);
  if (cat === "faucet" || cat === "light") p += 5;
  return p;
}

async function applyStoreRows(rows, runId, prevMap, hot, feedback, baselineStore = false, history = {}, huntThreshold = 75) {
  const changed = [];
  const findCandidates = [];
  const nowIso = new Date().toISOString();
  for (const row of rows) {
    const key = row.store + "|" + row.sku;
    const prev = prevMap[key];
    if (row.status === "AISLEBAY") {
      if (exactAisle(row.aisle)) {
        const aisleRow = prev ? { ...prev } : {
          key, store: row.store, sku: row.sku, name: "", price: null, clearance: null,
          status: "AISLEBAY", penny: false, stockQty: null, pickupQty: null,
          stockSource: "unknown", availability: "unknown", stage: "normal", category: "",
          firstSeenAt: row.observedAt || nowIso, observedAt: row.observedAt || nowIso,
          source: row.source || "homedepot_graphql_aislebay"
        };
        aisleRow.aisle = row.aisle;
        aisleRow.aisleObservedAt = row.aisleObservedAt;
        aisleRow.aisleSource = row.aisleSource;
        aisleRow.lastSeenAt = row.observedAt || nowIso;
        prevMap[key] = aisleRow;
        changed.push(aisleRow);
      }
      continue;
    }
    const transition = classifyTransition(prev, row);
    const stateRow = {
      ...row,
      key,
      name: row.name || (prev && prev.name) || "",
      aisle: exactAisle(row.aisle) ? row.aisle : (prev && exactAisle(prev.aisle) ? prev.aisle : ""),
      aisleObservedAt: row.aisleObservedAt || (prev && prev.aisleObservedAt) || "",
      aisleSource: row.aisleSource || (prev && prev.aisleSource) || "",
      stage: stageOf(row),
      category: categoryOf(row.name || (prev && prev.name)),
      firstSeenAt: (prev && prev.firstSeenAt) || row.observedAt || nowIso,
      lastSeenAt: row.observedAt || nowIso,
      pricedAt: row.observedAt || nowIso,
      transition: transition.type
    };
    prevMap[key] = stateRow;
    changed.push(stateRow);
    history[key] = appendHistory(history[key], stateRow);
    if (transition.isNew) {
      // Baseline store: first sighting, not genuinely new. Record it for
      // mark seen and keep it out of alerts.
      findCandidates.push({ ...stateRow, isNew: true, transition: transition.type,
        transitionReason: baselineStore ? "Baseline first sighting at this store. " + transition.reason : transition.reason,
        runId, seen: baselineStore, baseline: baselineStore, foundAt: nowIso });
    }
    if (isHotRow(stateRow) || enteredClearance(prev, stateRow)) {
      hot[stateRow.sku] = { reason: hotReason(stateRow), lastHotAt: Date.now(), priority: hotPriority(stateRow) };
    } else if (stateRow.stage === "normal" && hot[stateRow.sku]) {
      // Back to normal price: keep watching at low priority instead of
      // holding a top watchlist slot for 60 days on a stale signal.
      hot[stateRow.sku].priority = Math.min(hot[stateRow.sku].priority || 10, 10);
    }
  }
  // Score changed rows with cross-store context from the full state map,
  // without rescoring every stored row on every store. State can hold
  // close to 100k rows, and only changed rows are persisted or shown.
  const changedSkus = new Set(changed.map(r => r.sku));
  const contextRows = [];
  for (const r of Object.values(prevMap)) {
    if (changedSkus.has(r.sku)) contextRows.push(r);
  }
  scoreRows(contextRows, feedback, { historyByKey: history, huntThreshold });
  const scoreByKey = {};
  for (const r of contextRows) scoreByKey[r.key] = r;
  for (const f of findCandidates) {
    const scored = scoreByKey[f.key];
    if (scored) { Object.assign(f, { score: scored.score, confidence: scored.confidence, confidenceBand: scored.confidenceBand, confidenceReasons: scored.confidenceReasons, huntList: scored.huntList, pullRisk: scored.pullRisk, trajectory: scored.trajectory, lastSeenAgeDays: scored.lastSeenAgeDays, feedback: scored.feedback, feedbackPrice: scored.feedbackPrice }); }
  }
  // State and finds in one transaction, so a crash cannot lose the alert
  // or duplicate it on resume.
  await dbPutManyMulti({ state: changed, finds: findCandidates,
    history: changed.map(r => history[r.key]).filter(Boolean) });
  await metaSet("hotList", hot);
  return findCandidates;
}

async function saveCheckpoint(ck) {
  ck.heartbeat = new Date().toISOString();
  ck.updatedAt = ck.heartbeat;
  await chrome.storage.local.set({ [CHECKPOINT_KEY]: ck });
}

async function loadCheckpoint() {
  const got = await chrome.storage.local.get(CHECKPOINT_KEY);
  return got[CHECKPOINT_KEY] || null;
}

async function finishRun(ck, status, reason, finds) {
  const run = {
    id: ck.id, type: ck.type, trigger: ck.trigger, startedAt: ck.startedAt,
    finishedAt: new Date().toISOString(), status, reason: reason || "",
    stores: ck.stores, completedStores: ck.completedStores,
    skuCount: ck.skuCount, scope: ck.scope,
    findsCount: finds.filter(f => !f.baseline).length,
    baselineFindsCount: finds.filter(f => f.baseline).length,
    staleBaselineDays: ck.staleBaselineDays || null,
    lookup: ck.lookup || null
  };
  await dbPut("runs", run);
  return run;
}

async function pruneOldData() {
  try {
    const [finds, runs] = await Promise.all([dbGetAll("finds"), dbGetAll("runs")]);
    const { findIds, runIds } = pruneSelection(finds, runs);
    await dbDeleteMany("finds", findIds);
    await dbDeleteMany("runs", runIds);
  } catch (e) { /* retention only, never fail a run over it */ }
}

async function announceFinds(finds, settings, opts = {}) {
  finds = exportRows(finds.filter(f => !f.baseline), {}, settings.scanMode);
  if (!finds.length) return;
  await updateBadge();
  if (settings.notifications) {
    const summary = notificationSummary(finds, NAMES, opts);
    if (summary) {
      chrome.notifications.create("pennytool-new-" + Date.now(), {
        type: "basic", iconUrl: "icon128.png", title: summary.title, message: summary.message
      });
    }
  }
  if (settings.autoDownload && csvExportGuard(finds).ok) {
    try {
      const feedback = await feedbackMap();
      const history = await historyMap();
      const csv = rowsToCsv(finds.map(f => ({ ...f })), feedback, { huntThreshold: settings.huntThreshold, historyByKey: history });
      const url = "data:text/csv;base64," + btoa(unescape(encodeURIComponent(csv)));
      await chrome.downloads.download({ url, filename: "pennyscope_scan_new_" + stamp() + ".csv", saveAs: false });
    } catch (e) { /* popup Download CSV is the fallback */ }
  }
}

function hold() {
  running = true;
  keepAliveTimer = setInterval(() => { chrome.runtime.getPlatformInfo(() => {}); }, 20000);
}
function release() {
  running = false;
  if (keepAliveTimer) clearInterval(keepAliveTimer);
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  keepAliveTimer = null;
  heartbeatTimer = null;
}

async function startRun(type, trigger, resumeCk = null) {
  if (running) {
    await setProgress("A deep scan is already running. Pause it or wait for it to finish.", "running");
    return { ok: false, reason: "already running" };
  }
  type = "deep";
  const settings = await getSettings();
  const { catalog, mapped } = await loadCatalogAndMap();
  const hot = await loadHot();
  let ck = resumeCk;
  let skus;
  if (ck && ck.skus && ck.skus.length) {
    skus = ck.skus;
  } else {
    const scope = "full";
    skus = catalog;
    ck = {
      id: "run-" + Date.now(), type, trigger, scope,
      startedAt: new Date().toISOString(), stores: settings.enabledStores.filter(s => STORES.some(x => x.id === s)),
      completedStores: [], skus, skuCount: skus.length, status: "running", findsCount: 0
    };
  }
  if (!ck.stores.length) {
    await setProgress("No stores in scope. Scope is 18 stores within 50 miles of 45150.", "idle");
    return { ok: false, reason: "no stores" };
  }
  hold();
  // Checkpoint heartbeat during long single-store scans, so a stale
  // heartbeat really means interrupted, not just slow.
  heartbeatTimer = setInterval(() => { saveCheckpoint(ck).catch(() => {}); }, 60000);
  const allFinds = [];
  try {
    if (!resumeCk) {
      const runs = await dbGetAll("runs");
      const lastFinished = runs.filter(r => r.status === "finished" && r.type !== "lowes")
        .sort((a, b) => String(b.finishedAt).localeCompare(String(a.finishedAt)))[0];
      ck.staleBaselineDays = lastFinished ? staleBaselineDays(lastFinished.finishedAt) : null;
    }
    await saveCheckpoint(ck);
    await setProgress("Starting " + ck.type + " scan: " + skus.length + " SKUs x " + ck.stores.length + " stores (" + ck.scope + " scope)." +
      (ck.staleBaselineDays ? " Warning: last finished scan was " + ck.staleBaselineDays + " days ago, so finds may not be fresh." : ""));
    const tab = await ensureHomedepotTab();
    if (!tab) {
      ck.status = "blocked";
      await saveCheckpoint(ck);
      await finishRun(ck, "blocked", "Could not open a homedepot.com tab.", allFinds);
      await notifyOnceBlocked("Could not open a homedepot.com tab.", "no-tab");
      await setProgress("Stopped. Could not open a homedepot.com tab. Checkpoint kept for Resume.", "blocked");
      return { ok: false, reason: "no tab" };
    }
    await setPauseFlag(tab.id, false);
    const probe = await signInProbe(tab.id);
    ck.signInProbe = probe;
    if (probe.error) {
      ck.status = "blocked";
      await saveCheckpoint(ck);
      await finishRun(ck, "blocked", "Could not read the Home Depot tab: " + probe.error, allFinds);
      await notifyOnceBlocked("PennyScope could not read the Home Depot tab. Open homedepot.com, then Resume.", "tab-unreadable");
      await setProgress("Stopped. Could not read the Home Depot tab (" + probe.error + "). Open homedepot.com, then hit Resume. Checkpoint kept.", "blocked");
      return { ok: false, reason: "tab unreadable" };
    }
    if (settings.requireSignIn && probe.signInVisible && !probe.accountVisible) {
      ck.status = "blocked";
      await saveCheckpoint(ck);
      await finishRun(ck, "blocked", "Home Depot tab looks signed out. Sign in, then Resume.", allFinds);
      await notifyOnceBlocked("Home Depot tab looks signed out. Sign in to homedepot.com, then Resume.", "signed-out");
      await setProgress("Stopped. Home Depot tab looks signed out. Sign in, then hit Resume. Checkpoint kept.", "blocked");
      return { ok: false, reason: "signed out" };
    }

    await seedLabels(SEED_LABELS).catch(() => {});
    const history = await historyMap();
    const prevMapEarly = await stateMap();

    const aisleMode = settings.deepAisleUnmapped ? "flagged_unmapped" : "flagged";
    const prevMap = prevMapEarly;
    const feedback = await feedbackMap();
    // Without an Internet number a SKU has no price to ask for.
    const priceable = settings.deepAisleUnmapped ? skus : skus.filter(s => mapped[s]);
    // Baseline is per store, judged before this run writes anything.
    // Kept in the checkpoint, or a resumed first scan would alert on everything.
    ck.baselineStores = ck.baselineStores || ck.stores.filter(store => !storeHasPricedState(Object.values(prevMap), store));
    const baselineStores = new Set(ck.baselineStores);
    const knownAisleByStore = {};
    for (const r of Object.values(prevMap)) {
      if (exactAisle(r.aisle)) (knownAisleByStore[r.store] = knownAisleByStore[r.store] || []).push(r.sku);
    }
    const announceOpts = { type: ck.type, staleDays: ck.staleBaselineDays || null };

    for (const store of ck.stores) {
      if (ck.completedStores.includes(store)) continue;
      await waitWhilePaused(tab.id);
      const idx = ck.completedStores.length + 1;
      // After a stop, ask only for what this run has not priced here yet.
      const todo = priceable.filter(sku => { const r = prevMap[store + "|" + sku]; return !(r && r.pricedAt && r.pricedAt >= ck.startedAt); });
      const expectedPriced = todo.filter(s => mapped[s]).length;
      const minPriced = expectedPriced > 20 ? Math.floor(expectedPriced * 0.5) : 0;
      if (!expectedPriced) { ck.completedStores.push(store); await saveCheckpoint(ck); continue; }
      await setProgress("Scanning " + (STORE_NAME[store] || store) + " #" + store +
        " (" + idx + "/" + ck.stores.length + "), " + expectedPriced + " priceable SKUs.", "running",
        { store: (STORE_NAME[store] || store) + " #" + store, storeIdx: idx, storeTotal: ck.stores.length,
          percent: Math.round(((idx - 1) / ck.stores.length) * 100) });
      const poll = setInterval(async () => {
        try {
          const r = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: () => localStorage.getItem("pennyscope_progress")
          });
          if (r[0] && r[0].result) {
            const m = String(r[0].result).match(/chunk (\d+)\/(\d+)/);
            const frac = m ? Math.min(1, Number(m[1]) / Math.max(1, Number(m[2]))) : 0;
            await setProgress(r[0].result, "running",
              { percent: Math.round((((idx - 1) + frac) / ck.stores.length) * 100) });
          }
        } catch (e) { /* tab busy */ }
      }, 3000);
      let result = null;
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          result = await runOneStore(tab.id, store, todo, mapped, settings.concurrency, aisleMode, idx, ck.stores.length, knownAisleByStore[store] || [], settings.scanMode === "clearance");
          if (result.stats && result.stats.blocked) break;
          const priced = result.rows.filter(r => r.status !== "AISLEBAY").length;
          if (storeAccepted(result, priced, minPriced)) break;
          if (attempt === 0) {
            await setProgress("Store " + store + " returned only " + priced + "/" + expectedPriced +
              " priced rows. Cooling down 30s, then one retry. Store not marked done.");
            result = null;
            await sleep(30000);
          }
        }
      } catch (e) {
        clearInterval(poll);
        ck.status = "blocked";
        await saveCheckpoint(ck);
        await finishRun(ck, "blocked", "Scan error at store " + store + ": " + String(e.message || e).slice(0, 160), allFinds);
        await notifyOnceBlocked("PennyScope scan error at store " + store + ". Check the Home Depot tab, then Resume.", "scan-error");
        await setProgress("Stopped at store " + store + ": " + String(e.message || e).slice(0, 160) +
          ". Completed stores are saved. Fix the Home Depot tab, then Resume.", "blocked");
        if (allFinds.length) await announceFinds(allFinds, settings, announceOpts);
        return { ok: false, reason: "scan error" };
      }
      clearInterval(poll);

      if (result.stats && result.stats.blocked) {
        // Keep the prices that did arrive. Only the rest stays pending.
        const kept = result.rows.filter(r => r.status !== "AISLEBAY").length;
        if (kept) { allFinds.push(...await applyStoreRows(result.rows, ck.id, prevMap, hot, feedback, baselineStores.has(store), history, settings.huntThreshold)); ck.partialRows = (ck.partialRows || 0) + kept; }
        ck.status = "blocked";
        await saveCheckpoint(ck);
        await finishRun(ck, "blocked", "Home Depot blocked the scan at store " + store + " (" + result.stats.blocked + "). Full stop, no retry.", allFinds);
        await notifyOnceBlocked("Home Depot blocked the scan (" + result.stats.blocked + ") at " + (STORE_NAME[store] || store) + ".", "blocked-scan");
        await setProgress("Stopped. Home Depot blocked the scan (" + result.stats.blocked + ") at store " + store +
          ". Everything priced so far is saved" + (kept ? ", including " + kept + " rows here" : "") + ". You can export it now. Resume later for the rest.", "blocked");
        if (allFinds.length) await announceFinds(allFinds, settings, announceOpts);
        return { ok: false, reason: "blocked", code: result.stats.blocked };
      }
      const priced = result.rows.filter(r => r.status !== "AISLEBAY").length;
      if (!storeAccepted(result, priced, minPriced)) {
        ck.status = "blocked";
        await saveCheckpoint(ck);
        await finishRun(ck, "blocked", "Store " + store + " returned " + priced + "/" + expectedPriced + " priced rows after retry. Treated as throttling.", allFinds);
        await notifyOnceBlocked("Home Depot returned almost no rows at " + (STORE_NAME[store] || store) + ". Likely throttling or signed out.", "throttled");
        await setProgress("Stopped. Store " + store + " returned " + priced + "/" + expectedPriced +
          " priced rows after retry. Not marked done. Wait 15 to 30 min, then Resume.", "blocked");
        if (allFinds.length) await announceFinds(allFinds, settings, announceOpts);
        return { ok: false, reason: "throttled" };
      }

      const finds = await applyStoreRows(result.rows, ck.id, prevMap, hot, feedback, baselineStores.has(store), history, settings.huntThreshold);
      allFinds.push(...finds);
      ck.completedStores.push(store);
      ck.findsCount = (ck.findsCount || 0) + finds.length;
      ck.status = "running";
      await saveCheckpoint(ck);
      await setProgress("Store " + store + " done (" + ck.completedStores.length + "/" + ck.stores.length +
        "). New finds so far: " + allFinds.filter(f => !f.baseline).length +
        (baselineStores.has(store) ? " (baseline store, first sightings recorded, no alert)" : "") + ".", "running",
        { percent: Math.round((ck.completedStores.length / ck.stores.length) * 100),
          newFinds: allFinds.filter(f => !f.baseline).length });
      if (ck.completedStores.length < ck.stores.length) await sleep(2000);
    }

    // Extras come last, so a refusal here can never cost a price.
    const photos = await fetchPhotos(tab.id, Object.values(prevMap).filter(r => isFlagged(r)), mapped);
    if (!photos.blocked) {
      const priority = new Set(Object.values(prevMap).filter(r => exactAisle(r.aisle)).map(r => r.sku));
      ck.lookup = await lookupUnmapped(tab.id, skus, mapped, settings.deepLookupCap, ck.stores[0], priority);
    }
    ck.status = "finished";
    await saveCheckpoint(ck);
    const run = await finishRun(ck, "finished", "", allFinds);
    await pruneOldData();
    const alertFinds = allFinds.filter(f => !f.baseline);
    const baselineCount = allFinds.length - alertFinds.length;
    await announceFinds(allFinds, settings, announceOpts);
    await setProgress("Done. Deep scan finished: " + alertFinds.length + " genuinely new " +
      (alertFinds.length === 1 ? "find" : "finds") + " across " + ck.stores.length + " stores." +
      (baselineCount ? " " + baselineCount + " baseline first sightings recorded with no alert. Use Download full results CSV." : "") +
      (alertFinds.length ? " New finds CSV downloaded." : baselineCount ? "" : " No new finds, no alert sent."), "idle",
      { percent: 100, newFinds: alertFinds.length });
    return { ok: true, run, finds: alertFinds.length, baselineFinds: baselineCount };
  } finally {
    release();
    await updateBadge();
  }
}

// A store result is accepted when enough priced rows came back, or when
// nearly every price chunk answered HTTP-ok with data. The second case
// is catalog decay (deleted products return empty), not throttling, and
// must not deadlock the store forever. Throttle and error responses do
// not count as HTTP-ok, so real throttling still stops the run.
function storeAccepted(result, priced, minPriced) {
  if (!result || !result.rows.length) return false;
  if (minPriced === 0) return true;
  if (priced >= minPriced && priced > 0) return true;
  const st = result.stats || {};
  return priced > 0 && st.priceChunks > 0 && st.priceChunksHttpOk >= Math.ceil(st.priceChunks * 0.9);
}

// Waits for the tab to load, then reads it. Three looks, because the page fills in late.
async function readLowesTab(tabId) {
  const deadline = Date.now() + 45000;
  await sleep(600);
  while (Date.now() < deadline) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) throw new Error("the Lowe's tab was closed");
    if (t.status === "complete") break;
    await sleep(400);
  }
  let page = null;
  for (let i = 0; i < 3; i++) {
    const res = await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: readLowesPage });
    page = res[0] && res[0].result;
    if (!page) throw new Error("the Lowe's page could not be read");
    if (page.blocked || page.kind === "list" || page.kind === "product") break;
    await sleep(1500);
  }
  return page;
}

async function keepLowes(page, run, clearancePage) {
  const { rows, skipped } = lowesRows(page, new Date().toISOString(), { clearancePage });
  const finds = [];
  for (const store of new Set(rows.map(r => r.store))) {
    if (!(store in run.baseline)) run.baseline[store] = !storeHasPricedState(Object.values(run.prevMap), store);
    finds.push(...await applyStoreRows(rows.filter(r => r.store === store), run.id, run.prevMap, run.hot, run.feedback, run.baseline[store], run.history, run.huntThreshold));
  }
  return { rows, skipped, finds };
}
const lowesRun = async id => ({ id, prevMap: await stateMap(), hot: await loadHot(), feedback: await feedbackMap(), history: await historyMap(), huntThreshold: (await getSettings()).huntThreshold, baseline: {} });

// The open Lowe's page is reloaded first, so its data belongs to what is on screen.
async function saveLowesPage(tab) {
  await chrome.tabs.reload(tab.id);
  const page = await readLowesTab(tab.id);
  if (page.blocked) return { ok: false, message: "Lowe's showed " + page.blocked + ". Nothing was saved." };
  if (!page.products.length) return { ok: false, message: "No product prices found on this Lowe's page." };
  const { rows, skipped, finds } = await keepLowes(page, await lowesRun("lowes-page-" + Date.now()), page.kind === "list" && isClearanceList(page.url));
  if (!rows.length && skipped.store) return { ok: false, message: noStore(page.store) };
  return { ok: true, products: page.products.length, priced: rows.length, added: finds.length, deals: rows.filter(r => isFlagged(r)).length, store: NAMES[rows[0] && rows[0].store] };
}
const noStore = store => store ? "Lowe's is showing store #" + store + ", which is not on your list. Set My Store on lowes.com to one near you."
  : "Lowe's is not showing a store. Set My Store on lowes.com, then try again.";

// One Lowe's scan: your list pages, then single items that need another look.
async function startLowes(trigger) {
  if (running) return { ok: false, reason: "already running" };
  hold();
  const settings = await getSettings(), gap = settings.lowesGapMs ?? 6000;
  const startedAt = new Date().toISOString(), lists = await metaGet("lowesPages", LOWES_PAGES), finds = [], seen = new Set(), stores = new Set();
  let tab = null, pages = 0, saved = 0, unreadable = 0, wrongStore = null, keepTab = false;
  const end = async (status, text, result) => {
    await dbPut("runs", { id: run.id, type: "lowes", trigger, startedAt, finishedAt: new Date().toISOString(), status, reason: status === "finished" ? "" : text, stores: [...stores], completedStores: [...stores],
      skuCount: seen.size, scope: "pages", findsCount: finds.filter(f => !f.baseline).length, baselineFindsCount: finds.filter(f => f.baseline).length, staleBaselineDays: null, lookup: null });
    await announceFinds(finds, settings, { type: "lowes" });
    await setProgress(text, status === "finished" ? "idle" : "blocked", { percent: status === "finished" ? 100 : progress.percent, store: "" });
    return { ...result, rows: saved };
  };
  const stopped = async code => {
    keepTab = true;
    await notifyOnceBlocked("Lowe's stopped the scan with " + code + ".", "lowes-blocked");
    return end("blocked", "Stopped. Lowe's answered with " + code + ". " + saved + " prices are saved. Look at the Lowe's tab, wait a while, then scan again.", { ok: false, reason: "blocked", code });
  };
  let run = { id: "lowes-" + Date.now() };
  try {
    run = await lowesRun(run.id);
    await setProgress("Opening Lowe's.", "running", { percent: 0, store: "Lowe's", newFinds: 0 });
    await chrome.storage.local.set({ [PAUSE_KEY]: false });
    tab = await chrome.tabs.create({ url: "about:blank", active: false });
    const open = async url => {
      await waitWhilePaused(tab.id);
      if (pages++) await sleep(gap + Math.random() * gap * 0.6);
      await chrome.tabs.update(tab.id, { url });
      return readLowesTab(tab.id);
    };
    for (const [n, list] of lists.entries()) {
      const inList = new Set();
      for (let i = 0, offset = 0; i < LOWES_MAX_PAGES; i++) {
        await setProgress("Lowe's: " + list.title + ", page " + (i + 1) + ". " + saved + " prices saved.", "running", { percent: Math.round(((n + i / LOWES_MAX_PAGES) / (lists.length + 1)) * 100), newFinds: finds.filter(f => !f.baseline).length });
        const page = await open(pageUrl(list.url, offset));
        if (page.blocked) return await stopped(page.blocked);
        if (page.kind !== "list") { unreadable++; break; }
        const fresh = page.products.filter(p => !inList.has(p.item));
        if (!fresh.length) break; // the last page, or the same page again
        const kept = await keepLowes(page, run, isClearanceList(list.url));
        if (!kept.rows.length && kept.skipped.store) { wrongStore = page.store; break; }
        finds.push(...kept.finds); saved += kept.rows.length;
        for (const p of page.products) inList.add(p.item);
        for (const r of kept.rows) { seen.add(r.store + "|" + r.sku); stores.add(r.store); }
        offset += page.pageSize || page.products.length;
        if (page.pageCount && i + 1 >= page.pageCount) break;
      }
      if (wrongStore != null) break;
    }
    if (wrongStore != null && !saved) return await end("blocked", "Stopped. " + noStore(wrongStore), { ok: false, reason: "no store" });
    const noPrices = "Stopped. Lowe's pages opened but held no prices this scanner can read. Nothing was saved. Lowe's may have changed its pages.";
    if (lists.length && unreadable === lists.length && !saved) return await end("blocked", noPrices, { ok: false, reason: "unreadable" });
    // Deals that were not on any list today, then the item numbers you imported.
    const month = Date.now() - 30 * 24 * HOUR, here = [...stores];
    const missing = Object.values(run.prevMap).filter(r => r.source === "lowes_page" && (!here.length || stores.has(r.store)) && !seen.has(r.store + "|" + r.sku) && (isFlagged(r) || r.status === "CLEARANCE") && Date.parse(r.goneAt || r.observedAt) > month)
      .sort((a, b) => isFlagged(b) - isFlagged(a) || String(a.observedAt).localeCompare(String(b.observedAt))).map(r => r.sku.slice(1));
    const items = await metaGet("lowesItems", []), turn = (await metaGet("lowesTurn", 0)) % Math.max(1, items.length);
    const found = new Set([...seen].map(k => k.split("|L")[1]));
    const todo = [...new Set([...missing.slice(0, LOWES_MAX_ITEMS / 2), ...items.slice(turn), ...items.slice(0, turn)])].filter(i => !found.has(i)).slice(0, LOWES_MAX_ITEMS);
    for (const [n, item] of todo.entries()) {
      await setProgress("Lowe's: item " + item + ", " + (n + 1) + " of " + todo.length + ". " + saved + " prices saved.", "running", { percent: Math.round(((lists.length + n / todo.length) / (lists.length + 1)) * 100) });
      const page = await open(itemUrl(item));
      if (page.blocked) return await stopped(page.blocked);
      if (page.kind !== "list" && page.kind !== "product") { unreadable++; continue; }
      const products = page.products.filter(p => p.item === item), kept = await keepLowes({ ...page, products }, run, false);
      finds.push(...kept.finds); saved += kept.rows.length;
      for (const r of kept.rows) stores.add(r.store);
      const store = "L" + page.store, prev = run.prevMap[store + "|L" + item];
      // Only an item that had a clearance price at this same store can lose it.
      if (!kept.rows.length && prev && (prev.status === "CLEARANCE") && LOWES_STORES[store]) {
        const at = new Date().toISOString();
        finds.push(...await applyStoreRows([{ ...goneRow(prev, at), goneAt: prev.goneAt || at }], run.id, run.prevMap, run.hot, run.feedback, false, run.history, run.huntThreshold));
        saved++;
      }
    }
    await metaSet("lowesTurn", turn + Math.max(0, todo.length - missing.length));
    if (!saved) return await end("blocked", noPrices, { ok: false, reason: "unreadable" });
    const fresh = finds.filter(f => !f.baseline).length;
    return await end("finished", "Done. Lowe's scan finished at " + [...stores].map(s => NAMES[s]).join(", ") + ": " + saved + " prices saved, " + fresh + " new " + (fresh === 1 ? "find" : "finds") + "." + (unreadable ? " " + unreadable + " pages could not be read." : ""), { ok: true });
  } catch (e) {
    return await end("blocked", "Lowe's scan stopped: " + String(e.message || e).slice(0, 160) + ". " + saved + " prices are saved.", { ok: false, reason: "error" });
  } finally {
    if (tab && !keepTab) await chrome.tabs.remove(tab.id).catch(() => {});
    release();
    await updateBadge();
  }
}

// Opens the Home Depot list pages the person added and adds products the scan does not know yet.
// One page at a time, in its own tab. Any refusal ends the whole scan.
async function findHdItems() {
  const lists = await metaGet("hdPages", []);
  if (!lists.length) return { ok: true };
  const gap = (await getSettings()).hdPageGapMs ?? 7000;
  let tab = null, opened = 0, added = 0, read = 0, keepTab = false;
  hold();
  try {
    await chrome.storage.local.set({ [PAUSE_KEY]: false });
    tab = await chrome.tabs.create({ url: "about:blank", active: false });
    for (const [n, list] of lists.entries()) {
      const inList = new Set();
      for (let i = 0; i < HD_MAX_PAGES; i++) {
        await setProgress("Looking for new items: " + list.title + ", page " + (i + 1) + ". " + added + " new.", "running", { percent: Math.round(((n + i / HD_MAX_PAGES) / lists.length) * 100), store: "Home Depot", newFinds: 0 });
        await waitWhilePaused(tab.id);
        if (opened++) await sleep(gap + Math.random() * gap * 0.6);
        await chrome.tabs.update(tab.id, { url: hdPageUrl(list.url, i) });
        const page = await readHdTab(tab.id);
        if (page.blocked) {
          keepTab = true;
          await notifyOnceBlocked("Home Depot stopped the scan with " + page.blocked + ".", "blocked-scan");
          await setProgress("Stopped. Home Depot answered with " + page.blocked + " while looking for new items. " + added + " new items are saved. Look at the Home Depot tab, wait a while, then scan again.", "blocked");
          return { ok: false, reason: "blocked", code: page.blocked };
        }
        const fresh = page.products.filter(p => !inList.has(p.itemId));
        if (!fresh.length) break; // the last page, or the same page again
        for (const p of fresh) inList.add(p.itemId);
        const kept = await keepHdProducts(fresh);
        added += kept.added; read += fresh.length;
      }
    }
    await metaSet("hdFound", { at: Date.now(), read, added });
    return { ok: true, read, added };
  } catch (e) {
    await setProgress("Could not look for new items: " + String(e.message || e).slice(0, 120) + ". Scanning the known items.", "running");
    return { ok: true, read, added };
  } finally {
    if (tab && !keepTab) await chrome.tabs.remove(tab.id).catch(() => {});
    release();
  }
}
async function readHdTab(tabId) {
  const deadline = Date.now() + 45000;
  await sleep(600);
  while (Date.now() < deadline) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) throw new Error("the Home Depot tab was closed");
    if (t.status === "complete") break;
    await sleep(400);
  }
  const look = async func => ((await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func }))[0] || {}).result;
  let products = [];
  for (let i = 0; i < 3 && !products.length; i++) {
    if (i) await sleep(1500);
    const blocked = await look(pageRefusal);
    if (blocked) return { blocked, products: [] };
    products = await look(readPageProducts) || [];
  }
  return { blocked: "", products };
}

// Continuous mode. Everything lives in storage, so it survives Chrome restarting the worker.
async function getAuto() {
  const a = (await chrome.storage.local.get(AUTO_KEY))[AUTO_KEY] || {};
  return { hd: !!a.hd, lowes: !!a.lowes, hours: [1, 2, 4, 6, 12, 24].includes(a.hours) ? a.hours : 6, send: a.send !== false, next: a.next || {}, stop: a.stop || {} };
}
async function saveAuto(change) {
  const a = { ...await getAuto(), ...change };
  await chrome.storage.local.set({ [AUTO_KEY]: a });
  if (a.hd || a.lowes) await chrome.alarms.create(AUTO_ALARM, { periodInMinutes: 5, delayInMinutes: 5 });
  else await chrome.alarms.clear(AUTO_ALARM);
  return a;
}
async function runChain(chain, trigger, ck = null) {
  if (running) return { ok: false, reason: "already running" };
  let r = chain === "hd" && !ck ? await findHdItems() : { ok: true };
  if (r.ok) r = chain === "hd" ? await startRun("deep", trigger, ck) : await startLowes(trigger);
  if (r.reason === "already running") return r;
  const a = await getAuto(), next = { ...a.next }, stop = { ...a.stop }, wait = a.hours * HOUR;
  const slow = r.reason === "throttled" || /429/.test(r.code || "");
  delete stop[chain];
  if (r.reason === "blocked" && !slow) stop[chain] = r.code || "a refusal";
  next[chain] = Date.now() + (r.ok ? wait : slow ? Math.max(wait, 6 * HOUR) : Math.max(wait, HOUR));
  await saveAuto({ next, stop });
  if (a[chain] && a.send) await sendToWebsite(true);
  return r;
}
let ticking = false;
async function autoTick() {
  if (running || ticking) return;
  ticking = true;
  try {
    for (const chain of ["hd", "lowes"]) {
      const a = await getAuto();
      if (running || !a[chain] || a.stop[chain] || (a.next[chain] || 0) > Date.now() || (await chrome.storage.local.get(PAUSE_KEY))[PAUSE_KEY]) continue;
      const ck = chain === "hd" ? await loadCheckpoint() : null;
      await runChain(chain, "auto", ck && ck.status !== "finished" ? ck : null);
    }
  } finally { ticking = false; }
}
chrome.alarms.onAlarm.addListener(a => { if (a.name === AUTO_ALARM) launch(autoTick()); });

async function maybeResume(trigger) {
  const ck = await loadCheckpoint();
  if (!ck || ck.status === "finished") return false;
  if (ck.status === "blocked" && trigger !== "manual") return false;
  const heartbeat = Date.parse(ck.heartbeat || ck.updatedAt || "");
  const stale = !Number.isFinite(heartbeat) || Date.now() - heartbeat > 5 * 60000;
  if (trigger !== "manual" && !stale) return false;
  await setProgress("Resuming interrupted " + ck.type + " scan: " +
    ck.completedStores.length + "/" + ck.stores.length + " stores already done.");
  await startRun(ck.type, "resume", ck);
  return true;
}

chrome.runtime.onInstalled.addListener(async () => {
  await seedLabels(SEED_LABELS).catch(() => {});
  await updateBadge();
  await saveAuto({});
  await setProgress("PennyScope Scan Connector installed. Import SKUs or run a deep scan.", "idle", { percent: 0 });
});

chrome.runtime.onStartup.addListener(async () => {
  await updateBadge();
  await saveAuto({});
  setTimeout(() => { launch(maybeResume("startup")); }, 15000);
});

chrome.notifications.onClicked.addListener(async id => {
  chrome.notifications.clear(id);
});

async function downloadCsv(rows, filename, settings) {
  const guard = csvExportGuard(rows);
  if (!guard.ok) return guard;
  const feedback = await feedbackMap();
  const history = await historyMap();
  const photos = await metaGet(PHOTO_META, {});
  const csv = rowsToCsv(rows.map(r => ({ ...r, ...(photos[r.sku] || {}) })), feedback,
    { huntThreshold: settings.huntThreshold, historyByKey: history });
  const url = "data:text/csv;base64," + btoa(unescape(encodeURIComponent(csv)));
  await chrome.downloads.download({ url, filename, saveAs: false });
  return { ok: true, rows: rows.length, filename };
}

let sending = false;
async function sendToWebsite(auto = false) {
  if (sending) return { ok: false, message: "Already sending." };
  const [tab] = await chrome.tabs.query({ url: TRACKER_ORIGIN + "/*" });
  if (!tab && auto) {
    await setProgress(progress.text + " Not sent, because PennyScope is not open in a tab.", progress.state);
    return { ok: false, message: "PennyScope is not open." };
  }
  if (!tab) {
    await chrome.tabs.create({ url: TRACKER_ORIGIN + "/", active: true });
    return { ok: false, message: "PennyScope is opening. Sign in there, then click Send again." };
  }
  sending = true;
  try {
    const state = await dbGetAll("state"), settings = await getSettings(), photos = await metaGet(PHOTO_META, {}), started = Date.now(), last = progress;
    for (const r of state) if (!r.photoUrl && photos[r.sku]) r.photoUrl = photos[r.sku].photoUrl;
    // By itself it sends only what is new since the last send.
    const rows = rowsToSend(state, exportRows(state, await historyMap(), settings.scanMode), auto ? await metaGet("sentAt", 0) : 0);
    if (!rows.length) return { ok: false, message: "No results yet. Run a scan first." };
    const result = await transferRows(rows, async page => {
      const [out] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: uploadBatchInPage, args: [page] });
      if (!out?.result?.ok) throw new Error(out?.result?.error || "The website did not answer.");
      return out.result.data;
    }, r => setProgress("Sending to website, " + r.processed + " of " + r.total, "sending"));
    await metaSet("sentAt", started);
    await setProgress((auto ? last.text + " " : "") + "Sent " + result.processed + " rows to the website.", auto ? last.state : running ? "running" : "idle");
    return { ok: true, sent: result.processed, rejected: result.rejected };
  } catch (e) {
    await setProgress("Send stopped. " + e.message, running ? "running" : "idle");
    return { ok: false, message: e.message };
  } finally { sending = false; }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg.action === "getStatus") {
        const settings = await getSettings();
        const ck = await loadCheckpoint();
        const runs = await dbGetAll("runs");
        const { catalog, mapped } = await loadCatalogAndMap();
        const unseen = await updateBadge();
        const got = await chrome.storage.local.get([STATUS_KEY, PAUSE_KEY]);
        const finds = await dbGetAll("finds");
        const stateRows = (await dbGetAll("state")).filter(r => r.status !== "AISLEBAY");
        sendResponse({
          ok: true, running, progress: got[STATUS_KEY] || progress, paused: !!got[PAUSE_KEY],
          huntThreshold: settings.huntThreshold, scanMode: settings.scanMode,
          checkpoint: ck ? { status: ck.status, completedStores: ck.completedStores, stores: ck.stores } : null,
          lastRun: runs.sort((a, b) => String(b.finishedAt).localeCompare(String(a.finishedAt)))[0] || null,
          catalogCount: catalog.length, mappedCount: catalog.filter(s => mapped[s]).length,
          storeCount: STORES.length, unseen,
          newFinds: finds.filter(f => !f.baseline && !f.seen).length, bandCounts: bandCounts(stateRows),
          auto: await getAuto(), lowes: { pages: await metaGet("lowesPages", LOWES_PAGES), items: (await metaGet("lowesItems", [])).length, prices: stateRows.filter(r => /^L/.test(r.store)).length, storeCount: Object.keys(LOWES_STORES).length },
          hd: { pages: await metaGet("hdPages", []), found: await metaGet("hdFound", null) }
        });
      } else if (msg.action === "runDeep") {
        const ck = await loadCheckpoint();
        if (ck && ck.status !== "finished" && !running) {
          await setProgress("An unfinished deep scan checkpoint exists (" +
            ck.completedStores.length + "/" + ck.stores.length + " stores done). Hit Resume to finish it.", "blocked");
          sendResponse({ ok: false, reason: "checkpoint exists" });
        } else {
          launch(runChain("hd", "manual"));
          sendResponse({ ok: true });
        }
      } else if (msg.action === "runLowes") {
        if (running) return sendResponse({ ok: false, message: "A scan is already running." });
        launch(runChain("lowes", "manual"));
        sendResponse({ ok: true });
      } else if (msg.action === "setAuto") {
        const was = await getAuto(), next = { ...was.next }, stop = { ...was.stop };
        // Turning a store on starts its first scan now.
        for (const c of ["hd", "lowes"]) if (msg.value[c] && !was[c]) { next[c] = 0; delete stop[c]; }
        const auto = await saveAuto({ hd: !!msg.value.hd, lowes: !!msg.value.lowes, hours: Number(msg.value.hours), send: !!msg.value.send, next, stop });
        launch(autoTick());
        sendResponse({ ok: true, auto });
      } else if (msg.action === "addPage") {
        // The open tab decides which store's scan gets the page.
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }), at = msg.url || (tab && tab.url);
        const hd = hdListUrl(at), url = hd || listUrl(at), key = hd ? "hdPages" : "lowesPages", name = hd ? "Home Depot" : "Lowe's", max = hd ? 10 : 20;
        if (!url) return sendResponse({ ok: false, message: "Open a Home Depot or Lowe's list, category or search page first." });
        const list = await metaGet(key, hd ? [] : LOWES_PAGES);
        if (list.some(p => p.url === url)) return sendResponse({ ok: false, message: "That page is already in the scan." });
        if (list.length >= max) return sendResponse({ ok: false, message: "The " + name + " scan holds " + max + " pages. Remove one first." });
        await metaSet(key, [...list, { title: String((tab && tab.title) || name + " page").split(/ [|-] /)[0].slice(0, 60), url }]);
        sendResponse({ ok: true, store: name });
      } else if (msg.action === "removePage") {
        for (const [key, d] of [["hdPages", []], ["lowesPages", LOWES_PAGES]]) { const list = await metaGet(key, d); if (list.some(p => p.url === msg.url)) await metaSet(key, list.filter(p => p.url !== msg.url)); }
        sendResponse({ ok: true });
      } else if (msg.action === "importLowes") {
        const have = await metaGet("lowesItems", []), all = [...new Set([...have, ...parseItems(msg.text)])].slice(0, 5000);
        await metaSet("lowesItems", all);
        sendResponse({ ok: true, added: all.length - have.length, total: all.length });
      } else if (msg.action === "resume") {
        if (Object.keys((await getAuto()).stop).length) await saveAuto({ stop: {}, next: {} });
        const ck = await loadCheckpoint();
        if (ck && ck.status !== "finished") {
          const tabs = await chrome.tabs.query({ url: "https://www.homedepot.com/*" });
          for (const t of tabs) await setPauseFlag(t.id, false);
          await chrome.storage.local.set({ [PAUSE_KEY]: false });
          if (!running) launch(runChain("hd", "manual", ck).then(autoTick));
          sendResponse({ ok: true });
        } else {
          const tabs = await chrome.tabs.query({ url: "https://www.homedepot.com/*" });
          for (const t of tabs) await setPauseFlag(t.id, false);
          await chrome.storage.local.set({ [PAUSE_KEY]: false });
          await setProgress("Resumed.", running ? "running" : "idle");
          launch(autoTick());
          sendResponse({ ok: true });
        }
      } else if (msg.action === "pause") {
        const tabs = await chrome.tabs.query({ url: "https://www.homedepot.com/*" });
        for (const t of tabs) await setPauseFlag(t.id, true);
        await chrome.storage.local.set({ [PAUSE_KEY]: true });
        await setProgress("Pause requested. The scan pauses between chunks.", "paused");
        sendResponse({ ok: true });
      } else if (msg.action === "importSkus") {
        const { catalog, extraSkus } = await loadCatalogAndMap();
        const result = validateSkuImport(msg.text || "", catalog);
        if (result.added.length) {
          await metaSet("extraSkus", mergeCatalog(extraSkus, result.added));
        }
        const after = await loadCatalogAndMap();
        sendResponse({ ok: true, added: result.added.length, already: result.already.length,
          rejected: result.rejected.length, rejectedSample: result.rejected.slice(0, 5),
          catalogCount: after.catalog.length });
      } else if (msg.action === "sendToWebsite") {
        sendResponse(await sendToWebsite());
      } else if (msg.action === "downloadCsv") {
        const settings = await getSettings();
        if (msg.kind === "full") {
          const state = await dbGetAll("state");
          const rows = exportRows(state, await historyMap(), settings.scanMode)
            .sort((a, b) => String(a.store).localeCompare(String(b.store)));
          const res = await downloadCsv(rows, "pennyscope_scan_full_" + stamp() + ".csv", settings);
          sendResponse(res.ok ? res : { ok: false, rows: 0,
            message: "No flagged results yet. Run a deep scan first." });
        } else {
          const finds = (await dbGetAll("finds")).filter(f => !f.baseline && !f.seen && exportRows([f], {}, settings.scanMode).length);
          const res = await downloadCsv(finds, "pennyscope_scan_new_" + stamp() + ".csv", settings);
          if (res.ok) {
            await dbPutMany("finds", finds.map(f => ({ ...f, seen: true })));
            await updateBadge();
          }
          sendResponse(res);
        }
      } else if (msg.action === "setHuntThreshold") {
        const got = await chrome.storage.local.get(SETTINGS_KEY);
        const raw = got[SETTINGS_KEY] || {};
        raw.huntThreshold = Math.max(50, Math.min(95, Math.round(Number(msg.value) || 75)));
        await chrome.storage.local.set({ [SETTINGS_KEY]: raw });
        sendResponse({ ok: true, huntThreshold: raw.huntThreshold });
      } else if (msg.action === "setMode") {
        const got = await chrome.storage.local.get(SETTINGS_KEY);
        await chrome.storage.local.set({ [SETTINGS_KEY]: { ...(got[SETTINGS_KEY] || {}), scanMode: msg.value === "clearance" ? "clearance" : "all" } });
        sendResponse({ ok: true });
      } else if (msg.action === "savePage") {
        sendResponse(await savePage());
      } else if (msg.action === "clearCheckpoint") {
        await chrome.storage.local.remove([CHECKPOINT_KEY]);
        await setProgress("Checkpoint cleared. Next deep scan starts fresh. Saved state is kept, so nothing re-alerts.", "idle", { percent: 0 });
        sendResponse({ ok: true });
      } else {
        sendResponse({ ok: false, reason: "unknown action" });
      }
    } catch (e) {
      sendResponse({ ok: false, reason: String(e.message || e) });
    }
  })();
  return true;
});
