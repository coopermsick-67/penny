// Keeps the app usable without signal inside a store. Always tries the network first.
const CACHE = "pennyscope-2";
const FILES = ["./", "app.css", "app.js", "config.js", "lists.js", "model.js", "stores.json", "zips.txt", "icon.png", "vendor/qrcode.mjs",
  ...["barlow-condensed-latin-700", "barlow-condensed-latin-600", "barlow-latin-400", "barlow-latin-600"].map(f => "fonts/" + f + "-normal.woff2")];
self.addEventListener("install", e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener("activate", e => e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith("pennyscope-") && k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request.mode === "navigate" ? "./" : e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(hit => hit || (e.request.mode === "navigate" ? caches.match("./") : Response.error()))));
});
