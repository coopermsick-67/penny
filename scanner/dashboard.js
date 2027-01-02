import { STORES, STORE_NAME, CATALOG_SKUS } from "./catalog.js";
import {
  DEFAULT_SETTINGS, isFiftyPlusUnder2, stageOf, scoreRows,
  locationLabel, compareAisleBay, registerEstimate, evidenceAge, rowsToCsv,
  parseSkuText, mergeCatalog, num, sanitizeSettings, displayStock, staleBaselineDays, pctOff, STAGE_RANK, centText, storeLabel
} from "./core.js";
import { parsePennyText, mergeLists, pennyBoard, RETAILERS } from "./lists.js";
import { cleanSource, searchUrl } from "./lowes.js";
import { withinRadius } from "./discovery.js";
import { dbGetAll, dbPut, dbDelete, metaGet, metaSet, feedbackMap } from "./db.js";

const $ = id => document.getElementById(id);
const SETTINGS_KEY = "pennytool_v6_settings";
const MAP_KEY = "pennytool_imported_map_v3";
let view = "today";
let stateRows = [], finds = [], runs = [], feedback = {}, settings = { ...DEFAULT_SETTINGS };
let currentFiltered = [], lists = [], names = { ...STORE_NAME }, lowesStores = [];
const nameOf = id => storeLabel(id, names);

async function loadNames() {
  for (const file of ["stores.json", "lowes-stores.json"]) {
    const data = await fetch(chrome.runtime.getURL(file)).then(x => x.json()).catch(() => []);
    for (const s of data) if (!names[s.id]) names[s.id] = s.name;
    if (file.startsWith("lowes")) lowesStores = data;
  }
}
async function showNearLowes() {
  const zips = await fetch(chrome.runtime.getURL("zips.json")).then(x => x.json()).catch(() => ({}));
  const point = zips[settings.zip];
  const near = point ? withinRadius(lowesStores, point, settings.radius).slice(0, 8) : [];
  $("lowesNear").textContent = "Leave empty to use the store already selected on lowes.com." +
    (near.length ? " Near " + settings.zip + ": " + near.map(s => s.name.replace("Lowe's ", "") + " " + s.id.slice(1) + " (" + s.mi.toFixed(0) + " mi)").join(", ") + "." : "");
}

function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function money(v) {
  const n = num(v);
  return n == null ? "unknown" : "$" + n.toFixed(2);
}

async function loadData() {
  const got = await chrome.storage.local.get(SETTINGS_KEY);
  settings = sanitizeSettings(got[SETTINGS_KEY] || {}, STORES.map(x => x.id));
  stateRows = await dbGetAll("state");
  finds = await dbGetAll("finds");
  runs = await dbGetAll("runs");
  feedback = await feedbackMap();
  lists = await metaGet("pennyLists", []);
  scoreRows(stateRows, feedback);
  const select=$("fStore");
  for(const store of availableStores()) if(!Array.from(select.options).some(o=>o.value===store.id)) select.add(new Option(nameOf(store.id)+" #"+store.id.replace("L",""),store.id));
  const scoreByKey = {};
  for (const r of stateRows) scoreByKey[r.key] = r;
  for (const f of finds) {
    const scored = scoreByKey[f.key];
    if (scored) { f.score = scored.score; f.confidence = scored.confidence; f.feedback = scored.feedback || ""; }
  }
}

