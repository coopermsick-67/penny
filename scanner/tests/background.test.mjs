// Integration test for the service worker with mocked Chrome APIs and
// IndexedDB. Proves baseline suppression, silent refresh, and alert on
// a genuine change, without a live homedepot.com session.
import test from "node:test";
import assert from "node:assert/strict";

// Fake IndexedDB, just enough for db.js.
const stores = {};
let dbCreated = false;
function makeRequest(result) {
  const req = {};
  queueMicrotask(() => { req.result = result; if (req.onsuccess) req.onsuccess(); });
  return req;
}
const fakeDb = {
  objectStoreNames: { contains: name => !!stores[name] },
  createObjectStore(name, opts) {
    stores[name] = { opts, rows: new Map(), nextId: 1 };
    return {};
  },
  transaction(names) {
    const tx = {
      objectStore(name) {
        const store = stores[name];
        return {
          put(value) {
            const v = JSON.parse(JSON.stringify(value));
            let key = v[store.opts.keyPath];
            if (key == null && store.opts.autoIncrement) {
              key = store.nextId++;
              v[store.opts.keyPath] = key;
            }
            store.rows.set(key, v);
            return makeRequest(key);
          },
          get(key) {
            const v = store.rows.get(key);
            return makeRequest(v ? JSON.parse(JSON.stringify(v)) : undefined);
          },
          getAll() {
            return makeRequest([...store.rows.values()].map(v => JSON.parse(JSON.stringify(v))));
          },
          delete(key) {
            store.rows.delete(key);
            return makeRequest(undefined);
          }
        };
      },
      close() {}
    };
    setTimeout(() => { if (tx.oncomplete) tx.oncomplete(); }, 0);
    return tx;
  },
  close() {}
};
globalThis.indexedDB = {
  open() {
    const req = {};
    queueMicrotask(() => {
      req.result = fakeDb;
      if (!dbCreated) {
        dbCreated = true;
        if (req.onupgradeneeded) req.onupgradeneeded();
      }
      if (req.onsuccess) req.onsuccess();
    });
    return req;
  }
};

// Mocked Chrome APIs.
const storageData = {
  pennytool_v6_settings: {
    enabledStores: ["3844"], morningLookupCap: 0, deepLookupCap: 0, watchLookupCap: 0,
    notifications: true, autoDownload: true, macSync: false, concurrency: 4
  }
};
const notifications = [];
const downloads = [];
const alarms = new Map();
const listeners = {};
let scenarioRows = [];
let macTab = false, macSignedIn = true, sentBatches = [];

