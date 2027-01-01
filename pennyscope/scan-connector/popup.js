const $ = id => document.getElementById(id);
const send = msg => chrome.runtime.sendMessage(msg);

async function refresh() {
  try {
    const s = await send({ action: "getStatus" });
    if (!s || !s.ok) return;
    $("counts").innerHTML =
      "Catalog <b>" + s.catalogCount.toLocaleString() + " SKUs</b>, " +
      s.mappedCount.toLocaleString() + " price-mapped<br>" +
      s.storeCount + " stores, 50 miles of 45150<br>" +
      "New finds waiting: <b>" + s.newFinds + "</b><br>" +
      "PENNY <b>" + (s.bandCounts?.penny||0) + "</b>, Clearance 50%+ <b>" + (s.bandCounts?.clearance50Plus||0) + "</b>, 75%+ <b>" + (s.bandCounts?.clearance_75_plus||0) + "</b>, Under $1 <b>" + (s.bandCounts?.under_1||0) + "</b>";
    const p = s.progress || {};
    $("status").textContent = p.text || "Idle.";
    $("fill").style.width = Math.max(0, Math.min(100, p.percent || 0)) + "%";
    const last = s.lastRun && s.lastRun.finishedAt
      ? "Last run " + new Date(s.lastRun.finishedAt).toLocaleString() +
        ", " + (s.lastRun.findsCount || 0) + " new finds. "
      : "No finished run yet. ";
    $("meta").textContent = last + (p.store ? "Now: " + p.store + " " : "") +
      (p.percent ? p.percent + "%" : "") +
      " Keep the Home Depot tab open while it runs.";
    if (document.activeElement !== $("hunt")) $("hunt").value = s.huntThreshold;
    if (document.activeElement !== $("mode")) $("mode").value = s.scanMode;
    $("runDeep").disabled = !!s.running;
    $("pause").disabled = !s.running;
  } catch (e) { /* service worker waking up */ }
}

$("runDeep").onclick = async () => { await send({ action: "runDeep" }); refresh(); };
$("mode").onchange = () => send({ action: "setMode", value: $("mode").value });
$("savePage").onclick = async () => {
  const r = await send({ action: "savePage" });
  $("msg").textContent = r && r.ok ? r.products + " products saved, " + r.deals + " deals, " + r.added + " new SKUs." : ((r && (r.message || r.reason)) || "Could not read this page.");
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
  if (!String(text || "").trim()) { $("msg").textContent = "Paste SKUs or pick a file first."; return; }
  const r = await send({ action: "importSkus", text });
  $("msg").textContent = r && r.ok
    ? "Imported: " + r.added + " added, " + r.already + " already tracked, " +
      r.rejected + " rejected. Catalog now " + r.catalogCount.toLocaleString() + " SKUs."
    : "Import failed: " + ((r && r.reason) || "unknown");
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