async function refreshStatus() {
  try {
    const s = await chrome.runtime.sendMessage({ action: "getStatus" });
    if (!s || !s.ok) return;
    $("status").textContent = s.progress.text;
    const next = (s.alarms || []).filter(a => !["watchdog", "mac-requests"].includes(a.name)).sort((a, b) => a.when.localeCompare(b.when))
      .map(a => (a.label || a.name) + " " + new Date(a.when).toLocaleString()).join(" | ");
    const coverage = s.catalogCount ? Math.round(s.mappedCount / s.catalogCount * 100) : 0;
    $("meta").textContent =
      "Catalog " + s.catalogCount + " SKUs, " + s.mappedCount + " price-mapped (" + coverage + "%), " +
      (s.catalogCount - s.mappedCount) + " unmapped, hot watchlist " + s.hotCount +
      ", unseen new " + s.unseen + ". Next scans: " + (next || "none scheduled") +
      (s.queue && s.queue.length ? ". Queued: " + s.queue.join(", ") : "") +
      (s.lastRun ? ". Last run: " + s.lastRun.type + " " + s.lastRun.status + ", " + s.lastRun.findsCount + " new" +
        (s.lastRun.baselineFindsCount ? ", " + s.lastRun.baselineFindsCount + " baseline" : "") + ", " +
        new Date(s.lastRun.finishedAt).toLocaleString() : ". No runs yet.");
    $("macSyncStatus").textContent = "MAC website sync: " + (s.macSync ? s.macSync.text : "No sync yet.");
    $("pauseBtn").textContent = s.paused ? "Resume scan" : "Pause";
    const banner = [];
    const staleDays = s.lastRun && s.lastRun.status === "finished" ? staleBaselineDays(s.lastRun.finishedAt) : null;
    if (staleDays) banner.push("Stale baseline warning: last finished scan was " + staleDays +
      " days ago. Today rows and new finds may not be fresh. Run a morning scan before driving anywhere.");
    if (!s.lastRun) banner.push("No baseline yet. The first scan records first sightings per store with no alert flood. Check the New list after it finishes.");
    if (s.checkpoint && s.checkpoint.status !== "finished") {
      banner.push("Unfinished " + s.checkpoint.type + " checkpoint: " + s.checkpoint.completedStores.length +
        "/" + s.checkpoint.stores.length + " stores done. Resume it, or clear it to start fresh.");
    }
    $("banner").textContent = banner.join(" ");
    $("banner").hidden = !banner.length;
    $("clearCheckpointBtn").hidden = !(s.checkpoint && s.checkpoint.status !== "finished" && !s.running);
  } catch (e) { /* service worker waking up */ }
}

function latestFindRunId() {
  if (!finds.length) return null;
  return [...finds].sort((a, b) => String(b.foundAt).localeCompare(String(a.foundAt)))[0].runId;
}

function baseRows() {
  if (view === "new") {
    const runId = [...runs].sort((a,b)=>b.finishedAt.localeCompare(a.finishedAt))[0]?.id;
    return finds.filter(f => f.runId === runId);
  }
  if (view === "review") return stateRows.filter(r => stageOf(r) === "review");
  const min = Number($("fPct").value) || 50;
  return stateRows.filter(r => r.status !== "AISLEBAY" && (["cent", "penny", "price_gone", "left_list", "dollar"].includes(r.stage) || (r.stage !== "review" && (pctOff(r) ?? 0) >= min)));
}

function applyFilters(rows) {
  const pennyOnly = $("fPenny").checked;
  const fifty = $("fFifty").checked;
  const faucet = $("fFaucet").checked;
  const light = $("fLight").checked;
  const freshOnly = $("fFresh").checked;
  const store = $("fStore").value, retailer = $("fRetailer").value, shelf = $("fStock").checked;
  const q = $("fSearch").value.trim().toLowerCase();
  return rows.filter(r => {
    const stage = r.stage || stageOf(r);
    if (pennyOnly && !["penny", "cent", "price_gone", "left_list"].includes(stage)) return false;
    if (retailer && (r.retailer || "homedepot") !== retailer) return false;
    if (shelf && !(displayStock(r) > 0)) return false;
    if (fifty && !isFiftyPlusUnder2(r)) return false;
    if (faucet && r.category !== "faucet") return false;
    if (light && r.category !== "light") return false;
    if (store && String(r.store) !== store) return false;
    if (freshOnly) {
      const seen = Date.parse(r.observedAt || "");
      if (!Number.isFinite(seen) || Date.now() - seen > 48 * 3600000) return false;
    }
    if (q && !(String(r.sku).includes(q) || String(r.name || "").toLowerCase().includes(q))) return false;
    return true;
  });
}