const files = await import("node:fs/promises");
globalThis.fetch = async url => ({ json: async () => JSON.parse(await files.readFile(new URL("../" + String(url).split("/").pop(), import.meta.url), "utf8")) });
globalThis.chrome = {
  storage: { local: {
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const k of list) if (k in storageData) out[k] = storageData[k];
      return out;
    },
    async set(obj) { Object.assign(storageData, obj); },
    async remove(keys) { for (const k of [].concat(keys)) delete storageData[k]; }
  } },
  alarms: {
    create(name, info) { alarms.set(name, { name, scheduledTime: info.when || Date.now() + (info.periodInMinutes || 1) * 60000 }); },
    async clear(name) { alarms.delete(name); },
    async getAll() { return [...alarms.values()]; },
    onAlarm: { addListener(fn) { listeners.alarm = fn; } }
  },
  tabs: {
    async query(query) { if (query?.url?.includes("chatgpt.site")) return macTab ? [{id:9,status:"complete",discarded:false}] : []; return [{ id: 1, active: true, status: "complete", discarded: false, windowId: 1 }]; },
    async create() { return { id: 2, status: "complete", discarded: false }; },
    async get(id) { return { id, status: "complete", discarded: false, url: id === 9 ? (macSignedIn ? "https://mac-penny-intelligence-v8.coopdogg67.chatgpt.site/" : "https://auth.example/login") : "https://www.homedepot.com/" }; },
    async update() {},
    async reload() {}
  },
  windows: { async update() {} },
  notifications: {
    create(id, opts) { notifications.push({ id, ...opts }); },
    clear() {},
    onClicked: { addListener(fn) { listeners.notification = fn; } }
  },
  downloads: { async download(opts) { downloads.push(opts); return 1; } },
  action: {
    async setBadgeText() {},
    async setBadgeBackgroundColor() {},
    onClicked: { addListener() {} }
  },
  runtime: {
    getURL: path => "chrome-extension://test/" + path,
    getPlatformInfo(cb) { cb({}); },
    onInstalled: { addListener(fn) { listeners.installed = fn; } },
    onStartup: { addListener(fn) { listeners.startup = fn; } },
    onMessage: { addListener(fn) { listeners.message = fn; } }
  },
  scripting: {
    async executeScript({ func, target, args }) {
      if (target?.tabId === 9) { sentBatches.push(args[0]); return [{result:{ok:true,data:{observed:args[0].length,added:0,issues:[]}}}]; }
      const src = String(func);
      if (src.includes("signInVisible")) return [{ result: { signInVisible: false, accountVisible: true } }];
      if (src.includes("mediaPriceInventory")) {
        return [{ result: { rows: scenarioRows, useRich: true,
          stats: { priceChunks: 120, priceChunksOk: 120, priceChunksHttpOk: 120, blocked: "", failedChunks: 0 } } }];
      }
      if (src.includes("searchModel")) return [{ result: { out: [], blocked: "" } }];
      return [{ result: "" }];
    }
  }
};

const { syncMac, lowesPace, siteExport } = await import("../background.js");
const { readFileSync } = await import("node:fs");
const live = JSON.parse(readFileSync(new URL("./clearance-3844.json", import.meta.url)));
const { dbGetAll } = await import("../db.js");

function sendMessage(msg) {
  return new Promise(resolve => listeners.message(msg, {}, resolve));
}
async function waitForRuns(count) {
  for (let i = 0; i < 200; i++) {
    const runs = await dbGetAll("runs");
    if (runs.length >= count) return runs;
    await new Promise(r => setTimeout(r, 25));
  }
  throw new Error("timed out waiting for " + count + " runs");
}

const pennyRow = { store: "3844", sku: "1010206761", itemId: "123456789", name: "Moen Doherty Faucet",
  price: 135.38, clearance: null, status: "CLEARANCE", penny: true, aisle: "37/014",
  stockQty: 2, pickupQty: 2, stockSource: "pickup_anchor", availability: "in_stock",
  deliveryFulfillable: true, pickupFulfillable: true,
  observedAt: new Date().toISOString(), source: "test" };

test("baseline first scan records finds with no alert, refresh stays silent, cent upgrade alerts", async () => {
  scenarioRows = [pennyRow];
  let res = await sendMessage({ action: "runNow", type: "morning" });
  assert.equal(res.ok, true);
  let runs = await waitForRuns(1);
  await idle();
  assert.equal(runs[0].status, "finished");
  assert.equal(runs[0].findsCount, 0);
  assert.equal(runs[0].baselineFindsCount, 1);
  assert.equal(notifications.length, 0);
  assert.equal(downloads.length, 0);
  let finds = await dbGetAll("finds");
  assert.equal(finds.length, 1);
  assert.equal(finds[0].baseline, true);
  assert.equal(finds[0].seen, true);

  // Same penny fingerprint again: refreshed row, no alert, no new find.
  res = await sendMessage({ action: "runNow", type: "morning" });
  assert.equal(res.ok, true);
  runs = await waitForRuns(2);
  await idle();
  assert.equal(runs.length, 2);
  finds = await dbGetAll("finds");
  assert.equal(finds.length, 1);
  assert.equal(notifications.length, 0);

  // Penny fingerprint becomes 1 cent reported: genuinely new, alerts.
  scenarioRows = [{ ...pennyRow, penny: false, clearance: 0.01, observedAt: new Date().toISOString() }];
  res = await sendMessage({ action: "runNow", type: "morning" });
  assert.equal(res.ok, true);
  runs = await waitForRuns(3);
  finds = await dbGetAll("finds");
  assert.equal(finds.length, 2);
  assert.equal(finds[1].transition, "new_cent");
  assert.equal(finds[1].seen, false);
  await idle();
  assert.equal(notifications.length, 1);
  assert.match(notifications[0].title, /1 new penny listing/);
  assert.equal(downloads.length, 1);
  assert.match(downloads[0].filename, /^penny_new_morning_\d{8}-\d{6}\.csv$/);
});

