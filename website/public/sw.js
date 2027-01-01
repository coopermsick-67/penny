// Opens the page without a signal. The network always wins when it answers.
// Nothing under /api/ is stored here.
const PAGE = "page-v1", FILES = "files-v1", MAX = 400;
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== PAGE && k !== FILES) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  if (e.request.mode === "navigate") return url.pathname === "/" ? e.respondWith(page(e.request)) : undefined;
  if (/^\/(_next\/static|img)\/|^\/(inter|manrope)\.woff2$|^\/favicon\.svg$/.test(url.pathname)) e.respondWith(file(e));
});
async function page(request) {
  const cache = await caches.open(PAGE);
  try {
    const res = await fetch(request);
    // A sign-in page or an error is passed on and never kept.
    if (res.ok && !res.redirected && res.type === "basic" && (res.headers.get("content-type") || "").includes("text/html")) await cache.put("/", res.clone());
    return res;
  } catch (error) {
    const old = await cache.match("/");
    if (old) return old;
    throw error;
  }
}
async function file(e) {
  const cache = await caches.open(FILES), old = await cache.match(e.request);
  if (old) return old;
  const res = await fetch(e.request);
  if (res.ok && res.type === "basic") e.waitUntil(cache.put(e.request, res.clone()).then(async () => {
    const keys = await cache.keys();
    for (const k of keys.slice(0, Math.max(0, keys.length - MAX))) await cache.delete(k);
  }).catch(() => {}));
  return res;
}
