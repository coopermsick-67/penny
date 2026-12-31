// PennyTool v6 Monitor service worker.
// Active monitoring with chrome.alarms. Scans run in Cooper's signed-in
// homedepot.com tab using the same request method as PennyTool v5.
// No server, no bot-detection bypass, no messages to Muse or Roman.
// Genuinely new finds only: notification, badge, optional CSV download.
// Zero-new runs stay silent.

import {combinePlan,selectTargets,collectResults,discoveryQueries,localStores,skuOK} from "./discovery.js";
import {trackerCall} from "./bridge.js";
import { TRACKER_ORIGIN, syncRows, transferRows, uploadBatchInPage } from "./mac-sync.js";
import { CATALOG_SKUS, ITEMID_MAP, STORES, STORE_NAME } from "./catalog.js";
import {
  classifyTransition, enteredClearance, isHotRow, hotReason,
  stageOf, categoryOf, scoreRows, rowsToCsv, notificationSummary, schedulePlan,
  mergeCatalog, exactAisle, num, sanitizeSettings, storeHasPricedState,
  staleBaselineDays, overdueAlarm, enqueueRun, dequeueRun, pruneSelection
} from "./core.js";
import { dbGetAll, dbPut, dbPutMany, dbPutManyMulti, dbDeleteMany, metaGet, metaSet, stateMap, feedbackMap } from "./db.js";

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

async function drainQueue() {
  if (running) return;
  const ck = await loadCheckpoint();
  if (ck && ck.status !== "finished") return;
  const got = await chrome.storage.local.get(QUEUE_KEY);
  const { type, rest } = dequeueRun(got[QUEUE_KEY] || []);
  if (!type) return;
  await chrome.storage.local.set({ [QUEUE_KEY]: rest });
  await setProgress("Running queued " + type + " scan that came due during the last scan.");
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
  const plan = schedulePlan(settings, new Date());
  // Create first, clear disabled after. Clearing first leaves a window
  // with no alarms at all if the service worker dies in between.
  for (const item of plan) {
    chrome.alarms.create(item.alarm, { when: item.when.getTime() });
  }
  for (const name of ["deep-sun", "deep-mon", "morning", "watch"]) {
    if (!plan.some(item => item.alarm === name)) await chrome.alarms.clear(name);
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
    title: "PennyTool Monitor stopped",
    message: reason + " Open the dashboard for details. No retry until you resume or the next schedule."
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
    await setProgress("Paused. Hit Resume in PennyTool to continue.", "paused");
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
          try { localStorage.setItem("pennytool_progress", "PAUSED at store " + store + " - hit Resume in PennyTool"); } catch (e) { /* progress only */ }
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
  const rank = { cent: 90, penny: 80, price_gone: 70, dollar: 65, "90": 60, "75": 50 };
  let p = rank[stageOf(row)] || 30;
  p += Math.min(20, Math.floor((num(row.price) || 0) / 25));
  const cat = categoryOf(row.name);
  if (cat === "faucet" || cat === "light") p += 5;
  return p;
}

async function applyStoreRows(rows, runId, prevMap, hot, feedback, baselineStore = false) {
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
      transition: transition.type
    };
    prevMap[key] = stateRow;
    changed.push(stateRow);
    if (transition.isNew) {
      // Baseline store: first sighting, not genuinely new. Record it for
      // the dashboard New list, mark seen, and keep it out of alerts.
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
  finds = finds.filter(f => !f.baseline);
  if (!finds.length) return;
  await updateBadge();
  if (settings.notifications) {
    const summary = notificationSummary(finds, STORE_NAME, opts);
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
      else if(settings.areaMode==="site"&&!ck) throw Error("Open MAC and sign in or select a local ZIP in Settings.");
    }
  }
  if(ck) skus=ck.skus;
  else {
    const area=request||settings.areaMode==="site"&&plan ? plan.stores :
      settings.areaMode==="manual"?STORES.filter(x=>settings.enabledStores.includes(x.id)):await localStores(zip,radius);
    const stores=area.filter(s=>!request||request.scope.includes(s.id)).map(x=>x.id);
    if(request&&stores.length!==request.scope.length) throw Error("Requested stores changed.");
    const scope=type==="discovery"?"discovery":type==="watch"||type==="morning"&&settings.morningScope==="hot"?"hot":"full";
    const rotation=await metaGet("rotation",0);
    const selection=selectTargets({catalog,mapped,hot,targets,focus:scope==="discovery",limit:scope==="discovery"?240:settings.watchCap,offset:rotation});
    skus=scope==="full"?catalog:[...new Set([...selection.picks,...selection.due.slice(0,40)])];
    if(scope!=="full") await metaSet("rotation",selection.next);
    skus=skus.filter(k=>!blocked.has(k));
    ck={id:request?.id||"run-"+Date.now(),type,trigger,scope,startedAt:new Date().toISOString(),stores,completedStores:[],
      skus,skuCount:skus.length,status:"running",findsCount:0,connected:settings.macSync,
      zip:request?.zip||(settings.areaMode==="manual"?"":plan?.zip||zip),radius:request?.radius||plan?.radius||radius};
  }
  await report(ck,"running","Preparing scan");
  if (!ck.stores.length) {
    await setProgress("No stores enabled. Turn stores on in Settings.", "idle");
    return { ok: false, reason: "no stores" };
  }
  if (!skus.length) {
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
      const lastFinished = runs.filter(r => r.status === "finished")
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
      await notifyOnceBlocked("PennyTool could not read the Home Depot tab. Open homedepot.com, then Resume.", "tab-unreadable");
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
    if (!ck.lookupDone) {
      const prioritySkus = new Set(Object.keys(hot));
      for (const r of Object.values(prevMapEarly)) {
        if (exactAisle(r.aisle)) prioritySkus.add(r.sku);
      }
      const learn=settings.discovery && ck.type!=="watch";
      const queries=discoveryQueries({cap:learn?lookupCap:0,cursor:await metaGet("topicOffset",0),
        custom:settings.topics.split(/[,\n]/).map(x=>x.trim()).filter(x=>/[a-z]/i.test(x)).slice(0,20),pending:plan?.pending||[]});
      const lookup=await lookupUnmapped(tab.id,skus,mapped,lookupCap,ck.stores[0],prioritySkus,queries.keywords,learn);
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
    const expectedPriced = skus.filter(s => mapped[s]).length;
    const minPriced = expectedPriced > 20 ? Math.floor(expectedPriced * 0.5) : 0;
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
      await setProgress("Scanning " + (STORE_NAME[store] || store) + " #" + store +
        " (" + idx + "/" + ck.stores.length + "), " + skus.length + " SKUs.");
      const poll = setInterval(async () => {
        try {
          const r = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: () => localStorage.getItem("pennytool_progress")
          });
          if (r[0] && r[0].result) await setProgress(r[0].result);
        } catch (e) { /* tab busy */ }
      }, 3000);
      let result = null;
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          result = await runOneStore(tab.id, store, skus, mapped, settings.concurrency, aisleMode, idx, ck.stores.length, knownAisleByStore[store] || []);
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
        await notifyOnceBlocked("PennyTool scan error at store " + store + ". Check the Home Depot tab, then Resume.", "scan-error");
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
          ". Completed stores are saved, this store stays pending. Wait 15 to 30 min, then Resume.", "blocked");
        if (allFinds.length) await announceFinds(allFinds, settings, announceOpts);
        return { ok: false, reason: "blocked" };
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

      const finds = await applyStoreRows(result.rows, ck.id, prevMap, hot, feedback, baselineStores.has(store));
      allFinds.push(...finds);
      ck.rows=(ck.rows||0)+priced;
      ck.gaps=(ck.gaps||0)+(result.stats?.failedChunks||0)+Math.max(0,expectedPriced-priced);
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
  await scheduleAlarms();
  await updateBadge();
  await setProgress("PennyTool v6 Monitor installed. Monitoring is scheduled. Open the dashboard to check settings.", "idle");
});