test("scheduled alarm never overwrites a blocked checkpoint", async () => {
  storageData.pennytool_v6_checkpoint = {
    id: "run-blocked", type: "deep", trigger: "alarm", scope: "full",
    startedAt: new Date().toISOString(), stores: ["3844"], completedStores: [],
    skus: ["1010206761"], skuCount: 1, status: "blocked", findsCount: 0,
    heartbeat: new Date().toISOString()
  };
  await idle();
  const runsBefore = (await dbGetAll("runs")).length;
  await listeners.alarm({ name: "morning" });
  assert.equal(storageData.pennytool_v6_checkpoint.id, "run-blocked");
  assert.equal(storageData.pennytool_v6_checkpoint.status, "blocked");
  assert.equal((await dbGetAll("runs")).length, runsBefore);
  const res = await sendMessage({ action: "runNow", type: "watch" });
  assert.equal(res.ok, false);
  assert.equal(res.reason, "checkpoint exists");
  const cleared = await sendMessage({ action: "clearCheckpoint" });
  assert.equal(cleared.ok, true);
  assert.equal(storageData.pennytool_v6_checkpoint, undefined);
});


test("MAC sync transfers saved rows and blocks signed-out site tabs", async () => {
  macTab = true; macSignedIn = true; sentBatches = [];
  let result = await syncMac(false);
  assert.equal(result.ok,true);
  assert.equal(result.processed,1);
  assert.equal(sentBatches.length,1);
  assert.equal(sentBatches[0][0].sku,pennyRow.sku);
  assert.equal(sentBatches[0][0].observedAt,scenarioRows[0].observedAt);
  assert.equal(storageData.pennytool_v6_mac_sync.state,'done');
  macSignedIn = false; sentBatches = [];
  result = await syncMac(false);
  assert.equal(result.ok,false);
  assert.match(result.reason,/sign in/i);
  assert.equal(sentBatches.length,0);
  assert.equal(storageData.pennytool_v6_mac_sync.state,'error');
});

test("Phone request brings new product into the same scan and sends catalog and observations",async()=>{
 macSignedIn=true;macTab=true;
 const old=chrome.scripting.executeScript;
 storageData.pennytool_v6_settings={macSync:true,remoteScans:true,areaMode:"site",morningLookupCap:6,autoDownload:false,notifications:false};
 let completed=false,scanned=false,synced=false;
 const sku="1000012345",itemId="345000001";
 chrome.scripting.executeScript=async opts=>{
   const {target,func,args}=opts;
   if(target.tabId===9){
     let data={};
     if(args[0]==="monitor-plan")data={version:1,zip:"45150",radius:50,stores:[{id:"3844",name:"Milford"}],catalog:[],targets:[],pending:[]};
     else if(args[0]==="monitor"){
       if(args[1].action==="poll")data={run:{id:"qa-unique",mode:"discovery",scope:["3844"],zip:"45150",radius:50}};
       if(args[1].state==="partial"||args[1].state==="complete")completed=true;
     }else{
       synced=args[0].some(r=>r.sku===sku&&!r.store)&&args[0].some(r=>r.sku===sku&&r.store==="3844");
       data={added:1,observed:1,issues:[]};
     }
     return [{result:{ok:true,data}}];
   }
   if(String(func).includes("searchModel"))return [{result:{out:[{sku:"lights",products:[{storeSku:sku,itemId,name:"Fixture"}]}]}}];
   if(String(func).includes("mediaPriceInventory")){
     scanned=args[1].includes(sku)&&args[2][sku]===itemId;
     scenarioRows=[{...pennyRow,sku,itemId}];
   }
   return old(opts);
 };
 try{
   await listeners.alarm({name:"mac-requests"});
   for(let i=0;i<120&&!completed;i++)await new Promise(r=>setTimeout(r,20));
   assert.ok(scanned);assert.ok(synced);assert.ok(completed);
 }finally{chrome.scripting.executeScript=old;}
});

