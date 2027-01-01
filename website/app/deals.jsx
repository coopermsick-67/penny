"use client";
import { Fragment, useMemo, useState } from "react";
import { Bookmark, Download, SlidersHorizontal } from "lucide-react";
import { Photo, date, ago, usd, num, Empty, SelectStore, csv } from "./common";
import { placeText, pctOff, SIGNAL_TEXT } from "../lib/deals.mjs";
import { outcomeText, plainId, kOf, DAY, isFloor, isLowes, floorText } from "../lib/engine.mjs";

export function Checks({ visits, stores = [], open }) {
  const name = (id) => stores.find((s) => s.store === id)?.name ?? (isLowes(id) ? "Lowe's #" : "#") + plainId(id);
  return visits.length ? visits.map((c) => (
    <div key={c.id} className="line wrap">
      <button className="grow left" onClick={() => open(c.sku, c.store)}>
        <b>{c.name || (isLowes(c.sku) ? "Lowe's item " : "SKU ") + plainId(c.sku)}</b>
        <small>{name(c.store)} · {c.legacy ? (c.day || "Date unknown") : date(c.at)}</small>
      </button>
      <div>
        <strong>{outcomeText(c.outcome, c.store)}{c.price > 2 ? " · " + usd(c.price) : ""}</strong>
        {c.note && <details><summary>Notes</summary><p>{String(c.note).replace(/ — /g, ". ")}</p></details>}
      </div>
      {c.file && <a target="_blank" rel="noreferrer" href={"/api/receipt?id=" + c.file}>Receipt</a>}
    </div>
  )) : <Empty>No checks yet. Open an item and tap Record result.</Empty>;
}

const of = (n, t) => (t ? n + " of " + t : "None yet");
/** What your own visits prove. Counts only, because the numbers are still small. */
const FOUND = ["bought", "cent", "other", "found", "blocked"], TRIED = [...FOUND, "out", "miss", "removed"];
export function Record({ visits, record, stores }) {
  const rows = useMemo(() => {
    const m = new Map();
    for (const c of visits) {
      const r = m.get(c.store) ?? { visits: 0, found: 0, rang: 0, penny: 0 };
      if (TRIED.includes(c.outcome)) { r.visits++; if (FOUND.includes(c.outcome)) r.found++; }
      if (["bought", "cent", "other"].includes(c.outcome)) { r.rang++; if (c.outcome !== "other") r.penny++; }
      m.set(c.store, r);
    }
    return [...m].sort((a, b) => b[1].penny - a[1].penny || b[1].visits - a[1].visits);
  }, [visits]);
  const sum = (k) => rows.reduce((n, [, r]) => n + r[k], 0);
  return (
    <section className="panel pad stack">
      <h2>What has worked</h2>
      <div className="fields">
        <div><small>Rang $0.01 or $0.02</small><strong>{of(sum("penny"), sum("rang"))}</strong></div>
        <div><small>Found in the store</small><strong>{of(sum("found"), sum("visits"))}</strong></div>
      </div>
      <h3>What the scan showed before you went</h3>
      <div>{Object.entries(record.by).map(([k, r]) => <div className="line" key={k}><span className="grow">{SIGNAL_TEXT[k]}</span><b>{r.wins} of {r.tries} rang a penny</b></div>)}
        {record.unscanned > 0 && <div className="line"><span className="grow">No scan in the week before</span><b>{record.unscanned} checks</b></div>}</div>
      <p>These results move the penny score, a little at first and more as you add checks. Under about 30 checks a row is a hint, not proof.</p>
      <details><summary>By store</summary>
        {rows.map(([id, r]) => <div className="line" key={id}><span className="grow">{stores.find((s) => s.store === id)?.name ?? "#" + plainId(id)}</span><small>Found {of(r.found, r.visits)}</small><small>Penny {of(r.penny, r.rang)}</small></div>)}
      </details>
    </section>
  );
}

