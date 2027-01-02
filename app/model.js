// Plain functions behind the interface. No page access here, so they can be tested.
export const STAGES = ["clearance", "25", "50", "75", "90", "dollar", "left_list", "price_gone", "penny", "cent"];
// The order inside phone links. Only ever add to the end, or older links change meaning.
const WIRE = ["clearance", "25", "50", "75", "90", "dollar", "price_gone", "penny", "cent", "left_list"];
export const SIGNALS = ["price_gone", "penny", "cent"];
export const RETAILER = { homedepot: "Home Depot", lowes: "Lowe's" };
const text = (v, n) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, n);
const amount = v => { const n = typeof v === "number" ? v : v === "" || v == null ? NaN : Number(v); return Number.isFinite(n) && n >= 0 && n < 1e6 ? Math.round(n * 100) / 100 : null; };

// Everything that arrives from a file, a link or the scanner goes through here.
export function cleanRow(x) {
  if (!x || typeof x !== "object") return null;
  const r = x.r === "lowes" ? "lowes" : x.r === "homedepot" ? "homedepot" : "";
  const store = text(x.store, 5), sku = text(x.sku, 12), at = Date.parse(x.at);
  if (!r || !/^L?\d{4}$/.test(store) || (r === "lowes") !== store.startsWith("L") || !/^\d{4,12}$/.test(sku) || !STAGES.includes(x.stage) || !Number.isFinite(at)) return null;
  const stock = Number.isInteger(x.stock) && x.stock >= 0 && x.stock < 1000 ? x.stock : null;
  let link = "";
  try { const u = new URL(x.link); if (u.protocol === "https:" && /(^|\.)(homedepot|lowes)\.com$/.test(u.hostname)) link = u.href; } catch { /* built from the number instead */ }
  return { r, store, sku, item: /^\d{6,12}$/.test(x.item) ? String(x.item) : "", name: text(x.name, 160), price: amount(x.price), now: amount(x.now), last: amount(x.last),
    stage: x.stage, stock, aisle: text(x.aisle, 24), at: new Date(at).toISOString(), score: Number(x.score) || 0, clue: Math.max(0, Math.min(100, Math.round(Number(x.clue) || 0))), why: text(x.why, 300), unit: text(x.unit, 12), link };
}
export const keyOf = x => x.store + "|" + x.sku;
export function cleanExport(x) {
  if (!x || x.format !== "pennyscope-export-v1" || !Array.isArray(x.rows)) return null;
  const stores = {};
  for (const [k, v] of Object.entries(x.stores || {})) if (/^L?\d{4}$/.test(k)) stores[k] = text(v, 60);
  return { at: Number.isFinite(Date.parse(x.at)) ? new Date(x.at).toISOString() : new Date().toISOString(), stores,
    rows: x.rows.slice(0, 8000).map(cleanRow).filter(Boolean), lists: Array.isArray(x.lists) ? x.lists.slice(0, 5000) : [] };
}
// Newest observation wins. Nothing older than three weeks is kept.
export function mergeRows(current, incoming, now = Date.now()) {
  const map = new Map();
  for (const x of [...current, ...incoming]) {
    if (now - Date.parse(x.at) > 21 * 86400000) continue;
    const old = map.get(keyOf(x));
    if (!old || x.at >= old.at) map.set(keyOf(x), { ...x, item: x.item || (old && old.item) || "", name: x.name.length >= ((old && old.name) || "").length ? x.name : old.name });
  }
  return [...map.values()];
}
export const pct = x => x.price > 0 && x.now != null && x.now < x.price ? Math.round((1 - x.now / x.price) * 100) : 0;
export const money = n => n == null ? "" : n < 0.1 && n > 0 ? Math.round(n * 100) + "¢" : "$" + n.toFixed(2);
export const linkOf = x => x.link || (x.r === "lowes" ? "https://www.lowes.com/search?searchTerm=" + x.sku : x.item ? "https://www.homedepot.com/p/" + x.item : "https://www.homedepot.com/s/" + x.sku);
export function ago(at, now = Date.now()) {
  const m = Math.max(0, Math.round((now - Date.parse(at)) / 60000));
  return m < 1 ? "just now" : m < 60 ? m + " min ago" : m < 2880 ? Math.round(m / 60) + " h ago" : Math.round(m / 1440) + " days ago";
}
// Leaving the clearance list alone can simply mean sold out, so it needs more clues.
export const isSignal = x => SIGNALS.includes(x.stage) || (x.stage === "left_list" && x.clue >= 50);
export function compare(sort) {
  const rank = x => x.stage === "cent" ? 300 : isSignal(x) ? 100 + (x.clue || 0) : x.stage === "dollar" ? 1 : 0;
  const save = x => x.now != null && x.price ? x.price - x.now : 0;
  const aisle = x => { const m = x.aisle.match(/\d+/); return m ? +m[0] : 9999; };
  return { best: (a, b) => rank(b) - rank(a) || pct(b) - pct(a) || (b.price || 0) - (a.price || 0),
    save: (a, b) => save(b) - save(a), price: (a, b) => (a.now ?? 1e9) - (b.now ?? 1e9),
    aisle: (a, b) => a.store.localeCompare(b.store) || aisle(a) - aisle(b) || a.aisle.localeCompare(b.aisle),
    newest: (a, b) => b.at.localeCompare(a.at) }[sort] || (() => 0);
}

