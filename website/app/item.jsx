"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Bookmark, ClipboardCheck, ExternalLink, ImagePlus, ChevronRight } from "lucide-react";
import { Photo, Empty, ago, date, post, usd } from "./common";
import { Checks } from "./deals";
import { badges, dollars, priceText, skuText, whereText } from "./browse";
import { buildDeals, isPenny, placeText } from "../lib/deals.mjs";
import { cents, floorText, isLowes, plainId } from "../lib/engine.mjs";

const clean = (note) => String(note || "").split(" · ").filter((t) => t && !/^(homedepot_graphql|lowes_page|legacy stage|raw clearance|muse-|dec\d\d)/i.test(t.trim())).join(" · ");

function Resale({ row, sales, setSales, toast }) {
  const est = row.resale, [v, set] = useState({ buy: row.kind === "clearance" ? (row.now / 100).toFixed(2) : isPenny(row) ? floorText(row.store).slice(1) : "", sale: est ? (est.price / 100).toFixed(2) : "", rate: "13", ship: "" }), [busy, lock] = useState(false);
  const own = sales.filter((s) => s.sku === row.sku);
  let net = null, sold = 0;
  try {
    const buy = cents(v.buy) ?? 0, rate = Number(v.rate);
    sold = cents(v.sale) ?? 0;
    if (sold > 0 && buy > 0 && rate >= 0 && rate <= 100) net = sold - Math.round((sold * rate) / 100) - buy - (cents(v.ship) ?? 0);
  } catch {}
  async function send(body, text) {
    lock(true);
    try { setSales((await post("sales", body)).sales); toast(text); } catch (e) { toast(e.message); } finally { lock(false); }
  }
  return (
    <section className="panel pad stack">
      <div className="between"><h2>Resale</h2>{est && <b className={est.profit > 0 ? "green" : "warn"}>{est.profit > 0 ? "+" : ""}{dollars(est.profit)} {isPenny(row) && row.kind !== "confirmed" ? "if " + floorText(row.store) : "est."}</b>}</div>
      <p>{est ? "Estimated to sell near " + usd(est.price) + ". " + est.velocity + " seller, about " + est.days[0] + " to " + est.days[1] + " days." + (est.soldBased ? " Based on your own sales of this SKU." : "") : "No estimate without a regular price and a buy price."}</p>
      <details>
        <summary>Change the numbers</summary>
        <div className="ps-form">
          {[["buy", "You pay ($)"], ["sale", "Sells for ($)"], ["rate", "Selling fee (%)"], ["ship", "Shipping ($)"]].map(([k, t]) => <label key={k}>{t}<input inputMode="decimal" maxLength={9} value={v[k]} onChange={(e) => set({ ...v, [k]: e.target.value })} /></label>)}
        </div>
        <p aria-live="polite">{net == null ? "Enter what you pay and what it sells for." : <b className={net > 0 ? "green" : "warn"}>{usd(net)} left before tax and travel</b>}</p>
        <button className="secondary" disabled={busy || !(sold > 0)} onClick={() => send({ sales: [{ sku: row.sku, sold, retail: row.was }] }, "Sale saved to your account")}>I sold one for {sold > 0 ? usd(sold) : "..."}</button>
        {own.map((s) => <div className="between" key={s.id}><small>{new Date(s.at).toLocaleDateString()} · {usd(s.sold)}</small><button className="text" disabled={busy} onClick={() => send({ remove: s.id }, "Sale removed")}>Remove</button></div>)}
      </details>
      {est && <details><summary>How this is estimated</summary><ul>{est.why.map((w) => <li key={w}>{w}</li>)}</ul></details>}
    </section>
  );
}

