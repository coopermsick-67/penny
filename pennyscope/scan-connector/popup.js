const $ = id => document.getElementById(id);
const send = msg => chrome.runtime.sendMessage(msg);

async function refresh() {
  try {
    const s = await send({ action: "getStatus" });
    if (!s || !s.ok) return;
    const c = s.bandCounts || {};
    $("counts").innerHTML =
      "Penny leads <b>" + (c.penny || 0) + "</b>, clearance 50%+ <b>" + (c.clearance50Plus || 0) + "</b><br>" +
      "New finds waiting <b>" + s.newFinds + "</b><br>" +
      "Home Depot: " + s.mappedCount.toLocaleString() + " of " + s.catalogCount.toLocaleString() + " SKUs can be priced, " + s.storeCount + " stores, " + s.hd.pages.length + " pages" + (s.hd.found ? ", " + (s.hd.found.read ? s.hd.found.added + " new items last time" : "which could not be read last time") : "") + "<br>" +
      "Lowe's: " + s.lowes.pages.length + " pages, " + s.lowes.items + " items, " + s.lowes.prices + " saved prices";
    drawAuto(s.auto);
    drawPages("hdPages", s.hd.pages); drawPages("lowesPages", s.lowes.pages);
    const p = s.progress || {};
    $("status").textContent = p.text || "Idle.";
    $("fill").style.width = Math.max(0, Math.min(100, p.percent || 0)) + "%";
    const last = s.lastRun && s.lastRun.finishedAt
      ? "Last run " + new Date(s.lastRun.finishedAt).toLocaleString() +
        ", " + (s.lastRun.findsCount || 0) + " new finds. "
      : "No finished run yet. ";
    $("meta").textContent = last + (p.store ? "Now: " + p.store + " " : "") +
      (p.percent ? p.percent + "%" : "") +
      " Keep the store tab open while it runs.";
    if (document.activeElement !== $("hunt")) $("hunt").value = s.huntThreshold;
    if (document.activeElement !== $("mode")) $("mode").value = s.scanMode;
    $("runDeep").disabled = $("runLowes").disabled = !!s.running;
    $("pause").disabled = !s.running;
  } catch (e) { /* service worker waking up */ }
}

const when = t => (t ? new Date(t).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" }) : "now");
function drawAuto(a) {
  if ($("autoBox").contains(document.activeElement) && document.activeElement.tagName === "SELECT") return;
  $("autoHd").checked = a.hd; $("autoLowes").checked = a.lowes; $("autoSend").checked = a.send; $("autoHours").value = String(a.hours);
  const list = [["hd", "Home Depot"], ["lowes", "Lowe's"]].filter(([k]) => a[k]);
  $("autoState").textContent = list.some(([k]) => a.stop[k]) ? "needs you" : list.length ? "on" : "off";
  $("autoNext").textContent = list.map(([k, n]) => n + (a.stop[k] ? " stopped after " + a.stop[k] + ". Click Resume to try again." : " scans next: " + when(a.next[k]) + ".")).join(" ");
}
const drawn = {};
function drawPages(id, pages) {
  if (drawn[id] === (drawn[id] = JSON.stringify(pages))) return;
  if (!pages.length) return $(id).replaceChildren(Object.assign(document.createElement("div"), { className: "small", textContent: "None yet. Only products already in the list are scanned." }));
  $(id).replaceChildren(...pages.map(p => {
    const row = document.createElement("div"), name = document.createElement("span"), x = document.createElement("button");
    row.className = "page"; name.textContent = p.title; name.title = p.url; x.textContent = "Remove"; x.setAttribute("aria-label", "Remove " + p.title);
    x.onclick = async () => { await send({ action: "removePage", url: p.url }); refresh(); };
    row.append(name, x); return row;
  }));
}
for (const id of ["autoHd", "autoLowes", "autoSend", "autoHours"]) $(id).onchange = async () => {
  await send({ action: "setAuto", value: { hd: $("autoHd").checked, lowes: $("autoLowes").checked, send: $("autoSend").checked, hours: $("autoHours").value } });
  $(id).blur(); refresh();
};
$("addPage").onclick = async () => { const r = await send({ action: "addPage" }); $("msg").textContent = r && r.ok ? "Page added to the " + r.store + " scan." : (r && r.message) || "Could not add this page."; refresh(); };
$("runLowes").onclick = async () => { const r = await send({ action: "runLowes" }); if (r && !r.ok) $("msg").textContent = r.message || r.reason; refresh(); };
$("runDeep").onclick = async () => { await send({ action: "runDeep" }); refresh(); };
$("mode").onchange = () => send({ action: "setMode", value: $("mode").value });
$("savePage").onclick = async () => {
  const r = await send({ action: "savePage" });
  $("msg").textContent = r && r.ok ? r.products + " products saved, " + r.deals + " deals." + (r.store ? " Store: " + r.store + "." : " " + r.added + " new SKUs.") : ((r && (r.message || r.reason)) || "Could not read this page.");
  refresh();
};
$("pause").onclick = async () => { await send({ action: "pause" }); refresh(); };
$("resume").onclick = async () => { await send({ action: "resume" }); refresh(); };
$("sendSite").onclick = async () => {
  $("sendSite").disabled = true;
  $("msg").textContent = "Sending. Keep the PennyScope tab open.";
  const r = await send({ action: "sendToWebsite" }).catch(e => ({ message: e.message }));
  $("msg").textContent = r && r.ok ? r.sent + " rows sent." + (r.rejected ? " " + r.rejected + " need review on the Update prices screen." : "") : ((r && (r.message || r.reason)) || "Could not send.");
  $("sendSite").disabled = false;
};
$("downloadNew").onclick = async () => {
  const r = await send({ action: "downloadCsv", kind: "new" });
  $("msg").textContent = r && r.ok ? "Downloaded " + r.rows + " new finds." :
    ((r && r.message) || "No new finds to export. Download the full results CSV instead.");
  refresh();
};
$("downloadFull").onclick = async () => {
  const r = await send({ action: "downloadCsv", kind: "full" });
  $("msg").textContent = r && r.ok ? "Downloaded " + r.rows + " full result rows." :
    ((r && r.message) || "No results yet. Run a deep scan first.");
  refresh();
};
async function doImport(text) {
  const lowes = $("importFor").value === "lowes";
  if (!String(text || "").trim()) { $("msg").textContent = "Paste items or pick a file first."; return; }
  const r = await send({ action: lowes ? "importLowes" : "importSkus", text });
  $("msg").textContent = !r || !r.ok ? "Could not add them: " + ((r && r.reason) || "unknown")
    : lowes ? r.added + " Lowe's items added, " + r.total + " in the scan. Up to 60 are checked per scan."
    : r.added + " added, " + r.already + " already tracked, " + r.rejected + " rejected. " + r.catalogCount.toLocaleString() + " SKUs in the scan.";
  refresh();
}
$("importPaste").onclick = () => doImport($("importText").value);
$("importFileBtn").onclick = () => $("importFile").click();
$("importFile").onchange = async e => {
  const f = e.target.files[0];
  if (f) doImport(await f.text());
  e.target.value = "";
};
$("hunt").onchange = async () => {
  const r = await send({ action: "setHuntThreshold", value: $("hunt").value });
  if (r && r.ok) $("msg").textContent = "Hunt threshold set to " + r.huntThreshold + ".";
};
refresh();
setInterval(refresh, 2000);