function cardHtml(r) {
  const stage = r.stage || stageOf(r);
  const badge = stage === "penny" || stage === "cent" ? '<span class="badge">' + (stage==="cent"?(centText(r)==="2 cents"?"$0.02 LISTED":"$0.01 LISTED"):"PENNY LEAD") + '</span>' :
    '<span class="badge stage">' + esc(pctOff(r) > 0 ? pctOff(r) + "% OFF" : stage.replace("_", " ").toUpperCase()) + "</span>";
  const qty = displayStock(r);
  const stock = qty == null ? "Stock unknown" : "Stock " + qty + " reported";
  const pct = pctOff(r);
  const priceLine = stage === "penny" ? "Regular " + money(r.price) + ", no clearance price shown" :
    stage === "price_gone" ? "Regular " + money(r.price) + ", clearance price gone" + (num(r.lastClearance) != null ? " (was " + money(r.lastClearance) + ")" : "") :
    stage === "left_list" ? "Regular " + money(r.price) + " again, off the clearance list (was " + money(r.lastClearance) + ")" :
    "Regular " + money(r.price) + ", now " + money(r.clearance) + (r.unit ? " per " + r.unit : "") + (pct ? ", " + pct + "% off" : "");
  const link = r.retailer === "lowes" ? (r.link || searchUrl(r.sku)) : r.itemId ? "https://www.homedepot.com/p/" + r.itemId : "https://www.homedepot.com/s/" + r.sku;
  const fb = r.feedback || "";
  const fbBtn = (type, label) =>
    '<button data-feedback="' + type + '" data-key="' + esc(r.key) + '" data-store="' + esc(r.store) +
    '" data-sku="' + esc(r.sku) + '" class="' + (fb === type ? "on" : "") + '">' + label + "</button>";
  return '<article class="card">' +
    '<div class="cardTop">' + badge + '<span class="score">' + (r.score ?? "") + "/100</span>" +
    "<span>" + esc(r.retailer === "lowes" ? nameOf(r.store) : "Home Depot " + nameOf(r.store)) + " #" + esc(String(r.store).replace("L", "")) + "</span>" +
    "<span>" + esc(locationLabel(r)) + "</span></div>" +
    '<div class="name">' + esc(r.name || ("SKU " + r.sku)) + ' <a href="' + esc(link) + '" target="_blank" rel="noreferrer">Open</a></div>' +
    '<div class="details">' + esc(priceLine) + " | " + (r.retailer === "lowes" ? "Item " : "SKU ") + esc(r.sku) + " | " + esc(stock) + "<br>" +
    esc(registerEstimate(r, fb)) + " | " + esc(evidenceAge(r)) +
    (r.transitionReason ? "<br>New: " + esc(r.transitionReason) : "") +
    (r.baseline ? "<br>Baseline first sighting, not alerted." : "") +
    (fb ? "<br>Your register check: " + esc(fb.replace("_", " ")) +
      (r.feedbackAt ? " on " + esc(new Date(r.feedbackAt).toLocaleDateString()) : "") : "") +
    "</div>" +
    '<div class="feedback">' + fbBtn("confirmed", "Confirmed penny") + fbBtn("rang_normal", "Rang normal") +
    fbBtn("not_found", "Not found") + "</div></article>";
}