/** What the saved row shows, in the same words as the Deals cards. */
export function evidence(r) {
  if (isFloor(r.store, r.local)) return floorText(r.store) + " listed";
  const off = pctOff(r.base, r.local);
  if (r.local != null) return usd(r.local) + (off > 0 ? ", " + off + "% off" : "");
  if (/INACTIVE|DELETED|DISCONTINUED/.test(r.status)) return "No longer sold";
  if (r.status === "CLEARANCE" || r.flag) return "Clearance, no price shown";
  return r.status === "AISLEBAY" ? "Location only" : "Regular price";
}
const SORTS = { at: "Newest first", base: "Regular price", discount: "Biggest discount", mi: "Nearest store", aisle: "Aisle and bay" };
export function Board({ rows, stores, open, toggle, watch, initial = "" }) {
  const [now] = useState(() => Date.now());
  const [more, show] = useState(false), [f, set] = useState({ store: initial }), [sort, order] = useState("at"), [limit, grow] = useState(40);
  const change = (k, v) => { set({ ...f, [k]: v }); grow(40); }, names = new Map(stores.map((s) => [s.store, s.name]));
  const results = useMemo(() => {
    const words = (f.search || "").toLowerCase().split(/\s+/).filter(Boolean), off = (r) => pctOff(r.base, r.local) ?? -1;
    return rows.filter((r) => (!f.store || r.store === f.store) && (!f.brand || r.brand === f.brand) && (!f.dept || r.dept === f.dept)
      && (!f.distance || r.mi <= +f.distance) && (!f.retail || r.base >= +f.retail * 100) && (!f.discount || off(r) >= +f.discount)
      && (!f.hours || r.at >= now - f.hours * 3600000) && (!f.aisle || r.aisle) && (!f.fresh || r.first >= now - DAY)
      && (!words.length || words.every((w) => [r.name, r.sku, r.brand, r.internet, r.upc, r.model].join(" ").toLowerCase().includes(w))))
      .sort((a, b) => (sort === "aisle" ? !a.aisle - !b.aisle || placeText(a).localeCompare(placeText(b), "en", { numeric: true }) : sort === "mi" ? a.mi - b.mi : sort === "discount" ? off(b) - off(a) : (b[sort] ?? 0) - (a[sort] ?? 0)) || b.base - a.base);
  }, [rows, f, sort, now]);
  const options = (k) => [...new Set(rows.map((r) => r[k]).filter(Boolean))].sort();
  const on = Object.entries(f).filter(([k, v]) => v && !["store", "search"].includes(k)).length;
  return (
    <section className="panel board">
      <div className="filters">
        <input type="search" value={f.search || ""} aria-label="Search saved prices" placeholder="Name, SKU or UPC" onChange={(e) => change("search", e.target.value)} />
        <SelectStore stores={stores} value={f.store || ""} all onChange={(v) => change("store", v)} />
        <button className={"secondary " + (more ? "on" : "")} aria-expanded={more} onClick={() => show(!more)}><SlidersHorizontal />Filters{on ? " " + on : ""}</button>
        <select value={sort} aria-label="Sort" onChange={(e) => order(e.target.value)}>{Object.entries(SORTS).map(([k, v]) => <option value={k} key={k}>{v}</option>)}</select>
      </div>
      {more && <div className="advanced">
        {[["brand", "Any brand"], ["dept", "Any department"]].map(([k, t]) => options(k).length > 0 && <Fragment key={k}><select aria-label={t} value={f[k] ?? ""} onChange={(e) => change(k, e.target.value)}><option value="">{t}</option>{options(k).map((v) => <option key={v}>{v}</option>)}</select></Fragment>)}
        {Object.entries({ distance: "Most miles", retail: "Least regular price ($)", discount: "Least discount (%)", hours: "Seen within hours" }).map(([k, t]) => <input key={k} type="number" min={0} aria-label={t} placeholder={t} value={f[k] || ""} onChange={(e) => change(k, e.target.value)} />)}
        {[["aisle", "Aisle known"], ["fresh", "First seen today"]].map(([k, t]) => <label className="row check" key={k}><input type="checkbox" checked={!!f[k]} onChange={(e) => change(k, e.target.checked)} />{t}</label>)}
        <button className="text" onClick={() => set({})}>Clear filters</button>
      </div>}
      <div className="between viewbar"><small>{num(results.length)} results</small><button className="text" onClick={() => csv(results.map((r) => ({ ...r, evidence: evidence(r) })))}><Download />CSV</button></div>
      {!results.length && <Empty>Nothing matches. Change the filters or search.</Empty>}
      {results.slice(0, limit).map((r) => {
        const saved = watch.has(kOf(r));
        return (
          <div className="line saved" key={kOf(r)}>
            <Photo r={r} />
            <button className="grow left" onClick={() => open(r.sku, r.store)}>
              <b>{r.name || (isLowes(r.sku) ? "Lowe's item " : "SKU ") + plainId(r.sku)}</b>
              <small>{evidence(r)}{r.base > 0 ? " · Regular " + usd(r.base) : ""}</small>
              <small>{names.get(r.store) ?? "#" + plainId(r.store)}, {r.mi.toFixed(1)} mi · {placeText(r)} · {ago(r.at)}</small>
            </button>
            <button className={"icon " + (saved ? "on" : "")} aria-label={(saved ? "Remove " : "Save ") + (r.name || plainId(r.sku))} aria-pressed={saved} onClick={() => toggle(r)}><Bookmark fill={saved ? "currentColor" : "none"} /></button>
          </div>
        );
      })}
      {results.length > limit && <button className="more text" onClick={() => grow(limit + 60)}>Show more</button>}
    </section>
  );
}
