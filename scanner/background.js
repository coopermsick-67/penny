// PennyScope scanner service worker.
// Scans run on chrome.alarms inside your own homedepot.com and lowes.com tabs.
// No server, no bot-detection bypass, no messages to Muse or Roman.
// Genuinely new finds only: notification, badge, optional CSV download.
// Zero-new runs stay silent.

import {combinePlan,selectTargets,collectResults,discoveryQueries,localStores,skuOK} from "./discovery.js";
import {trackerCall} from "./bridge.js";
import { TRACKER_ORIGIN, syncRows, transferRows, uploadBatchInPage } from "./mac-sync.js";
import { CATALOG_SKUS, ITEMID_MAP, STORES, STORE_NAME } from "./catalog.js";
import {
  classifyTransition, enteredClearance, isHotRow, hotReason,
  stageOf, categoryOf, scoreRows, rowsToCsv, notificationSummary,
  mergeCatalog, exactAisle, num, displayStock, pctOff, sanitizeSettings, storeHasPricedState, resumeAt,
  staleBaselineDays, enqueueRun, dequeueRun, pruneSelection
} from "./core.js";
import { SWEEP_QUERY, PAGE_SIZE, SPLIT_ABOVE, navFor, sweepPlan, collectSweep, sweepSnapshot, vanished } from "./sweep.js";
import { DEFAULT_SOURCES, DEEP_SOURCES, cleanSource, pageUrl, searchUrl, readPage, worthKeeping, isLowesStore, lowesStoreKey, LOWES_ORIGIN } from "./lowes.js";
import { schedulePlan, entryOf, missedScans, scansIn, SCAN_TYPES, ALARM } from "./schedule.js";
import { STARTER, mergeLists, activeEntries } from "./lists.js";
import { addMark, addClues, huntSkus } from "./penny.js";
import { sweepInPage, readLowesPage, chooseLowesStore, deliverInPage } from "./inpage.js";
import { dbGetAll, dbPut, dbPutMany, dbPutManyMulti, dbDelete, dbDeleteMany, metaGet, metaSet, stateMap, feedbackMap } from "./db.js";

const SETTINGS_KEY = "pennytool_v6_settings";
const CHECKPOINT_KEY = "pennytool_v6_checkpoint";
const MAP_KEY = "pennytool_imported_map_v3";
const NEG_KEY = "pennytool_itemid_notfound_v3";
const PAUSE_KEY = "pennytool_v6_paused";
const BLOCK_NOTIFY_KEY = "pennytool_v6_block_notified";
const STATUS_KEY = "pennytool_v6_status";
const QUEUE_KEY = "pennytool_v6_run_queue";
const MAC_SYNC_KEY = "pennytool_v6_mac_sync";
let macSyncing = false;

let running = false;
let progress = { state: "idle", text: "Idle. Monitoring is scheduled.", updatedAt: null };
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
// that leaves the dashboard guessing.
function launch(promise) {
  Promise.resolve(promise).catch(async e => {
    try { await setProgress("Scan failed to start: " + String(e.message || e).slice(0, 160), "blocked"); } catch (err) { /* status only */ }
  });
}

async function queueRun(type) {
  const got = await chrome.storage.local.get(QUEUE_KEY);
  const queue = enqueueRun(got[QUEUE_KEY] || [], type);
  await chrome.storage.local.set({ [QUEUE_KEY]: queue });
  return queue;
}

let draining = false;
async function drainQueue() {
  // Two callers must never take the same entry, or a scan would run twice.
  if (running || preparing || draining) return;
  draining = true;
  let type;
  try {
    const ck = await loadCheckpoint();
    const queue = (await chrome.storage.local.get(QUEUE_KEY))[QUEUE_KEY] || [];
    // A held Home Depot scan must not keep Lowe's waiting.
    type = ck && ck.status !== "finished" ? queue.find(t => t.startsWith("lowes")) : dequeueRun(queue).type;
    if (!type) return;
    await chrome.storage.local.set({ [QUEUE_KEY]: queue.filter(t => t !== type) });
  } finally { draining = false; }
  if (type.startsWith("lowes")) { await runLowes("queued", type === "lowes-deep"); return; }
  await startRun(type, "queued");
}

async function setProgress(text, state = "running") {
  progress = { state, text, updatedAt: new Date().toISOString() };
  try { await chrome.storage.local.set({ [STATUS_KEY]: progress }); } catch (e) { /* status only */ }
}

