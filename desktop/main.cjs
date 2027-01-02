// PennyScope desktop. Hosts the interface and the scanner engine in one program.
// The engine opens ordinary homedepot.com and lowes.com pages in hidden windows
// on this computer, using this computer's own connection.
const { app, BrowserWindow, ipcMain, protocol, session, shell, Tray, Menu, Notification, nativeImage, net, safeStorage } = require("electron");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { createPhone } = require("./phone.cjs");

const ORIGIN = "pennyscope://app";
const RETAIL = "persist:retail";
const RETAILERS = { homedepot: "https://www.homedepot.com/", lowes: "https://www.lowes.com/" };
const isRetail = url => { try { const u = new URL(url); return u.protocol === "https:" && /(^|\.)(homedepot|lowes)\.com$/.test(u.hostname); } catch { return false; } };
const isOwn = url => String(url || "").startsWith(ORIGIN + "/");

// In the packaged program the folders sit next to main.cjs. In the repo they sit one level up.
const root = app.isPackaged ? __dirname : path.join(__dirname, "..");
const folders = { scanner: path.join(root, "scanner"), desktop: path.join(__dirname, "renderer") };
const appFolder = path.join(root, "app");
const icon = path.join(appFolder, "icon.png");

protocol.registerSchemesAsPrivileged([{ scheme: "pennyscope", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
if (!app.requestSingleInstanceLock()) app.quit();
app.setAppUserModelId("PennyScope");

let phone = null; // set up once the program is ready
let ui = null, engine = null, tray = null, quitting = false;
const tabs = new Map(); // id -> BrowserWindow showing a retailer page

function openOutside(url) {
  try { if (["https:", "http:"].includes(new URL(url).protocol)) shell.openExternal(url); } catch { /* not a link */ }
}

function serve() {
  const CSP = "default-src 'self'; connect-src 'self' data:; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
  protocol.handle("pennyscope", async request => {
    const parts = decodeURIComponent(new URL(request.url).pathname).split("/").filter(Boolean);
    const base = folders[parts[0]] ? folders[parts.shift()] : appFolder;
    const file = path.resolve(base, parts.join("/") || "index.html");
    if (file !== base && !file.startsWith(base + path.sep)) return new Response("Not found", { status: 404 });
    let res;
    try { res = await net.fetch(pathToFileURL(file).href); } catch { return new Response("Not found", { status: 404 }); }
    const headers = { "content-type": res.headers.get("content-type") || "application/octet-stream", "content-security-policy": CSP, "cache-control": "no-store" };
    if (!file.endsWith(".html")) return new Response(res.body, { headers });
    // Gives every page the small set of browser functions the engine is written against.
    return new Response((await res.text()).replace("<head>", '<head><script src="/desktop/shim.js"></script>'), { headers });
  });
}

const ownPage = { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false };
function guard(win) {
  win.webContents.setWindowOpenHandler(({ url }) => { openOutside(url); return { action: "deny" }; });
  win.webContents.on("will-navigate", (e, url) => { if (!isOwn(url)) { e.preventDefault(); openOutside(url); } });
}
function showMain(page = "") {
  if (!ui) {
    ui = new BrowserWindow({ width: 1240, height: 860, minWidth: 380, minHeight: 500, title: "PennyScope", icon, autoHideMenuBar: true, backgroundColor: "#eceff1", webPreferences: ownPage });
    guard(ui);
    // Closing the window keeps scheduled scans going. Quit from the tray ends the program.
    ui.on("close", e => { if (!quitting && tray) { e.preventDefault(); ui.hide(); } });
    ui.on("closed", () => { ui = null; });
    ui.loadURL(ORIGIN + "/index.html" + page);
  } else if (page) ui.loadURL(ORIGIN + "/index.html" + page);
  if (ui.isMinimized()) ui.restore();
  ui.show(); ui.focus();
}
function startEngine() {
  engine = new BrowserWindow({ show: false, title: "PennyScope engine", webPreferences: ownPage });
  guard(engine);
  engine.webContents.on("render-process-gone", () => { if (!quitting) setTimeout(() => { engine.destroy(); startEngine(); }, 3000); });
  engine.loadURL(ORIGIN + "/desktop/engine.html");
}

function retailWindow(url, visible) {
  const win = new BrowserWindow({ show: visible, width: 1180, height: 860, title: "PennyScope", icon, autoHideMenuBar: true,
    webPreferences: { partition: RETAIL, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  const id = win.webContents.id;
  win.webContents.setAudioMuted(true);
  win.webContents.setWindowOpenHandler(({ url: next }) => { if (isRetail(next)) win.loadURL(next).catch(() => {}); else openOutside(next); return { action: "deny" }; });
  // Closing a retailer window only hides it, so a scan using it can finish.
  win.on("close", e => { if (!quitting) { e.preventDefault(); win.hide(); } });
  win.on("closed", () => tabs.delete(id));
  tabs.set(id, win);
  win.loadURL(url).catch(() => {});
  return id;
}
const describe = id => {
  const win = tabs.get(id);
  if (!win) throw Error("No tab with id " + id);
  return { id, url: win.webContents.getURL(), status: win.webContents.isLoading() ? "loading" : "complete", active: win.isVisible(), discarded: false };
};

async function run({ tabId, code, world }) {
  const win = tabs.get(tabId);
  if (!win) throw Error("No tab with id " + tabId);
  const wc = win.webContents;
  if (!isRetail(wc.getURL())) throw Error("The page left the retailer's site.");
  // A page that navigates away never answers, so stop waiting when that happens.
  let gone;
  const left = new Promise((_, reject) => { gone = () => reject(Error("The page changed during the scan.")); });
  const moved = details => { if (details.isMainFrame && !details.isSameDocument) gone(); };
  wc.on("did-start-navigation", moved); wc.once("destroyed", gone); wc.once("render-process-gone", gone);
  try {
    return await Promise.race([left, world === "MAIN" ? wc.executeJavaScript(code) : wc.executeJavaScriptInIsolatedWorld(1001, [{ code }])]);
  } finally {
    if (!wc.isDestroyed()) { wc.off("did-start-navigation", moved); wc.off("destroyed", gone); wc.off("render-process-gone", gone); }
  }
}

const api = {
  tabsList: () => [...tabs.keys()].map(describe),
  tabsGet: id => describe(id),
  tabsCreate: ({ url, active }) => {
    if (isOwn(url)) { showMain(); return { id: 0, url, status: "complete", active: true }; }
    if (!isRetail(url)) { if (active) { openOutside(url); return { id: 0, url, status: "complete", active: true }; } throw Error("The scanner only opens Home Depot and Lowe's pages."); }
    return describe(retailWindow(url, !!active));
  },
  tabsUpdate: ({ id, url }) => { const win = tabs.get(id); if (!win) throw Error("No tab with id " + id); if (url) { if (!isRetail(url)) throw Error("Not a retailer page."); win.loadURL(url).catch(() => {}); } return describe(id); },
  tabsReload: id => { const win = tabs.get(id); if (win) win.webContents.reload(); },
  tabsRemove: id => { const win = tabs.get(id); if (win) win.destroy(); },
  run,
  // Lets the owner pick a store, sign in or read whatever page the retailer is showing.
  showRetailer: name => {
    if (!RETAILERS[name]) throw Error("Unknown retailer");
    const host = new URL(RETAILERS[name]).hostname;
    const open = [...tabs.values()].find(w => { try { return new URL(w.webContents.getURL()).hostname === host; } catch { return false; } });
    if (open) { open.show(); open.focus(); } else retailWindow(RETAILERS[name], true);
  },
  notify: ({ id, title, message }) => {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body: message, icon });
    n.on("click", () => { showMain(); if (engine) engine.webContents.send("notification-click", id); });
    n.show();
  },
  badge: text => { const n = Number(text) || 0; app.setBadgeCount(n); if (tray) tray.setToolTip(n ? "PennyScope: " + n + " new finds" : "PennyScope"); },
  phoneStatus: () => phone.status(),
  phoneConnect: setup => phone.connect(setup),
  phoneUpdate: payload => phone.update(payload),
  phonePublish: payload => phone.publish(payload),
  phoneOff: () => phone.disconnect(),
  openMain: () => showMain(),
  getAutoStart: () => app.getLoginItemSettings().openAtLogin,
  setAutoStart: on => { app.setLoginItemSettings({ openAtLogin: !!on, args: ["--hidden"] }); return app.getLoginItemSettings().openAtLogin; }
};
ipcMain.handle("pennyscope", async (event, method, arg) => {
  if (!event.senderFrame || !isOwn(event.senderFrame.url) || !Object.hasOwn(api, method)) throw Error("Not allowed");
  return api[method](arg);
});

app.whenReady().then(() => {
  serve();
  for (const s of [session.defaultSession, session.fromPartition(RETAIL)]) s.setPermissionRequestHandler((wc, permission, done) => done(s === session.defaultSession && ["media", "clipboard-sanitized-write"].includes(permission)));
  session.defaultSession.on("will-download", (e, item) => { if (engine && e && item.getURL().startsWith("blob:") && item.getFilename().startsWith("penny_new_")) item.setSavePath(path.join(app.getPath("downloads"), item.getFilename())); });
  // Windows keeps the Vercel key encrypted for this user. Linux may have no key store.
  if (process.platform === "linux" && !safeStorage.isEncryptionAvailable()) safeStorage.setUsePlainTextEncryption(true);
  phone = createPhone({ file: path.join(app.getPath("userData"), "phone.json"), folder: appFolder, config: path.join(root, "vercel.json"), version: app.getVersion(),
    safe: safeStorage, fetch: (url, o) => net.fetch(url, o), ...(process.env.PENNYSCOPE_TEST ? { pace: { poll: 50, polls: 40, retry: 400, gap: 1500 } } : {}) });
  startEngine();
  try {
    tray = new Tray(nativeImage.createFromPath(icon).resize({ width: 18, height: 18 }));
    tray.setToolTip("PennyScope");
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: "Open PennyScope", click: () => showMain() },
      { type: "separator" },
      { label: "Quit and stop scanning", click: () => app.quit() }
    ]));
    tray.on("click", () => showMain());
  } catch { tray = null; }
  if (!process.argv.includes("--hidden") || !tray) showMain();
});
app.on("second-instance", () => showMain());
app.on("activate", () => showMain());
app.on("before-quit", () => { quitting = true; });
app.on("window-all-closed", () => app.quit());
