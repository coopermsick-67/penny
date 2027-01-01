// PennyScope screen. Every number comes from /api/state; nothing is worked out twice here.
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const money = (c) => (c == null ? "unknown" : "$" + (c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const CLEARANCE = ["under1", "dollar", "c75", "c50"];
const LABELS = { confirmed: "Rang $0.01", rang_normal: "Rang normal", not_found: "Not found", pulled: "Pulled", associate_cent: "Associate lookup $0.01", associate_not_found: "Lookup $0.01, not found", tag_price: "Tag price shown" };
const SIGNALS = { cent: "Showed $0.01", fingerprint: "No clearance price shown", price_gone: "Price record incomplete", clearance: "Clearance price shown", normal: "Regular price", elsewhere: "Seen at another store only" };
const isLowes = (id) => /^L/.test(id ?? "");
const floor = (store) => (isLowes(store) ? "$0.02" : "$0.01");
const at = (text, store) => text.replace("$0.01", floor(store));
const plainId = (id) => String(id ?? "").replace(/^L(?=\d)/, "");
const inStore = (store) => ui.store === "all" || store === ui.store || (ui.store === "lowes" && isLowes(store)) || (ui.store === "homedepot" && !isLowes(store));
const SHOW = {
  hunt: ["Penny hunt list", (i) => i.band === "penny" && !i.archive.length],
  penny: ["All penny", (i) => i.band === "penny"],
  archived: ["Archived penny", (i) => i.archive.length > 0],
  under1: ["Under $1", (i) => i.bands.includes("under1")],
  c75: ["75%+ off", (i) => i.bands.includes("c75")],
  c50: ["50-74% off", (i) => i.bands.includes("c50")],
  dollar: ["Dollar deals, $50+ retail under $2", (i) => i.bands.includes("dollar")],
  unverified: ["Unverified price", (i) => i.band === "unverified"],
  elsewhere: ["Seen at other stores only", (i) => i.band === "elsewhere"],
};
const deal = (i) => CLEARANCE.includes(i.band);
const SEGS = { all: (i) => SHOW.hunt[1](i) || deal(i), penny: SHOW.hunt[1], clearance: deal };
const SORTS = {
  best: ["Best first", (a, b) => rank(b) - rank(a) || b.score - a.score || (b.resale?.score ?? 0) - (a.resale?.score ?? 0) || (b.was ?? 0) - (a.was ?? 0)],
  aisle: ["Aisle order", (a, b) => b.locExact - a.locExact || a.aisle.localeCompare(b.aisle, "en", { numeric: true })],
  profit: ["Estimated profit", (a, b) => (b.resale?.profit ?? -1e9) - (a.resale?.profit ?? -1e9)],
  off: ["Percent off", (a, b) => (b.pct ?? -1) - (a.pct ?? -1)],
  newest: ["Newest scan", (a, b) => (b.lastSeen ?? "").localeCompare(a.lastSeen ?? "")],
};
// Open leads, then clearance by resale score, then pennies already confirmed.
const rank = (i) => (i.label === "confirmed" ? -1 : i.band === "penny" ? 1000 : deal(i) ? (i.resale?.score ?? 0) : 0);

let S = null, limit = 30;
const ui = { store: "3844", seg: "penny", show: null, sort: "best", exact: false, stock: false, fresh: false, q: "" };
const storeName = (id) => S.stores.find((s) => s.id === id)?.name ?? id;
const ago = (i) => (i.age == null ? "never scanned here" : i.age === 0 ? "scanned today" : `scanned ${i.age} day${i.age > 1 ? "s" : ""} ago`);

async function post(url, body, headers = {}) {
  const r = await fetch(url, { method: "POST", headers: { "x-pennyscope": "1", ...headers }, body });
  const j = await r.json().catch(() => ({ error: "PennyScope did not answer. Is it still running?" }));
  if (!r.ok) throw new Error(j.error);
  return j;
}
const load = async () => { S = window.__STATE__ ?? (await (await fetch("api/state")).json()); };
const toast = (t) => { $("toast").textContent = t; $("toast").classList.add("on"); clearTimeout(toast.t); toast.t = setTimeout(() => $("toast").classList.remove("on"), 3000); };

const pic = (i) => {
  const p = S.products[i.sku]?.photo;
  return p ? `<img class="pic" src="${esc(p)}" alt="${esc(i.name || "SKU " + i.sku)}" loading="lazy" decoding="async">` : `<div class="pic nopic">No exact photo yet</div>`;
};
document.addEventListener("error", (e) => { if (e.target.classList?.contains("pic")) { const d = document.createElement("div"); d.className = "pic nopic"; d.textContent = "No exact photo yet"; e.target.replaceWith(d); } }, true);

function badges(i) {
  const b = (c, t) => `<span class="badge ${c}">${t}</span>`, off = i.pct == null ? "" : b("", `${i.pct}% OFF`);
  switch (i.band) {
    case "penny": return b("b-penny", isLowes(i.store) ? "2 CENTS $0.02" : "PENNY $0.01") + (i.label === "confirmed" ? b("b-confirmed", "CONFIRMED") : b("b-finger", i.signal === "cent" ? "PRICE SEEN" : "FINGERPRINT"));
    case "not_penny": return b("b-bad", "RANG NORMAL");
    case "under1": return b("b-penny", "UNDER $1") + off;
    case "dollar": return b("b-penny", "DOLLAR DEAL") + off;
    case "c75": case "c50": return b("b-plain", "CLEARANCE") + off;
    case "unverified": return b("b-bad", "UNVERIFIED");
    default: return b("b-plain", i.band === "elsewhere" ? "OTHER STORES ONLY" : "NOT A DEAL");
  }
}
function priceLine(i) {
  const retail = i.was == null ? "Retail unknown" : `Retail ${money(i.was)}`;
  if (i.label === "confirmed") return `${floor(i.store)}, retail ${money(i.was)}`;
  if (i.label === "rang_normal") { const l = labelsFor(i)[0]; return l?.price ? `Rang ${money(l.price)}` : `${retail}, rang normal`; }
  if (i.band === "penny") return `${retail}, scan to confirm`;
  if (i.verified) return `${money(i.now)}, was ${money(i.was)}`;
  if (i.reported) return `Reported ${money(i.reported)}, not proven here`;
  return retail;
}
const labelsFor = (i) => S.labels.filter((l) => l.store === i.store && l.sku === i.sku).reverse();
const stockText = (i) => (i.stock == null ? "Stock unknown" : `Stock ${i.stock}`);
const allStores = () => ["all", "lowes", "homedepot"].includes(ui.store) || skuSearch();
const skuSearch = () => /^[\d\s-]{5,}$/.test(ui.q.trim());

function results() {
  const q = ui.q.trim().toLowerCase(), digits = q.replace(/[\s-]/g, "");
  let r = S.items;
  if (q && skuSearch()) return r.filter((i) => i.sku.includes(digits) || (digits.length > 7 && (S.products[i.sku]?.upc.includes(digits) || S.products[i.sku]?.itemId === digits)))
    .sort((a, b) => (b.store === ui.store) - (a.store === ui.store) || rank(b) - rank(a) || b.score - a.score);
  r = r.filter((i) => inStore(i.store));
  if (q) { const words = q.split(/\s+/); r = r.filter((i) => i.band !== "none" && words.every((w) => i.name.toLowerCase().includes(w))); }
  else r = r.filter(ui.show ? SHOW[ui.show][1] : SEGS[ui.seg]);
  if (ui.exact) r = r.filter((i) => i.locExact);
  if (ui.stock) r = r.filter((i) => i.stock > 0);
  if (ui.fresh) r = r.filter((i) => i.fresh);
  return [...r].sort(SORTS[ui.sort][1]);
}
const card = (i) => `<article class="card" data-key="${i.store}|${i.sku}"><div class="top">${pic(i)}<div class="info">
<h3 class="name">${esc(i.name || "Name not captured, SKU " + i.sku)}</h3><div class="badges">${badges(i)}</div>
<p class="price">${priceLine(i)}</p><p class="where">${allStores() ? esc(storeName(i.store)) + ", " : ""}${esc(i.loc.replace("SEARCH near", "SEARCH"))}, ${stockText(i)}</p></div></div>
<button type="button" class="details" data-open="${i.store}|${i.sku}" aria-label="Details for ${esc(i.name || i.sku)}"><span>Details</span><span aria-hidden="true">&rsaquo;</span></button></article>`;

function render() {
  for (const b of document.querySelectorAll("[data-seg]")) b.setAttribute("aria-pressed", String(!ui.show && !ui.q && b.dataset.seg === ui.seg));
  const r = results(), filtered = ui.exact || ui.stock || ui.fresh || ui.show;
  $("filter").textContent = filtered ? "Filter on" : "Filter";
  const stale = S.lastSeen && Date.now() - Date.parse(S.lastSeen) > 7 * 864e5;
  $("list").innerHTML = r.length ? r.slice(0, limit).map(card).join("") + (r.length > limit ? `<button type="button" class="btn" id="more-cards">Show more</button>` : "")
    : `<div class="empty"><strong>${ui.q ? "No match" : "Nothing to hunt here"}</strong>${ui.q ? "Not tracked here. That says nothing about its price." : stale ? "The last scan is over a week old. Run a new scan, then import it." : "Try another store or change the filter."}</div>`;
}

// Sheets
const stack = [];
function show(title, html, push = true) {
  if (push) stack.push([title, html]);
  $("sheet-title").textContent = title; $("sheet-body").innerHTML = typeof html === "function" ? html() : html;
  $("back").hidden = stack.length < 2;
  if (!$("sheet").open) { $("sheet").showModal(); history.pushState({ sheet: 1 }, ""); }
  $("sheet").scrollTop = 0;
}
const refreshSheet = () => { if ($("sheet").open && stack.length) { const y = $("sheet").scrollTop, [t, h] = stack.at(-1); show(t, h, false); $("sheet").scrollTop = y; } };
const closeSheet = () => { if ($("sheet").open) $("sheet").close(); };
$("sheet").addEventListener("close", () => { stack.length = 0; if (history.state?.sheet) history.back(); });
addEventListener("popstate", closeSheet);

const chip = (attr, val, on, text, n) => `<button type="button" class="chip" data-${attr}="${val}" aria-pressed="${on}">${esc(text)}${n == null ? "" : `<b>${n}</b>`}</button>`;
function filterSheet() {
  const here = S.items.filter((i) => inStore(i.store));
  return `<h3>Show</h3><div class="chips">${Object.entries(SHOW).map(([k, [t, f]]) => chip("show", k, ui.show === k, t, here.filter(f).length)).join("")}</div>
<h3>Sort</h3><div class="chips">${Object.entries(SORTS).map(([k, [t]]) => chip("sort", k, ui.sort === k, t)).join("")}</div>
<h3>Only</h3><div class="chips">${chip("only", "exact", ui.exact, "Exact aisle and bay")}${chip("only", "stock", ui.stock, "Known stock")}${chip("only", "fresh", ui.fresh, "Scanned within 7 days")}</div>
<p><button type="button" class="btn" data-do="reset">Reset</button> <button type="button" class="btn main" data-do="close">Show results</button></p>
<h3>More</h3><div class="menu">${[["scan", "Scan center"], ["route", "Monday Route"], ["calibration", "Register checks and accuracy"], ["sales", "Sold prices"], ["coverage", "Photo and catalog coverage"]].map(([k, t]) => `<button type="button" class="btn" data-more="${k}">${t}<span aria-hidden="true">&rsaquo;</span></button>`).join("")}
${S.readOnly ? "" : `<a class="btn" href="phone.html" download>Save a phone copy<span aria-hidden="true">&darr;</span></a><a class="btn" href="items.csv" download>Export all items<span aria-hidden="true">&darr;</span></a>`}</div>
${S.readOnly ? `<p class="note">Phone copy from ${new Date(S.builtAt).toLocaleString()}. Record register checks on your computer.</p>` : ""}`;
}

const when = (t) => (!t ? "date not recorded" : t.length === 10 ? new Date(t + "T12:00").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }));
const find = (key) => S.items.find((i) => i.store + "|" + i.sku === key);