async function scheduleAlarms() {
  const settings = await getSettings();
  if(settings.remoteScans && settings.macSync) {
    if(!(await chrome.alarms.getAll()).some(a=>a.name==="mac-requests")) await chrome.alarms.create("mac-requests",{periodInMinutes:1});
  } else await chrome.alarms.clear("mac-requests");
  if (!(await chrome.alarms.getAll()).some(a => a.name === "watchdog")) await chrome.alarms.create("watchdog", { periodInMinutes: 5 });
  const plan = schedulePlan(settings, new Date());
  // Create first, clear disabled after. Clearing first leaves a window
  // with no alarms at all if the service worker dies in between.
  for (const item of plan) {
    chrome.alarms.create(item.alarm, { when: item.when.getTime() });
  }
  for (const { name } of await chrome.alarms.getAll()) {
    if (!["watchdog", "mac-requests"].includes(name) && !plan.some(item => item.alarm === name)) await chrome.alarms.clear(name);
  }
  return plan;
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

async function openDashboard() {
  const url = chrome.runtime.getURL("dashboard.html");
  const tabs = await chrome.tabs.query({ url });
  if (tabs.length) {
    await chrome.tabs.update(tabs[0].id, { active: true });
    if (tabs[0].windowId) await chrome.windows.update(tabs[0].windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url });
  }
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
    title: "PennyScope scan stopped",
    message: reason + " Open the dashboard for details."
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

async function waitWhilePaused() {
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
async function runOneStore(tabId, store, skus, mapped, concurrency, aisleMode, storeIdx, storeTotal, knownAisleSkus = []) {
  const res = await chrome.scripting.executeScript({
    target: { tabId },
    func: async (store, skus, MAPPED, concurrency, aisleMode, storeIdx, storeTotal, knownAisle) => {
      if(location.origin!=="https://www.homedepot.com") throw Error("Home Depot tab changed");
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
          localStorage.setItem("pennytool_progress",
            "Store " + store + " (" + storeIdx + "/" + storeTotal + ") " + phase +
            " - chunk " + doneChunks + "/" + totalChunks);
        } catch (e) { /* progress only */ }
      };
      const Q = `query mediaPriceInventory($itemIds:[String!]!,$storeId:String!){products(itemIds:$itemIds){itemId identifiers{productLabel storeSkuNumber} pricing(storeId:$storeId){value original clearance{value}} fulfillment(storeId:$storeId){anchorStoreStatusType fulfillmentOptions{type fulfillable services{type locations{isAnchor locationId type inventory{quantity isInStock isOutOfStock isLimitedQuantity isUnavailable maxAllowedBopisQty} storeName}}}}}}`;
      const QOLD = `query mediaPriceInventory($itemIds:[String!]!,$storeId:String!){products(itemIds:$itemIds){itemId identifiers{productLabel storeSkuNumber} pricing(storeId:$storeId){value original clearance{value}} fulfillment(storeId:$storeId){anchorStoreStatusType fulfillmentOptions{type fulfillable}}}}`;
      const QA = "query aislebay($storeId:String!,$storeSkuIds:[String!]!){aislebay(storeId:$storeId,storeSkuIds:$storeSkuIds){storeSkus{storeSkuId aisleBayInfo{aisle bay}}}}";
      let useRich = true;
      const rows = [], aisleMap = {}, pricedSkus = new Set();
      const stats = { priceChunks: 0, priceChunksOk: 0, priceChunksHttpOk: 0, aisleChunks: 0, aisleChunksOk: 0,
        aisleRows: 0, httpErrors: 0, failedChunks: 0, throttles: 0, blocked: "", firstError: "" };
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const waitPause = async () => {
        while (document.documentElement.dataset.pennytoolPause === "1" && !stats.blocked) {
          try { localStorage.setItem("pennytool_progress", "PAUSED at store " + store + " - hit Resume in PennyScope"); } catch (e) { /* progress only */ }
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
          const sku = String(p?.identifiers?.storeSkuNumber||"");
          if(!chunk.includes(String(p?.itemId)) || String(MAPPED[sku])!==String(p.itemId)) {stats.failedChunks++;continue;}
          if(!p.pricing && !p.fulfillment) continue;
          if (!sku || pricedSkus.has(sku)) continue;
          pricedSkus.add(sku);
          const ful = p.fulfillment || {}, opts = ful.fulfillmentOptions || [];
          const cl = p.pricing && p.pricing.clearance;
          let pickupInv = null, pickupLoc = null;
          const deliveryFulfillable = opts.some(o => o.type === "delivery" && o.fulfillable);
          const pickupFulfillable = opts.some(o => o.type === "pickup" && o.fulfillable);
          for (const o of opts) for (const sv of o.services || []) for (const loc of sv.locations || []) {
            const locType = String(loc.type || sv.type || "").toLowerCase();
            if (o.type === "pickup" && String(loc.locationId).padStart(4,"0") === String(store) && loc.inventory && pickupInv == null &&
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
            // "original" still shows the regular price after a markdown replaces "value".
            retailer: "homedepot",
            price: p.pricing && (Math.max(Number(p.pricing.original) || 0, Number(p.pricing.value) || 0) || p.pricing.value), clearance: cl && cl.value,
            status: ful.anchorStoreStatusType, stockQty: pickupQty, pickupQty,
            stockSource: suspectAggregate ? "suspect_online_aggregate" : pickupQty != null ? "pickup_anchor" : "unknown",
            stockLocationId: pickupLoc ? String(pickupLoc.locationId) : "", rawPickupQty,
            deliveryFulfillable, pickupFulfillable, observedAt: new Date().toISOString(),
            source: "homedepot_graphql_mediaPriceInventory", availability,
            isInStock: inv ? inv.isInStock : null, isLimitedQuantity: inv ? inv.isLimitedQuantity : null,
            penny: ful.anchorStoreStatusType === "CLEARANCE" && (!cl || cl.value == null) &&
              pickupQty != null && pickupQty > 0 });
        }
        tick("Prices");
      });
      if (!stats.blocked) {
        const flagged = rows.filter(r => {
          const p = Number(r.price), c = r.clearance == null ? null : Number(r.clearance);
          const ending = c == null ? null : Math.round(c * 100) % 100;
          return r.penny || p === 0.01 || c === 0.01 || (p >= 50 && c != null && c < 2) ||
            (p > 0 && c != null && c * 4 <= p) || (r.status === "CLEARANCE" && c == null) ||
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
        localStorage.setItem("pennytool_progress", "Store " + store + " (" + storeIdx + "/" + storeTotal + ") done - " +
          rows.filter(r => r.penny).length + " penny hits, " + stats.failedChunks + " failed chunks" +
          (stats.blocked ? ", BLOCKED " + stats.blocked : ""));
      } catch (e) { /* progress only */ }
      return { rows, useRich, stats };
    },
    args: [store, skus, mapped, concurrency || 4, aisleMode, storeIdx, storeTotal, knownAisleSkus]
  });
  return res[0].result;
}

// Reads a store's complete In-Store Clearance list through its own tab.
async function sweepStore(tabId, store, label) {
  const observedAt = new Date().toISOString();
  const read = async (nav, stopAbove) => {
    const res = await chrome.scripting.executeScript({ target: { tabId }, func: sweepInPage,
      args: [store, SWEEP_QUERY, nav, PAGE_SIZE, 60, stopAbove, label] });
    return (res[0] && res[0].result) || { products: [], error: "No response from the Home Depot tab" };
  };
  const head = await read(navFor(), SPLIT_ABOVE);
  let products = head.products || [], blocked = head.blocked || "", error = head.error || "";
  if (head.split) for (const nav of sweepPlan(head.total, head.dimensions)) {
    await waitWhilePaused(tabId);
    const part = await read(nav, 0);
    products = products.concat(part.products || []);
    if (part.blocked) { blocked = part.blocked; break; }
    if (part.error) { error = part.error; break; }
    await sleep(1200);
  }
  const result = collectSweep(products, head.total, store, observedAt);
  // Zero clearance items is a valid answer. A failed request is not.
  return { ...result, blocked, error: result.rows.length ? "" : error, complete: !blocked && !error && (result.complete || head.total === 0) };
}

// A sweep also teaches the catalog which Internet number belongs to which SKU.
async function learnPairs(rows, mapped, catalog) {
  const known = new Set(catalog);
  const matches = collectResults([{ sku: "clearance", products: rows.map(r => ({ itemId: r.itemId, storeSku: r.sku, name: r.name })) }], mapped, 5000);
  if (!matches.rows.length) return 0;
  const got = await chrome.storage.local.get([MAP_KEY, NEG_KEY]);
  const imported = got[MAP_KEY] || {}, neg = got[NEG_KEY] || {};
  const outbox = await metaGet("catalogOutbox", {});
  for (const row of matches.rows) { imported[row.sku] = mapped[row.sku] = row.itemId; delete neg[row.sku]; outbox[row.sku] = row; }
  await chrome.storage.local.set({ [MAP_KEY]: imported, [NEG_KEY]: neg });
  await metaSet("extraSkus", mergeCatalog(await metaGet("extraSkus", []), matches.rows.map(r => r.sku)));
  await metaSet("catalogOutbox", outbox);
  return matches.rows.filter(r => !known.has(r.sku)).length;
}

// Auto itemId lookup, same method as v5, capped per run so monitoring does
// not spend every run searching thousands of unmapped SKUs. Exact store SKU
// match only. Found mappings save permanently. Not-found cached 7 days.
async function lookupUnmapped(tabId, skus, mapped, cap, storeId, prioritySkus = new Set(), keywords=[], learn=false) {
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
  const todo = [...keywords]; stats.learned=[]; stats.conflicts=0;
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
          if(location.origin!=="https://www.homedepot.com") throw Error("Home Depot tab changed");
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
                return { error: "", products: prods.map(pr => ({ itemId: pr.itemId, name:pr.identifiers?.productLabel, storeSku: (pr.identifiers && pr.identifiers.storeSkuNumber) || "" })) };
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
              try { localStorage.setItem("pennytool_progress", "Auto itemId lookup " + (offset + i + 1) + "/" + total + " SKU " + sku); } catch (e) { /* progress only */ }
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
    const results=gotChunk.out||[];
    const matches=collectResults(results,mapped,learn?Math.max(0,96-stats.learned.length):0);
    stats.conflicts+=matches.conflicts;
    for(const row of matches.rows){
      importedMap[row.sku]=mapped[row.sku]=row.itemId;
      delete neg[row.sku];
      stats.learned.push(row);
      stats.found++;
    }
    if(matches.rows.length){
      await metaSet("extraSkus",mergeCatalog(await metaGet("extraSkus",[]),matches.rows.map(r=>r.sku)));
      const backlog=await metaGet("catalogOutbox",{});
      for(const row of matches.rows) backlog[row.sku]=row;
      await metaSet("catalogOutbox",backlog);
    }
    for(const item of results) {
      stats.tried++;
      if(item.blocked) stats.blocked=item.blocked;
      else if(item.error) stats.errors++;
      else if(skuOK(item.sku)&&!mapped[item.sku]) {neg[item.sku]=Date.now();stats.notFound++;}
    }
    await chrome.storage.local.set({ [MAP_KEY]: importedMap, [NEG_KEY]: neg });
    await setProgress("Auto itemId lookup " + Math.min(off + chunk.length, todo.length) + "/" + todo.length +
      ": " + stats.found + " mapped, " + stats.notFound + " not found, " + stats.errors + " errors.");
    if (gotChunk.blocked === "lookup-degraded") { stats.degraded = "search errors"; break; }
    if (gotChunk.blocked) { stats.blocked = gotChunk.blocked; break; }
  }
  return stats;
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
  const rank = { cent: 90, penny: 80, price_gone: 70, left_list: 66, dollar: 65, "90": 60, "75": 50 };
  let p = rank[stageOf(row)] || 30;
  p += Math.min(20, Math.floor((num(row.price) || 0) / 25));
  const cat = categoryOf(row.name);
  if (cat === "faucet" || cat === "light") p += 5;
  return p;
}

// opts.firstSweep: rows with no history are a baseline, not news.
// opts.left: SKUs that dropped off this store's clearance list.
async function applyStoreRows(rows, runId, prevMap, hot, feedback, baselineStore = false, opts = {}) {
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
    // Remember the last markdown this store showed, so a price that later
    // disappears can be told apart from one that never existed.
    const last = num(row.clearance) != null ? row : prev && num(prev.clearance) != null ?
      { clearance: prev.clearance, observedAt: prev.observedAt } : prev && num(prev.lastClearance) != null ?
      { clearance: prev.lastClearance, observedAt: prev.lastClearanceAt } : null;
    if (last && Date.now() - Date.parse(last.observedAt || "") < 45 * 86400000) {
      row.lastClearance = last.clearance; row.lastClearanceAt = last.observedAt;
    }
    let transition = classifyTransition(prev, row);
    const gone = opts.left && opts.left.get(row.sku);
    if (gone && !transition.isNew && transition.type !== "review" && gone.pct >= 50 && num(row.clearance) == null &&
        !["out_of_stock", "unavailable"].includes(row.availability)) {
      transition = { isNew: true, type: "left_list", reason: "Left this store's clearance list. Last seen at $" + Number(gone.clearance).toFixed(2) + ", " + gone.pct + "% off" };
    }
    const stateRow = {
      ...row,
      key,
      name: row.name || (prev && prev.name) || "",
      aisle: exactAisle(row.aisle) ? row.aisle : (prev && exactAisle(prev.aisle) ? prev.aisle : ""),
      aisleObservedAt: row.aisleObservedAt || (prev && prev.aisleObservedAt) || "",
      aisleSource: row.aisleSource || (prev && prev.aisleSource) || "",
      stage: stageOf(row),
      marks: addMark(prev, row),
      category: categoryOf(row.name || (prev && prev.name)),
      firstSeenAt: (prev && prev.firstSeenAt) || row.observedAt || nowIso,
      lastSeenAt: row.observedAt || nowIso,
      transition: transition.type
    };
    prevMap[key] = stateRow;
    changed.push(stateRow);
    if (transition.isNew) {
      const baseline = (baselineStore || (!!opts.firstSweep && !prev)) && stateRow.stage !== "cent";
      // Baseline store: first sighting, not genuinely new. Record it for
      // the dashboard New list, mark seen, and keep it out of alerts.
      findCandidates.push({ ...stateRow, isNew: true, transition: transition.type,
        transitionReason: baseline ? "Baseline first sighting at this store. " + transition.reason : transition.reason,
        runId, seen: baseline, baseline, foundAt: nowIso });
    }
    if (row.retailer === "lowes") continue; // The hot list holds Home Depot SKUs only.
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
  scoreRows(contextRows, feedback);
  const scoreByKey = {};
  for (const r of contextRows) scoreByKey[r.key] = r;
  for (const f of findCandidates) {
    const scored = scoreByKey[f.key];
    if (scored) { f.score = scored.score; f.confidence = scored.confidence; f.confidenceBand = scored.confidenceBand; f.confidenceReasons = scored.confidenceReasons; }
  }
  // State and finds in one transaction, so a crash cannot lose the alert
  // or duplicate it on resume.
  await dbPutManyMulti({ state: changed, finds: findCandidates });
  await metaSet("hotList", hot);
  return findCandidates;
}

