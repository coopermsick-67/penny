// IndexedDB storage for PennyScope Simple.
// Stores: state (latest row per store|sku), finds (genuinely new),
// runs (history), feedback (register checks), meta (hot list, extra SKUs).

const DB_NAME = "pennytool_simple";
const DB_VERSION = 2;

export function idbOpen() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("state")) db.createObjectStore("state", { keyPath: "key" });
      if (!db.objectStoreNames.contains("finds")) db.createObjectStore("finds", { keyPath: "id", autoIncrement: true });
      if (!db.objectStoreNames.contains("runs")) db.createObjectStore("runs", { keyPath: "id" });
      if (!db.objectStoreNames.contains("feedback")) db.createObjectStore("feedback", { keyPath: "key" });
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });
      if (!db.objectStoreNames.contains("history")) db.createObjectStore("history", { keyPath: "key" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("IndexedDB open blocked by another PennyScope tab"));
  });
}

function tx(db, store, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const os = t.objectStore(store);
    let result;
    Promise.resolve(fn(os)).then(r => { result = r; }).catch(reject);
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error("IndexedDB transaction aborted"));
  });
}

function reqP(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function dbGetAll(store) {
  const db = await idbOpen();
  try { return await tx(db, store, "readonly", os => reqP(os.getAll())); }
  finally { db.close(); }
}

export async function dbGet(store, key) {
  const db = await idbOpen();
  try { return await tx(db, store, "readonly", os => reqP(os.get(key))); }
  finally { db.close(); }
}

export async function dbPut(store, value) {
  const db = await idbOpen();
  try { return await tx(db, store, "readwrite", os => reqP(os.put(value))); }
  finally { db.close(); }
}

export async function dbPutMany(store, values) {
  if (!values.length) return;
  const db = await idbOpen();
  try {
    await tx(db, store, "readwrite", os => {
      for (const v of values) os.put(v);
    });
  } finally { db.close(); }
}

// One transaction across stores. State and finds must land together:
// state without finds loses the alert forever, finds without state
// re-alerts on resume.
export async function dbPutManyMulti(byStore) {
  const names = Object.keys(byStore).filter(n => byStore[n] && byStore[n].length);
  if (!names.length) return;
  const db = await idbOpen();
  try {
    await new Promise((resolve, reject) => {
      const t = db.transaction(names, "readwrite");
      for (const name of names) {
        const os = t.objectStore(name);
        for (const v of byStore[name]) os.put(v);
      }
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error("IndexedDB transaction aborted"));
    });
  } finally { db.close(); }
}

export async function dbDeleteMany(store, keys) {
  if (!keys || !keys.length) return;
  const db = await idbOpen();
  try {
    await tx(db, store, "readwrite", os => {
      for (const k of keys) os.delete(k);
    });
  } finally { db.close(); }
}

export async function dbDelete(store, key) {
  const db = await idbOpen();
  try { return await tx(db, store, "readwrite", os => reqP(os.delete(key))); }
  finally { db.close(); }
}

export async function metaGet(key, fallback = null) {
  const row = await dbGet("meta", key);
  return row ? row.value : fallback;
}

export async function metaSet(key, value) {
  return dbPut("meta", { key, value });
}

export async function stateMap() {
  const rows = await dbGetAll("state");
  const map = {};
  for (const r of rows) map[r.key] = r;
  return map;
}

export async function feedbackMap() {
  const rows = await dbGetAll("feedback");
  const map = {};
  for (const r of rows) map[r.key] = r;
  return map;
}

export async function historyMap() {
  const rows = await dbGetAll("history");
  const map = {};
  for (const r of rows) map[r.key] = r;
  return map;
}

// Seed known register labels once. Never overwrite a label Cooper set.
export async function seedLabels(seedLabels) {
  const existing = await feedbackMap();
  const missing = (seedLabels || []).filter(l => !existing[l.key]);
  if (missing.length) await dbPutMany("feedback", missing);
  return missing.length;
}