async function until(fn, label) {
  for (let i = 0; i < 400; i++) { const v = await fn(); if (v) return v; await new Promise(r => setTimeout(r, 20)); }
  throw new Error("timed out: " + label);
}
const latest = async (type, n) => until(async () => { const r = (await dbGetAll("runs")).filter(x => x.type === type); return r.length >= n && r[r.length - 1]; }, type + " run " + n);
const idle = () => until(async () => { const s = await sendMessage({ action: "getStatus" }); assert.ok(s.ok, s.reason); return !s.running; }, "idle");

test("clearance sweep: quiet baseline, then a find when a marked-down item leaves the list", async () => {
  await idle();
  storageData.pennytool_v6_settings = { settingsVersion: 7, areaMode: "manual", enabledStores: ["3812"], macSync: false, autoDownload: false, notifications: true };
  const old = chrome.scripting.executeScript;
  let products = live.products.slice(0, 20), direct = [], blocked = "", askedFor = [];
  chrome.scripting.executeScript = async opts => {
    const src = String(opts.func);
    if (src.includes("stopAbove")) return [{ result: blocked ? { products: [], blocked } : { products, total: products.length, dimensions: [], error: "" } }];
    if (src.includes("mediaPriceInventory")) { askedFor = opts.args[1]; return [{ result: { rows: direct, stats: { failedChunks: 0 } } }]; }
    return old(opts);
  };
  try {
    notifications.length = 0;
    await sendMessage({ action: "runNow", type: "clearance" });
    let run = await latest("clearance", 1);
    assert.equal(run.status, "finished"); assert.equal(run.swept, 20); assert.equal(run.findsCount, 0);
    assert.equal(notifications.length, 0);
    assert.ok(askedFor.includes("977115"));                 // 75% off gets a direct check
    assert.equal(storageData.pennytool_imported_map_v3["1015475504"], "341370940"); // learned, never typed in

    await idle();
    products = products.filter(p => p.identifiers.storeSkuNumber !== "977115");
    direct = [{ retailer: "homedepot", store: "3812", sku: "977115", itemId: "1", name: "Gone item", price: 139, clearance: null, status: "NA", penny: false,
      stockQty: 4, pickupQty: 4, availability: "in_stock", stockLocationId: "3812", stockSource: "pickup_anchor", observedAt: new Date().toISOString(), source: "test" }];
    await sendMessage({ action: "runNow", type: "clearance" });
    run = await latest("clearance", 2);
    assert.equal(run.findsCount, 1);
    const find = (await dbGetAll("finds")).find(f => f.runId === run.id);
    assert.equal(find.transition, "left_list"); assert.match(find.transitionReason, /\$34\.65, 75% off/);
    await idle();
    assert.equal(notifications.length, 1);

    // A refusal stops the scan and keeps the place. Time alone resumes it.
    await idle();
    blocked = "HTTP 403"; direct = [];
    await sendMessage({ action: "runNow", type: "clearance" });
    run = await latest("clearance", 3);
    assert.equal(run.status, "blocked");
    await idle();
    await listeners.alarm({ name: "watchdog" });
    await new Promise(r => setTimeout(r, 60));
    assert.equal((await dbGetAll("runs")).filter(r => r.type === "clearance").length, 3);
    storageData.pennytool_v6_checkpoint.blockedAt -= 7 * 3600000;
    blocked = "";
    await listeners.alarm({ name: "watchdog" });
    await until(() => storageData.pennytool_v6_checkpoint.status === "finished", "auto resume");
    await idle();
    // The item is no longer listed anywhere, yet every later scan still follows it.
    assert.ok(askedFor.includes("977115"));
    const { siteExport } = await import("../background.js");
    const sent = (await siteExport()).rows.find(r => r.sku === "977115" && r.store === "3812");
    assert.equal(sent.stage, "left_list"); assert.ok(sent.clue >= 50); assert.match(sent.why, /was 75% off, 4 still on the shelf/);
  } finally { chrome.scripting.executeScript = old; await idle(); }
});