async function saveCheckpoint(ck) {
  if (ck.status === "blocked" && !ck.blockedAt) { ck.blockedAt = Date.now(); ck.blockCount = (ck.blockCount || 0) + 1; }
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
    lookup: ck.lookup || null, swept: ck.swept || 0, rows: ck.rows || 0, gaps: ck.gaps || 0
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
  finds = finds.filter(f => !f.baseline);
  if (!finds.length) return;
  await updateBadge();
  if (settings.notifications) {
    const summary = notificationSummary(finds, { ...(await storeNames()), ...STORE_NAME }, opts);
    if (summary) {
      chrome.notifications.create("pennytool-new-" + Date.now(), {
        type: "basic", iconUrl: "icon128.png", title: summary.title, message: summary.message
      });
    }
  }
  if (settings.autoDownload) {
    try {
      const feedback = await feedbackMap();
      const csv = rowsToCsv(finds.map(f => ({ ...f })), feedback);
      const url = "data:text/csv;base64," + btoa(unescape(encodeURIComponent(csv)));
      await chrome.downloads.download({ url, filename: "penny_new_" + (opts.type || "scan") + "_" + stamp() + ".csv", saveAs: false });
    } catch (e) { /* dashboard export is the fallback */ }
  }
}

// Uses the owner's existing signed-in Site tab. No site token or Home Depot
// cookie is copied into extension storage or passed to another origin.
export async function syncMac(all = false) {
  if (macSyncing) return { ok: false, reason: "A tracker sync is already running." };
  macSyncing = true;
  let created = false, tab = null;
  const syncKeepAlive = setInterval(() => { chrome.runtime.getPlatformInfo(() => {}); }, 20000);
  const set = async value => chrome.storage.local.set({ [MAC_SYNC_KEY]: { ...value, updatedAt: new Date().toISOString() } });
  try {
    await set({state:"running", text:"Preparing tracker sync…"});
    const backlog=await metaGet("catalogOutbox",{});
    const rows = [...Object.values(backlog),...syncRows(await dbGetAll("state"), all ? 0 : Date.now() - 48 * 3600000)];
    if (!rows.length) { await set({state:"done",text:"No observations to send."}); return {ok:true,processed:0}; }
    const tabs = await chrome.tabs.query({url: TRACKER_ORIGIN + "/*"});
    tab = tabs.find(t => t.status === "complete" && !t.discarded) || tabs[0];
    if (!tab) { tab = await chrome.tabs.create({url: TRACKER_ORIGIN + "/", active:false}); created = true; }
    const deadline = Date.now() + 30000;
    let current;
    do {
      current = await chrome.tabs.get(tab.id);
      if (current.status === "complete" && !current.discarded) break;
      await sleep(500);
    } while (Date.now() < deadline);
    if (!current || current.status !== "complete" || new URL(current.url || "https://invalid.invalid").origin !== TRACKER_ORIGIN)
      throw Error("Open MAC Penny Intelligence and sign in, then try Sync to MAC again.");
    const result = await transferRows(rows, async batch => {
      const results = await chrome.scripting.executeScript({
        target:{tabId:tab.id}, world:"MAIN", args:[batch],
        func: uploadBatchInPage
      });
      const response = results[0]?.result;
      if (!response?.ok) throw Error(response?.error || "Tracker did not respond.");
      return response.data;
    }, async r => set({state:"running",text:"Sending to MAC " + r.processed + "/" + r.total + " observations…"}));
    if(!result.rejected && Object.keys(backlog).length){
      const remaining=await metaGet("catalogOutbox",{});
      for(const [sku,row] of Object.entries(backlog)) if(remaining[sku]?.itemId===row.itemId) delete remaining[sku];
      await metaSet("catalogOutbox",remaining);
    }
    const detail = result.processed + " rows reviewed · " + result.observed + " new observations · " + result.rejected + " rejected";
    await set({state:result.rejected ? "partial" : "done",text:detail, ...result});
    if (created) {
      const activeTab = await chrome.tabs.get(tab.id).catch(() => null);
      if (activeTab && !activeTab.active && new URL(activeTab.url || "https://invalid.invalid").origin === TRACKER_ORIGIN)
        await chrome.tabs.remove(tab.id).catch(() => {});
    }
    return {ok:true,...result};
  } catch (e) {
    const reason = String(e.message || e).slice(0,300);
    await set({state:"error",text:reason});
    return {ok:false,reason};
  } finally { clearInterval(syncKeepAlive); macSyncing = false; }
}