function render() {
  $("runsView").hidden = view !== "runs";
  $("importView").hidden = view !== "import";
  $("settingsView").hidden = view !== "settings";
  $("filters").style.display = ["today", "penny", "new", "review"].includes(view) ? "" : "none";
  if (view === "runs") {
    $("summary").textContent = runs.length + " runs recorded.";
    $("list").innerHTML = "";
    $("runsList").innerHTML = [...runs]
      .sort((a, b) => String(b.finishedAt).localeCompare(String(a.finishedAt)))
      .map(r => '<div class="runRow"><b>' + esc(r.type) + "</b> " + esc(r.status) + " - " +
        r.findsCount + " new" + (r.baselineFindsCount ? " + " + r.baselineFindsCount + " baseline" : "") +
        " - " + r.completedStores.length + "/" + r.stores.length + " stores - " +
        r.skuCount + " SKUs (" + esc(r.scope) + ") - " + new Date(r.finishedAt).toLocaleString() +
        (r.reason ? "<br>" + esc(r.reason) : "") + "</div>").join("") || "No runs yet.";
    return;
  }
  if (view === "import") showSources();
  if (view === "import" || view === "settings") {
    $("summary").textContent = "";
    $("list").innerHTML = "";
    return;
  }
  if (view === "penny") { renderPenny(); return; }
  const rows = applyFilters(baseRows());
  currentFiltered = rows;
  const label = view === "today" ? "Deals at your stores" :
    view === "new" ? "Last scan" : "Review, conflicts and invalid data";
  const staleRows = rows.filter(r => {
    const seen = Date.parse(r.observedAt || "");
    return !Number.isFinite(seen) || Date.now() - seen > 48 * 3600000;
  }).length;
  $("summary").textContent = label + ": " + rows.length + " items, grouped by store." +
    (staleRows ? " " + staleRows + " rows are over 48 hours old." : "") +
    (rows.length > 900 ? " Cards are capped per store. Filter or export CSV for the full list." : "") +
    (view === "new" && !rows.length ? " Zero new on the last run. No alert was sent." : "");
  const byStore = {};
  for (const r of rows) (byStore[r.store] = byStore[r.store] || []).push(r);
  let shown = 0;
  let html = "";
  for (const store of availableStores()) {
    const group = byStore[store.id];
    if (!group || !group.length) continue;
    group.sort($("fSort").value === "aisle" ? compareAisleBay : (a, b) => (STAGE_RANK[b.stage] || 0) - (STAGE_RANK[a.stage] || 0) || (pctOff(b) ?? 0) - (pctOff(a) ?? 0) || (num(b.price) || 0) - (num(a.price) || 0));
    html += '<section class="storeGroup"><h2>' + esc(nameOf(store.id)) + " #" + store.id.replace("L","") + " - " + group.length + " items</h2>";
    let shownHere = 0;
    for (const r of group) {
      if (shown >= 900 || shownHere >= 150) break;
      html += cardHtml(r);
      shown++;
      shownHere++;
    }
    if (shownHere < group.length) {
      html += '<div class="card">' + (group.length - shownHere) + " more at " + esc(store.name) +
        ". Filter to this store or export CSV for the full list.</div>";
    }
    html += "</section>";
    if (shown >= 900) break;
  }
  $("list").innerHTML = html || '<div class="card">Nothing here yet. Run a scan, or check filters.</div>';
  document.querySelectorAll("[data-feedback]").forEach(btn => {
    btn.onclick = async () => {
      const key = btn.dataset.key, type = btn.dataset.feedback;
      const existing = feedback[key];
      if (existing && existing.type === type) {
        await dbDelete("feedback", key);
      } else {
        await dbPut("feedback", { key, store: btn.dataset.store, sku: btn.dataset.sku, type, at: new Date().toISOString() });
      }
      await loadData();
      render();
    };
  });
}

function availableStores(){
  return [...STORES,...[...new Set(stateRows.map(r=>r.store))].filter(id=>!STORE_NAME[id]).map(id=>({id,name:nameOf(id)}))];
}