// UPC-A when the UPC check digit is right.
const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
function barcode(u) {
  if (!/^\d{12}$/.test(u)) return "";
  const d = [...u].map(Number), sum = d.slice(0, 11).reduce((t, x, i) => t + x * (i % 2 ? 1 : 3), 0);
  if ((10 - (sum % 10)) % 10 !== d[11]) return "";
  const bits = "101" + d.slice(0, 6).map((x) => L[x]).join("") + "01010" + d.slice(6).map((x) => L[x].replace(/./g, (c) => (c === "1" ? "0" : "1"))).join("") + "101";
  return `<h3>Barcode</h3><div class="bar"><svg viewBox="0 0 115 40" preserveAspectRatio="none" role="img" aria-label="UPC ${u}" shape-rendering="crispEdges">${[...bits].map((b, x) => (b === "1" ? `<rect x="${x + 10}" y="0" width="1" height="40" fill="#000"/>` : "")).join("")}</svg></div>`;
}
const resaleBox = (i) => {
  const r = i.resale;
  if (!r) return `<p class="note">No resale estimate. It needs a proven price and retail at this store.</p>`;
  return `<dl class="kv"><dt>Resale score</dt><dd>${r.score} of 100</dd><dt>Estimated resale price</dt><dd>${money(r.price)}</dd><dt>Estimated profit after fees</dt><dd>${money(r.profit)}${i.band === "penny" ? " if it rings " + floor(i.store) : ""}</dd><dt>Estimated speed</dt><dd>${r.velocity}, ${r.days[0]} to ${r.days[1]} days</dd></dl>
<ul class="plain note">${r.why.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>`;
};
function detail(key) {
  const i = find(key), p = S.products[i.sku] ?? {}, labs = labelsFor(i);
  return `<div class="big">${pic(i)}<div><p><b>${esc(i.name || "Name not captured")}</b></p><div class="badges">${badges(i)}</div><p class="price">${priceLine(i)}</p></div></div>
<h3>${esc(storeName(i.store))}</h3><dl class="kv"><dt>Location</dt><dd>${esc(i.loc)}</dd><dt>Stock</dt><dd>${i.stock == null ? "Unknown" : i.stock}</dd><dt>Last seen</dt><dd>${i.age == null ? "Never scanned here" : when(i.lastSeen)}</dd><dt>${isLowes(i.sku) ? "Lowe's item" : "SKU"}</dt><dd>${plainId(i.sku)}</dd>${p.itemId ? `<dt>Internet number</dt><dd>${plainId(p.itemId)}</dd>` : ""}${p.model ? `<dt>Model</dt><dd>${esc(p.model)}</dd>` : ""}${p.upc ? `<dt>UPC</dt><dd>${p.upc}</dd>` : ""}</dl>
<h3>Penny score ${i.score} of 100</h3><p class="note">A ranking, not a proven chance. The register decides.</p>${i.archive.length ? `<p>Archived: ${i.archive.join(", ")}.</p>` : ""}<ul class="plain">${i.why.map((w) => `<li>${esc(w)}</li>`).join("")}</ul>
${S.readOnly ? "" : `<h3>What happened at the register?</h3><div class="btns" data-key="${key}"><button type="button" class="btn" data-label="confirmed">Rang ${floor(i.store)}</button><button type="button" class="btn" data-label="rang_normal">Rang normal</button><button type="button" class="btn" data-label="not_found">Not found</button><button type="button" class="btn" data-label="pulled">Pulled</button><button type="button" class="btn" data-label="associate_cent">Lookup said ${floor(i.store)}</button><button type="button" class="btn" data-label="tag_price">Tag price shown</button></div>
<div class="fields"><label>Price you saw<input id="seen" inputmode="decimal" placeholder="18.03"></label></div>`}<p class="err" id="label-err" role="alert"></p>
${labs.map((l) => `<div class="box"><h4>${at(LABELS[l.type], l.store)}${l.price > 2 ? " " + money(l.price) : ""}${S.readOnly ? "" : `<button type="button" class="btn" data-undo="label" data-id="${l.id}">Undo</button>`}</h4><span class="note">${when(l.at)}. ${esc(l.source)}</span></div>`).join("")}
<h3>Compare stores</h3>${compare(i.sku)}
<h3>Resale estimate</h3>${resaleBox(i)}
${S.readOnly ? "" : `<div class="fields" data-sale="${i.sku}"><label>Sold for<input id="sold" inputmode="decimal" placeholder="50"></label><label>Quantity<input id="qty" inputmode="numeric" value="1"></label><button type="button" class="btn" data-do="sale">Save sale</button></div>`}
${barcode(p.upc || "")}
<h3>Proof</h3><dl class="kv"><dt>Signal</dt><dd>${at(SIGNALS[i.signal], i.store)}</dd>${i.verified ? `<dt>Was</dt><dd>${money(i.was)}</dd><dt>Now</dt><dd>${money(i.now)}</dd><dt>Both seen</dt><dd>${when(i.priceAt)}</dd>` : ""}<dt>Source</dt><dd>${esc(i.source)}</dd></dl>
${S.readOnly ? "" : `<p><button type="button" class="btn" data-history="${key}">Scan history</button></p><div id="history"></div>${p.photo ? "" : `<p><label class="btn">Add exact photo<input type="file" accept="image/jpeg,image/png,image/webp" data-photo="${i.sku}" hidden></label></p><p class="note">Match ${isLowes(i.sku) ? "item" : "SKU"} ${plainId(i.sku)}${p.model ? " and model " + esc(p.model) : ""} on the product page first. No lookalikes.</p>`}`}`;
}
function compare(sku) {
  const rows = S.items.filter((i) => i.sku === sku && i.signal !== "elsewhere");
  const miles = (i) => S.stores.find((s) => s.id === i.store).miles;
  const priced = rows.filter((i) => i.verified && i.fresh && i.label !== "rang_normal"), low = Math.min(...priced.map((i) => i.now));
  const stocked = rows.filter((i) => i.stock > 0 && i.fresh), most = Math.max(...stocked.map((i) => i.stock));
  const other = S.items.filter((i) => i.sku === sku && i.signal === "elsewhere").length;
  return rows.sort((a, b) => b.score - a.score || miles(a) - miles(b)).map((i) => `<div class="box"><h4><span>${esc(storeName(i.store))}</span><span>${miles(i).toFixed(1)} mi</span></h4>
<div class="badges">${priced.includes(i) && i.now === low ? `<span class="badge">BEST VERIFIED PRICE</span>` : ""}${stocked.includes(i) && i.stock === most ? `<span class="badge b-penny">BEST STOCK</span>` : ""}</div>
<p>${priceLine(i)}${i.pct == null ? "" : `, ${i.pct}% off`}</p><p class="note">${esc(i.loc)}. ${stockText(i)}. ${ago(i)}.</p><p class="note">Penny score ${i.score}${i.resale ? `, resale score ${i.resale.score}` : ""}</p></div>`).join("") + (other ? `<p class="note">${other} more store${other > 1 ? "s have" : " has"} no scan of this SKU.</p>` : "");
}

