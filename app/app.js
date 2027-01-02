import { SITE } from "./config.js";
import { STARTER, parsePennyText, mergeLists } from "./lists.js";
import { RETAILER, cleanExport, mergeRows, keyOf, pct, money, linkOf, ago, isSignal, compare, packRows, unpackRows, unlock, readNumber, miles } from "./model.js";

const desktop = window.pennyscopeApp || null;
const plans = desktop ? await import("/scanner/schedule.js") : null;
const $ = (s, el = document) => el.querySelector(s);
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const KEY = "pennyscope.v1", INBOX = "pennyscope.inbox";
const RESULTS = { confirmed: "Rang as a penny", rang_normal: "Rang at a normal price", not_found: "Not found" };

// A phone opened through the private link keeps that link's key and reads the
// deals the desktop program publishes next to this page.
const LINK = "pennyscope.link";
let linkKey = "";
if (!desktop) {
  const k = new URLSearchParams(location.search).get("k") || "";
  try { if (/^[\w-]{43}$/.test(k)) localStorage.setItem(LINK, k); linkKey = localStorage.getItem(LINK) || ""; } catch { linkKey = k; }
  // With a manifest, a home screen icon would open the plain address without the key.
  if (!linkKey) document.head.insertAdjacentHTML("beforeend", '<link rel="manifest" href="manifest.webmanifest">');
}
const db = { rows: [], stores: {}, lists: STARTER.map(e => ({ ...e })), at: "", trip: {}, results: {}, zip: "", radius: 25 };
try { Object.assign(db, JSON.parse(localStorage.getItem(KEY) || "{}")); } catch { /* start empty */ }
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(desktop || linkKey ? { ...db, rows: [], lists: [], at: "" } : db)); }
  catch { toast("This browser is out of storage space, so the change was not saved."); }
}
const ui = { retailer: "", store: "", min: 50, signal: false, shelf: false, q: "", sort: "best", shown: 60, code: "", status: null, settings: null, phone: null, linkError: "", zipError: "" };
let directory = null, zips = null, scanTimer = null;

const VIEWS = [...(desktop ? [["scan", "Scan"]] : []), ["deals", "Deals"], ["list", "Penny list"], ["check", "Check"], ["trip", "Trip"], ["stores", "Stores"], ["learn", "Learn"]];
const view = () => { const v = location.hash.slice(1).split("?")[0]; return VIEWS.some(x => x[0] === v) ? v : desktop ? (db.rows.length ? "deals" : "scan") : db.rows.length || linkKey ? "deals" : "list"; };

