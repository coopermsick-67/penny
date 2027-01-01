"use client";
import { useMemo } from "react";
import { Bookmark, ChevronRight, SlidersHorizontal, Search } from "lucide-react";
import { Photo, Empty, ago, num, usd } from "./common";
import { inStore, isPenny, pickDeals, placeText, SORTS } from "../lib/deals.mjs";
import { floorText, isLowes, plainId } from "../lib/engine.mjs";

export const startFilters = { store: "", q: "", band: "all", sort: "profit", pct: 0, profit: 0, aside: false, aisle: false, under1: false, register: false, small: false, limit: 30 };
const day = (t) => (t ? new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/New_York" }) : "earlier");

export const skuText = (sku) => (isLowes(sku) ? "Lowe's item " : "SKU ") + plainId(sku);
/** An old count is still worth showing, with its date. */
export const stockText = (r) => (r.qty != null ? r.qty + " in stock" : r.lastQty != null ? r.lastQty + " for pickup on " + day(r.stockAt) : "Stock unknown");
/** Lowe's prices come from its website, and a shelf tag can be lower. */
export const whereText = (r) => (r.source === "lowes_page" && !r.aisle ? "Online price" : placeText(r)) + " · " + stockText(r);
export function badges(r) {
  if (r.kind === "rang_normal") return [["RANG NORMAL", "plain"]];
  if (isPenny(r)) return [[isLowes(r.store) ? "2 CENTS $0.02" : "PENNY $0.01", "penny"], [{ confirmed: "CONFIRMED", cent: "LISTED", flag: "NOT CONFIRMED", removed: "PRICE GONE" }[r.kind], r.kind === "confirmed" ? "sure" : "plain"]];
  return r.kind === "clearance" ? [[r.markdown ? "PRICE CUT" : "CLEARANCE", "plain"], [r.pct + "% OFF", "off"]] : [];
}
export function priceText(r, retail) {
  if (r.kind === "confirmed") return "Rang " + floorText(r.store) + " on " + day(r.at);
  if (r.kind === "cent") return floorText(r.store) + " listed, scan to confirm";
  if (r.kind === "rang_normal") return r.now ? "Rang " + usd(r.now) + " on " + day(r.at) : "Rang a normal price on " + day(r.at);
  if (r.kind === "clearance") return usd(r.now) + ", was " + usd(r.was);
  const was = r.was ?? retail;
  if (isPenny(r)) return was ? "Retail " + usd(was) + ", scan to confirm" : "Retail unknown, scan to confirm";
  return r.now ? usd(r.now) : was ? "Regular price " + usd(was) : "No price saved";
}
export const dollars = (c) => (c < 0 ? "-$" : "$") + Math.round(Math.abs(c) / 100).toLocaleString("en-US");
export const profitText = (r) => (!r.resale ? null : r.resale.profit > 0 ? "+" + dollars(r.resale.profit) + (r.kind === "flag" || r.kind === "removed" || r.kind === "cent" ? " if " + floorText(r.store) : " est.") : "No profit est.");

export function DealCard({ item, best: r, rows, storeName, open }) {
  const more = new Set(rows.map((x) => x.store)).size - 1, profit = profitText(r);
  return (
    <button className="dc" onClick={() => open(item.sku, r.store)}>
      <Photo r={item} />
      <span className="dc-main">
        <b className="dc-name">{item.name || skuText(item.sku)}</b>
        <span className="dc-badges">{badges(r).map(([t, c]) => <i key={t} className={"tag " + c}>{t}</i>)}</span>
        <span className="dc-price"><strong>{priceText(r, item.retail)}</strong></span>
        <small>{whereText(r)}</small>
      </span>
      <span className="dc-foot">
        <span>{storeName(r.store)}{more > 0 ? " and " + more + " more" : ""} · {r.aside && r.aside !== "Rang normal" ? r.aside + " · " : ""}{ago(r.at)}</span>
        {profit && <em className={r.resale.profit > 0 ? "" : "muted"}>{profit}</em>}
        <ChevronRight size={16} />
      </span>
    </button>
  );
}

export function Browse({ built, stores, f, set, open, go, held, catalog }) {
  const name = useMemo(() => { const m = new Map(stores.map((s) => [s.store, s.name])); return (id) => m.get(id) ?? "#" + id; }, [stores]);
  const { cards, aside } = useMemo(() => pickDeals(built.items, f), [built, f]);
  const newest = built.items.reduce((t, i) => i.rows.reduce((n, r) => (r.kind === "clearance" || r.kind === "flag" ? Math.max(n, r.at) : n), t), 0);
  const change = (p) => set({ ...f, limit: 30, ...p });
  const active = ["pct", "profit", "aside", "aisle", "under1", "register", "small"].filter((k) => f[k]).length;
  return (
    <>
      <div className="find">
        <select aria-label="Store" value={f.store} onChange={(e) => change({ store: e.target.value })}>
          <option value="">All {stores.length} stores</option>
          {[["homedepot", "Home Depot"], ["lowes", "Lowe's"]].map(([k, t]) => { const list = stores.filter((s) => inStore(k, s.store)); return list.length > 0 && (
            <optgroup key={k} label={t}><option value={k}>All {list.length} {t} stores</option>{list.map((s) => <option key={s.store} value={s.store}>{s.name}, {s.mi.toFixed(1)} mi</option>)}</optgroup>); })}
        </select>
        <button className="secondary" onClick={() => go("filter")}><SlidersHorizontal />Filter{active ? " " + active : ""}</button>
        <input type="search" aria-label="Search deals" placeholder="Search name, SKU or UPC" value={f.q} onChange={(e) => change({ q: e.target.value })} />
        <div className="seg" role="group" aria-label="Deal type">
          {[["all", "All"], ["penny", "Penny"], ["clearance", "Clearance"]].map(([k, t]) => <button key={k} aria-pressed={f.band === k} onClick={() => change({ band: k })}>{t}</button>)}
        </div>
      </div>
      {newest > 0 && built.now - newest > 86400000 && <button className="old" onClick={() => go("update")}>Prices are from {ago(newest)}. Update prices <ChevronRight size={16} /></button>}
      {cards.length ? <div className="dcs">{cards.slice(0, f.limit).map((c) => <DealCard key={c.item.sku} {...c} storeName={name} open={open} />)}</div> : (
        <Empty>
          <p>{f.q ? "No deals match that search." : aside ? "No current leads here. " + num(aside) + " older or checked items are set aside." : "No saved deals here yet."}</p>
          <div className="row wrap center">
            {f.q && <button className="secondary" onClick={() => catalog(f.q)}><Search />Search every saved SKU</button>}
            {!f.q && aside > 0 && !f.aside && <button className="secondary" onClick={() => change({ aside: true })}>Show set-aside items</button>}
            {active > 0 && <button className="secondary" onClick={() => set({ ...startFilters, store: f.store, band: f.band, q: f.q })}>Clear filters</button>}
            {!f.q && <button className="primary" onClick={() => go("update")}>Update prices</button>}
          </div>
        </Empty>
      )}
      {cards.length > f.limit && <button className="secondary more" onClick={() => set({ ...f, limit: f.limit + 30 })}>Show more</button>}
      {held > 0 && cards.length > 0 && <button className="old" onClick={() => go("update")}>{num(held)} prices need a quick ID review <ChevronRight size={16} /></button>}
    </>
  );
}

export function FilterSheet({ built, f, set, close }) {
  const { cards, aside } = useMemo(() => pickDeals(built.items, f), [built, f]);
  const change = (p) => set({ ...f, limit: 30, ...p });
  return (
    <div className="stack">
      <label>Sort by<select value={f.sort} onChange={(e) => change({ sort: e.target.value })}>{Object.entries(SORTS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
      <label>Clearance discount<select value={f.pct} onChange={(e) => change({ pct: +e.target.value })}>{[0, 75, 90].map((n) => <option key={n} value={n}>{n ? n + "% off or more" : "50% off or more"}</option>)}</select></label>
      <label>Estimated profit<select value={f.profit} onChange={(e) => change({ profit: +e.target.value })}>{[0, 1000, 2500, 5000, 10000].map((n) => <option key={n} value={n}>{n ? "$" + n / 100 + " or more" : "Any"}</option>)}</select></label>
      {[["under1", "Clearance under $1 only"], ["register", "Register-confirmed pennies only"], ["aisle", "Aisle and bay known"], ["small", "Hide bulky items"], ["aside", "Include set-aside items" + (aside && !f.aside ? " (" + num(aside) + ")" : "")]].map(([k, t]) => (
        <label className="row check" key={k}><input type="checkbox" checked={f[k]} onChange={(e) => change({ [k]: e.target.checked })} />{t}</label>
      ))}
      <p>Set aside: seen over 7 days ago, not found, rang normal here or at two other stores, a large appliance that stores usually pull, or a penny lead with a regular price under $20.</p>
      <p>Profit is a rough estimate after a 13% fee. Penny leads are ranked using your own record: {built.hits.wins} of {built.hits.tries} checks rang at $0.01, or $0.02 at Lowe&apos;s. A confirmed penny with no known regular price is ranked as if worth $50.</p>
      <div className="row"><button className="secondary grow" onClick={() => set({ ...startFilters, store: f.store, q: f.q, band: f.band })}>Reset</button><button className="primary grow" onClick={close}>Show {num(cards.length)} items</button></div>
    </div>
  );
}

export function Watchlist({ built, d, stores, open, catalog }) {
  const name = new Map(stores.map((s) => [s.store, s.name]));
  const list = d.watch.map((w) => { const item = built.items.find((i) => i.sku === w.sku), best = item?.rows.find((r) => r.store === w.store); return { ...w, item, best }; });
  return (
    <>
      <button className="secondary self" onClick={() => catalog("")}><Search />Find an item to save</button>
      {!list.length && <Empty><Bookmark /><p>Nothing saved yet. Open any item and tap Save.</p></Empty>}
      <div className="dcs">{list.map((w) => w.best ? <DealCard key={w.store + w.sku} item={w.item} best={w.best} rows={[w.best]} storeName={(id) => name.get(id) ?? "#" + id} open={open} /> : (
        <button key={w.store + w.sku} className="panel pad between left" onClick={() => open(w.sku, w.store)}><span><b>{w.item?.name || skuText(w.sku)}</b><small>{name.get(w.store) ?? "#" + w.store} · No saved price</small></span><ChevronRight size={16} /></button>
      ))}</div>
    </>
  );
}
