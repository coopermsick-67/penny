const $ = id => document.getElementById(id);

async function refresh() {
  try {
    const s = await chrome.runtime.sendMessage({ action: "getStatus" });
    if (!s || !s.ok) return;
    $("status").textContent = s.progress.text;
    const next = (s.alarms || []).sort((a, b) => a.when.localeCompare(b.when))[0];
    $("meta").textContent = "Catalog " + s.catalogCount + " SKUs, " + s.mappedCount + " mapped, hot " + s.hotCount +
      ", unseen new " + s.unseen + (next ? ". Next: " + next.name + " " + new Date(next.when).toLocaleString() : ".");
  } catch (e) { /* service worker waking up */ }
}

$("openDashboard").onclick = () => chrome.runtime.sendMessage({ action: "openDashboard" });
$("runWatch").onclick = () => chrome.runtime.sendMessage({ action: "runNow", type: "watch" }).then(refresh);
$("runMorning").onclick = () => chrome.runtime.sendMessage({ action: "runNow", type: "morning" }).then(refresh);
$("runDeep").onclick = () => chrome.runtime.sendMessage({ action: "runNow", type: "deep" }).then(refresh);
refresh();

$("discoverNow").onclick=()=>chrome.runtime.sendMessage({action:"runNow",type:"discovery"}).then(refresh);
