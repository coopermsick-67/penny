// The scanner engine was written against a handful of browser functions.
// This file supplies the same functions inside the desktop program, so the
// engine runs unchanged and nothing has to be installed in a browser.
(() => {
  const host = window.pennyscopeHost;
  if (!host) return;
  const isEngine = location.pathname === "/desktop/engine.html";
  const call = (method, arg) => host.call(method, arg).catch(e => { throw Error(String(e.message || e).replace(/^Error invoking remote method '[^']*': (Error: )?/, "")); });
  const event = () => { const fns = []; return { addListener: fn => fns.push(fn), fire: (...a) => fns.map(fn => fn(...a)), fns }; };

  // Small settings store, shared by the engine and the interface.
  const open = new Promise((resolve, reject) => {
    const req = indexedDB.open("pennyscope_app", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("kv");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const kv = async (mode, fn) => {
    const db = await open;
    return new Promise((resolve, reject) => {
      const t = db.transaction("kv", mode), out = fn(t.objectStore("kv"));
      t.oncomplete = () => resolve(out); t.onerror = t.onabort = () => reject(t.error);
    });
  };
  const local = {
    async get(keys) {
      const names = keys == null ? null : [].concat(keys), out = {};
      await kv("readonly", s => {
        const req = s.openCursor();
        req.onsuccess = () => { const c = req.result; if (!c) return; if (!names || names.includes(c.key)) out[c.key] = c.value; c.continue(); };
      });
      return out;
    },
    set: values => kv("readwrite", s => { for (const [k, v] of Object.entries(values)) s.put(v, k); }).then(() => undefined),
    remove: keys => kv("readwrite", s => { for (const k of [].concat(keys)) s.delete(k); }).then(() => undefined)
  };

  // Messages between the interface and the engine.
  const channel = new BroadcastChannel("pennyscope"), waiting = new Map(), onMessage = event();
  channel.onmessage = ({ data }) => {
    if (data.kind === "reply" && waiting.has(data.id)) { waiting.get(data.id)(data.out); waiting.delete(data.id); }
    if (data.kind === "ask" && isEngine) for (const fn of onMessage.fns) fn(data.msg, {}, out => channel.postMessage({ kind: "reply", id: data.id, out: JSON.parse(JSON.stringify(out ?? null)) }));
  };
  const sendMessage = msg => new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const timer = setTimeout(() => { waiting.delete(id); reject(Error("The scanner is still starting. Try again in a moment.")); }, 20000);
    waiting.set(id, out => { clearTimeout(timer); resolve(out); });
    channel.postMessage({ kind: "ask", id, msg });
  });

  // Alarms survive a restart, so a scan that was due while closed is caught up.
  const ALARMS = "__alarms", onAlarm = event();
  let chain = Promise.resolve();
  const alarms = change => { const job = chain.then(async () => { const list = (await local.get(ALARMS))[ALARMS] || {}; const out = change(list); await local.set({ [ALARMS]: list }); return out; }); chain = job.catch(() => {}); return job; };
  const alarmApi = {
    create: (name, o) => alarms(list => { const period = o.periodInMinutes || null; list[name] = { name, periodInMinutes: period, scheduledTime: o.when || Date.now() + (o.delayInMinutes || period || 1) * 60000 }; }),
    clear: name => alarms(list => { const had = !!list[name]; delete list[name]; return had; }),
    getAll: () => alarms(list => Object.values(list).map(a => ({ ...a }))),
    onAlarm
  };
  const tick = async () => {
    const due = await alarms(list => {
      const now = Date.now(), ready = Object.values(list).filter(a => a.scheduledTime <= now).map(a => ({ ...a }));
      for (const a of ready) if (a.periodInMinutes) list[a.name].scheduledTime = now + a.periodInMinutes * 60000; else delete list[a.name];
      return ready;
    });
    for (const a of due) onAlarm.fire(a);
  };

  const matches = (url, pattern) => { const [, origin] = pattern.match(/^(.*?:\/\/[^/]+)/) || []; try { return new URL(url).origin === origin; } catch { return false; } };
  const onInstalled = event(), onStartup = event(), onClicked = event(), onActionClicked = event();
  host.onNotificationClick(id => onClicked.fire(id));
  const shim = {
    storage: { local }, alarms: alarmApi,
    runtime: { getURL: p => location.origin + "/scanner/" + p, getPlatformInfo: fn => fn && fn({}), sendMessage, onMessage, onInstalled, onStartup },
    tabs: {
      query: async ({ url }) => (await call("tabsList")).filter(t => !url || matches(t.url, url)),
      get: id => call("tabsGet", id), create: o => call("tabsCreate", { url: o.url, active: o.active !== false }),
      update: (id, o) => o.url ? call("tabsUpdate", { id, url: o.url }) : call("tabsGet", id),
      reload: id => call("tabsReload", id), remove: id => call("tabsRemove", id)
    },
    windows: { update: async () => {} },
    scripting: { executeScript: async ({ target, func, args = [], world }) =>
      [{ result: await call("run", { tabId: target.tabId, world, code: "(" + func.toString() + ")(..." + JSON.stringify(args) + ")" }) }] },
    notifications: { create: (id, o) => call("notify", { id, title: o.title, message: o.message }), clear: async () => {}, onClicked },
    action: { setBadgeText: ({ text }) => call("badge", text), setBadgeBackgroundColor: async () => {}, onClicked: onActionClicked },
    downloads: { download: async ({ url, filename }) => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(await (await fetch(url)).blob()); a.download = filename; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    } },
    permissions: { request: async () => true },
    __start: first => { (first ? onInstalled : onStartup).fire({ reason: "install" }); setTimeout(() => setInterval(() => tick().catch(() => {}), 10000), 20000); }
  };
  Object.defineProperty(window, "chrome", { value: shim, configurable: true });
  if (location.pathname === "/scanner/dashboard.html") document.addEventListener("DOMContentLoaded", () => {
    const back = document.createElement("a");
    back.href = "/index.html#scan"; back.textContent = "Back to PennyScope";
    document.querySelector("header").prepend(back);
    // These controls hand data to other browser tabs, which this program does not have.
    for (const el of document.querySelectorAll("#sendSiteBtn,#syncMacBtn,#syncMacAllBtn,#macSyncStatus,.more a")) el.hidden = true;
    for (const el of document.querySelectorAll('[name="macSync"],[name="remoteScans"]')) el.closest("label").hidden = true;
  });
  window.pennyscopeApp = { call, sendMessage, storage: local };
})();