function renderPenny() {
  const q = $("fSearch").value.trim().toLowerCase(), retailer = $("fRetailer").value, store = $("fStore").value;
  const board = pennyBoard(lists, stateRows, stageOf).filter(e => (!retailer || e.retailer === retailer) &&
    (!store || e.local.some(r => r.store === store)) && (!q || e.id.includes(q) || String(e.name || "").toLowerCase().includes(q)));
  currentFiltered = board.flatMap(e => e.local);
  const local = board.filter(e => e.best >= 4).length;
  $("summary").textContent = board.length + " items. " + local + " show a penny signal at your stores. Reported means someone saw it somewhere, not that your store has it.";
  const signal = { cent: "listed at a penny price", penny: "on the shelf with no clearance price", price_gone: "clearance price disappeared", left_list: "left the clearance list" };
  $("list").innerHTML = board.slice(0, 400).map(e => '<article class="card"><div class="cardTop"><span class="badge' + (e.best >= 4 ? "" : " stage") + '">' +
    (e.best >= 4 ? "SIGNAL AT YOUR STORE" : e.local.length ? "CHECKED" : "NOT CHECKED YET") + "</span><span>" + esc(RETAILERS[e.retailer]) + "</span>" +
    (e.reported ? "<span>Reported " + esc(e.day || "without a date") + "</span>" : "<span>Found by your scans</span>") + "</div>" +
    '<div class="name">' + esc(e.name || "Item " + e.id) + ' <a target="_blank" rel="noreferrer" href="' + esc(e.retailer === "lowes" ? searchUrl(e.id) : "https://www.homedepot.com/s/" + e.id) + '">Open</a></div>' +
    '<div class="details">' + (e.retailer === "lowes" ? "Item " : "SKU ") + esc(e.id) + (/^https:/.test(e.source || "") ? ' | <a target="_blank" rel="noreferrer" href="' + esc(e.source) + '">Source</a>' : "") +
    e.local.slice(0, 6).map(r => "<br>" + esc(nameOf(r.store)) + ": " + esc(signal[r.stage] || (num(r.clearance) != null ? money(r.clearance) : money(r.price) + " regular")) +
      (displayStock(r) != null ? ", " + displayStock(r) + " on shelf" : "") + ", " + esc(locationLabel(r)) + ", " + esc(evidenceAge(r))).join("") + "</div>" +
    (e.reported ? '<div class="feedback"><button data-drop="' + esc(e.key) + '">Remove from list</button></div>' : "") + "</article>").join("") ||
    '<div class="card">No penny items yet. Add a list under Add items, or run a scan.</div>';
  document.querySelectorAll("[data-drop]").forEach(b => { b.onclick = async () => {
    lists = (await metaGet("pennyLists", [])).filter(e => e.key !== b.dataset.drop);
    await metaSet("pennyLists", lists); render();
  }; });
}

async function showSources() {
  const saved = await metaGet("lowesSources", []);
  $("lowesSources").innerHTML = saved.map((s, i) => '<li><a target="_blank" rel="noreferrer" href="' + esc(s.url) + '">' + esc(s.name) + '</a> <button data-source="' + i + '">Remove</button></li>').join("") ||
    "<li>Using the built-in clearance searches only.</li>";
  document.querySelectorAll("[data-source]").forEach(b => { b.onclick = async () => {
    await metaSet("lowesSources", saved.filter((_, i) => i !== Number(b.dataset.source))); await showSources();
  }; });
}
function listText(rows) {
  const byStore = {};
  for (const r of rows) (byStore[r.store] = byStore[r.store] || []).push(r);
  const lines = [];
  for (const store of availableStores()) {
    const group = byStore[store.id];
    if (!group || !group.length) continue;
    group.sort(compareAisleBay);
    lines.push(nameOf(store.id) + " #" + store.id.replace("L","") + " - " + group.length + " items");
    for (const r of group) {
      lines.push("- " + (r.score ?? "") + "/100 " + locationLabel(r) + " SKU " + r.sku + " " +
        (r.name || "") + " retail " + money(r.price) + " clearance " + money(r.clearance) +
        " " + (displayStock(r) == null ? "Stock unknown" : "Stock " + displayStock(r)));
    }
  }
  return lines.join("\n");
}

