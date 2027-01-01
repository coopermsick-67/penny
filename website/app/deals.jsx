"use client";
import { useState } from "react";
import {
  Bookmark,
  ChevronDown,
  ClipboardCheck,
  Download,
  ExternalLink,
  Grid2X2,
  List,
  ListFilter,
  MapPin,
  Rows3,
  ShieldCheck,
  SlidersHorizontal,
  Store,
  History,
  Plus,
  Check,
} from "lucide-react";
import {
  Badge,
  Photo,
  date,
  ago,
  usd,
  loc,
  place,
  num,
  Empty,
  SelectStore,
  csv,
} from "./common";
import { labels, outcomeText, plainId, kOf, DAY } from "../lib/engine.mjs";
export function Checks({ visits, open }) {
  return visits.length ? (
    <>
      {visits.map((c) => (
        <div key={c.id} className="line wrap">
          <button className="grow left" onClick={() => open(c.sku, c.store)}>
            <b>
              {plainId(c.sku)} · #{plainId(c.store)}
            </b>
            <small>
              {c.legacy ? (c.day || "Undated") + " · Imported" : date(c.at)}
            </small>
          </button>
          <div>
            <strong>
              {outcomeText(c.outcome, c.store)}
              {c.price > 2 ? " · " + usd(c.price) : ""}
            </strong>
            {c.note && (
              <details>
                <summary>Notes</summary>
                <p>{String(c.note || "").replace(/ — /g, ". ")}</p>
              </details>
            )}
          </div>
          {c.file && (
            <a
              target="_blank"
              rel="noreferrer"
              href={"/api/receipt?id=" + c.file}
            >
              Receipt
            </a>
          )}
        </div>
      ))}
    </>
  ) : (
    <Empty>No field checks recorded.</Empty>
  );
}
function Book({ r, watch, toggle }) {
  const on = watch.has(kOf(r));
  return (
    <button
      className={"icon save " + (on ? "on" : "")}
      aria-label={on ? "Remove from watchlist" : "Add to watchlist"}
      aria-pressed={on}
      onClick={(e) => {
        e.stopPropagation();
        toggle(r);
      }}
    >
      <Bookmark fill={on ? "currentColor" : "none"} />
    </button>
  );
}
const modes = [
  ["list", List],
  ["grid", Grid2X2],
  ["compact", Rows3],
  ["store", Store],
];
export function Board({
  rows,
  stores,
  open,
  toggle,
  watch,
  home = false,
  expand,
  title,
  initial = "",
  filterText = "",
  keyName,
}) {
  const [view, mode] = useState("list"),
    [advanced, show] = useState(false),
    [filters, set] = useState({ store: initial }),
    [sort, order] = useState(keyName === 8 ? "age" : "trip"),
    [limit, more] = useState(40);
  const f = filters,
    change = (k, v) => {
      set({ ...f, [k]: v });
      more(40);
    },
    setMap = Object.fromEntries(stores.map((s) => [s.store, s]));
  let results = home
    ? rows
    : rows.filter(
        (x) =>
          (!f.store || x.store === f.store) &&
          (!f.class || x.label === +f.class) &&
          (!f.distance || x.mi <= +f.distance) &&
          (!f.conf || x.penny >= +f.conf) &&
          (!f.available || x.availability >= +f.available) &&
          (!f.brand || x.brand === f.brand) &&
          (!f.dept || x.dept === f.dept) &&
          (!f.retail || x.base >= +f.retail * 100) &&
          (!f.discount || x.discount >= +f.discount) &&
          (!f.stock ||
            (f.stock === "yes"
              ? x.liveQty > 0
              : f.stock === "no"
                ? x.liveQty === 0
                : x.liveQty == null)) &&
          (!f.aisle || x.located) &&
          (!f.new || x.first >= Date.now() - DAY) &&
          (!f.hours || x.at >= Date.now() - f.hours * 3600000) &&
          (!f.checked || (f.checked === "yes" ? !!x.visit : !x.visit)) &&
          (!f.search ||
            [x.name, x.sku, x.brand, x.internet, x.upc, x.model, x.aisle, x.bay]
              .join(" ")
              .toLowerCase()
              .includes(f.search.toLowerCase())),
      );
  if (!home)
    results.sort((a, b) =>
      sort === "aisle"
        ? loc(a).localeCompare(loc(b), "en", { numeric: true })
        : sort === "mi"
          ? a.mi - b.mi
          : b[sort] - a[sort] ||
            b.penny - a.penny ||
            Number(!!b.image) - Number(!!a.image) ||
            b.base - a.base,
    );
  const items = results.slice(0, home ? 6 : limit),
    groups =
      view === "store"
        ? Object.entries(
            items.reduce((m, r) => {
              (m[r.store] ??= []).push(r);
              return m;
            }, {}),
          )
        : [["", items]];
  const query = (k, label, options) => (
    <select
      value={f[k] ?? ""}
      aria-label={label}
      onChange={(e) => change(k, e.target.value)}
    >
      <option value="">{label}</option>
      {options.map(([v, label]) => (
        <option value={v} key={v}>
          {label}
        </option>
      ))}
    </select>
  );
  return (
    <section className="panel board">
      {home ? (
        <div className="panelhead">
          <h2>Top leads</h2>
          <button className="text" onClick={expand}>
            View all
          </button>
        </div>
      ) : (
        <>
          <div className="filters">
            <input
              type="search"
              value={f.search || ""}
              placeholder="Filter results"
              onChange={(e) => change("search", e.target.value)}
            />
            <SelectStore
              stores={stores}
              value={f.store || ""}
              all
              onChange={(v) => change("store", v)}
            />
            <button
              className={"secondary " + (advanced ? "on" : "")}
              onClick={() => show(!advanced)}
            >
              <SlidersHorizontal />
              Filters
              {Object.values(f).filter(Boolean).length
                ? " · " + Object.values(f).filter(Boolean).length
                : ""}
            </button>
            <select
              value={sort}
              aria-label="Sort results"
              onChange={(e) => order(e.target.value)}
            >
              {Object.entries({
                trip: "Trip priority",
                penny: "Penny evidence score",
                availability: "Availability",
                base: "Retail value",
                discount: "Discount",
                mi: "Distance",
                at: "Newest first",
                aisle: "Aisle & bay",
              }).map(([k, v]) => (
                <option value={k} key={k}>
                  {v}
                </option>
              ))}
            </select>
          </div>
          {advanced && (
            <div className="advanced">
              {query(
                "class",
                "Classification",
                labels.map((x, i) => [i, x]),
              )}
              {["brand", "dept"].map((k) => (
                <div key={k}>
                  {query(
                    k,
                    k === "brand" ? "Brand" : "Department",
                    [...new Set(rows.map((x) => x[k]).filter(Boolean))]
                      .sort()
                      .map((x) => [x, x]),
                  )}
                </div>
              ))}
              {query("stock", "Inventory", [
                ["yes", "Positive pickup"],
                ["no", "Zero pickup"],
                ["unknown", "Unknown"],
              ])}
              {query("checked", "Field checks", [
                ["yes", "Investigated"],
                ["no", "Not yet checked"],
              ])}
              {Object.entries({
                distance: "Max miles",
                conf: "Min evidence score",
                available: "Min availability",
                retail: "Min retail ($)",
                discount: "Min discount (%)",
                hours: "Max age (hours)",
              }).map(([k, v]) => (
                <input
                  key={k}
                  aria-label={v}
                  placeholder={v}
                  min={0}
                  type="number"
                  value={f[k] || ""}
                  onChange={(e) => change(k, e.target.value)}
                />
              ))}
              <label>
                <input
                  type="checkbox"
                  checked={!!f.aisle}
                  onChange={(e) => change("aisle", e.target.checked)}
                />{" "}
                Aisle and bay
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={!!f.new}
                  onChange={(e) => change("new", e.target.checked)}
                />{" "}
                New in 24h
              </label>
              <button className="text" onClick={() => set({})}>
                Clear filters
              </button>
            </div>
          )}
          <div className="between viewbar">
            <small>{num(results.length)} results</small>
            <div className="row">
              <button className="text" onClick={() => csv(results)}>
                <Download />
                CSV
              </button>
              <div className="modes">
                {modes.map(([k, I]) => (
                  <button
                    key={k}
                    className={view === k ? "on" : ""}
                    title={k}
                    aria-label={k + " view"}
                    onClick={() => mode(k)}
                  >
                    <I />
                  </button>
                ))}
              </div>
            </div>
          </div>
        </>
      )}
      {!results.length ? (
        <Empty>
          Nothing matches here. Check your filters or import a dated local scan.
        </Empty>
      ) : (
        groups.map(([store, list]) => (
          <div className={"results " + view} key={store}>
            {store && (
              <h3 className="pad">
                {setMap[store]?.name} #{store}
              </h3>
            )}
            <div className="deal columns">
              <span>Product</span>
              <span>Store</span>
              <span>Aisle / Bay</span>
              <span>Retail</span>
              <span>{keyName === 2 ? "Local price" : "Evidence"}</span>
              <span>Score</span>
              <span />
            </div>
            {list.map((r) => (
              <div
                key={kOf(r)}
                className="deal clickable"
                onClick={() => open(r.sku, r.store)}
              >
                <div className="row product">
                  <Photo r={r} />
                  <button className="left">
                    <b>{r.name || "Catalog identifier"}</b>
                    <small>SKU {plainId(r.sku)}</small>
                  </button>
                </div>
                <div className="storecell">
                  {setMap[r.store]?.name || "#" + r.store}
                  <small>
                    #{r.store} · {r.mi.toFixed(1)} mi
                  </small>
                </div>
                <span className="location">{loc(r)}</span>
                <span className="retail">{r.base ? usd(r.base) : "None"}</span>
                <div className="classification">
                  {keyName === 2 ? (
                    <>
                      <b className="green">{usd(r.local)}</b> · {r.discount}%
                    </>
                  ) : (
                    <Badge label={r.label} />
                  )}
                </div>
                <span className="score">
                  <b>{r.penny}</b>
                  <i>
                    <u style={{ width: r.penny + "%" }} />
                  </i>
                </span>
                <Book {...{ r, watch, toggle }} />
              </div>
            ))}
          </div>
        ))
      )}
      {!home && results.length > limit && (
        <button className="more text" onClick={() => more(limit + 60)}>
          Show more
        </button>
      )}
    </section>
  );
}