test("Lowe's scan: checks reported items, reads pages, alerts on 2 cents and stops when refused", async () => {
  await idle();
  Object.assign(lowesPace, { settle: 0, min: 0, spread: 0 });
  storageData.pennytool_v6_settings = { settingsVersion: 7, macSync: false, autoDownload: false, notifications: true, lowesPages: 2, lowesChecks: 1, schedule: [{ id: "lo", what: "lowes", days: [0, 1, 2, 3, 4, 5, 6], mode: "every", every: 6 }] };
  await listeners.installed();
  const old = chrome.scripting.executeScript, oldGet = chrome.tabs.get, oldUpdate = chrome.tabs.update, oldCreate = chrome.tabs.create;
  const visited = [], removed = [];
  let refuse = false;
  const entry = (id, n, now, was) => ({ product: { omniItemId: id, itemNumber: n, description: "Item " + n }, location: { price: { sellingPrice: now, wasPrice: was } } });
  chrome.tabs.create = async o => ({ id: 7, status: "complete", active: false, url: o.url });
  chrome.tabs.get = async id => id === 7 ? { id, status: "complete", active: false, url: "https://www.lowes.com/" } : oldGet(id);
  chrome.tabs.update = async (id, o) => { if (o.url) visited.push(o.url); };
  chrome.tabs.remove = async id => { removed.push(id); };
  chrome.scripting.executeScript = async opts => {
    if (!String(opts.func).includes("__PRELOADED_STATE__")) return old(opts);
    const url = visited[visited.length - 1];
    if (refuse) return [{ result: { title: "Access Denied", head: "" } }];
    const list = url.includes("515933") ? [entry("5000000001", "515933", 0.02, 19.98), entry("5000000002", "777777", 1, 2)] : [entry("5000000003", "645220", 5, 50), entry("5000000004", "645221", 5, null)];
    return [{ result: { title: "ok", head: "", cookieStore: "1664", cards: [], state: JSON.stringify({ itemList: list, pagination: { pageCount: 1 } }) } }];
  };
  try {
    notifications.length = 0;
    await sendMessage({ action: "runNow", type: "lowes" });
    const run = await latest("lowes", 1);
    assert.equal(run.status, "finished"); assert.deepEqual(run.stores, ["L1664"]); assert.equal(run.pages, 3);
    const rows = (await dbGetAll("state")).filter(r => r.retailer === "lowes");
    assert.deepEqual(rows.map(r => r.sku).sort(), ["515933", "645220"]);      // near matches and regular prices are left out
    assert.equal(rows.find(r => r.sku === "515933").stage, "cent");
    await until(() => notifications.length, "alert");
    assert.match(notifications[0].title, /penny listing/); assert.match(notifications[0].message, /Lowe's Milford/);
    assert.deepEqual(removed, [7]);
    const out = await siteExport();
    assert.ok(out.rows.some(r => r.r === "lowes" && r.sku === "515933" && r.now === 0.02)); assert.equal(out.lists.length, 9);
    await idle();
    refuse = true;
    await sendMessage({ action: "runNow", type: "lowes" });
    const stopped = await latest("lowes", 2);
    assert.equal(stopped.status, "blocked"); assert.equal(stopped.pages, 1);
    await idle();
    await listeners.alarm({ name: "scan:lo" });
    assert.equal((await dbGetAll("runs")).filter(r => r.type === "lowes").length, 2); // waits, no retry
  } finally { Object.assign(chrome.tabs, { get: oldGet, update: oldUpdate, create: oldCreate }); chrome.scripting.executeScript = old; }
});

test("Deep Lowe's scan: reads every store, never the same one twice, keeps its place after a refusal and lets due scans go first", async () => {
  await idle();
  Object.assign(lowesPace, { settle: 0, min: 0, spread: 0 });
  const { metaSet, metaGet } = await import("../db.js");
  const { DEFAULT_SOURCES, DEEP_SOURCES } = await import("../lowes.js");
  const sources = DEFAULT_SOURCES.length + DEEP_SOURCES.length;
  await metaSet("lowesHold", null);
  delete storageData.pennytool_v6_checkpoint; storageData.pennytool_v6_run_queue = [];
  const settings = { settingsVersion: 7, macSync: false, autoDownload: false, notifications: false, areaMode: "manual", enabledStores: ["3844"], lowesDeepChecks: 1, lowesDeepPages: 300 };
  storageData.pennytool_v6_settings = { ...settings, lowesStores: "1664, 1160, 2649" };
  const old = chrome.scripting.executeScript, saved = { get: chrome.tabs.get, update: chrome.tabs.update, create: chrome.tabs.create, remove: chrome.tabs.remove };
  let visited = [], store = "1664", refuseAfter = Infinity, stuck = "", onVisit = null;
  const entry = (id, n, now, was) => ({ product: { omniItemId: id, itemNumber: n, description: "Item " + n }, location: { price: { sellingPrice: now, wasPrice: was } } });
  chrome.tabs.create = async o => ({ id: 7, status: "complete", active: false, url: o.url });
  chrome.tabs.get = async id => id === 7 ? { id, status: "complete", active: false, url: "https://www.lowes.com/" } : saved.get(id);
  chrome.tabs.update = async (id, o) => { if (o.url) { visited.push(o.url); if (onVisit) await onVisit(o.url); } };
  chrome.tabs.remove = async () => {};
  chrome.scripting.executeScript = async opts => {
    const f = String(opts.func), url = visited[visited.length - 1] || "";
    if (f.includes("my store")) { const want = url.split("/").pop(); if (want === stuck) return [{ result: false }]; store = want; return [{ result: true }]; }
    if (!f.includes("__PRELOADED_STATE__")) return old(opts);
    if (visited.length > refuseAfter) return [{ result: { title: "Access Denied", head: "" } }];
    return [{ result: { title: "ok", head: "", cookieStore: store, cards: [], state: JSON.stringify({ itemList: [entry("5000000009", "645229", 5, 50)], pagination: { pageCount: 1 } }) } }];
  };
  const perStore = sources + 2; // the store page, one item check, every search once
  try {
    // A refusal in the second store stops everything and keeps the position.
    refuseAfter = perStore + 10;
    await sendMessage({ action: "runNow", type: "lowes-deep" });
    let run = await latest("lowes-deep", 1);
    assert.equal(run.status, "blocked"); assert.deepEqual(run.completedStores, ["L1664"]); assert.equal(visited.length, refuseAfter + 1);
    await idle();
    let plan = await metaGet("lowesDeepPlan");
    assert.equal(plan.status, "blocked"); assert.deepEqual(plan.done, ["1664"]); const at = plan.pages; assert.equal(at, 8);
    await listeners.alarm({ name: "watchdog" }); await idle();
    assert.equal(visited.length, refuseAfter + 1, "nothing is opened during the wait");
    // After the wait it carries on by itself, without repeating finished pages.
    refuseAfter = Infinity; visited = [];
    await metaSet("lowesHold", { until: Date.now() - 1, count: 1 });
    await listeners.alarm({ name: "watchdog" });
    run = await latest("lowes-deep", 2);
    assert.equal(run.status, "finished", run.reason); assert.deepEqual(run.completedStores, ["L1160", "L2649"]);
    assert.equal(visited.length, 1 + (sources - at) + perStore);
    await idle();
    assert.equal((await metaGet("lowesDeepPlan")).status, "finished");
    assert.deepEqual([...new Set((await dbGetAll("state")).filter(r => r.sku === "645229").map(r => r.store))].sort(), ["L1160", "L1664", "L2649"]);

    // A store that cannot be selected must not cause a second read of another store.
    visited = []; stuck = "1160"; store = "1664";
    await sendMessage({ action: "runNow", type: "lowes-deep" });
    run = await latest("lowes-deep", 3);
    assert.equal(run.status, "finished"); assert.deepEqual(run.completedStores, ["L1664", "L2649"]); assert.match(run.reason, /1160 could not be selected and was skipped/);
    assert.equal(visited.length, perStore * 2 + 2);
    await idle();

    // Another scan that comes due runs between two stores.
    visited = []; stuck = "";
    onVisit = async () => { if (visited.length === 5) storageData.pennytool_v6_run_queue = ["watch"]; };
    await sendMessage({ action: "runNow", type: "lowes-deep" });
    run = await latest("lowes-deep", 5);
    await idle();
    const order = (await dbGetAll("runs")).filter(r => r.startedAt >= run.startedAt || ["lowes-deep", "watch"].includes(r.type)).sort((a, b) => a.finishedAt.localeCompare(b.finishedAt)).map(r => r.type).slice(-3);
    assert.deepEqual(order, ["lowes-deep", "watch", "lowes-deep"]);
    assert.equal((await metaGet("lowesDeepPlan")).status, "finished");
    onVisit = null;

    // One button, both retailers.
    await sendMessage({ action: "runNow", type: "deep-both" });
    await latest("lowes-deep", 6); await idle();
    const last = (await dbGetAll("runs")).sort((a, b) => a.finishedAt.localeCompare(b.finishedAt)).slice(-2).map(r => r.type);
    assert.deepEqual(last, ["deep", "lowes-deep"]);
    // A scheduled entry for both stores runs each once, and an entry that is off does not run.
    const both = { id: "six", what: "both", days: [0, 1, 2, 3, 4, 5, 6], mode: "every", every: 6, start: "00:00" };
    storageData.pennytool_v6_settings = { ...settings, lowesPages: 1, lowesChecks: 0, schedule: [both, { ...both, id: "off", what: "lowes", on: false }] };
    const count = async () => (await dbGetAll("runs")).length;
    let before = await count();
    await listeners.alarm({ name: "scan:off" }); await idle(); assert.equal(await count(), before);
    assert.ok(alarms.has("scan:six") && !alarms.has("scan:off"));
    await listeners.alarm({ name: "scan:six" }); await until(async () => await count() >= before + 2, "both scans"); await idle();
    await new Promise(r => setTimeout(r, 300)); assert.equal(await count(), before + 2);
    const pair = (await dbGetAll("runs")).sort((a, b) => a.finishedAt.localeCompare(b.finishedAt)).slice(-2).map(r => r.type);
    assert.deepEqual(pair, ["clearance", "lowes"]);
    // Home Depot on hold does not keep the scheduled Lowe's scan from running.
    storageData.pennytool_v6_checkpoint = { ...storageData.pennytool_v6_checkpoint, status: "blocked", blockedAt: Date.now(), blockCount: 1 };
    before = await count();
    await listeners.alarm({ name: "scan:six" }); await until(async () => await count() >= before + 1, "Lowe's alone"); await idle();
    assert.equal((await dbGetAll("runs")).sort((a, b) => a.finishedAt.localeCompare(b.finishedAt)).at(-1).type, "lowes");
    delete storageData.pennytool_v6_checkpoint;
  } finally { Object.assign(chrome.tabs, saved); chrome.scripting.executeScript = old; }
});