async function report(ck,state,detail=""){
  if(!ck.connected) return;
  await trackerCall("monitor",{action:"report",id:ck.id,mode:ck.type,zip:ck.zip,radius:ck.radius,scope:ck.stores,
    done:ck.completedStores.length,rows:ck.rows||0,discovered:ck.discovered||0,skus:ck.skuCount,state,detail},true).catch(()=>{});
}
let preparing=false;
async function startRun(type,trigger,resumeCk=null,request=null){
  if(preparing||running){
    if(!resumeCk&&!request) await queueRun(type);
    return {ok:false,queued:true};
  }
  if(type==="lowes"||type==="lowes-deep") return runLowes(trigger,type==="lowes-deep");
  preparing=true;
  try{return await executeRun(type,trigger,resumeCk,request);}
  catch(e){
    const ck=await loadCheckpoint();
    if(ck?.id===request?.id && ck) await report(ck,"failed","Check the extension dashboard.");
    else if(request) await report({connected:true,id:request.id,type,stores:request.scope,completedStores:[],skuCount:0},"failed","Check the desktop connection and scan settings.");
    throw e;
  } finally {preparing=false; if(!running) launch(drainQueue());}
}
async function executeRun(type,trigger,resumeCk,request) {
  if (running) {
    // A scan that comes due during another scan is queued and runs next.
    // It is never silently dropped.
    if (!resumeCk) await queueRun(type);
    await setProgress("A scan is already running. The " + type + " scan is queued and runs next.", "running");
    return { ok: false, reason: "already running", queued: !resumeCk };
  }
  const settings = await getSettings();
  let {catalog,mapped}=await loadCatalogAndMap();
  const hot=await loadHot();
  let ck=resumeCk, skus, plan=null, targets=[],blocked=new Set();
  const zip=request?.zip||ck?.zip||settings.zip, radius=request?.radius||ck?.radius||settings.radius;
  if(settings.macSync){
    try {
      plan=await trackerCall("monitor-plan",request||ck||settings.areaMode==="zip"?{zip,radius}:{},true);
      ({catalog,mapped,targets,blocked}=combinePlan(catalog,mapped,plan));
      await metaSet("lastPlan",plan);
    }catch(err){
      if(request) throw err;
      plan=await metaGet("lastPlan",null);
      if(plan) ({catalog,mapped,targets,blocked}=combinePlan(catalog,mapped,plan));
    }
  }
  const reported=activeEntries(await metaGet("pennyLists",[]),"homedepot").map(e=>e.id).filter(k=>!blocked.has(k)).slice(0,400);
  catalog=mergeCatalog(catalog,reported);
  if(ck) {skus=ck.skus;ck.status="running";ck.blockedAt=null;}
  else {
    const area=request||settings.areaMode==="site"&&plan ? plan.stores :
      settings.areaMode==="manual"?STORES.filter(x=>settings.enabledStores.includes(x.id)):await localStores(zip,radius);
    const stores=area.filter(s=>!request||request.scope.includes(s.id)).map(x=>x.id);
    if(request&&stores.length!==request.scope.length) throw Error("Requested stores changed.");
    const scope=type==="clearance"?"clearance":type==="discovery"?"discovery":type==="watch"||type==="morning"&&settings.morningScope==="hot"?"hot":"full";
    const rotation=await metaGet("rotation",0);
    const selection=selectTargets({catalog,mapped,hot,targets,focus:scope==="discovery",limit:scope==="discovery"?240:settings.watchCap,offset:rotation});
    skus=scope==="full"?catalog:[...new Set([...selection.picks,...selection.due.slice(0,40)])];
    if(scope!=="full") await metaSet("rotation",selection.next);
    skus=type==="clearance"?reported.filter(k=>mapped[k]).slice(0,200):[...new Set([...reported,...skus])].filter(k=>!blocked.has(k));
    ck={id:request?.id||"run-"+Date.now(),type,trigger,scope,startedAt:new Date().toISOString(),stores,completedStores:[],
      skus,skuCount:skus.length,status:"running",findsCount:0,connected:settings.macSync,
      zip:request?.zip||(settings.areaMode==="manual"?"":plan?.zip||zip),radius:request?.radius||plan?.radius||radius};
  }
  await report(ck,"running","Preparing scan");
  if (!ck.stores.length) {
    await setProgress("No stores enabled. Turn stores on in Settings.", "idle");
    return { ok: false, reason: "no stores" };
  }
  const sweeping = ck.type === "clearance" || (settings.clearanceInDeep && ["deep", "morning"].includes(ck.type));
  if (!skus.length && !sweeping) {
    const run = await finishRun(ck, "skipped", "Hot watchlist is empty. Run a deep or morning scan first.", []);
    await report(ck,"partial","No watchlist items to scan.");
    await setProgress("Watch scan skipped. Hot watchlist is empty. No alert sent.", "idle");
    return { ok: true, skipped: true, run };
  }

  running = true;
  keepAliveTimer = setInterval(() => { chrome.runtime.getPlatformInfo(() => {}); }, 20000);
  // Checkpoint heartbeat during long single-store scans, so a stale
  // heartbeat really means interrupted, not just slow.
  heartbeatTimer = setInterval(() => { saveCheckpoint(ck).catch(() => {}); }, 60000);
  const allFinds = [];
  try {
    if (!resumeCk) {
      const runs = await dbGetAll("runs");
      const lastFinished = runs.filter(r => r.status === "finished" && !r.type.startsWith("lowes"))
        .sort((a, b) => String(b.finishedAt).localeCompare(String(a.finishedAt)))[0];
      ck.staleBaselineDays = lastFinished ? staleBaselineDays(lastFinished.finishedAt) : null;
    }
    await saveCheckpoint(ck);
    await setProgress("Starting " + ck.type + " scan at " + ck.stores.length + (ck.stores.length === 1 ? " store" : " stores") + (skus.length ? ", " + skus.length + " tracked SKUs." : ".") +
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

    const lookupCap = ck.type==="discovery"?Math.min(60,settings.morningLookupCap):ck.type === "deep" ? settings.deepLookupCap :
      ck.type === "morning" ? settings.morningLookupCap : settings.watchLookupCap;
    const prevMapEarly = await stateMap();
    if (!ck.lookupDone && (ck.type !== "clearance" || reported.some(k => !mapped[k]))) {
      const prioritySkus = new Set([...reported, ...Object.keys(hot)]);
      for (const r of Object.values(prevMapEarly)) {
        if (exactAisle(r.aisle)) prioritySkus.add(r.sku);
      }
      // The quick scan only looks up reported items it has never found before.
      const quick = ck.type === "clearance";
      const learn=settings.discovery && ck.type!=="watch" && !quick;
      const queries=discoveryQueries({cap:learn?lookupCap:0,cursor:await metaGet("topicOffset",0),
        custom:settings.topics.split(/[,\n]/).map(x=>x.trim()).filter(x=>/[a-z]/i.test(x)).slice(0,20),pending:plan?.pending||[]});
      const lookup=await lookupUnmapped(tab.id,quick?reported:skus,mapped,quick?60:lookupCap,ck.stores[0],prioritySkus,queries.keywords,learn);
      if(learn&&!lookup.blocked&&!lookup.degraded) await metaSet("topicOffset",queries.next);
      const learned=(lookup.learned||[]).filter(r=>!blocked.has(r.sku));
      ck.discovered=(ck.discovered||0)+learned.filter(r=>!catalog.includes(r.sku)).length;
      skus=ck.skus=[...new Set([...learned.map(r=>r.sku),...skus])];
      ck.skuCount=skus.length;
      delete lookup.learned;
      ck.lookup = lookup;
      ck.lookupDone = !lookup.blocked;
      await saveCheckpoint(ck);
      if (lookup.degraded) {
        await setProgress("ItemId lookup degraded (" + lookup.degraded + "). Continuing with already-mapped SKUs. Lookup retries next run.");
      }
      if (lookup.blocked) {
        ck.status = "blocked";
        await saveCheckpoint(ck);
        await finishRun(ck, "blocked", "Blocked during itemId lookup: " + lookup.blocked, allFinds);
        await notifyOnceBlocked("Home Depot blocked the scan during itemId lookup (" + lookup.blocked + ").", "blocked-lookup");
        await setProgress("Stopped. Blocked during itemId lookup (" + lookup.blocked + "). Checkpoint kept. Wait, then Resume.", "blocked");
        return { ok: false, reason: "blocked lookup" };
      }
    }

    const aisleMode = (ck.type === "deep" && settings.deepAisleUnmapped) ||
      (ck.type === "morning" && settings.morningAisleUnmapped) ||
      (ck.type === "watch" && settings.watchAisleUnmapped) ? "flagged_unmapped" : "flagged";
    const prevMap = prevMapEarly;
    const feedback = await feedbackMap();
    // Baseline is per store, judged before this run writes anything.
    const baselineStores = new Set(ck.stores.filter(store =>
      !storeHasPricedState(Object.values(prevMap), store)));
    const knownAisleByStore = {};
    for (const r of Object.values(prevMap)) {
      if (exactAisle(r.aisle)) (knownAisleByStore[r.store] = knownAisleByStore[r.store] || []).push(r.sku);
    }
    const announceOpts = { type: ck.type, staleDays: ck.staleBaselineDays || null };

    for (const store of ck.stores) {
      if (ck.completedStores.includes(store)) continue;
      await waitWhilePaused(tab.id);
      const idx = ck.completedStores.length + 1;
      await setProgress((sweeping ? "Reading the clearance list at " : "Scanning ") + (STORE_NAME[store] || "store") + " #" + store +
        " (" + idx + "/" + ck.stores.length + ")" + (skus.length ? ", " + skus.length + " tracked SKUs" : "") + ".");
      const poll = setInterval(async () => {
        try {
          const r = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: () => localStorage.getItem("pennytool_progress")
          });
          if (r[0] && r[0].result) await setProgress(r[0].result);
        } catch (e) { /* tab busy */ }
      }, 3000);
      let result = null, sweep = null, left = new Map(), wanted = skus;
      let expectedPriced = skus.filter(s => mapped[s]).length, minPriced = 0;
      const firstSweep = sweeping && !(await metaGet("sweep:" + store, null));
      try {
        if (sweeping) {
          sweep = await sweepStore(tab.id, store, "Store " + store + " (" + idx + "/" + ck.stores.length + ")");
          if (sweep.error && !sweep.blocked && ck.type === "clearance") {
            await setProgress("Store " + store + " clearance list did not load (" + sweep.error + "). Cooling down 30s, then one retry.");
            await sleep(30000);
            sweep = await sweepStore(tab.id, store, "Store " + store + " retry");
            if (sweep.error && !sweep.blocked) throw Error("Clearance list unavailable: " + sweep.error);
          }
          if (!sweep.blocked) {
            ck.discovered = (ck.discovered || 0) + await learnPairs(sweep.rows, mapped, catalog);
            const gone = vanished(await metaGet("sweep:" + store, null), sweep).filter(v => mapped[v.sku]).slice(0, 120);
            left = new Map(gone.map(v => [v.sku, v]));
            const seen = new Set(sweep.rows.map(r => r.sku));
            // Everything deep enough to drive for gets a direct price check with its aisle.
            const strong = sweep.rows.filter(r => mapped[r.sku] && (isHotRow(r) || (pctOff(r) ?? 0) >= 50))
              .sort((a, b) => (pctOff(b) ?? 0) - (pctOff(a) ?? 0)).slice(0, 120).map(r => r.sku);
            // Items that already vanished here, or look pulled at another store, are followed until the trail goes cold.
            const hunt = huntSkus(Object.values(prevMap), store, { skip: seen, feedback }).filter(k => mapped[k]);
            wanted = [...new Set([...left.keys(), ...hunt, ...strong, ...skus.filter(k => !seen.has(k))])];
          }
        }
        expectedPriced = wanted.filter(s => mapped[s]).length;
        minPriced = expectedPriced > 20 ? Math.floor(expectedPriced * 0.5) : 0;
        if (sweep && sweep.blocked) result = { rows: [], stats: { blocked: sweep.blocked } };
        else if (!wanted.length) result = { rows: [], stats: {} };
        else for (let attempt = 0; attempt < 2; attempt++) {
          result = await runOneStore(tab.id, store, wanted, mapped, settings.concurrency, ck.type === "clearance" ? "all" : aisleMode, idx, ck.stores.length, knownAisleByStore[store] || []);
          if (result.stats && result.stats.blocked) break;
          const priced = result.rows.filter(r => r.status !== "AISLEBAY").length;
          if (ck.type === "clearance" || storeAccepted(result, priced, minPriced)) break;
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
        ck.status = "blocked";
        await saveCheckpoint(ck);
        await finishRun(ck, "blocked", "Home Depot blocked the scan at store " + store + " (" + result.stats.blocked + "). Full stop, no retry.", allFinds);
        await notifyOnceBlocked("Home Depot blocked the scan (" + result.stats.blocked + ") at " + (STORE_NAME[store] || store) + ".", "blocked-scan");
        await setProgress("Stopped. Home Depot blocked the scan (" + result.stats.blocked + ") at store " + store +
          ". Completed stores are saved and this store stays pending. " + (settings.autoResume ? "It tries once more by itself after at least 6 hours." : "Resume it later."), "blocked");
        if (allFinds.length) await announceFinds(allFinds, settings, announceOpts);
        return { ok: false, reason: "blocked" };
      }
      const priced = result.rows.filter(r => r.status !== "AISLEBAY").length;
      if (ck.type !== "clearance" && !storeAccepted(result, priced, minPriced)) {
        ck.status = "blocked";
        await saveCheckpoint(ck);
        await finishRun(ck, "blocked", "Store " + store + " returned " + priced + "/" + expectedPriced + " priced rows after retry. Treated as throttling.", allFinds);
        await notifyOnceBlocked("Home Depot returned almost no rows at " + (STORE_NAME[store] || store) + ". Likely throttling or signed out.", "throttled");
        await setProgress("Stopped. Store " + store + " returned " + priced + "/" + expectedPriced +
          " priced rows after retry. Not marked done. Wait 15 to 30 min, then Resume.", "blocked");
        if (allFinds.length) await announceFinds(allFinds, settings, announceOpts);
        return { ok: false, reason: "throttled" };
      }

      // The direct check wins over the listing for the same SKU.
      const direct = new Set(result.rows.filter(r => r.status !== "AISLEBAY").map(r => r.sku));
      const aisles = new Map(result.rows.filter(r => r.aisle).map(r => [r.sku, r]));
      const listed = (sweep ? sweep.rows : []).filter(r => !direct.has(r.sku)).map(r => aisles.has(r.sku) ?
        { ...r, aisle: aisles.get(r.sku).aisle, aisleObservedAt: aisles.get(r.sku).aisleObservedAt, aisleSource: aisles.get(r.sku).aisleSource } : r);
      const inList = new Set(listed.map(r => r.sku));
      const finds = await applyStoreRows([...listed, ...result.rows.filter(r => !inList.has(r.sku))], ck.id, prevMap, hot, feedback,
        baselineStores.has(store), { firstSweep, left });
      if (sweep && sweep.complete) await metaSet("sweep:" + store, sweepSnapshot(sweep));
      allFinds.push(...finds);
      ck.blockCount = 0;
      ck.swept = (ck.swept || 0) + (sweep ? sweep.rows.length : 0);
      ck.rows=(ck.rows||0)+priced+listed.length;
      ck.gaps=(ck.gaps||0)+(result.stats?.failedChunks||0)+(ck.type==="clearance"?0:Math.max(0,expectedPriced-priced))+(sweep&&!sweep.complete?1:0);
      ck.completedStores.push(store);
      await report(ck,"running","Saved store #"+store+" on desktop");
      ck.findsCount = (ck.findsCount || 0) + finds.length;
      ck.status = "running";
      await saveCheckpoint(ck);
      await setProgress("Store " + store + " done (" + ck.completedStores.length + "/" + ck.stores.length +
        "). New finds so far: " + allFinds.filter(f => !f.baseline).length +
        (baselineStores.has(store) ? " (baseline store, first sightings recorded, no alert)" : "") + ".");
      if (ck.completedStores.length < ck.stores.length) await sleep(2000);
    }

    ck.status = "finished";
    await saveCheckpoint(ck);
    const run = await finishRun(ck, "finished", "", allFinds);
    await pruneOldData();
    const alertFinds = allFinds.filter(f => !f.baseline);
    const baselineCount = allFinds.length - alertFinds.length;
    await announceFinds(allFinds, settings, announceOpts);
    await setProgress("Done. " + ck.type + " scan finished: " + alertFinds.length + " genuinely new " +
      (alertFinds.length === 1 ? "find" : "finds") + " across " + ck.stores.length + " stores." +
      (baselineCount ? " " + baselineCount + " baseline first sightings recorded with no alert. Check the Last scan tab." : "") +
      (alertFinds.length ? " Leads and Last scan tabs are updated." : baselineCount ? "" : " No alert sent."), "idle");
    return { ok: true, run, finds: alertFinds.length, baselineFinds: baselineCount };
  } finally {
    clearInterval(heartbeatTimer);
    const sync=settings.macSync && ck.completedStores.length ? await syncMac(false).catch(()=>null) : null;
    const state=ck.status==="blocked"?"blocked":ck.status!=="finished"?"failed":
      (!sync?.ok||sync.rejected||ck.gaps||!ck.rows||ck.lookup?.errors||ck.lookup?.degraded||ck.lookup?.conflicts)?"partial":"complete";
    await report(ck,state,state==="blocked"?"Resume from the desktop extension.":!sync?.ok?"Check sync on the desktop.":(sync.added+" new catalog entries · "+sync.observed+" new observations · "+sync.rejected+" rejected. Only mapped products can return prices."));
    running = false;
    if (keepAliveTimer) clearInterval(keepAliveTimer);
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    keepAliveTimer = null;
    heartbeatTimer = null;
    await updateBadge();
    launch(sendToSite(false));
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

async function maybeResume(trigger) {
  const ck = await loadCheckpoint();
  if (!ck || ck.status === "finished" || running || preparing) return false;
  if (ck.status === "blocked" && trigger !== "manual") {
    if (!(await getSettings()).autoResume || !(Date.now() >= resumeAt(ck))) return false;
    await setProgress("The wait after the last block is over. Trying the " + ck.type + " scan once more.");
    await startRun(ck.type, "auto-resume", ck);
    return true;
  }
  const heartbeat = Date.parse(ck.heartbeat || ck.updatedAt || "");
  const stale = !Number.isFinite(heartbeat) || Date.now() - heartbeat > 5 * 60000;
  if (trigger !== "manual" && !stale) return false;
  await setProgress("Resuming interrupted " + ck.type + " scan: " +
    ck.completedStores.length + "/" + ck.stores.length + " stores already done.");
  await startRun(ck.type, "resume", ck);
  return true;
}

async function storeNames() {
  const names = {};
  for (const file of ["stores.json", "lowes-stores.json"]) {
    try { for (const s of await (await fetch(chrome.runtime.getURL(file))).json()) names[s.id] = s.name; } catch (e) { /* ids still work */ }
  }
  return names;
}

const LOWES_TAB = "pennytool_lowes_tab";
async function lowesTab() {
  const saved = (await chrome.storage.local.get(LOWES_TAB))[LOWES_TAB];
  const old = saved ? await chrome.tabs.get(saved).catch(() => null) : null;
  // Only reuse the tab this scanner opened. Never navigate one you are using.
  if (old && !old.active && String(old.url || "").startsWith(LOWES_ORIGIN)) return old.id;
  const tab = await chrome.tabs.create({ url: LOWES_ORIGIN + "/", pinned: true, active: false });
  await chrome.storage.local.set({ [LOWES_TAB]: tab.id });
  return tab.id;
}
async function openLowes(tabId, url) {
  await chrome.tabs.update(tabId, { url });
  await sleep(lowesPace.settle);
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (!t) throw Error("The Lowe's tab was closed.");
    if (t.status === "complete") break;
    await sleep(500);
  }
  await sleep(lowesPace.min + Math.random() * lowesPace.spread);
}
// Ordinary reading pace: one page every four to eight seconds.
export const lowesPace = { settle: 1200, min: 2800, spread: 3600 };
async function readLowes(tabId) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: readLowesPage });
    const page = readPage(res[0] && res[0].result);
    if (page.blocked || page.rows.length || attempt) return page;
    await sleep(lowesPace.min);
  }
}
async function lowesSources() {
  const saved = (await metaGet("lowesSources", [])).map(s => cleanSource(s.url, s.name)).filter(Boolean);
  return [...saved, ...DEFAULT_SOURCES];
}

