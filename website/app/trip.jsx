"use client";
import { useEffect, useMemo, useState } from "react";
import { Download, FileDown, Navigation, Printer } from "lucide-react";
import { Empty, Photo, csv, date, download } from "./common";
import { directions } from "./geo";
import { dollars, priceText, skuText } from "./browse";
import { isPenny, pctOff, placeText } from "../lib/deals.mjs";
import { kOf, miles } from "../lib/engine.mjs";

const ROAD = 1.3; // Roads run longer than a straight line. An assumption.
export function planStops(built, stores, { limit = 10, watch = null } = {}) {
  const at = new Map(stores.map((s) => [s.store, { ...s, a: [] }]));
  for (const item of built.items) for (const r of item.rows) {
    const wanted = watch ? watch.has(kOf(r)) : !r.aside && r.kind !== "confirmed" && r.rank > 0;
    if (wanted && at.has(r.store)) at.get(r.store).a.push({ ...r, name: item.name, image: item.image, brand: item.brand, internet: item.internet, upc: item.upc, retail: item.retail });
  }
  return [...at.values()].filter((s) => s.a.length).map((s) => { const a = s.a.sort((x, y) => y.rank - x.rank).slice(0, limit); return { ...s, a, value: a.reduce((n, r) => n + Math.max(0, r.rank), 0) }; });
}
export const bestStops = (stops, cost, n = 3) => [...stops].map((s) => ({ s, net: s.value - 2 * s.mi * ROAD * cost * 100 })).filter((x) => x.net > 0).sort((a, b) => b.net - a.net).slice(0, n).map((x) => x.s.store);

