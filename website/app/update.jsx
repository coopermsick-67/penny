"use client";
import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import { Bulk } from "./tools";
import { ago, post, usd } from "./common";
import { skuText } from "./browse";
import { linkOf } from "../lib/engine.mjs";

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
      <p>The scanned listing differs from the saved one, so these prices are waiting. Open both links. If they show the same product, use the prices.</p>
      {list.map((h) => (
        <div className="held stack" key={h.sku + h.internet}>
          <div><b>{h.name || h.scannedName || skuText(h.sku)}</b><small>{skuText(h.sku)} · {money(h.clearance ?? h.price)}{h.clearance != null ? ", was " + money(h.price) : ""} · {h.n} {h.n === 1 ? "store" : "stores"}</small>{h.scannedName && h.scannedName !== h.name && <small>Scanned as: {h.scannedName}</small>}</div>
          <div className="row wrap">{[[h.current, "Saved listing"], [h.internet, "Scanned listing"]].filter(([n]) => n).map(([n, t]) => <a key={t} className="secondary" href={linkOf(n)} target="_blank" rel="noreferrer">{t}<ExternalLink /></a>)}</div>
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
        <p>{last ? "Your newest saved price is from " + ago(last) + "." : "No prices saved yet."} This site cannot read store prices by itself. The PennyScope scanner does that in Chrome on your computer.</p>
        <details open>
          <summary>Scan Home Depot</summary>
          <ol className="steps">
            <li>On your computer, sign in at homedepot.com and keep that tab open. Keep this site open in another tab.</li>
            <li>Click the PennyScope Scan button in Chrome, then <b>Scan Home Depot</b>. It prices the items whose Internet number is known, at all 18 stores. That is about a quarter of the saved SKUs.</li>
            <li>Click <b>Send results to website</b>. Or download the CSV and import it below.</li>
          </ol>
          <p>To find items that are not saved yet, open a Home Depot clearance, category or search page and click <b>Add this page to the scan</b>. Every scan then reads that list first and prices what is new.</p>
          <a className="secondary self" href="https://www.homedepot.com/" target="_blank" rel="noreferrer">Open Home Depot<ExternalLink /></a>
        </details>
        <details>
          <summary>Scan Lowe&apos;s</summary>
          <ol className="steps">
            <li>At lowes.com, set <b>My Store</b> to the store you want. One store is scanned at a time.</li>
            <li>Click <b>Scan Lowe&apos;s</b> in the scanner. It opens its own tab and reads the clearance pages slowly.</li>
            <li>Click <b>Send results to website</b>. For another store, change My Store and scan again.</li>
          </ol>
          <p>To cover more, open any Lowe&apos;s list page and click <b>Add this page to the scan</b>. Lowe&apos;s website does not match the shelf price on clearance, so check the tag.</p>
          <a className="secondary self" href="https://www.lowes.com/" target="_blank" rel="noreferrer">Open Lowe&apos;s<ExternalLink /></a>
        </details>
        <details>
          <summary>Keep scanning by itself</summary>
          <ol className="steps">
            <li>In the scanner, open <b>Keep scanning</b> and tick Home Depot, Lowe&apos;s, or both.</li>
            <li>Choose how long to wait after each scan.</li>
            <li>Leave the computer on, with Chrome and this site open. Results arrive here after each scan.</li>
          </ol>
          <p>If a store refuses a scan, that store stops until you click Resume.</p>
        </details>
        <details>
          <summary>Find $0.01 and $0.02 items in the store</summary>
          <ol className="steps">
            <li>Start with cards marked PENNY, 2 CENTS or PRICE GONE. Most of them will ring at a normal price. Lowe&apos;s rarely shows $0.02 online, so a clearance price that disappeared is the best hint.</li>
            <li>Scan the barcode with the store&apos;s own app or a price checker.</li>
            <li>Open the item here and tap <b>Record result</b>. For an item that is not saved yet, use More, then <b>Log a price</b>.</li>
          </ol>
          <p>Only the register proves the price, and a store may decline the sale.</p>
        </details>
      </section>
      <Held key={version} toast={toast} reload={reload} />
      <Bulk preset={preset} reload={reload} toast={toast} />
    </>
  );
}