// A deep Lowe's scan covers every chosen store. Its plan is saved after each
// page, so a restart, a block or a more urgent scan never loses the position.
const LOWES_PLAN = "lowesDeepPlan";
async function lowesPlan() {
  const plan = await metaGet(LOWES_PLAN, null);
  return plan && plan.status !== "finished" && Date.now() - Date.parse(plan.startedAt) < 3 * 86400000 ? plan : null;
}
async function maybeResumeLowes() {
  if (running || preparing) return false;
  const plan = await lowesPlan();
  if (!plan || plan.status === "failed") return false;
  if (plan.status === "blocked") {
    const hold = await metaGet("lowesHold", null);
    if (!(await getSettings()).autoResume || (hold && hold.until > Date.now())) return false;
  } else if (Date.now() - Date.parse(plan.updatedAt) < 5 * 60000) return false;
  await runLowes("auto-resume", true);
  return true;
}

// Lowe's scan. Opens normal lowes.com pages in one background tab: first the
// reported 2 cent items and your best leads, then clearance pages in rotation.
// The regular scan reads one store and continues where the last one ended.
// The deep scan does the same at each store with more searches and more pages.
async function runLowes(trigger, deep = false) {
  const type = deep ? "lowes-deep" : "lowes";
  if (running || preparing) { await queueRun(type); return { ok: false, queued: true }; }
  running = true; // Claimed before the first wait, so two scans cannot start together.
  const settings = await getSettings();
  const hold = await metaGet("lowesHold", null);
  let plan = null;
  if (deep) {
    plan = await lowesPlan() || { startedAt: new Date().toISOString(), updatedAt: "", status: "running", done: [], seen: [], checks: 0, pages: 0,
      stores: settings.lowesStores.match(/\d{4}/g) || [""] };
    plan.updatedAt = new Date().toISOString();
  }
  if (hold && hold.until > Date.now() && trigger !== "manual") {
    if (plan) { plan.status = "blocked"; await metaSet(LOWES_PLAN, plan); await setProgress("Lowe's refused a recent scan. The deep Lowe's scan starts by itself after " + new Date(hold.until).toLocaleString() + ".", "blocked"); }
    running = false;
    return { ok: false, reason: "cooling down" };
  }
  const savePlan = async () => { if (plan) { plan.updatedAt = new Date().toISOString(); await metaSet(LOWES_PLAN, plan); } };
  const alive = setInterval(() => { chrome.runtime.getPlatformInfo(() => {}); }, 20000);
  const run = { id: type + "-" + Date.now(), type, trigger, startedAt: new Date().toISOString(), status: "finished", reason: "",
    stores: [], completedStores: [], skuCount: 0, scope: type, findsCount: 0, baselineFindsCount: 0, staleBaselineDays: null, lookup: null, pages: 0, rows: 0 };
  const finds = [], notes = [];
  let tabId = null, yielded = false, where = "Lowe's: ";
  try {
    if (plan) { plan.status = "running"; await savePlan(); }
    await setProgress(deep ? "Starting deep Lowe's scan." : "Starting Lowe's scan.");
    const feedback = await feedbackMap(), prevMap = await stateMap();
    const names = await storeNames();
    const lowesRows = () => Object.values(prevMap).filter(r => r.retailer === "lowes");
    const seenStores = new Set(lowesRows().map(r => r.store));
    const lists = activeEntries(await metaGet("pennyLists", []), "lowes");
    tabId = await lowesTab();
    const visit = async (url, text) => {
      await waitWhilePaused(null);
      await setProgress(where + text);
      await openLowes(tabId, url);
      const page = await readLowes(tabId);
      run.pages++;
      if (page.blocked) throw Object.assign(Error("Lowe's refused the page (" + page.blocked + ")"), { refused: true });
      if (page.store && !run.stores.includes(page.store)) run.stores.push(page.store);
      return page;
    };
    const save = async rows => {
      if (!rows.length) return;
      run.rows += rows.length;
      const fresh = rows.filter(r => !seenStores.has(r.store));
      const known = rows.filter(r => seenStores.has(r.store));
      if (fresh.length) finds.push(...await applyStoreRows(fresh, run.id, prevMap, {}, feedback, true, { retailer: "lowes" }));
      if (known.length) finds.push(...await applyStoreRows(known, run.id, prevMap, {}, feedback, false, { retailer: "lowes" }));
    };
    const chooseStore = async want => {
      await setProgress(where + "switching to " + (names["L" + want] || "store " + want) + ".");
      await openLowes(tabId, LOWES_ORIGIN + "/store/" + want);
      const pressed = await chrome.scripting.executeScript({ target: { tabId }, func: chooseLowesStore });
      await sleep(lowesPace.min);
      return !!(pressed[0] && pressed[0].result);
    };
    const needStore = () => Error("lowes.com did not say which store its prices are for. Choose your store there, then scan again.");

    // Direct checks: reported 2 cent items, then your own deep markdowns.
    // Calls `onPage` with each page and stops when it returns false.
    const checkItems = async ({ store, cap, from = 0, skipMisses, onPage }) => {
      const misses = await metaGet("lowesMisses", {}), week = Date.now() - 7 * 86400000;
      const own = lowesRows().filter(r => (!store || r.store === store) && (stageOf(r) === "cent" || (pctOff(r) ?? 0) >= 75))
        // A deep scan can be interrupted, so its order must not change as prices update.
        .sort((a, b) => plan ? a.sku.localeCompare(b.sku) : String(a.observedAt).localeCompare(String(b.observedAt)));
      const targets = new Map();
      for (const e of lists) if (!skipMisses || !(misses[e.id] > week)) targets.set(e.id, { id: e.id, name: e.name, url: searchUrl(e.id) });
      for (const r of own) if (!targets.has(r.sku)) targets.set(r.sku, { id: r.sku, name: r.name, url: r.link || searchUrl(r.sku) });
      const all = [...targets.values()], start = all.length && !plan ? from % all.length : 0;
      const turn = plan ? all.slice(from, cap) : all.slice(start).concat(all.slice(0, start)).slice(0, cap);
      let n = 0;
      for (const t of turn) {
        const page = await visit(t.url, "checking item " + t.id + " (" + (++n + (plan ? from : 0)) + "/" + (turn.length + (plan ? from : 0)) + ")");
        const match = page.rows.filter(r => r.sku === t.id || r.itemId === t.id);
        if (!match.length) misses[t.id] = Date.now(); else delete misses[t.id];
        if (match.length && !match[0].store) throw needStore();
        if (await onPage(page, { n, start, count: all.length }) === false) break;
        await save(match.map(r => r.name ? r : { ...r, name: t.name || "" }));
      }
      for (const k of Object.keys(misses)) if (misses[k] < week) delete misses[k];
      await metaSet("lowesMisses", misses);
      return new Set(targets.keys());
    };

    // Clearance pages, continuing at the saved cursor. Ends after one full lap.
    const readClearance = async ({ sources, cap, used = 0, cursorKey, checked, onPage }) => {
      const cursor = await metaGet(cursorKey, { source: 0, page: 0 });
      let index = cursor.source % sources.length, pageNo = cursor.page || 0, last = "", unreadable = 0;
      let finished = plan ? plan.finished || 0 : 0;
      const tracked = new Set([...checked, ...lowesRows().map(r => r.sku)]);
      for (let i = used; i < cap && finished < sources.length; i++) {
        const source = sources[index];
        const page = await visit(pageUrl(source.url, pageNo), source.name + ", page " + (pageNo + 1) + (page0(source) ? "/" + page0(source) : ""));
        if (page.pages) source.pages = page.pages;
        const signature = page.rows.map(r => r.sku).join();
        if (page.rows.length && !page.rows.some(r => r.store)) throw needStore();
        if (await onPage(page) === false) return;
        run.skuCount += page.rows.length;
        const repeat = signature && signature === last;
        if (!repeat) await save(page.rows.filter(r => worthKeeping(r, tracked)));
        unreadable = page.rows.length ? 0 : unreadable + 1;
        last = signature;
        if (!page.rows.length || repeat || (page.pages && pageNo + 1 >= page.pages) || pageNo >= 39) { index = (index + 1) % sources.length; pageNo = 0; last = ""; finished++; }
        else pageNo++;
        await metaSet(cursorKey, { source: index, page: pageNo });
        if (plan) { plan.pages++; plan.finished = finished; await savePlan(); }
        if (unreadable >= (plan ? 6 : 4)) throw Error((plan ? "Six" : "Four") + " Lowe's pages in a row had no readable products. The page layout may have changed.");
      }
    };

    if (!plan) {
      const wanted = settings.lowesStores.match(/\d{4}/g) || [];
      if (wanted.length) {
        const turn = await metaGet("lowesStoreTurn", 0), want = wanted[turn % wanted.length];
        await metaSet("lowesStoreTurn", (turn + 1) % wanted.length);
        if (!await chooseStore(want)) notes.push("Store " + want + " could not be selected. Results were saved under the store lowes.com showed.");
      }
      const checked = await checkItems({ cap: settings.lowesChecks, from: await metaGet("lowesCheckTurn", 0), skipMisses: true,
        onPage: (page, { n, start, count }) => metaSet("lowesCheckTurn", (start + n) % Math.max(1, count)) });
      await readClearance({ sources: await lowesSources(), cap: settings.lowesPages, cursorKey: "lowesCursor", checked, onPage: () => {} });
      run.completedStores = [...run.stores];
    } else {
      const sources = [...await lowesSources(), ...DEEP_SOURCES];
      while (plan.done.length < plan.stores.length) {
        const want = plan.stores[plan.done.length];
        where = "Lowe's store " + (plan.done.length + 1) + " of " + plan.stores.length + (want ? " (" + (names["L" + want] || want).replace(/^Lowe's (of )?/, "") + ")" : "") + ": ";
        if (want) await chooseStore(want);
        // The page says which store it priced. If switching did not work, a store
        // that was already read is not read twice.
        let shown = "", skipped = false;
        const onStore = page => {
          if (shown || !page.store) return true;
          shown = page.store;
          if (want && shown !== "L" + want) {
            skipped = plan.seen.includes(shown) || plan.stores.slice(plan.done.length + 1).includes(shown.slice(1));
            notes.push("Store " + want + " could not be selected" + (skipped ? " and was skipped." : ", so " + (names[shown] || shown) + " was read instead."));
          }
          return !skipped;
        };
        const checked = await checkItems({ store: want ? "L" + want : "", cap: settings.lowesDeepChecks, from: plan.checks, skipMisses: false,
          onPage: async page => { if (!onStore(page)) return false; plan.checks++; await savePlan(); } });
        if (!skipped) await readClearance({ sources, cap: settings.lowesDeepPages, used: plan.pages, cursorKey: "lowesCursor:" + (want || "current"), checked, onPage: onStore });
        if (!skipped && shown) { plan.seen.push(shown); run.completedStores.push(shown); }
        plan.done.push(want); plan.checks = 0; plan.pages = 0; plan.finished = 0;
        await savePlan();
        // Let scans that came due in the meantime go first, then carry on.
        const waiting = (await chrome.storage.local.get(QUEUE_KEY))[QUEUE_KEY] || [];
        if (plan.done.length < plan.stores.length && waiting.some(t => !t.startsWith("lowes"))) { yielded = true; break; }
      }
      if (!run.stores.length && !yielded) throw needStore();
      if (!yielded) plan.status = "finished";
      await savePlan();
    }
    await metaSet("lowesHold", null);
    const fresh = finds.filter(f => !f.baseline).length;
    await setProgress(yielded ? "Deep Lowe's scan finished " + plan.done.length + " of " + plan.stores.length + " stores. It continues after the scan that is waiting." :
      "Done. " + (deep ? "Deep Lowe's" : "Lowe's") + " scan read " + run.pages + " pages" + (deep ? " at " + run.completedStores.length + (run.completedStores.length === 1 ? " store" : " stores") : "") +
      " and saved " + run.rows + " markdowns. " + fresh + " new. " + notes.join(" "), "idle");
  } catch (e) {
    run.status = e.refused ? "blocked" : "failed";
    run.reason = String(e.message || e).slice(0, 200);
    if (plan) { plan.status = run.status; await savePlan(); }
    if (e.refused) {
      const count = Math.min(3, ((hold && hold.count) || 0) + 1);
      await metaSet("lowesHold", { until: Date.now() + [6, 12, 24][count - 1] * 3600000, count });
    }
    await setProgress((deep ? "Deep Lowe's" : "Lowe's") + " scan stopped. " + run.reason + (e.refused ? " It waits at least 6 hours before the next scheduled try." : "") +
      (plan ? " Its position is saved." : ""), "blocked");
    await notifyOnceBlocked(run.reason, "lowes");
  } finally {
    clearInterval(alive);
    run.finishedAt = new Date().toISOString();
    run.reason = (run.reason || notes.join(" ")).slice(0, 600);
    run.findsCount = finds.filter(f => !f.baseline).length;
    run.baselineFindsCount = finds.length - run.findsCount;
    await dbPut("runs", run);
    const t = tabId ? await chrome.tabs.get(tabId).catch(() => null) : null;
    if (t && !t.active) await chrome.tabs.remove(tabId).catch(() => {});
    await chrome.storage.local.remove(LOWES_TAB);
    if (yielded) await queueRun("lowes-deep");
    running = false;
    if (finds.length) await announceFinds(finds, settings, { type: "lowes" });
    await updateBadge();
    launch(sendToSite(false));
    launch(drainQueue());
  }
  return { ok: run.status === "finished", run };
}
const page0 = source => source.pages || 0;

// While you shop lowes.com yourself, pages you open are read too.
async function harvestLowes(page, sender) {
  const scanning = (await chrome.storage.local.get(LOWES_TAB))[LOWES_TAB];
  if (!sender || !sender.tab || sender.tab.id === scanning || !String(sender.url || "").startsWith(LOWES_ORIGIN + "/")) return { ok: false };
  const read = readPage(page);
  const prevMap = await stateMap();
  const tracked = new Set((await metaGet("pennyLists", [])).filter(e => e.retailer === "lowes").map(e => e.id));
  const rows = read.rows.filter(r => worthKeeping(r, tracked));
  if (read.blocked || !rows.length) return { ok: true, saved: 0 };
  const baseline = !Object.values(prevMap).some(r => r.store === rows[0].store);
  const finds = await applyStoreRows(rows, "browse-" + new Date().toISOString().slice(0, 10), prevMap, {}, await feedbackMap(), baseline, { retailer: "lowes" });
  const cents = finds.filter(f => stageOf(f) === "cent");
  if (cents.length) await announceFinds(cents, { ...(await getSettings()), autoDownload: false }, { type: "lowes" });
  await updateBadge();
  return { ok: true, saved: rows.length };
}

// Sends current deals to your own PennyScope page, in the same browser.
export async function siteExport() {
  const cutoff = Date.now() - 14 * 86400000;
  const names = await storeNames();
  const rows = (await dbGetAll("state")).filter(r => r.status !== "AISLEBAY" && Date.parse(r.observedAt) > cutoff &&
    (!["normal", "review", "unpriced"].includes(stageOf(r))));
  const feedback = await feedbackMap(), lists = await metaGet("pennyLists", []);
  scoreRows(rows, feedback);
  addClues(rows, { lists, feedback });
  rows.sort((a, b) => Math.max(b.score, b.clue) - Math.max(a.score, a.clue));
  const used = new Set(rows.map(r => r.store));
  return { format: "pennyscope-export-v1", at: new Date().toISOString(),
    stores: Object.fromEntries([...used].map(id => [id, names[id] || STORE_NAME[id] || id])),
    lists,
    rows: rows.slice(0, 6000).map(r => ({ r: r.retailer === "lowes" ? "lowes" : "homedepot", store: r.store, sku: r.sku, item: r.itemId || "", name: r.name, price: r.price, now: r.clearance,
      last: r.lastClearance ?? null, stage: r.stage, stock: displayStock(r), aisle: exactAisle(r.aisle) ? r.aisle : "", at: r.observedAt, score: r.score, clue: r.clue, why: r.clues.join(", "), unit: r.unit || "", link: r.link || "" })) };
}
async function sendToSite(open) {
  // The desktop program publishes the owner's own phone page instead.
  if (globalThis.pennyscopeApp) return globalThis.pennyscopeApp.call("phonePublish", await siteExport());
  const { siteUrl } = await getSettings();
  if (!siteUrl) return { ok: false, reason: "Add your PennyScope site address in Settings first." };
  const tabs = await chrome.tabs.query({ url: siteUrl + "*" }).catch(() => []);
  let tab = tabs.find(t => t.status === "complete" && !t.discarded) || tabs[0];
  if (!tab && !open) return { ok: false, reason: "Site tab is not open." };
  if (!tab) tab = await chrome.tabs.create({ url: siteUrl, active: true });
  for (let i = 0; i < 40 && (await chrome.tabs.get(tab.id)).status !== "complete"; i++) await sleep(500);
  try {
    const payload = await siteExport();
    const res = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: deliverInPage, args: [payload, new URL(siteUrl).origin] });
    const out = (res[0] && res[0].result) || { ok: false, error: "No response from the site." };
    return out.ok ? { ok: true, rows: payload.rows.length } : { ok: false, reason: out.error };
  } catch (e) { return { ok: false, reason: "Allow access to the site in Settings, then try again." }; }
}