function download(name, text, type = "text/csv") {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

function fillSettings() {
  const form = $("settingsForm");
  $("storeChecks").innerHTML = STORES.map(s =>
    '<label><input type="checkbox" class="storeCheck" value="' + s.id + '"' +
    (settings.enabledStores.includes(s.id) ? " checked" : "") + "> " + esc(s.name) + " #" + s.id + "</label>").join("");
  for (const [key, value] of Object.entries(settings)) {
    const field = form.elements[key];
    if (!field) continue;
    if (field.type === "checkbox") field.checked = !!value;
    else field.value = value;
  }
}

async function saveSettings(ev) {
  ev.preventDefault();
  const form = $("settingsForm");
  const next = { ...settings };
  next.enabledStores = [...document.querySelectorAll(".storeCheck:checked")].map(x => x.value);
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    const field = form.elements[key];
    if (!field) continue;
    if (field.type === "checkbox") next[key] = field.checked;
    else if (field.type === "number" || ["concurrency","radius"].includes(key)) next[key] = Number(field.value);
    else next[key] = field.value;
  }
  settings = sanitizeSettings(next, STORES.map(x => x.id));
  // Must be asked from the click itself, before anything else is awaited.
  const allowed = settings.siteUrl ? await chrome.permissions.request({ origins: [new URL(settings.siteUrl).protocol + "//" + new URL(settings.siteUrl).hostname + "/*"] }).catch(() => false) : true;
  // The schedule is edited on another page, so keep what is stored there now.
  const stored = (await chrome.storage.local.get(SETTINGS_KEY))[SETTINGS_KEY];
  if (stored) settings.schedule = sanitizeSettings(stored).schedule;
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
  fillSettings();
  const res = await chrome.runtime.sendMessage({ action: "settingsChanged" });
  showNearLowes();
  $("settingsResult").textContent = (allowed ? "" : "Site access was not allowed, so deals will not be sent there. ") + "Saved. Next scans: " +
    ((res && res.plan) || []).map(p => p.label + " " + new Date(p.when).toLocaleString()).join(" | ");
  await refreshStatus();
}

async function importSkus(text) {
  const parsed = parseSkuText(text);
  if (!parsed.skus.length) {
    $("importResult").textContent = "No SKUs found in that text.";
    return;
  }
  const extra = await metaGet("extraSkus", []);
  const catalogBefore = mergeCatalog(CATALOG_SKUS, extra).length;
  const mergedExtra = mergeCatalog(extra, parsed.skus);
  const catalogAfter = mergeCatalog(CATALOG_SKUS, mergedExtra).length;
  await metaSet("extraSkus", mergedExtra);
  if (Object.keys(parsed.map).length) {
    const got = await chrome.storage.local.get(MAP_KEY);
    await chrome.storage.local.set({ [MAP_KEY]: { ...(got[MAP_KEY] || {}), ...parsed.map } });
  }
  $("importResult").textContent = "Imported " + parsed.skus.length + " SKUs, " +
    (catalogAfter - catalogBefore) + " new to the catalog (" + catalogAfter + " total), " +
    Object.keys(parsed.map).length + " itemId pairs saved. Catalog grows on the next scan.";
  await refreshStatus();
}

