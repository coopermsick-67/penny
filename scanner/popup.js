import { parsePennyText, mergeLists } from "./lists.js";
import { cleanSource } from "./lowes.js";
import { metaGet, metaSet } from "./db.js";

const $ = id => document.getElementById(id);

async function refresh() {
  try {
    const s = await chrome.runtime.sendMessage({ action: "getStatus" });
    if (!s || !s.ok) return;
    $("status").textContent = s.progress.text;
    const next = (s.alarms || []).filter(a => !["watchdog", "mac-requests"].includes(a.name)).sort((a, b) => a.when.localeCompare(b.when))[0];
    $("meta").textContent = s.unseen + " unseen finds" + (next ? ". Next scan: " + (next.label || next.name) + ", " + new Date(next.when).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : "");
  } catch (e) { /* service worker waking up */ }
}
const run = type => () => chrome.runtime.sendMessage({ action: "runNow", type }).then(refresh);
$("openDashboard").onclick = () => chrome.runtime.sendMessage({ action: "openDashboard" });
$("runClearance").onclick = run("clearance");
$("runLowes").onclick = run("lowes");

const currentTab = async () => (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
async function grab(retailer) {
  const tab = await currentTab();
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => document.body.innerText });
    const entries = parsePennyText(res.result, { retailer, source: tab.url.split(/[?#]/)[0] });
    const merged = mergeLists(await metaGet("pennyLists", []), entries);
    await metaSet("pennyLists", merged.list);
    $("result").textContent = entries.length ? entries.length + " items found, " + merged.added + " new. The next scan checks them first." : "No item numbers found on this page.";
  } catch (e) { $("result").textContent = "Chrome does not allow reading this page."; }
}
$("grabHd").onclick = () => grab("homedepot");
$("grabLowes").onclick = () => grab("lowes");
$("pinLowes").onclick = async () => {
  const tab = await currentTab(), source = cleanSource(tab.url || "", String(tab.title || "").replace(/ at lowes.*$/i, ""));
  if (!source) { $("result").textContent = "Open a Lowe's search or category page first."; return; }
  const saved = (await metaGet("lowesSources", [])).filter(s => s.url !== source.url);
  await metaSet("lowesSources", [source, ...saved].slice(0, 30));
  $("result").textContent = "Added. Your pages are scanned before the built-in searches.";
};
refresh();
setInterval(refresh, 2000);