chrome.runtime.onInstalled.addListener(async () => {
  if (!(await metaGet("pennyLists", null))) await metaSet("pennyLists", mergeLists([], STARTER).list);
  await scheduleAlarms();
  await updateBadge();
  await setProgress("PennyScope scanner is installed and scheduled. Open the dashboard to check your stores.", "idle");
});

// Runs one or more scans back to back. Only one scan is ever active. If Home
// Depot is being held after a block, Lowe's still gets its turn.
async function runScans(types, trigger) {
  const [first, ...rest] = types;
  for (const type of rest) await queueRun(type);
  await handleScheduled(first, trigger);
  if (rest.length) await drainQueue();
}

async function handleScheduled(type, trigger) {
  if (type.startsWith("lowes")) { await runLowes(trigger, type === "lowes-deep"); return; }
  const ck = await loadCheckpoint();
  if (ck && ck.status === "blocked") {
    // Never overwrite a blocked checkpoint with a fresh run. That would
    // rescan completed stores and lose the resume point. The blocked
    // scan stays first in line until Cooper resumes or clears it.
    const retry = (await getSettings()).autoResume ? resumeAt(ck) : null;
    if (retry && Date.now() >= retry && await maybeResume(trigger)) return;
    await setProgress("Scheduled " + type + " scan held: a blocked " + ck.type + " scan is waiting. " +
      (retry ? "It retries by itself after " + new Date(retry).toLocaleString() + "." : "Resume it or clear the checkpoint in the dashboard."), "blocked");
    if (!retry) await notifyOnceBlocked("PennyScope has a blocked scan waiting. Resume it or clear the checkpoint in the dashboard.", "checkpoint-held");
    return;
  }
  if (ck && ck.status !== "finished") {
    await queueRun(type);
    const resumed = await maybeResume(trigger);
    if (!resumed && !running) launch(drainQueue());
    return;
  }
  await startRun(type, trigger);
}