// Phone link: the chosen deals, compressed into the address after "#". That
// part of an address is never sent to a web server.
const b64 = bytes => { let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, ""); };
const unb64 = s => Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), c => c.charCodeAt(0));
const pipe = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
export async function packRows(rows, names, nameLength = 60) {
  const stores = [...new Set(rows.map(x => x.store))];
  const body = [1, stores.map(s => [s, names[s] || ""]), rows.map(x => [stores.indexOf(x.store), x.sku, x.item, x.name.slice(0, nameLength), x.price, x.now, x.last, WIRE.indexOf(x.stage), x.stock, x.aisle, Math.round(Date.parse(x.at) / 60000), x.unit, x.clue || 0])];
  return b64(await pipe(new TextEncoder().encode(JSON.stringify(body)), new CompressionStream("deflate-raw")));
}
export async function unpackRows(code) {
  if (code.length > 400000) return null;
  const [version, stores, rows] = JSON.parse(new TextDecoder().decode(await pipe(unb64(code), new DecompressionStream("deflate-raw"))));
  if (version !== 1) return null;
  return cleanExport({ format: "pennyscope-export-v1", stores: Object.fromEntries(stores), rows: rows.map(([s, sku, item, name, price, now, last, stage, stock, aisle, at, unit, clue]) =>
    ({ store: stores[s][0], r: stores[s][0].startsWith("L") ? "lowes" : "homedepot", sku, item, name, price, now, last, stage: WIRE[stage], stock, aisle, at: new Date(at * 60000).toISOString(), unit, clue })) });
}

// Opens the locked deals file the desktop program publishes (desktop/phone.cjs).
export async function unlock(file, key) {
  if (!file || file.v !== 1) return null;
  const k = await crypto.subtle.importKey("raw", unb64(key), "AES-GCM", false, ["decrypt"]);
  const zipped = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(file.iv) }, k, unb64(file.data));
  return cleanExport(JSON.parse(new TextDecoder().decode(await pipe(new Uint8Array(zipped), new DecompressionStream("gzip")))));
}

// What a typed or scanned number could be.
export function readNumber(raw) {
  const n = String(raw || "").replace(/[\s-]/g, "");
  if (!/^\d+$/.test(n)) return { n: "", kinds: [] };
  const kinds = [];
  if (/^(1\d{9}|\d{6})$/.test(n)) kinds.push("homedepot");
  if (/^[1-9]\d{3,7}$/.test(n)) kinds.push("lowes");
  if (/^\d{9}$/.test(n)) kinds.push("internet");
  if (/^\d{12,14}$/.test(n)) kinds.push("upc");
  return { n, kinds };
}
export function miles(a, b) {
  const rad = Math.PI / 180, h = Math.sin((b[0] - a[0]) * rad / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin((b[1] - a[1]) * rad / 2) ** 2;
  return 7918 * Math.asin(Math.sqrt(h));
}
