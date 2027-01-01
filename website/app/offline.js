// Keeps the last prices on this device, so a store with no signal still works,
// and holds register results until they can be sent.
const open = () => new Promise((ok, no) => {
  const r = indexedDB.open("pennyscope", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("kv");
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
async function run(mode, work) {
  const db = await open();
  try {
    return await new Promise((ok, no) => { const t = db.transaction("kv", mode), q = work(t.objectStore("kv")); t.oncomplete = () => ok(q?.result); t.onerror = t.onabort = () => no(t.error); });
  } finally { db.close(); }
}
// Private browsing can refuse storage. The site works the same without it.
export const keep = (key, value) => run("readwrite", (s) => s.put(value, key)).then(() => true, () => false);
export const kept = (key) => run("readonly", (s) => s.get(key)).catch(() => undefined);
export const forget = (key) => run("readwrite", (s) => s.delete(key)).catch(() => undefined);

export const waiting = async () => (await kept("results")) ?? [];
export const hold = async (x) => keep("results", [...(await waiting()).filter((r) => r.id !== x.id), x]);
// Sends held results one at a time. The server ignores an id it already has.
export async function sendHeld(post) {
  let sent = 0, refused = 0;
  for (const x of await waiting()) {
    try { await post("verify", x); sent++; } catch (e) { if (e.offline) break; refused++; }
    await keep("results", (await waiting()).filter((r) => r.id !== x.id));
  }
  return { sent, refused };
}
export function worker() {
  if (process.env.NODE_ENV === "production") navigator.serviceWorker?.register("/sw.js").catch(() => {});
}