let toastTimer;
function toast(text) { $("#toast").textContent = text; $("#toast").classList.add("on"); clearTimeout(toastTimer); toastTimer = setTimeout(() => $("#toast").classList.remove("on"), 5000); }
const storeName = id => (db.stores[id] || (directory && directory.names[id]) || "#" + id.replace("L", "")).replace(/^Lowe's (of )?/, "");

async function loadDirectory() {
  if (directory) return directory;
  const raw = await (await fetch("stores.json")).json(), names = {};
  for (const [id, name] of [...raw.homedepot, ...raw.lowes]) names[id] = name;
  return directory = { ...raw, names };
}
async function findZip(zip) {
  if (!zips) zips = await (await fetch("zips.txt")).text();
  const i = zips.startsWith(zip + "|") ? 0 : zips.indexOf("\n" + zip + "|");
  if (i < 0) return null;
  const [, lat, lon, place] = zips.slice(i ? i + 1 : 0, zips.indexOf("\n", i + 1) < 0 ? undefined : zips.indexOf("\n", i + 1)).split("|");
  return { point: [+lat, +lon], place };
}
async function nearby(zip, radius) {
  const spot = await findZip(zip), dir = await loadDirectory();
  if (!spot) return null;
  const near = (list, r) => list.map(([id, name, lat, lon, address]) => ({ r, id, name, address: address || "", lat, lon, mi: miles(spot.point, [lat, lon]) }));
  return { place: spot.place, stores: [...near(dir.homedepot, "homedepot"), ...near(dir.lowes, "lowes")].filter(s => s.mi <= radius).sort((a, b) => a.mi - b.mi) };
}

/* ---------- pieces ---------- */
const SCANS = { deep: "Home Depot deep scan", morning: "all Home Depot SKUs", clearance: "Home Depot clearance", lowes: "Lowe's", "lowes-deep": "deep Lowe's scan", discovery: "new SKU search", watch: "watchlist" };
const WORD = { cent: "Penny price listed", penny: "On shelf, no price", price_gone: "Price disappeared", left_list: "Left the clearance list", dollar: "Under $2, was $50+" };
function tag(x) {
  const main = x.now != null ? money(x.now) : isSignal(x) ? "1¢?" : "No price";
  return `<div class="tag${isSignal(x) ? " hot" : ""}"><b${main.length > 7 ? ' class="long"' : ""}>${esc(main)}</b><small>${x.unit && x.now != null ? "per " + esc(x.unit) : x.price ? "was " + money(x.price) : "&nbsp;"}</small></div>`;
}
function card(x) {
  const key = keyOf(x), on = db.trip[key], off = pct(x);
  const why = WORD[x.stage] || (off ? off + "% off" : "Clearance");
  const facts = [x.aisle ? "Aisle " + x.aisle.replace(/^aisle\s*/i, "") : "", x.stock != null ? x.stock + " on shelf" : "", x.now == null && x.last ? "last " + money(x.last) : "", "seen " + ago(x.at)].filter(Boolean);
  return `<li class="deal">${tag(x)}<div class="body"><p class="why">${esc(why)}</p><h3>${esc(x.name || "Item " + x.sku)}</h3>
    <p class="facts">${RETAILER[x.r]} ${esc(storeName(x.store))} · ${esc(facts.join(" · "))}</p>${isSignal(x) && x.why ? `<p class="clues">${esc(x.why[0].toUpperCase() + x.why.slice(1))}.</p>` : ""}
    <p class="links"><span class="num">${x.r === "lowes" ? "Item" : "SKU"} ${esc(x.sku)}</span><a href="${esc(linkOf(x))}" target="_blank" rel="noreferrer">Open page</a>
    <button data-trip="${esc(key)}" aria-pressed="${!!on}">${on ? "On trip" : "Add to trip"}</button></p></div></li>`;
}
const option = (v, label, now) => `<option value="${esc(v)}"${String(now) === String(v) ? " selected" : ""}>${esc(label)}</option>`;

function filtered() {
  const q = ui.q.trim().toLowerCase();
  return db.rows.filter(x => (!ui.retailer || x.r === ui.retailer) && (!ui.store || x.store === ui.store) && (ui.signal ? isSignal(x) : isSignal(x) || x.stage === "dollar" || pct(x) >= ui.min) &&
    (!ui.shelf || x.stock > 0) && (!q || x.name.toLowerCase().includes(q) || x.sku.includes(q.replaceAll("-", "")))).sort(compare(ui.sort));
}

/* ---------- automatic scans ---------- */
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
function scheduleHtml(s, c) {
  const next = e => { const a = (s.alarms || []).find(x => x.name === plans.ALARM + e.id); return a && e.on && c.autoScans ? new Date(a.when).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : ""; };
  return `<section class="schedule"><div class="head"><h2>Automatic scans</h2><label><input type="checkbox" id="autoScans"${c.autoScans ? " checked" : ""}> Run automatic scans</label></div>
    <ul class="plans${c.autoScans ? "" : " off"}">${c.schedule.map(e => { const d = plans.describe(e); return `<li${e.on ? "" : ' class="off"'}>
      <input type="checkbox" data-on="${esc(e.id)}" aria-label="${esc(plans.SCAN_TYPES[e.what])} on"${e.on ? " checked" : ""}>
      <div><h3>${esc(plans.SCAN_TYPES[e.what])}</h3><p class="facts">${esc(d.days[0].toUpperCase() + d.days.slice(1) + (e.mode === "every" ? ", every " + (e.every === 1 ? "hour" : e.every + " hours") : "") + ": " + d.times)}</p></div>
      <p class="when">${next(e) ? "Next " + esc(next(e)) : "Off"}</p><button class="button quiet" data-edit="${esc(e.id)}">Change</button></li>`; }).join("") || `<li class="empty">No automatic scans. Add one below.</li>`}</ul>
    <div class="row"><button class="button" data-edit="">Add a scan</button><button class="button quiet" data-act="resetplan">Use the standard schedule</button></div>
    <p class="hint">One scan runs at a time. Scans that are due together run back to back, Home Depot first.</p></section>`;
}
let draft = null;
function editPlan(id) {
  const found = ui.settings.schedule.find(e => e.id === id);
  draft = found ? { ...found, days: [...found.days], times: [...found.times], isNew: false } : { id: "scan-" + Date.now().toString(36), on: true, what: "both", days: [0, 1, 2, 3, 4, 5, 6], mode: "every", every: 6, start: "06:00", end: "", times: ["07:00"], isNew: true };
  if (!draft.times.length) draft.times = ["07:00"];
  drawPlan();
}
function drawPlan() {
  const e = draft;
  dialog(`<h2>${e.isNew ? "Add a scan" : "Change scan"}</h2><form id="planForm">
    <label class="wide">What to scan <select id="e-what">${Object.entries(plans.SCAN_TYPES).map(([k, l]) => option(k, l, e.what)).join("")}</select></label>
    <fieldset><legend>Days</legend><div class="days">${DAYS.map((d, i) => `<label><input type="checkbox" data-day="${i}" aria-label="${d}"${e.days.includes(i) ? " checked" : ""}><span>${d.slice(0, 3)}</span></label>`).join("")}</div></fieldset>
    <fieldset><legend>Times</legend>
      <label><input type="radio" name="mode" value="every"${e.mode === "every" ? " checked" : ""}> Every few hours</label> <label><input type="radio" name="mode" value="at"${e.mode === "at" ? " checked" : ""}> At exact times</label>
      ${e.mode === "every" ? `<div class="times"><label>Every <input type="number" id="e-every" min="1" max="24" step="1" value="${e.every}"> hours</label><label>counting from <input type="time" id="e-start" value="${e.start}"></label>
        <label><input type="checkbox" id="e-window"${e.end ? " checked" : ""}> Stop for the day at</label>${e.end ? `<input type="time" id="e-end" aria-label="Last scan time" value="${e.end}">` : ""}</div>`
      : `<div class="times">${e.times.map((t, i) => `<span><input type="time" data-time="${i}" aria-label="Time ${i + 1}" value="${t}">${e.times.length > 1 ? `<button type="button" data-untime="${i}" aria-label="Remove time ${i + 1}">Remove</button>` : ""}</span>`).join("")}
        ${e.times.length < 24 ? `<button type="button" class="button quiet" data-act="addtime">Add a time</button>` : ""}</div>`}</fieldset>
    <p id="e-preview" role="status"></p>
    <div class="row"><button class="button">Save</button>${e.isNew ? "" : `<button type="button" class="button quiet" data-act="removeplan">Delete this scan</button>`}</div></form>`);
  previewPlan();
}
function previewPlan() {
  const clean = plans.cleanEntry(draft, draft.id), box = $("#e-preview");
  box.className = clean ? "" : "warn";
  if (!clean) { box.textContent = draft.days.length ? "Set at least one time." : "Pick at least one day."; return null; }
  const d = plans.describe(clean);
  box.innerHTML = `Runs ${esc(d.days)}: <b>${esc(d.times)}</b>.${d.count > 8 ? " Scanning this often makes it more likely that a store blocks you." : ""}`;
  return clean;
}
async function savePlans(schedule) { await saveSettings({ schedule }); if ($("#dialog").open) $("#dialog").close(); await refresh(true); draw(); }

/* ---------- views ---------- */
const views = {
  deals() {
    if (!db.rows.length && linkKey) return `<h1>${ui.linkError ? "Deals not loaded" : "Loading your deals"}</h1>${ui.linkError ? `<p class="lead">${esc(ui.linkError)}</p><p><button class="button" data-act="pull">Try again</button></p>` : ""}`;
    if (!db.rows.length) return desktop
      ? `<h1>No deals yet</h1><p class="lead">Start a scan and the finds appear here while it works through your stores.</p><p><a class="button" href="#scan">Go to Scan</a></p>`
      : `<h1>Your deals go here</h1><p class="lead">The PennyScope program for Windows scans both retailers from your computer. Its phone link opens the finds on this page.</p>
        <div class="row"><button class="button" data-act="import">Open a saved deals file</button><a class="button quiet" href="#list">See the penny list</a></div>
        <p class="hint">A web page cannot scan by itself. Browsers stop one site from reading another, and both retailers turn away cloud servers.</p>`;
    const rows = filtered(), signals = rows.filter(isSignal).length, stores = [...new Set(db.rows.map(x => x.store))].sort();
    return `<div class="head"><h1>${rows.length} deal${rows.length === 1 ? "" : "s"}${signals ? `, ${signals} penny lead${signals === 1 ? "" : "s"}` : ""}</h1>
      <div class="row">${linkKey ? "" : `<button class="button" data-act="phone"${rows.length ? "" : " disabled"}>${ui.phone && ui.phone.on ? "On your phone" : "Send to phone"}</button>`}<button class="button quiet" data-act="more">File</button></div></div>
      ${linkKey ? freshness() : ""}
      <form class="filters">
        <input type="search" id="f-q" aria-label="Search deals" placeholder="Search name or number" value="${esc(ui.q)}">
        <select id="f-retailer" aria-label="Retailer">${option("", "Both retailers", ui.retailer)}${option("homedepot", "Home Depot", ui.retailer)}${option("lowes", "Lowe's", ui.retailer)}</select>
        <select id="f-store" aria-label="Store">${option("", "All stores", ui.store)}${stores.map(s => option(s, (s[0] === "L" ? "Lowe's " : "Home Depot ") + storeName(s), ui.store)).join("")}</select>
        <select id="f-min" aria-label="Markdown">${[25, 50, 75, 90].map(n => option(n, n + "% off or more", ui.min)).join("")}</select>
        <select id="f-sort" aria-label="Sort">${[["best", "Best first"], ["save", "Most saved"], ["price", "Lowest price"], ["aisle", "Aisle order"], ["newest", "Newest"]].map(([v, l]) => option(v, l, ui.sort)).join("")}</select>
        <label><input type="checkbox" id="f-signal"${ui.signal ? " checked" : ""}> Penny leads only</label>
        <label><input type="checkbox" id="f-shelf"${ui.shelf ? " checked" : ""}> On shelf only</label>
      </form>
      <ul class="deals">${rows.slice(0, ui.shown).map(card).join("")}</ul>
      ${rows.length ? "" : `<p class="lead">Nothing matches these filters.</p>`}
      ${rows.length > ui.shown ? `<p><button class="button quiet" data-act="showmore">Show ${Math.min(60, rows.length - ui.shown)} more</button></p>` : ""}`;
  },

  list() {
    const q = ui.q.trim().toLowerCase(), seen = new Map(), named = (name, id) => !q || String(name).toLowerCase().includes(q) || id.includes(q.replaceAll("-", ""));
    for (const x of db.rows) if (!ui.retailer || x.r === ui.retailer) { const k = x.r + "|" + x.sku; seen.set(k, [...(seen.get(k) || []), x]); }
    const reported = new Map(db.lists.map(e => [e.key, e]));
    const groups = [...seen].map(([key, local]) => ({ key, local: local.sort((a, b) => b.clue - a.clue), top: local.reduce((a, b) => b.clue > a.clue ? b : a) })).filter(g => named(g.top.name, g.top.sku)).sort((a, b) => b.top.clue - a.top.clue);
    const leads = groups.filter(g => g.local.some(isSignal)), led = new Set(leads.map(g => g.key));
    const close = groups.filter(g => !led.has(g.key) && g.top.clue > 0 && ["dollar", "90", "75", "left_list"].includes(g.top.stage));
    const rest = db.lists.filter(e => !led.has(e.key) && (!ui.retailer || e.retailer === ui.retailer) && named(e.name, e.id)).sort((a, b) => String(b.day || "").localeCompare(String(a.day || "")));
    const at = x => `${esc(storeName(x.store))}: ${esc(x.now != null ? money(x.now) : x.last ? "was " + money(x.last) : WORD[x.stage] || money(x.price))}${x.stock != null ? ", " + x.stock + " on shelf" : ""}${x.aisle ? ", aisle " + esc(x.aisle.replace(/^aisle\s*/i, "")) : ""}, ${ago(x.at)}`;
    const group = ({ key, local, top }) => `<li class="deal">${tag(top)}<div class="body"><p class="why">${esc(WORD[top.stage] || pct(top) + "% off")}${top.clue ? `<span class="score">Score ${top.clue}</span>` : ""}</p><h3>${esc(top.name || "Item " + top.sku)}</h3>
      <p class="clues">${esc(top.why ? top.why[0].toUpperCase() + top.why.slice(1) + "." : "")}</p><p class="facts">${local.slice(0, 6).map(at).join("<br>")}${local.length > 6 ? `<br>and ${local.length - 6} more stores` : ""}</p>
      <p class="links"><span class="num">${top.r === "lowes" ? "Item" : "SKU"} ${esc(top.sku)}</span><a href="${esc(linkOf(top))}" target="_blank" rel="noreferrer">Open page</a><button data-trip="${esc(keyOf(top))}" aria-pressed="${!!db.trip[keyOf(top)]}">${db.trip[keyOf(top)] ? "On trip" : "Add to trip"}</button></p></div></li>`;
    return `<div class="head"><h1>Penny list</h1>${linkKey ? "" : `<div class="row"><button class="button" data-act="paste">Add a list</button></div>`}</div>
      <p class="lead">Neither store shows a pulled item at 1¢ or 2¢ online. Your scans follow the trail instead: deep markdowns, then a price that vanishes. More clues, higher score. Only the register knows.</p>
      <form class="filters"><input type="search" id="f-q" aria-label="Search the list" placeholder="Search name or number" value="${esc(ui.q)}">
      <select id="f-retailer" aria-label="Retailer">${option("", "Both retailers", ui.retailer)}${option("homedepot", "Home Depot, 1¢", ui.retailer)}${option("lowes", "Lowe's, 2¢", ui.retailer)}</select></form>
      <h2>Check these first</h2>${leads.length ? `<ul class="deals">${leads.slice(0, 200).map(group).join("")}</ul>` : `<p class="empty">No item shows enough clues right now. ${db.rows.length ? "They appear when a marked-down item loses its price, which takes at least two scans to see." : "Scan first."}</p>`}
      ${close.length ? `<h2>Close to a penny</h2><p>Deep markdowns that can be next. Every scan follows them.</p><ul class="deals">${close.slice(0, ui.shown).map(group).join("")}</ul>${close.length > ui.shown ? `<p><button class="button quiet" data-act="showmore">Show ${Math.min(60, close.length - ui.shown)} more</button></p>` : ""}` : ""}
      <h2>Reported by shoppers</h2><p>Seen at a penny price at some store, not necessarily yours. Your scans check each one at your stores.</p>
      <ul class="deals">${rest.slice(0, 300).map(e => {
        const url = e.retailer === "lowes" ? "https://www.lowes.com/search?searchTerm=" + e.id : "https://www.homedepot.com/s/" + e.id, local = seen.get(e.key) || [];
        const src = /^https:\/\//.test(e.source || "") ? `<a href="${esc(e.source)}" target="_blank" rel="noreferrer">${esc(new URL(e.source).hostname.replace("www.", ""))}</a>` : "your list";
        return `<li class="deal"><div class="tag"><b>${e.retailer === "lowes" ? "2¢" : "1¢"}</b><small>reported</small></div><div class="body">
          <p class="why">${RETAILER[e.retailer]}</p><h3>${esc(e.name || "Item " + e.id)}</h3>
          <p class="facts">${e.day ? "Reported " + esc(e.day) + " by " : "From "}${src}${local.slice(0, 4).map(x => "<br>" + at(x)).join("")}</p>
          <p class="links"><span class="num">${e.retailer === "lowes" ? "Item" : "SKU"} ${esc(e.id)}</span><a href="${url}" target="_blank" rel="noreferrer">Check price</a>${linkKey ? "" : `<button data-drop="${esc(e.key)}">Remove</button>`}</p></div></li>`;
      }).join("") || `<li class="empty">${ui.retailer === "homedepot" ? "No Home Depot reports yet. Copy one from a page below and press Add a list." : "Nothing matches."}</li>`}</ul>
      ${linkKey ? "" : `<h2>Public lists to copy from</h2>
      <p>Open one, copy the items you want, then press Add a list. These sites do not allow automatic collection, so PennyScope never does it for you.</p>
      <ul class="plain"><li><a href="https://www.pennycentral.com/penny-list" target="_blank" rel="noreferrer">PennyCentral, Home Depot 1¢ items</a></li>
      <li><a href="https://scouter.app/penny-list" target="_blank" rel="noreferrer">Scouter, Home Depot 1¢ items</a></li>
      <li><a href="https://pennypinchinmom.com/home-depot-penny-list/" target="_blank" rel="noreferrer">Penny Pinchin' Mom, Home Depot 1¢ items</a></li>
      <li><a href="https://clearancefinds.com/alerts/lowes-penny-list-december-2026/" target="_blank" rel="noreferrer">ClearanceFinds, Lowe's 2¢ items</a></li></ul>`}`;
  },

  check() {
    const { n, kinds } = readNumber(ui.code);
    const rows = n ? db.rows.filter(x => x.sku === n || x.item === n) : [], listed = n ? db.lists.filter(e => e.id === n) : [];
    const go = (url, label) => `<a class="button" href="${url}" target="_blank" rel="noreferrer">${label}</a>`;
    return `<h1>Check an item</h1><p class="lead">Type the SKU or item number from the shelf label, or the barcode number.</p>
      <form id="checkForm" class="checkbox"><input id="code" inputmode="numeric" autocomplete="off" aria-label="Item number" placeholder="1010206761" value="${esc(ui.code)}"><button class="button">Check</button>
      ${"BarcodeDetector" in window && navigator.mediaDevices ? `<button type="button" class="button quiet" data-act="camera">Scan barcode</button>` : ""}</form><div id="cam"></div>
      ${ui.code && !kinds.length ? `<p class="warn">That does not look like a store number. Home Depot SKUs have 6 or 10 digits, Lowe's item numbers 4 to 8, barcodes 12.</p>` : ""}
      ${kinds.length ? `<div class="row">${kinds.includes("lowes") && !kinds.includes("upc") ? go("https://www.lowes.com/search?searchTerm=" + n, "Look up at Lowe's") : ""}
        ${kinds.includes("internet") ? go("https://www.homedepot.com/p/" + n, "Open at Home Depot") : ""}${kinds.includes("homedepot") ? go("https://www.homedepot.com/s/" + n, "Look up at Home Depot") : ""}
        ${kinds.includes("upc") ? go("https://www.homedepot.com/s/" + n, "Look up at Home Depot") + go("https://www.lowes.com/search?searchTerm=" + n, "Look up at Lowe's") : ""}</div>
        ${listed.map(e => `<p class="warn good">On the penny list for ${RETAILER[e.retailer]}${e.day ? ", reported " + esc(e.day) : ""}.</p>`).join("")}
        ${rows.length ? `<h2>Seen at your stores</h2><ul class="deals">${rows.map(card).join("")}</ul>` : `<p class="hint">Your saved deals do not include this number.</p>`}` : ""}
      <h2>Before you reach the register</h2><ul class="plain"><li>Use the retailer's own app, set to this store, and compare the price with the label.</li><li>A store may decline to sell a removed item. Be polite and move on.</li></ul>`;
  },

  trip() {
    const items = Object.entries(db.trip).map(([key, saved]) => ({ key, x: db.rows.find(r => keyOf(r) === key) || saved })).filter(t => t.x && t.x.sku).sort((a, b) => compare("aisle")(a.x, b.x));
    if (!items.length) return `<h1>Trip</h1><p class="lead">Add deals to your trip and they line up here by store and aisle.</p><p><a class="button" href="#deals">Pick deals</a></p>`;
    let last = "", out = "";
    for (const { key, x } of items) {
      if (x.store !== last) { out += `${last ? "</ul>" : ""}<h2>${RETAILER[x.r]} ${esc(storeName(x.store))}</h2><ul class="deals">`; last = x.store; }
      out += card(x).replace("</div></li>", `<div class="results" role="group" aria-label="What happened">${Object.entries(RESULTS).map(([v, l]) => `<button data-result="${v}" data-key="${esc(key)}" aria-pressed="${db.results[key] === v}">${l}</button>`).join("")}</div></div></li>`);
    }
    return `<div class="head"><h1>Trip, ${items.length} item${items.length === 1 ? "" : "s"}</h1><div class="row"><button class="button" data-act="phonetrip">Send to phone</button><button class="button quiet" data-act="cleartrip">Clear trip</button></div></div>${out}</ul>`;
  },

  stores() {
    return `<h1>Stores near you</h1><form id="zipForm" class="checkbox"><input id="zip" inputmode="numeric" maxlength="5" pattern="[0-9]{5}" aria-label="ZIP code" placeholder="ZIP code" value="${esc(db.zip)}" required>
      <select id="radius" aria-label="Distance">${[10, 25, 50, 100].map(n => option(n, n + " miles", db.radius)).join("")}</select><button class="button">Find stores</button></form><div id="near">${db.zip ? "<p>Looking.</p>" : ""}</div>`;
  },

  learn() {
    return `<h1>How penny items work</h1><div class="prose">
      <p class="lead">When a store is told to remove an item, its register price can drop to almost nothing. Nobody is meant to buy it, so no sign says so. Neither retailer publishes a schedule. What follows comes from shoppers.</p>
      <h2>Home Depot, 1¢</h2><ul><li>Clearance steps down over weeks. Endings such as .06 are reported early and .03 or .02 late.</li><li>When the clearance price vanishes online while units stay on the shelf, the item may have gone to a penny. PennyScope marks that as a penny lead.</li><li>An item with no price that only ships from a warehouse is not a lead, and PennyScope leaves it out.</li></ul>
      <h2>Lowe's, 2¢</h2><ul><li>Shoppers report a final price of 2¢, and sometimes 1¢.</li><li>Markdowns are reported around 30%, 50%, then 75% or 90% before that.</li></ul>
      <h2>What each label means</h2><dl><dt>Penny price listed</dt><dd>The store's own page showed 1¢ or 2¢.</dd><dt>On shelf, no price</dt><dd>Clearance, units at that store, and no clearance price.</dd><dt>Price disappeared</dt><dd>An earlier scan saw a markdown there. It is now gone.</dd><dt>Reported</dt><dd>Someone posted it for some store. It says nothing about yours.</dd></dl>
      <h2>Sources</h2><ul><li><a href="https://scavenger.ai/blog/lowes-clearance-schedule" target="_blank" rel="noreferrer">Scavenger, Lowe's clearance schedule</a></li><li><a href="https://scavenger.ai/blog/lowes-penny-items-explained" target="_blank" rel="noreferrer">Scavenger, Lowe's penny items explained</a></li><li><a href="https://clearancefinds.com/lowes-penny-deals/" target="_blank" rel="noreferrer">ClearanceFinds, Lowe's penny deals</a></li></ul></div>`;
  },

  scan() {
    const s = ui.status, c = ui.settings;
    if (!s || !c) return `<h1>Scanner</h1><p class="lead">Starting the scanner.</p>`;
    const stopped = s.progress.state === "blocked", waiting = s.checkpoint && s.checkpoint.status !== "finished" && !s.running;
    return `<div class="scanner ${s.running ? "live" : stopped ? "stopped" : ""}"><p class="state">${s.paused ? "Paused" : s.running ? "Scanning" : stopped ? "Stopped" : "Ready"}</p>
      <p class="progress">${esc(s.progress.text)}</p>
      <div class="row">${s.running ? `<button class="button" data-act="${s.paused ? "unpause" : "pause"}">${s.paused ? "Resume" : "Pause"}</button>` : waiting ? `<button class="button" data-act="resume">Continue Home Depot scan</button><button class="button quiet" data-act="clearCheckpoint">Discard it</button><button class="button quiet" data-run="lowes">Lowe's only</button><button class="button quiet" data-run="lowes-deep">Deep Lowe's scan</button>` : `<button class="button" data-act="scanall">Scan both now</button>
        <button class="button quiet" data-run="clearance">Home Depot only</button><button class="button quiet" data-run="lowes">Lowe's only</button><button class="button" data-run="deep-both">Deep scan both</button>${s.lowesPlan ? `<button class="button quiet" data-run="lowes-deep">Continue deep Lowe's scan</button>` : ""}`}</div>
      ${s.running ? "" : `<p class="hint">Scan both now takes the clearance lists. Deep scan both also checks your whole Home Depot SKU list and every Lowe's store in your area, so give it a few hours.</p>`}
      ${s.queue && s.queue.length ? `<p class="facts">Next in line: ${esc(s.queue.map(t => SCANS[t] || t).join(", "))}</p>` : ""}</div>
      ${scheduleHtml(s, c)}
      <div class="columns"><section><h2>Your area</h2><form id="areaForm" class="checkbox"><input id="azip" inputmode="numeric" maxlength="5" pattern="[0-9]{5}" aria-label="ZIP code" value="${esc(c.zip)}" required>
        <select id="aradius" aria-label="Distance">${[5, 10, 15, 25, 35, 50, 75, 100].map(n => option(n, n + " miles", c.radius)).join("")}</select><button class="button">Save</button></form><div id="area"></div></section>
      ${phoneHtml()}
      <section><h2>This computer</h2><label><input type="checkbox" id="auto"${ui.auto ? " checked" : ""}> Start with this computer</label>
        <p class="hint">Closing the window keeps scans going in the tray. The computer has to be awake. A scan missed while it slept runs when it wakes.</p></section>
      <section><h2>Retailer windows</h2><p>The scanner reads normal store pages in the background. Open one to pick your Lowe's store, sign in, or see why a scan stopped.</p>
        <div class="row"><button class="button quiet" data-shop="homedepot">Home Depot</button><button class="button quiet" data-shop="lowes">Lowe's</button></div></section>
      <section><h2>More</h2><p>Speed, page limits and single stores, run history and CSV export.</p><p><a class="button quiet" href="/scanner/dashboard.html">Advanced scanner</a></p></section></div>`;
  }
};

const after = {
  async stores() {
    if (!db.zip) return;
    const found = await nearby(db.zip, db.radius), box = $("#near");
    if (!box) return;
    if (!found) { box.innerHTML = `<p class="warn">ZIP ${esc(db.zip)} was not found.</p>`; return; }
    box.innerHTML = `<p class="lead">${found.stores.length} stores within ${db.radius} miles of ${esc(found.place)}.</p><ul class="stores">${found.stores.map(s => `<li><span class="mi">${s.mi.toFixed(1)} mi</span><div><h3>${RETAILER[s.r]} ${esc(s.name)}</h3>
      <p class="facts">Store ${esc(s.id.replace("L", ""))}${s.address ? " · " + esc(s.address) : ""}</p></div><a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(RETAILER[s.r] + " " + s.name + " near " + s.lat + "," + s.lon)}" target="_blank" rel="noreferrer">Map</a></li>`).join("")}</ul>`;
  },
  async scan() {
    if (!ui.settings) return;
    const found = await nearby(ui.settings.zip, ui.settings.radius), box = $("#area");
    if (!box) return;
    if (!found) { box.innerHTML = `<p class="warn">ZIP not found.</p>`; return; }
    const hd = found.stores.filter(s => s.r === "homedepot"), lw = new Set(ui.settings.lowesStores.match(/\d{4}/g) || []);
    box.innerHTML = `<p>${esc(found.place)}. ${hd.length} Home Depot store${hd.length === 1 ? "" : "s"}. ${lw.size ? "Lowe's: " + esc([...lw].map(id => storeName("L" + id)).join(", ")) + ". " + (lw.size > 1 ? "Regular scans take one in turn. Deep scans cover all " + lw.size + "." : "Every Lowe's scan reads this store.") : "Lowe's uses the store picked in its window."}</p>`;
  }
};

let drawn = "";
function draw(keepFocus = false) {
  const v = view(), active = document.activeElement, id = keepFocus && active && active.id, pos = id && active.selectionStart;
  $("#nav").innerHTML = VIEWS.map(([k, l]) => `<a href="#${k}"${k === v ? ' aria-current="page"' : ""}>${l}${k === "trip" && Object.keys(db.trip).length ? ` <i>${Object.keys(db.trip).length}</i>` : ""}</a>`).join("");
  if (drawn !== v) { stopCamera(); ui.shown = 60; if (drawn) scrollTo(0, 0); }
  drawn = v;
  $("#main").innerHTML = views[v]();
  if (id && $("#" + id)) { $("#" + id).focus(); try { $("#" + id).setSelectionRange(pos, pos); } catch { /* not a text field */ } }
  if (after[v]) after[v]().catch(() => toast("Store data did not load. Check your connection."));
}

/* ---------- data in and out ---------- */
function take(data, label) {
  if (!data) { toast("That is not a PennyScope deals file."); return false; }
  db.rows = desktop ? data.rows : mergeRows(db.rows, data.rows);
  Object.assign(db.stores, data.stores);
  if (desktop) db.lists = data.lists; else if (data.lists.length) db.lists = mergeLists(db.lists, data.lists).list;
  db.at = data.at; save();
  if (label) toast(label + " " + data.rows.length + " deals.");
  return true;
}
/* ---------- deals from the owner's computer ---------- */
function freshness() {
  const hours = (Date.now() - Date.parse(db.at)) / 3600000;
  return `<p id="fresh" class="${hours > 24 ? "warn" : "hint"}">Sent by your computer ${esc(ago(db.at))}.${hours > 24 ? " Check that it is on and PennyScope is running." : " This page updates by itself."}</p>`;
}
let pulling = false;
async function pull() {
  if (!linkKey || pulling) return;
  pulling = true;
  const before = ui.linkError + db.at, first = !db.rows.length;
  try {
    const res = await fetch("deals.json", { cache: "no-cache" });
    if (!res.ok) throw Error(res.status === 404 ? "Your computer has not sent any deals yet." : "The deals could not be loaded.");
    const file = await res.json();
    if (file.at !== db.at) {
      const data = await unlock(file, linkKey).catch(() => null);
      if (!data) throw Error("This link is out of date. On your computer, open Scan, press Show phone code and scan it again.");
      db.rows = data.rows; db.stores = data.stores; db.lists = data.lists; db.at = file.at; save();
    }
    ui.linkError = "";
  } catch (e) { ui.linkError = e instanceof TypeError ? "No connection. Try again when you have signal." : e.message; if (db.rows.length) toast(ui.linkError); }
  finally { pulling = false; }
  if (!first && before === ui.linkError + db.at) { const p = $("#fresh"); if (p) p.outerHTML = freshness(); return; }
  if (!/INPUT|SELECT/.test(document.activeElement?.tagName || "") && !$("#dialog").open) draw(drawn === view() && db.rows.length > 0);
}
function inbox() {
  try { const raw = localStorage.getItem(INBOX); if (!raw) return; localStorage.removeItem(INBOX); if (take(cleanExport(JSON.parse(raw)), "Received")) draw(); } catch { toast("The incoming deals could not be read."); }
}
async function readLink() {
  const code = location.hash.match(/^#d=([\w-]+)$/);
  if (!code) return;
  const data = await unpackRows(code[1]).catch(() => null);
  history.replaceState(null, "", location.pathname + "#deals");
  if (data && data.rows.length) take(data, "Opened"); else toast("That link is damaged or incomplete.");
}
function saveFile(name, text, type) {
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
function dialog(html) {
  const d = $("#dialog"); d.innerHTML = html + `<button class="close" data-act="close" aria-label="Close">Close</button>`; if (!d.open) d.showModal(); return d;
}
async function phoneCode() {
  const { default: qrcode } = await import("./vendor/qrcode.mjs"), p = ui.phone, qr = qrcode(0, "M");
  qr.addData(p.link); qr.make();
  dialog(`<h2>Your deals on your phone</h2><div class="qr">${qr.createSvgTag({ cellSize: 4, margin: 8, scalable: true })}</div>
    <ol><li>Point your phone's camera at the code and open the link.</li><li>Add that page to your home screen. On iPhone: Share, then Add to Home Screen. On Android: the menu, then Add to Home screen.</li><li>From now on, open that icon. New deals are already there.</li></ol>
    <div class="row"><button class="button" data-copy="${esc(p.link)}">Copy the link</button></div><p class="hint">You only scan this once per phone. Anyone with the link can see your deals, so share it only with people you trust.</p>`);
}
function phoneSetup(error = "", site = "") {
  dialog(`<h2>Automatic phone page</h2><p>After every scan, PennyScope updates your own Vercel site. You need a key that lets it do that.</p>
    <ol><li>Open <a href="https://vercel.com/account/tokens" target="_blank" rel="noreferrer">vercel.com/account/tokens</a> and sign in.</li><li>Name the key PennyScope. Under Scope, pick your PennyScope project only. Pick the longest expiration.</li><li>Press Create and copy the key. Vercel shows it once.</li><li>Paste it here. Never send it to anyone.</li></ol>
    <form id="phoneForm"><label class="wide">Your site's address <input id="ph-site" type="url" required placeholder="https://your-site.vercel.app" value="${esc(site || (ui.settings && ui.settings.siteUrl) || "")}"></label>
    <label class="wide">Vercel key <input id="ph-key" type="password" required autocomplete="off" spellcheck="false"></label>
    <p id="ph-out" role="status" class="${error ? "warn" : ""}">${esc(error)}</p><button class="button">Connect</button></form>
    <p class="hint">This replaces the page at that address with the newest PennyScope page. If Vercel asks visitors of that address to log in, PennyScope adds a free open vercel.app address to your project. Deals are locked so only your private link opens them. The key stays on this computer.</p>`);
}
function phoneHtml() {
  const p = ui.phone;
  if (!p) return "";
  if (!p.on) return `<section><h2>Your phone</h2><p>Have every scan show up on your phone by itself.</p><div class="row"><button class="button" data-act="phonesetup">Set up automatic phone page</button></div></section>`;
  const text = p.busy ? (p.phase || "Sending") + "." : p.error ? "Last update failed. " + p.error : p.waiting ? "New deals go out within 15 minutes." : "Up to date. Sent " + ago(new Date(p.at).toISOString()) + ".";
  return `<section><h2>Your phone</h2><p class="${p.error && !p.busy ? "warn" : ""}">${esc(text)}</p><div class="row"><button class="button" data-act="phonecode">Show phone code</button><button class="button quiet" data-act="phonenow"${p.busy ? " disabled" : ""}>Update now</button><button class="button quiet" data-act="phoneoff"${p.busy ? " disabled" : ""}>Turn off</button></div></section>`;
}
const exported = async () => { const out = await desktop.sendMessage({ action: "siteExport" }); if (!out || !out.ok) throw Error("The scanner is still starting. Try again in a moment."); return out.data; };
async function phone(rows) {
  const base = desktop ? (ui.settings && ui.settings.siteUrl) || SITE : location.origin + location.pathname;
  const address = `<form id="siteForm" class="checkbox"><input id="siteAddress" type="url" required aria-label="Your PennyScope web address" placeholder="https://your-site.vercel.app" value="${esc(base)}"><button class="button${base ? " quiet" : ""}">Save</button></form>`;
  if (!base) { dialog(`<h2>Send to phone</h2><p>Enter the web address of your own PennyScope page. Your phone opens the deals there.</p>${address}${desktop ? `<p><button class="button quiet" data-act="phonesetup">Make it automatic instead</button></p>` : ""}`); return; }
  const { default: qrcode } = await import("./vendor/qrcode.mjs");
  const link = base + "#d=" + await packRows(rows.slice(0, 250), db.stores);
  let few = Math.min(rows.length, 40), short = "";
  while (few && (short = base + "#d=" + await packRows(rows.slice(0, few).map(x => ({ ...x, item: "" })), {}, 26)).length > 1150) few--;
  const qr = qrcode(0, "L"); qr.addData(short); qr.make();
  dialog(`<h2>Send to phone</h2><div class="qr">${qr.createSvgTag({ cellSize: 4, margin: 8, scalable: true })}</div><p>Scan with your phone's camera for the top ${few} deal${few === 1 ? "" : "s"}.${rows.length > few ? ` The link holds ${Math.min(rows.length, 250)}.` : ""}</p>
    <div class="row"><button class="button" data-copy="${esc(link)}">Copy the link</button></div><p class="hint">The deals are inside the link itself. Nothing is uploaded.</p>${desktop && !(ui.phone && ui.phone.on) ? `<p><button class="button quiet" data-act="phonesetup">Make it automatic instead</button></p>` : ""}${desktop ? `<details><summary>Change web address</summary>${address}</details>` : ""}`);
}

/* ---------- camera ---------- */
let stream = null;
function stopCamera() { clearInterval(scanTimer); if (stream) for (const t of stream.getTracks()) t.stop(); stream = null; }
async function camera() {
  if (stream) { stopCamera(); $("#cam").innerHTML = ""; return; }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
    $("#cam").innerHTML = `<video muted playsinline></video><p class="hint">Hold the barcode inside the picture.</p>`;
    const video = $("#cam video"); video.srcObject = stream; await video.play();
    const reader = new window.BarcodeDetector({ formats: ["upc_a", "upc_e", "ean_13", "code_128", "itf"] });
    scanTimer = setInterval(async () => {
      const hit = (await reader.detect(video).catch(() => []))[0];
      if (hit && stream && /^\d{4,14}$/.test(hit.rawValue)) { stopCamera(); ui.code = hit.rawValue; draw(); }
    }, 250);
  } catch { stopCamera(); toast("The camera is not available. Type the number instead."); }
}

/* ---------- desktop engine ---------- */
let core = null, lastRun = null, lastText = "";
async function refresh(force) {
  const s = await desktop.sendMessage({ action: "getStatus" }).catch(() => null);
  if (!s || !s.ok) return;
  const done = s.lastRun && s.lastRun.id, grew = done !== lastRun || force;
  ui.status = s; ui.settings = s.settings; ui.phone = await desktop.call("phoneStatus").catch(() => null);
  if (grew || (s.running && Date.now() - refresh.at > 20000)) {
    lastRun = done; refresh.at = Date.now();
    const out = await desktop.sendMessage({ action: "siteExport" }).catch(() => null);
    if (out && out.ok) { take(cleanExport(out.data)); if (view() !== "scan" && !(document.activeElement && /INPUT|SELECT/.test(document.activeElement.tagName))) draw(); }
  }
  const text = JSON.stringify([s.progress.text, s.running, s.paused, s.queue, done, s.alarms, s.checkpoint && s.checkpoint.status, !!s.lowesPlan, ui.phone]);
  $("#strip").hidden = !s.running; $("#strip").textContent = s.running ? s.progress.text : "";
  if (view() === "scan" && text !== lastText && !$("#areaForm")?.contains(document.activeElement)) draw();
  lastText = text;
}
refresh.at = 0;
async function saveSettings(change) {
  core = core || await import("/scanner/core.js");
  // Start from what is stored now. The settings page may have changed it since.
  const stored = (await desktop.storage.get("pennytool_v6_settings")).pennytool_v6_settings;
  ui.settings = core.sanitizeSettings({ ...(stored || ui.settings), ...change });
  await desktop.storage.set({ pennytool_v6_settings: ui.settings });
  await desktop.sendMessage({ action: "settingsChanged" });
}
async function saveLists(list) {
  db.lists = list; save();
  if (desktop) { const { metaSet } = await import("/scanner/db.js"); await metaSet("pennyLists", list); }
}

/* ---------- events ---------- */
const acts = {
  showmore() { ui.shown += 60; draw(); }, close() { $("#dialog").close(); }, camera,
  phone: () => ui.phone && ui.phone.on ? phoneCode() : phone(filtered()),
  pull, phonecode: phoneCode, phonesetup: () => phoneSetup(),
  async phonenow() {
    const job = desktop.call("phoneUpdate", await exported()); await refresh();
    const out = await job.catch(e => ({ ok: false, reason: e.message })); await refresh(); toast(out.ok ? "Your phone page is up to date." : out.reason);
  },
  async phoneoff() {
    toast("Turning off. This can take a minute.");
    const out = await desktop.call("phoneOff"); await refresh();
    toast(out.removed ? "Turned off. Your deals were taken off the site." : "Turned off. The last deals stay on the site, locked. You can delete the key at Vercel.");
  },
  phonetrip: () => phone(Object.entries(db.trip).map(([k, v]) => db.rows.find(r => keyOf(r) === k) || v).filter(x => x && x.sku).sort(compare("aisle"))),
  cleartrip() { db.trip = {}; save(); draw(); },
  more() { dialog(`<h2>Deals file</h2><p>Move deals between devices, or keep a copy.</p><div class="row"><button class="button" data-act="savejson">Save deals file</button><button class="button quiet" data-act="savecsv">Save as CSV</button>${desktop ? "" : `<button class="button quiet" data-act="import">Open a deals file</button><button class="button quiet" data-act="wipe">Remove all deals</button>`}</div>`); },
  savejson() { saveFile("pennyscope-deals.json", JSON.stringify({ format: "pennyscope-export-v1", at: db.at, stores: db.stores, lists: db.lists, rows: db.rows }), "application/json"); },
  savecsv() {
    const cell = v => { const s = String(v ?? ""); return '"' + (/^[=+\-@\t\r]/.test(s) ? "'" + s : s).replaceAll('"', '""') + '"'; };
    saveFile("pennyscope-deals.csv", ["retailer,store,store_name,number,name,regular,clearance,percent_off,signal,stock,aisle,seen,link", ...filtered().map(x => [RETAILER[x.r], x.store.replace("L", ""), storeName(x.store), x.sku, x.name, x.price, x.now, pct(x), isSignal(x) ? WORD[x.stage] : "", x.stock, x.aisle, x.at, linkOf(x)].map(cell).join(","))].join("\r\n"), "text/csv");
  },
  import() {
    const input = document.createElement("input"); input.type = "file"; input.accept = ".json,application/json";
    input.onchange = async () => { let data = null; try { data = cleanExport(JSON.parse(await input.files[0].text())); } catch { /* reported by take */ } if (take(data, "Opened")) { $("#dialog").close(); location.hash = "deals"; draw(); } };
    input.click();
  },
  wipe() { db.rows = []; db.at = ""; save(); $("#dialog").close(); draw(); },
  paste() {
    dialog(`<h2>Add a penny list</h2><form id="pasteForm"><label>These are from <select id="p-r">${option("homedepot", "Home Depot, SKU numbers", "homedepot")}${option("lowes", "Lowe's, item numbers", "")}</select></label>
      <textarea id="p-t" rows="8" aria-label="List text" placeholder="SKU 1010-206-761 Moen faucet 12/30/2026"></textarea><button class="button">Add items</button><p id="p-out" role="status" class="hint">Paste text from a group, newsletter or web page. Numbers, names and dates are picked out.${desktop ? " The next scans check them first." : ""}</p></form>`);
  },
  addtime() { draft.times.push("12:00"); drawPlan(); },
  removeplan: () => savePlans(ui.settings.schedule.filter(e => e.id !== draft.id)),
  async resetplan() { await savePlans(plans.DEFAULT_SCHEDULE); toast("Standard schedule restored."); },
  async scanall() { await desktop.sendMessage({ action: "runNow", type: "clearance" }); await desktop.sendMessage({ action: "runNow", type: "lowes" }); setTimeout(refresh, 400); }
};
document.addEventListener("click", async e => {
  const el = e.target.closest("button"); if (!el) return;
  const d = el.dataset;
  if (d.act && acts[d.act]) return acts[d.act]();
  if (d.act && desktop) { const out = await desktop.sendMessage({ action: d.act }); if (out && !out.ok) toast(out.reason); return refresh(); }
  if (d.run) { const out = await desktop.sendMessage({ action: "runNow", type: d.run }); if (out && !out.ok) toast("An unfinished scan is waiting. Continue or discard it first."); return setTimeout(refresh, 400); }
  if (d.edit != null) return editPlan(d.edit);
  if (d.untime) { draft.times.splice(+d.untime, 1); return drawPlan(); }
  if (d.shop) return desktop.call("showRetailer", d.shop);
  if (d.copy) { try { await navigator.clipboard.writeText(d.copy); toast("Link copied."); el.textContent = "Copied"; } catch { toast("Copying was blocked by the browser."); } return; }
  if (d.trip) { if (db.trip[d.trip]) delete db.trip[d.trip]; else db.trip[d.trip] = db.rows.find(x => keyOf(x) === d.trip); save(); return draw(); }
  if (d.drop) { await saveLists(db.lists.filter(x => x.key !== d.drop)); return draw(); }
  if (d.result) {
    const off = db.results[d.key] === d.result; if (off) delete db.results[d.key]; else db.results[d.key] = d.result; save(); draw();
    if (desktop) { const [store, sku] = d.key.split("|"); await desktop.sendMessage({ action: "feedback", store, sku, type: off ? "" : d.result }); }
  }
});
document.addEventListener("input", e => {
  const t = e.target, map = { "f-q": ["q", t.value], "f-retailer": ["retailer", t.value], "f-store": ["store", t.value], "f-min": ["min", +t.value], "f-sort": ["sort", t.value], "f-signal": ["signal", t.checked], "f-shelf": ["shelf", t.checked] }[t.id];
  if (map) { ui[map[0]] = map[1]; ui.shown = 60; draw(true); }
  if (t.id === "autoScans") saveSettings({ autoScans: t.checked }).then(() => refresh(true)).then(() => draw());
  if (t.dataset.on) savePlans(ui.settings.schedule.map(e => e.id === t.dataset.on ? { ...e, on: t.checked } : e));
  if (draft && t.closest("#planForm")) {
    if (t.id === "e-what") draft.what = t.value;
    if (t.dataset.day) draft.days = [...document.querySelectorAll("[data-day]:checked")].map(x => +x.dataset.day);
    if (t.id === "e-every") draft.every = +t.value;
    if (t.id === "e-start") draft.start = t.value || "00:00";
    if (t.id === "e-end") draft.end = t.value;
    if (t.dataset.time) draft.times[+t.dataset.time] = t.value;
    if (t.name === "mode") { draft.mode = t.value; return drawPlan(); }
    if (t.id === "e-window") { draft.end = t.checked ? "21:00" : ""; return drawPlan(); }
    previewPlan();
  }
  if (t.id === "auto") desktop.call("setAutoStart", t.checked).then(on => { ui.auto = on; t.checked = on; });
});
document.addEventListener("submit", async e => {
  e.preventDefault();
  const id = e.target.id;
  if (id === "checkForm") { ui.code = $("#code").value.trim(); draw(); }
  if (id === "zipForm") { db.zip = $("#zip").value; db.radius = +$("#radius").value; save(); draw(); }
  if (id === "areaForm") {
    const zip = $("#azip").value, radius = +$("#aradius").value, found = await nearby(zip, radius);
    if (!found) return toast("ZIP " + zip + " was not found.");
    await saveSettings({ areaMode: "zip", zip, radius, lowesStores: found.stores.filter(s => s.r === "lowes").slice(0, 8).map(s => s.id.slice(1)).join(", ") });
    db.zip = zip; db.radius = [10, 25, 50, 100].find(n => n >= radius); save(); document.activeElement.blur(); draw(); toast("Area saved.");
  }
  if (id === "planForm") {
    const clean = previewPlan(); if (!clean) return;
    const list = ui.settings.schedule;
    if (draft.isNew && list.length >= plans.MAX_ENTRIES) return toast("You can have up to " + plans.MAX_ENTRIES + " automatic scans.");
    await savePlans(draft.isNew ? [...list, clean] : list.map(e => e.id === clean.id ? clean : e)); toast("Schedule saved.");
  }
  if (id === "phoneForm") {
    const site = $("#ph-site").value, key = $("#ph-key").value, button = $("#phoneForm button");
    button.disabled = true; $("#ph-out").className = ""; $("#ph-out").textContent = "Connecting and sending your deals. This can take a minute or two.";
    try { ui.phone = await desktop.call("phoneConnect", { site, key, payload: await exported() }); await saveSettings({ siteUrl: ui.phone.site }); await refresh(); draw(true); await phoneCode(); }
    catch (e2) { phoneSetup(e2.message, site); }
    return;
  }
  if (id === "siteForm") {
    core = core || await import("/scanner/core.js");
    const siteUrl = core.cleanSiteUrl($("#siteAddress").value);
    if (!siteUrl) return toast("Use the full address, starting with https.");
    await saveSettings({ siteUrl }); acts[view() === "trip" ? "phonetrip" : "phone"]();
  }
  if (id === "pasteForm") {
    const retailer = $("#p-r").value, found = parsePennyText($("#p-t").value, { retailer, source: "Pasted list" });
    if (!found.length) { $("#p-out").textContent = retailer === "lowes" ? "No item numbers found. Lowe's numbers look like Item #515933." : "No SKUs found. Home Depot SKUs have 6 or 10 digits."; return; }
    const out = mergeLists(db.lists, found); await saveLists(out.list); $("#dialog").close(); draw(); toast(out.added + " added, " + out.updated + " updated.");
  }
});
addEventListener("hashchange", async () => { if (location.hash.startsWith("#d=")) await readLink(); draw(); });
addEventListener("pennyscope-inbox", inbox);
addEventListener("storage", e => { if (e.key === INBOX) inbox(); });

await readLink();
if (!linkKey) inbox();
draw();
loadDirectory().then(() => { if (["deals", "list", "trip"].includes(view())) draw(true); }).catch(() => {});
if (desktop) {
  ui.auto = await desktop.call("getAutoStart").catch(() => false);
  await refresh(true); if (!location.hash) draw();
  setInterval(refresh, 2000);
} else if (linkKey) {
  await pull();
  document.addEventListener("visibilitychange", () => { if (!document.hidden) pull(); });
  setInterval(() => { if (!document.hidden) pull(); }, 300000);
}
if (!desktop && "serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