const MORE = {
  scan: ["Scan center", () => `${S.readOnly ? "" : `<p><label class="btn main">Import scan CSV<input type="file" accept=".csv,text/csv" id="csv" hidden></label></p><p class="err" id="import-err" role="alert"></p>`}
<h3>Set up once</h3><ol class="plain"><li>In Chrome open chrome://extensions and turn on Developer mode.</li><li>Choose Load unpacked and pick the scan-connector folder inside PennyScope. After an update, press the reload arrow on its card.</li></ol>
<h3>Scan Home Depot</h3><ol class="plain"><li>Sign in at homedepot.com and keep the tab open.</li><li>Open the PennyScope button in the toolbar and press Scan Home Depot.</li><li>When it finishes, open Files and settings, download the full results and import them here.</li></ol>
<h3>Scan Lowe's</h3><ol class="plain"><li>At lowes.com set My Store. One store is scanned at a time.</li><li>Press Scan Lowe's. It opens its own tab and reads the clearance pages slowly.</li><li>To cover more, open any Lowe's list page and press Add this page to the Lowe's scan.</li></ol>
<p class="note">Lowe's shows online prices. Clearance in the store can be lower, so check the tag. $0.02 items rarely show online at all.</p>
<h3>Keep scanning</h3><p class="note">In the scanner open Keep scanning, tick the stores and pick a wait. The computer and Chrome must stay on. If a store refuses a scan it stops, keeps what it has, and waits for Resume.</p>
<h3>Imports</h3>${S.imports.map((m) => `<div class="box"><h4>${esc(m.filename)}</h4><p class="note">${when(m.imported_at)}. ${m.summary.rows} rows read, ${m.summary.verifiedRows} saved and checked.</p><p class="note">${summary(m.summary)}</p></div>`).join("")}`],
  route: ["Monday Route", () => {
    const r = S.route; if (!r) return `<p class="empty"><strong>No route yet</strong>It needs fresh penny leads. Import a new scan.</p>`;
    return `<p><b>About ${money(r.perHour)} an hour, estimate</b></p><p class="note">${money(r.dollars)} over ${Math.floor(r.minutes / 60)} h ${r.minutes % 60} min and ${r.miles} miles.</p>${r.stops.map((s, n) => `<div class="box"><h4><span>${n + 1}. ${esc(storeName(s.store))}</span><span>${s.hunt} Hunt</span></h4><p class="note">${esc(S.stores.find((x) => x.id === s.store).address)}</p><p class="note">Check first ${s.skus.length}, about ${s.minutes} min, ${money(s.dollars)} estimated.</p><button type="button" class="btn" data-goto="${s.store}">Open list</button></div>`).join("")}
<h3>How this is estimated</h3><ul class="plain note"><li>Your records: ${r.wins} of ${r.tries} leads rang $0.01, so each lead counts at ${Math.round(r.rate * 100)}% of its profit.</li><li>Drive time assumes 30 mph and roads 30% longer than a straight line from 45150. It is not live traffic.</li><li>5 minutes a lead, up to 12 leads a store.</li></ul>`; }],
  calibration: ["Register checks", () => { const c = S.calibration; return `<p>${c.measured ? "Accuracy is measured from " + c.scored + " scored checks." : `<b>Accuracy is not measured yet.</b> ${c.scored} of ${c.needed} scored checks.`}</p><dl class="kv"><dt>Rang $0.01</dt><dd>${c.hits}</dd><dt>Rang normal</dt><dd>${c.misses}</dd><dt>All labels</dt><dd>${c.total}</dd></dl>
${c.measured ? `<h3>By score</h3><dl class="kv">${c.bands.map((b) => `<dt>Score ${b.lo} to ${b.hi}</dt><dd>${b.hits + b.misses ? `${b.hits} of ${b.hits + b.misses} rang $0.01` : "No checks"}</dd>`).join("")}</dl>` : `<p class="note">Older checks have no score saved with them, so they do not count toward ${c.needed}. Only register scans count as right or wrong.</p>`}
<h3>Your checks</h3>${[...S.labels].reverse().map((l) => `<div class="box"><h4>${at(LABELS[l.type], l.store)}${l.price > 2 ? " " + money(l.price) : ""}</h4><span class="note">${esc(l.name || l.sku)}, ${esc(storeName(l.store))}, ${when(l.at)}</span></div>`).join("")}`; }],
  sales: ["Sold prices", () => `<p class="note">A recorded sale replaces the guess for that SKU. Two or more in a category move that category too. Add one from an item's Details.</p>${S.sales.map((s) => `<div class="box"><h4><span>${esc(s.name)}</span><span>${s.qty} at ${money(s.sold)}</span></h4><p class="note">${when(s.at)}. ${esc(s.source)}</p>${S.readOnly ? "" : `<button type="button" class="btn" data-undo="sale" data-id="${s.id}">Remove</button>`}</div>`).join("")}`],
  coverage: ["Coverage", () => { const c = S.coverage; return `<h3>Catalog</h3><dl class="kv"><dt>SKUs</dt><dd>${c.catalog.toLocaleString()}</dd><dt>Can be price checked</dt><dd>${c.mapped.toLocaleString()} (${Math.floor((c.mapped * 100) / c.catalog)}%)</dd></dl><p class="note">The limit is the Internet number. Home Depot prices by that, not by store SKU, and ${(c.catalog - c.mapped).toLocaleString()} SKUs do not have one yet. The scanner adds some after each finished scan, and adds more from product pages you capture.</p>
<h3>Exact photos</h3><dl class="kv">${Object.entries(c.photos).map(([k, v]) => `<dt>${k}</dt><dd>${v.imaged} of ${v.total}</dd>`).join("")}</dl><h3>Photos still needed</h3><p class="note">${c.missingPhotos.length} SKUs. Run a scan or add one from Details.</p><div class="chips">${c.missingPhotos.map((s) => `<button type="button" class="chip" data-find="${s}">${s}</button>`).join("")}</div>`; }],
};
const summary = (s) => [[s.penny, "penny"], [s.clearance75, "at 75%+ off"], [s.clearance50, "at 50-74% off"], [s.priceGone, "with no price"], [s.backToNormal, "back to normal"], [s.notDeals, "under 50% off skipped"], [s.older + s.alreadySeen, "older or already saved"], [s.duplicates, "repeated in the file"], ...Object.entries(s.rejected).map(([k, n]) => [n, "rejected: " + k])].filter(([n]) => n).map(([n, t]) => `${n} ${t}`).join(", ") + ".";