async function handleScheduled(type, trigger) {
  const ck = await loadCheckpoint();
  if (ck && ck.status === "blocked") {
    // Never overwrite a blocked checkpoint with a fresh run. That would
    // rescan completed stores and lose the resume point. The blocked
    // scan stays first in line until Cooper resumes or clears it.
    await setProgress("Scheduled " + type + " scan held: a blocked " + ck.type +
      " scan is waiting. Resume it or clear the checkpoint in the dashboard.", "blocked");
    await notifyOnceBlocked("PennyTool has a blocked scan waiting. Resume it or clear the checkpoint in the dashboard.", "checkpoint-held");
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
  const missed = overdueAlarm(existing);
  await scheduleAlarms();
  await updateBadge();
  setTimeout(() => {
    launch((async () => {
      const resumed = await maybeResume("startup");
      if (!resumed && missed) {
        await setProgress("Chrome was closed for the scheduled " + missed.type + " scan. Running it now as catch-up.");
        await handleScheduled(missed.type, "missed-alarm");
      } else if (missed && missed.type !== "watch") {
        await queueRun(missed.type);
      }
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
  const typeByAlarm = { "deep-sun": "deep", "deep-mon": "deep", "morning": "morning", "watch": "watch" };
  const type = typeByAlarm[alarm.name];
  await scheduleAlarms();
  if (!type) return;
  await handleScheduled(type, "alarm");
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
          alarms: alarms.map(a => ({ name: a.name, when: new Date(a.scheduledTime).toISOString() })),
          lastRun: runs.sort((a, b) => String(b.finishedAt).localeCompare(String(a.finishedAt)))[0] || null,
          catalogCount: catalog.length, mappedCount: catalog.filter(s => mapped[s]).length,
          hotCount: Object.keys(hot).length, unseen, queue: got[QUEUE_KEY] || []
        });
      } else if (msg.action === "syncMac") {
        launch(syncMac(!!msg.all));
        sendResponse({ ok:true, started:true });
      } else if (msg.action === "runNow") {
        const type = ["deep", "morning", "watch","discovery"].includes(msg.type) ? msg.type : "watch";
        const ck = await loadCheckpoint();
        if (ck && ck.status !== "finished" && !running) {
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
        sendResponse({ ok: true, plan: plan.map(p => ({ alarm: p.alarm, when: p.when.toISOString() })) });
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