chrome.runtime.onStartup.addListener(async () => {
  // Check for alarms that came due while Chrome was closed BEFORE
  // rescheduling, or rescheduling overwrites the missed alarm and the
  // catch-up run never happens.
  const existing = await chrome.alarms.getAll().catch(() => []);
  const missed = missedScans(existing, await getSettings());
  await scheduleAlarms();
  await updateBadge();
  setTimeout(() => {
    launch((async () => {
      const resumed = await maybeResume("startup");
      if (!missed.length) return;
      if (resumed) { for (const type of missed) await queueRun(type); return; }
      await setProgress("PennyScope was closed when a scan was due. Running it now.");
      await runScans(missed, "missed-alarm");
    })());
  }, 15000);
});

chrome.alarms.onAlarm.addListener(async alarm => {
  if(alarm.name==="mac-requests"){
    const settings=await getSettings();
    if(!settings.macSync||!settings.remoteScans) return;
    const ck=await loadCheckpoint();
    const busy=!!(preparing||running||macSyncing||(ck&&ck.status!=="finished"));
    if(!busy) preparing=true;
    let reply;
    try{reply=await trackerCall("monitor",{action:"poll",busy});}
    catch{return;}
    finally{if(!busy) preparing=false;}
    if(!busy && reply.run) launch(startRun(reply.run.mode,"site",null,reply.run));
    return;
  }
  if (alarm.name === "watchdog") {
    // Chrome can stop an idle worker mid-scan. Pick the work up again.
    if (running || preparing) return;
    launch((async () => {
      if (await maybeResume("watchdog")) return;
      const ck = await loadCheckpoint(), queued = (await chrome.storage.local.get(QUEUE_KEY))[QUEUE_KEY] || [];
      const ready = ck && ck.status !== "finished" ? queued.some(t => t.startsWith("lowes")) : queued.length;
      if (ready) await drainQueue(); else await maybeResumeLowes();
    })());
    return;
  }
  const entry = entryOf(await getSettings(), alarm.name);
  await scheduleAlarms();
  if (entry && entry.on) await runScans(scansIn(entry.what), "alarm");
});