document.addEventListener("click", async (e) => {
  const t = e.target.closest("button"); if (!t) return;
  const d = t.dataset;
  try {
    if (d.seg) { ui.seg = d.seg; ui.show = null; ui.q = $("search").value = ""; limit = 30; render(); scrollTo(0, 0); }
    else if (t.id === "filter") show("Filter", filterSheet);
    else if (t.id === "close" || d.do === "close") closeSheet();
    else if (t.id === "back") { stack.pop(); show(...stack.at(-1), false); }
    else if (t.id === "more-cards") { limit += 30; render(); }
    else if (d.open) show("Details", () => detail(d.open));
    else if (d.show) { ui.show = ui.show === d.show ? null : d.show; limit = 30; render(); refreshSheet(); }
    else if (d.sort) { ui.sort = d.sort; render(); refreshSheet(); }
    else if (d.only) { ui[d.only] = !ui[d.only]; render(); refreshSheet(); }
    else if (d.do === "reset") { Object.assign(ui, { show: null, sort: "best", exact: false, stock: false, fresh: false }); render(); refreshSheet(); }
    else if (d.more) show(...MORE[d.more]);
    else if (d.goto) { ui.store = $("store").value = d.goto; ui.seg = "penny"; ui.show = null; render(); closeSheet(); }
    else if (d.find) { ui.q = $("search").value = d.find; render(); closeSheet(); }
    else if (d.label) { t.disabled = true; const [store, sku] = t.parentElement.dataset.key.split("|"); await post("api/label", JSON.stringify({ store, sku, type: d.label, price: $("seen").value })); await load(); render(); refreshSheet(); toast("Saved"); }
    else if (d.undo) { await post("api/undo", JSON.stringify({ kind: d.undo, id: d.id })); await load(); render(); refreshSheet(); toast("Undone"); }
    else if (d.do === "sale") { await post("api/sale", JSON.stringify({ sku: t.parentElement.dataset.sale, sold: $("sold").value, qty: $("qty").value })); await load(); render(); refreshSheet(); toast("Sale saved"); }
    else if (d.history) { const [s, k] = d.history.split("|"), h = await (await fetch(`api/history?store=${s}&sku=${k}`)).json(); $("history").innerHTML = h.map((o) => `<div class="box"><h4>${SIGNALS[o.signal]}</h4><span class="note">${when(o.observed_at)}${o.now ? `. ${money(o.now)}, was ${money(o.was)}` : ""}. ${esc(o.source)}</span></div>`).join("") || `<p class="note">No saved scans.</p>`; }
  } catch (err) { t.disabled = false; if (d.label && $("label-err")) $("label-err").textContent = err.message; else toast(err.message); }
});
document.addEventListener("change", async (e) => {
  const t = e.target;
  if (t.id === "store") { ui.store = t.value; limit = 30; render(); scrollTo(0, 0); }
  if (t.id === "csv" && t.files[0]) {
    try { const f = t.files[0], r = await post("api/import", await f.arrayBuffer(), { "x-filename": encodeURIComponent(f.name) }); await load(); render(); refreshSheet(); toast(`${r.verifiedRows} rows saved and checked`); }
    catch (err) { $("import-err").textContent = err.message; }
    t.value = "";
  }
  if (t.dataset.photo && t.files[0]) { try { await post("api/photo?sku=" + t.dataset.photo, t.files[0]); await load(); render(); refreshSheet(); toast("Photo saved"); } catch (err) { toast(err.message); } }
});
$("search").addEventListener("input", (e) => { ui.q = e.target.value; limit = 30; render(); });

try {
  await load();
  $("store").innerHTML = `<option value="all">All ${S.stores.length} stores</option>` + [["homedepot", "Home Depot"], ["lowes", "Lowe's"]].map(([k, t]) => { const list = S.stores.filter((s) => isLowes(s.id) === (k === "lowes")); return `<optgroup label="${t}"><option value="${k}">All ${list.length} ${t} stores</option>${list.map((s) => `<option value="${s.id}">${esc(s.name)}, ${s.miles.toFixed(1)} mi</option>`).join("")}</optgroup>`; }).join("");
  $("store").value = ui.store;
  render();
} catch { $("list").innerHTML = `<p class="empty"><strong>PennyScope is not running</strong>Start it, then reload this page.</p>`; }
