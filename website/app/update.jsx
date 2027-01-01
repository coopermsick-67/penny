"use client";
import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import { Bulk } from "./tools";
import { ago, post, usd } from "./common";

const money = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? "no price" : usd(Math.round(Number(v) * 100)));
function Held({ toast, reload }) {
  const [list, set] = useState([]), [busy, lock] = useState(false);
  useEffect(() => { post("held").then((r) => set(r.held)).catch((e) => toast(e.message)); }, []);
  async function act(h, action) {
    lock(true);
    try { set((await post("held", { sku: h.sku, internet: h.internet, action })).held); toast(action === "accept" ? "Prices added" : "Discarded"); await reload(); } catch (e) { toast(e.message); } finally { lock(false); }
  }
  if (!list.length) return null;
  return (
    <section className="panel pad stack">
      <h2>Check these product IDs</h2>
      <p>The scanned Home Depot listing differs from the saved one, so these prices are waiting. Open both links. If they show the same product, use the prices.</p>
      {list.map((h) => (
        <div className="held stack" key={h.sku + h.internet}>
          <div><b>{h.name || h.scannedName || "SKU " + h.sku}</b><small>SKU {h.sku} · {money(h.clearance ?? h.price)}{h.clearance != null ? ", was " + money(h.price) : ""} · {h.n} {h.n === 1 ? "store" : "stores"}</small>{h.scannedName && h.scannedName !== h.name && <small>Scanned as: {h.scannedName}</small>}</div>
          <div className="row wrap">{[[h.current, "Saved listing"], [h.internet, "Scanned listing"]].filter(([n]) => n).map(([n, t]) => <a key={t} className="secondary" href={"https://www.homedepot.com/p/" + n} target="_blank" rel="noreferrer">{t}<ExternalLink /></a>)}</div>
          <div className="row"><button className="primary grow" disabled={busy} onClick={() => act(h, "accept")}>Same product, use prices</button><button className="secondary" disabled={busy} onClick={() => act(h, "discard")}>Discard</button></div>
        </div>
      ))}
    </section>
  );
}
export function Update({ last, reload, toast, preset, version }) {
  return (
    <>
      <section className="panel pad stack">
        <h2>Get new prices</h2>
        <p>{last ? "Your newest saved price is from " + ago(last) + "." : "No prices saved yet."} This site cannot read Home Depot prices by itself. The PennyScope scanner does that in Chrome on your computer.</p>
        <ol className="steps">
          <li>On your computer, sign in at homedepot.com and keep that tab open. Keep this site open in another tab.</li>
          <li>Click the PennyScope Scan button in Chrome, then <b>Run scan</b>.</li>
          <li>Click <b>Send results to website</b>. Or download the CSV and import it below.</li>
        </ol>
        <a className="secondary self" href="https://www.homedepot.com/" target="_blank" rel="noreferrer">Open Home Depot<ExternalLink /></a>
      </section>
      <Held key={version} toast={toast} reload={reload} />
      <Bulk preset={preset} reload={reload} toast={toast} />
    </>
  );
}