export function Item({ raw, record, sku, store, stores, sales, setSales, version, watch, toggle, verify, open, toast, onPhoto }) {
  const [data, set] = useState(null), [error, fail] = useState(""), [busy, lock] = useState(false), ask = useRef(0);
  useEffect(() => {
    const id = ++ask.current;
    fail("");
    post("product", { sku, store: store || stores[0]?.store || "" }).then((r) => { if (id === ask.current) r.product ? set(r) : fail("This SKU is not saved yet."); }).catch((e) => {
      if (id !== ask.current) return;
      // With no signal, show what the deals list already holds for this item.
      const product = e.offline && raw.products.find((p) => p.sku === sku), mine = (x) => x.sku === sku;
      product ? set({ product, others: raw.pairs.filter(mine), visits: raw.checks.filter(mine), history: [] }) : fail(e.message);
    });
  }, [sku, store, version]);
  const item = useMemo(() => data?.product.sku === sku ? buildDeals({ stores, pairs: data.others, products: [data.product], checks: data.visits, sales, record }).items[0] ?? { ...data.product, rows: [] } : null, [data, sku, stores, sales, record]);
  if (error) return <Empty>{error}</Empty>;
  if (!item) return <div className="notice">Loading item...</div>;
  const chain = stores.filter((s) => isLowes(s.store) === isLowes(sku)), at = chain.find((s) => s.store === store) ?? chain[0];
  if (!at) return <Empty>No stores in this area.</Empty>;
  const blank = { store: at.store, sku, mi: at.mi, kind: "none", at: 0, was: null, now: null, qty: null, resale: null, why: [], score: null };
  const row = item.rows.find((r) => r.store === at.store) ?? blank, saved = watch.has(at.store + "/" + sku);
  const ranks = { confirmed: 0, cent: 1, flag: 2, removed: 3, clearance: 2, rang_normal: 8, none: 9 };
  const others = item.rows.filter((r) => r !== row).sort((a, b) => ranks[a.kind] - ranks[b.kind] || (a.now ?? 1e9) - (b.now ?? 1e9) || a.mi - b.mi);
  const deals = others.filter((r) => r.kind !== "none"), rest = others.length - deals.length;
  const ids = Object.entries({ [isLowes(sku) ? "Lowe's item number" : "SKU"]: plainId(item.sku), [isLowes(sku) ? "Web number" : "Internet number"]: item.internet && plainId(item.internet), UPC: item.upc, Brand: item.brand, Model: item.model, Department: item.dept }).filter(([, v]) => v);
  const history = data.history.filter((h) => h.trust !== "context" || h.local != null);
  async function upload(file) {
    if (!file) return;
    lock(true);
    try { const { image } = await post("photo?sku=" + sku, file); set({ ...data, product: { ...data.product, image } }); onPhoto(sku, image); toast("Photo saved"); } catch (e) { toast(e.message); } finally { lock(false); }
  }
  return (
    <>
      <section className="panel pad stack item-top">
        <div className="row top">
          <Photo big r={item} />
          <div className="grow">
            <h1>{item.name || skuText(sku)}</h1>
            <span className="dc-badges">{badges(row).map(([t, c]) => <i key={t} className={"tag " + c}>{t}</i>)}</span>
          </div>
        </div>
        <strong className="big-price">{priceText(row, item.retail)}</strong>
        <div><b>{at.name}, {at.mi.toFixed(1)} mi</b><p>{whereText(row)} · {row.at ? (row.kind === "confirmed" || row.kind === "rang_normal" ? "Checked " : "Seen ") + ago(row.at) : "Never scanned here"}</p></div>
        {isLowes(at.store) && <p>Lowe&apos;s often ends clearance at $0.02, and rarely shows it online. Scan the item in the store to be sure.</p>}
        {row.issue && <p className="warn">{row.issue}</p>}
        <div className="row wrap">
          <button className="primary grow" onClick={() => verify({ ...row, name: item.name })}><ClipboardCheck />Record result</button>
          <button className="secondary" aria-pressed={saved} onClick={() => toggle({ sku, store: at.store })}><Bookmark fill={saved ? "currentColor" : "none"} />{saved ? "Saved" : "Save"}</button>
          {item.link && <a className="secondary" href={item.link} target="_blank" rel="noreferrer"><ExternalLink />Listing</a>}
        </div>
        {!item.image && <label className="btn self">{busy ? "Saving..." : <><ImagePlus />Add a photo of this item</>}<input hidden type="file" disabled={busy} accept="image/jpeg,image/png" onChange={(e) => upload(e.target.files[0])} /></label>}
      </section>
      <Resale key={row.store + row.kind + row.now + sales.length} {...{ row, sales, setSales, toast }} />
      {deals.length > 0 && <section className="panel pad"><h2>Other stores</h2>{deals.map((r) => (
        <button key={r.store} className="line left" onClick={() => open(sku, r.store, true)}><span className="grow"><b>{stores.find((s) => s.store === r.store).name}</b><small>{r.mi.toFixed(1)} mi · {placeText(r)} · {ago(r.at)}</small></span><span className="right">{r.kind === "clearance" ? <><b>{usd(r.now)}</b><small>{r.pct}% off</small></> : <b>{{ confirmed: "Rang " + floorText(r.store), cent: floorText(r.store) + " listed", flag: "Penny lead", removed: "Price gone", rang_normal: r.now ? "Rang " + usd(r.now) : "Rang normal" }[r.kind]}</b>}</span><ChevronRight size={16} /></button>
      ))}{rest > 0 && <small>{rest} more {rest === 1 ? "store has" : "stores have"} no deal on this item.</small>}</section>}
      {row.score != null && <details className="panel pad"><summary>Penny score {row.score} of 100</summary><p>This ranks leads. It is not a chance. The register decides.</p><ul>{row.why.map((w) => <li key={w}>{w}</li>)}</ul></details>}
      {data.visits.length > 0 && <details className="panel pad"><summary>Your checks ({data.visits.length})</summary><Checks visits={data.visits} open={open} /></details>}
      {history.length > 0 && <details className="panel pad"><summary>Price history at {at.name} ({history.length})</summary>{history.map((h) => <div className="evidence" key={h.id}><div className="between"><b>{h.local != null ? usd(h.local) : h.flag ? "No price shown" : "Price unknown"}</b><small>{date(h.at)}</small></div><small>{[h.base ? "Regular " + usd(h.base) : "", h.qty != null ? h.qty + " in stock" : "", clean(h.note)].filter(Boolean).join(" · ")}</small></div>)}</details>}
      <details className="panel pad"><summary>Product numbers</summary><div className="fields">{ids.map(([k, v]) => <div key={k}><small>{k}</small>{v}</div>)}</div></details>
    </>
  );
}