function wire() {
  const storeSelect = $("fStore");
  for (const s of STORES) {
    const opt = document.createElement("option");
    opt.value = s.id;
    opt.textContent = s.name + " #" + s.id;
    storeSelect.appendChild(opt);
  }
  document.querySelectorAll(".tab").forEach(tab => {
    tab.onclick = () => {
      view = tab.dataset.view;
      document.querySelectorAll(".tab").forEach(t => t.classList.toggle("active", t === tab));
      render();
    };
  });
  for (const id of ["fSort", "fRetailer", "fPct", "fStock", "fPenny", "fFifty", "fFaucet", "fLight", "fFresh", "fStore", "fSearch"]) {
    $(id).addEventListener("input", render);
    $(id).addEventListener("change", render);
  }
  $("exportCsv").onclick = () => {
    const d = new Date(), p = n => String(n).padStart(2, "0");
    const stamp = d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "-" + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
    download("pennytool_v6_" + view + "_" + stamp + ".csv", rowsToCsv(currentFiltered.map(r => ({ ...r })), feedback));
  };
  $("copyList").onclick = async () => {
    await navigator.clipboard.writeText(listText(currentFiltered));
    $("summary").textContent = "Copied " + currentFiltered.length + " items to the clipboard.";
  };
  $("printList").onclick = () => window.print();
  const runNow = type => chrome.runtime.sendMessage({ action: "runNow", type }).then(refreshStatus).catch(refreshStatus);
  $("syncMacBtn").onclick = async () => {
    $("macSyncStatus").textContent = "MAC website sync: starting…";
    await chrome.runtime.sendMessage({action:"syncMac"});
    await refreshStatus();
  };
  $("syncMacAllBtn").onclick = async () => {
    $("macSyncStatus").textContent = "MAC website sync: starting full history sync…";
    await chrome.runtime.sendMessage({action:"syncMac",all:true});
    await refreshStatus();
  };
  $("discoverNow").onclick=()=>runNow("discovery");
  $("runClearance").onclick = () => runNow("clearance");
  $("runLowes").onclick = () => runNow("lowes");
  $("sendSiteBtn").onclick = async () => {
    const out = await chrome.runtime.sendMessage({ action: "sendToSite" });
    $("macSyncStatus").textContent = out.ok ? "Sent " + out.rows + " deals to your site." : out.reason;
  };
  $("listBtn").onclick = async () => {
    const retailer = $("listRetailer").value;
    const entries = parsePennyText($("listText").value, { retailer, source: "Pasted list" });
    if (!entries.length) { $("listResult").textContent = "No item numbers found. " + (retailer === "lowes" ? "Lowe's numbers look like Item #515933." : "Home Depot SKUs have 6 or 10 digits."); return; }
    const merged = mergeLists(await metaGet("pennyLists", []), entries);
    await metaSet("pennyLists", merged.list); lists = merged.list;
    $("listText").value = "";
    $("listResult").textContent = merged.added + " items added, " + merged.updated + " updated. The next scan checks them first.";
  };
  $("lowesUrlBtn").onclick = async () => {
    const source = cleanSource($("lowesUrl").value);
    if (!source) { $("listResult").textContent = "Use a Lowe's search or category page address."; return; }
    const saved = (await metaGet("lowesSources", [])).filter(s => s.url !== source.url);
    await metaSet("lowesSources", [source, ...saved].slice(0, 30)); $("lowesUrl").value = ""; await showSources();
  };
  $("runWatch").onclick = () => runNow("watch");
  $("runMorning").onclick = () => runNow("morning");
  $("runDeep").onclick = () => runNow("deep");
  $("runDeepBoth").onclick = () => runNow("deep-both");
  $("runLowesDeep").onclick = () => runNow("lowes-deep");
  $("clearCheckpointBtn").onclick = async () => {
    await chrome.runtime.sendMessage({ action: "clearCheckpoint" });
    await refreshStatus();
  };
  $("pauseBtn").onclick = async () => {
    const s = await chrome.runtime.sendMessage({ action: "getStatus" });
    await chrome.runtime.sendMessage({ action: s && s.paused ? "unpause" : "pause" });
    await refreshStatus();
  };
  $("resumeBtn").onclick = async () => {
    await chrome.runtime.sendMessage({ action: "unpause" });
    await chrome.runtime.sendMessage({ action: "resume" });
    await refreshStatus();
  };
  $("settingsForm").onsubmit = saveSettings;
  $("preset50").onclick = () => document.querySelectorAll(".storeCheck").forEach((c, i) => { c.checked = true; });
  $("preset25").onclick = () => document.querySelectorAll(".storeCheck").forEach((c, i) => { c.checked = i < 13; });
  $("importBtn").onclick = () => importSkus($("importText").value);
  $("importFile").onchange = async e => {
    const file = e.target.files[0];
    if (file) importSkus(await file.text());
  };
}

(async () => {
  await loadNames();
  wire();
  await loadData();
  fillSettings();
  showNearLowes();
  render();
  await refreshStatus();
  chrome.runtime.sendMessage({ action: "markSeen" }).then(refreshStatus).catch(() => {});
  setInterval(async () => {
    await refreshStatus();
  }, 3000);
  setInterval(async () => {
    await loadData();
    if (["today", "penny", "new", "review", "runs"].includes(view)) render();
  }, 20000);
})();