chrome.notifications.onClicked.addListener(async id => {
  chrome.notifications.clear(id);
  await openDashboard();
});

chrome.action.onClicked.addListener(async () => {
  // Popup is set in the manifest, so this rarely fires. Kept as a fallback.
  await openDashboard();
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg.action === "getStatus") {
        const settings = await getSettings();
        const ck = await loadCheckpoint();
        const alarms = await chrome.alarms.getAll();
        const runs = await dbGetAll("runs");
        const hot = await loadHot();
        const { catalog, mapped } = await loadCatalogAndMap();
        const unseen = await updateBadge();
        const got = await chrome.storage.local.get([STATUS_KEY, PAUSE_KEY, QUEUE_KEY, MAC_SYNC_KEY]);
        sendResponse({
          ok: true, running, progress: got[STATUS_KEY] || progress, paused: !!got[PAUSE_KEY],
          macSync: got[MAC_SYNC_KEY] || null, settings, checkpoint: ck ? { ...ck, skus: undefined } : null,
          alarms: alarms.map(a => ({ name: a.name, label: a.name.startsWith(ALARM) ? SCAN_TYPES[(entryOf(settings, a.name) || {}).what] || "" : "", when: new Date(a.scheduledTime).toISOString() })),
          lastRun: runs.sort((a, b) => String(b.finishedAt).localeCompare(String(a.finishedAt)))[0] || null,
          catalogCount: catalog.length, mappedCount: catalog.filter(s => mapped[s]).length,
          hotCount: Object.keys(hot).length, unseen, queue: got[QUEUE_KEY] || [], lowesPlan: await lowesPlan()
        });
      } else if (msg.action === "syncMac") {
        launch(syncMac(!!msg.all));
        sendResponse({ ok:true, started:true });
      } else if (msg.action === "runNow") {
        const type = ["deep", "morning", "watch", "discovery", "clearance", "lowes", "lowes-deep", "deep-both", "both"].includes(msg.type) ? msg.type : "watch";
        const ck = await loadCheckpoint();
        if (type === "lowes" || type === "lowes-deep") {
          launch(runLowes("manual", type === "lowes-deep"));
          sendResponse({ ok: true, queued: running });
        } else if (scansIn(type).length > 1) {
          const [first, second] = scansIn(type);
          await queueRun(second);
          if (ck && ck.status !== "finished" && !running) {
            // The held Home Depot scan keeps its place. Lowe's does not have to wait for it.
            launch(drainQueue());
            sendResponse({ ok: true, held: true });
          } else { launch(startRun(first, "manual")); sendResponse({ ok: true, queued: running }); }
        } else if (ck && ck.status !== "finished" && !running) {
          await setProgress("An unfinished " + ck.type + " scan checkpoint exists (" +
            ck.completedStores.length + "/" + ck.stores.length + " stores done). Resume it, or clear the checkpoint, before starting a " + type + " scan.", "blocked");
          sendResponse({ ok: false, reason: "checkpoint exists" });
        } else {
          launch(startRun(type, "manual"));
          sendResponse({ ok: true, queued: running });
        }
      } else if (msg.action === "resume") {
        const ck = await loadCheckpoint();
        if (ck && ck.status !== "finished") {
          launch(startRun(ck.type, "manual", ck));
          sendResponse({ ok: true });
        } else {
          sendResponse({ ok: false, reason: "no checkpoint" });
        }
      } else if (msg.action === "lowesPage") {
        sendResponse(await harvestLowes(msg.page, sender));
      } else if (msg.action === "itemInfo") {
        const lowes = msg.retailer === "lowes";
        const rows = (await dbGetAll("state")).filter(r => (r.retailer === "lowes") === lowes && r.status !== "AISLEBAY" && (r.itemId === String(msg.id) || r.sku === String(msg.id)))
          .sort((a, b) => String(b.observedAt).localeCompare(String(a.observedAt))).slice(0, 12);
        const names = { ...STORE_NAME, ...(await storeNames()) };
        const listed = (await metaGet("pennyLists", [])).find(e => (e.retailer === "lowes") === lowes && rows.some(r => r.sku === e.id));
        sendResponse({ ok: true, listed: listed ? { day: listed.day, cents: listed.cents } : null,
          rows: rows.map(r => ({ store: names[r.store] || r.store, stage: stageOf(r), price: r.price, clearance: r.clearance, pct: pctOff(r), stock: displayStock(r), aisle: exactAisle(r.aisle) ? r.aisle : "", at: r.observedAt })) });
      } else if (msg.action === "sendToSite") {
        sendResponse(await sendToSite(true));
      } else if (msg.action === "siteExport") {
        sendResponse({ ok: true, data: await siteExport() });
      } else if (msg.action === "feedback") {
        const key = msg.store + "|" + msg.sku;
        if (!["confirmed", "rang_normal", "not_found"].includes(msg.type)) await dbDelete("feedback", key);
        else await dbPut("feedback", { key, store: String(msg.store), sku: String(msg.sku), type: msg.type, at: new Date().toISOString() });
        sendResponse({ ok: true });
      } else if (msg.action === "pause") {
        // Pause never opens a tab. It flags the existing Home Depot tabs.
        const tabs = await chrome.tabs.query({ url: "https://www.homedepot.com/*" });
        for (const t of tabs) await setPauseFlag(t.id, true);
        if (!tabs.length) await chrome.storage.local.set({ [PAUSE_KEY]: true });
        await setProgress("Pause requested. The scan pauses between chunks.", "paused");
        sendResponse({ ok: true });
      } else if (msg.action === "unpause") {
        const tabs = await chrome.tabs.query({ url: "https://www.homedepot.com/*" });
        for (const t of tabs) await setPauseFlag(t.id, false);
        if (!tabs.length) await chrome.storage.local.set({ [PAUSE_KEY]: false });
        sendResponse({ ok: true });
      } else if (msg.action === "settingsChanged") {
        const plan = await scheduleAlarms();
        sendResponse({ ok: true, plan: plan.map(p => ({ alarm: p.alarm, label: SCAN_TYPES[p.type], when: p.when.toISOString() })) });
      } else if (msg.action === "markSeen") {
        const finds = await dbGetAll("finds");
        const unseen = finds.filter(f => !f.seen).map(f => ({ ...f, seen: true }));
        if (unseen.length) await dbPutMany("finds", unseen);
        await updateBadge();
        sendResponse({ ok: true, marked: unseen.length });
      } else if (msg.action === "openDashboard") {
        await openDashboard();
        sendResponse({ ok: true });
      } else if (msg.action === "clearCheckpoint") {
        await chrome.storage.local.remove([CHECKPOINT_KEY, QUEUE_KEY]);
        await setProgress("Checkpoint cleared. The next scheduled or manual scan starts fresh. Completed-store state is kept, so nothing re-alerts.", "idle");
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