export function Trip({ built, stores, center, cost, watch, open, check, toast }) {
  const [chosen, choose] = useState(null), [limit, set] = useState(10), [only, saved] = useState(false);
  const [old, keep] = useState([]);
  useEffect(() => { try { keep(JSON.parse(localStorage.getItem("mac-trip") || "[]")); } catch {} }, []);
  const stops = useMemo(() => planStops(built, stores, { limit, watch: only ? watch : null }), [built, stores, limit, only, watch]);
  const auto = useMemo(() => bestStops(stops, cost), [stops, cost]), route = chosen ?? (only ? stops.slice(0, 4).map((s) => s.store) : auto);
  const left = stops.filter((s) => route.includes(s.store)), path = [];
  let m = 0, here = center;
  while (left.length) { left.sort((a, b) => miles(here, a) - miles(here, b)); const s = left.shift(); m += miles(here, s); here = s; path.push({ ...s, a: [...s.a].sort((a, b) => placeText(a).localeCompare(placeText(b), "en", { numeric: true })) }); }
  if (path.length) m = (m + miles(here, center)) * ROAD;
  const total = path.reduce((n, s) => n + s.value, 0), drive = Math.round(m * cost * 100);
  const maps = "https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=" + encodeURIComponent(path.at(-1)?.lat + "," + path.at(-1)?.lon) + "&waypoints=" + encodeURIComponent(path.slice(0, -1).map((s) => s.lat + "," + s.lon).join("|"));
  function offline() {
    const doc = document.implementation.createHTMLDocument("PennyScope trip"), add = (t, v) => { const e = doc.createElement(t); e.textContent = v; doc.body.append(e); return e; };
    add("style", "body{font:18px system-ui;max-width:700px;margin:24px auto;padding:1em}h2{margin-top:2em}label{display:block;padding:12px 0;border-bottom:1px solid #aaa}input{width:22px;height:22px}");
    add("h1", "PennyScope trip"); add("p", date(Date.now()) + ". Recheck every price in the store.");
    for (const s of path) { add("h2", s.name + " #" + s.store); add("p", s.address + ", " + s.city + " " + s.state); for (const r of s.a) { const l = doc.createElement("label"), i = doc.createElement("input"); i.type = "checkbox"; l.append(i, " " + placeText(r) + ". " + skuText(r.sku) + ". " + (r.name || "") + ". " + priceText(r, r.retail)); doc.body.append(l); } }
    try { localStorage.setItem("mac-trip", JSON.stringify(path.map(({ store, name }) => ({ store, name })))); keep(path); } catch {}
    download("PennyScope-trip.html", "<!DOCTYPE html>" + doc.documentElement.outerHTML, "text/html");
    toast("Trip file saved. Open it on your phone, no signal needed.");
  }
  return (
    <>
      <section className="panel pad stack noprint">
        {path.length > 0 ? <div><h2>About {dollars(Math.max(0, total - drive))} after driving, estimate</h2><p>{path.length} {path.length === 1 ? "stop" : "stops"}, about {Math.round(m)} miles, {dollars(drive)} to drive.</p></div> : <h2>Pick your stops</h2>}
        <div className="row wrap">
          <select aria-label="Trip items" value={+only} onChange={(e) => { saved(!!+e.target.value); choose(null); }}><option value="0">Best deals</option><option value="1">My saved items</option></select>
          <select aria-label="Items per stop" value={limit} onChange={(e) => set(+e.target.value)}>{[5, 10, 25, 50].map((v) => <option key={v} value={v}>{v} per stop</option>)}</select>
        </div>
        {!stops.length && <Empty>{only ? "No saved items in this area yet." : "No current deals to plan around. Update prices first."}</Empty>}
        <div className="stops">{[...stops].sort((a, b) => b.value - a.value).map((s) => (
          <label className="stop" key={s.store}><input type="checkbox" checked={route.includes(s.store)} disabled={!route.includes(s.store) && route.length >= 4} onChange={() => choose(route.includes(s.store) ? route.filter((x) => x !== s.store) : [...route, s.store])} /><div><b>{s.name}</b><small>{s.mi.toFixed(1)} mi · {s.a.length} {s.a.length === 1 ? "item" : "items"} · {dollars(s.value)} est.</small></div></label>
        ))}</div>
        {path.length > 0 && <div className="row wrap">
          <a className="primary" target="_blank" rel="noreferrer" href={maps}><Navigation />Directions</a>
          <button className="secondary" onClick={offline}><FileDown />Save for offline</button>
          <button className="secondary" onClick={() => csv(path.flatMap((s) => s.a).map((r) => ({ ...r, local: r.now, base: r.was, liveQty: r.qty, label: isPenny(r) ? 3 : r.kind === "rang_normal" ? 7 : pctOff(r.was, r.now) >= 75 ? 5 : 6, penny: r.score })))}><Download />CSV</button>
          <button className="secondary" onClick={() => window.print()}><Printer />Print</button>
          {old.length > 0 && <button className="text" onClick={() => choose(old.map((s) => s.store).filter((id) => stops.some((s) => s.store === id)).slice(0, 4))}>Use last trip's stops</button>}
        </div>}
        <details><summary>How this is estimated</summary><p>Clearance counts its full estimated profit. Penny leads count at your own success rate, {built.hits.wins} of {built.hits.tries}. Miles are straight lines plus 30%, not live traffic. Driving costs ${Number(cost).toFixed(2)} a mile, which you can change in Settings.</p></details>
      </section>
      {path.map((s, i) => (
        <section className="panel pad" key={s.store}>
          <div className="between"><h2>{i + 1}. {s.name}</h2><a className="secondary noprint" href={directions(s)} target="_blank" rel="noreferrer"><Navigation />Go</a></div>
          <p>{s.address}, {s.city}, {s.state} {s.zip}</p>
          {s.a.map((r) => (
            <div key={r.sku} className="tripline">
              <Photo r={r} />
              <button className="left grow" onClick={() => open(r.sku, s.store)}><b>{r.name || skuText(r.sku)}</b><small>{placeText(r)} · {priceText(r, r.retail)}</small></button>
              <div className="row noprint">{[["found", "Found"], ["miss", "Not found"]].map(([v, t]) => <button key={v} className="secondary" aria-pressed={r.visit === v} disabled={r.visit === v} onClick={() => check({ store: r.store, sku: r.sku, mi: r.mi, outcome: v })}>{t}</button>)}</div>
            </div>
          ))}
        </section>
      ))}
    </>
  );
}
