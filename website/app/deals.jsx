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
import { labels, outcomes, kOf, DAY } from "../lib/engine.mjs";
export function Checks({ visits, open }) {
  return visits.length ? (
    <>
      {visits.map((c) => (
        <div key={c.id} className="line wrap">
          <button className="grow left" onClick={() => open(c.sku, c.store)}>
            <b>
              {c.sku} · #{c.store}
            </b>
            <small>
              {c.legacy ? (c.day || "Undated") + " · Imported" : date(c.at)}
            </small>
          </button>
          <div>
            <strong>
              {outcomes[c.outcome]}
              {c.price > 1 ? " · " + usd(c.price) : ""}
            </strong>
            {c.note && (
              <details>
                <summary>Notes</summary>
                <p>{c.note}</p>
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
export function Detail({ r, product, stores, verify, open, watch, toggle }) {
  const info = product.product,
    store = stores.find((s) => s.store === r.store);
  return (
    <div className="stack">
      <div className="line headitem">
        <Photo r={info} />
        <div className="grow">
          <h3>{info.name || "Unresolved catalog SKU"}</h3>
          <p>
            {store?.name} #{r.store} ·{" "}
            {store ? store.mi.toFixed(1) + " mi" : "Outside area"}
          </p>
          <Badge label={r.label} />
        </div>
        <Book {...{ r, watch, toggle }} />
      </div>
      <div className="row wrap">
        <button className="primary grow" onClick={() => verify(r)}>
          <ClipboardCheck />
          Record result
        </button>
        {info.link && (
          <a
            className="secondary"
            href={info.link}
            target="_blank"
            rel="noreferrer"
          >
            <ExternalLink />
            Listing
          </a>
        )}
      </div>
      {r.issue && <p className="warn">{r.issue}</p>}
      {product.reports.filter(x=>x.kind==="reader"&&x.code===r.store).slice(0,3).map(x=>{
        const {day,cents}=JSON.parse(x.payload);
        return <div className="evidence" key={x.id}>
          <strong>{day} · Shopper report at #{r.store} · {cents?usd(cents):"Full price"}</strong>
          <small>Past shopper result only. Check today's price and stock in store.</small>
          <a href={"https://www.pennyrecon.com/item/"+r.sku+"/"} target="_blank" rel="noreferrer">Read the report <ExternalLink size={14}/></a>
        </div>
      })}
      <div className="fields">
        {Object.entries({
          "Store SKU": r.sku,
          "Internet #": info.internet,
          UPC: info.upc,
          Brand: info.brand,
          Model: info.model,
          Department: info.dept,
          Reference: usd(r.base),
          "Local price": usd(r.local),
          Online: usd(r.webAt >= Date.now() - DAY ? r.web : r.online),
          Discount: r.discount ? r.discount + "%" : null,
          "Est. savings": r.discount ? usd(r.base - r.local) : null,
          "Aisle / bay": loc(r),
          "Pickup qty": r.liveQty,
          Inventory:
            r.stockAt >= Date.now() - 12 * 3600000 ? r.stock : "Unknown",
          "First observation": date(r.first),
          "Latest observation": date(r.at),
          "Last price check": r.check?.at ? date(r.check.at) : r.check?.day,
          Source: r.source || info.source,
        }).map(([k, v]) => (
          <div key={k}>
            <small>{k}</small>
            {v ?? "Unknown"}
          </div>
        ))}
      </div>
      <div>
        <h3>Heuristic evidence rankings</h3>
        <p>Each score ranks the evidence on a 0–100 scale. Scores are not measured probabilities.</p>
      </div>
      {[
        ["Penny evidence", "penny", "why"],
        ["Physical availability", "availability", "avWhy"],
        ["Trip priority", "trip", "tripWhy"],
      ].map(([k, n, t]) => (
        <details key={k}>
          <summary>
            {k} · {r[n]}/100
          </summary>
          {r[t]?.map((v, i) => (
            <p key={i}>{v}</p>
          ))}
        </details>
      ))}
      <h3>Price history</h3>
      {product.history.length ? (
        product.history.map((h) => (
          <div className="evidence" key={h.id}>
            <div className="between">
              <b>
                {h.trust === "context"
                  ? "Historical context"
                  : h.local != null
                    ? usd(h.local)
                    : h.flag
                      ? "Flag only"
                      : "Local price unknown"}
              </b>
              <small>{date(h.at)}</small>
            </div>
            <small>
              {h.source} · {h.status} · Reference {usd(h.base)}
              {h.qty != null ? " · Pickup " + h.qty : ""} · {h.id.slice(0, 18)}
            </small>
            {h.note && <p>{h.note}</p>}
          </div>
        ))
      ) : (
        <small>No price observations.</small>
      )}
      {info.webAt && (
        <p>
          Online record {usd(info.online)} · {date(info.webAt)}
        </p>
      )}
      <h3>Field history</h3>
      <Checks
        visits={product.visits.filter((c) => c.store === r.store)}
        open={open}
      />
      <h3>Other stores</h3>
      {product.others
        .filter((x) => x.store !== r.store)
        .map((x) => (
          <button
            className="between"
            key={x.store}
            onClick={() => open(r.sku, x.store)}
          >
            <span>
              {x.storeName} #{x.store}
            </span>
            <small>
              {x.at < Date.now() - DAY
                ? "Stale"
                : x.issue
                  ? "Review"
                  : x.local
                    ? usd(x.local)
                    : x.flag
                      ? "Flag only"
                      : "Unknown"}{" "}
              · {ago(x.at)}
            </small>
          </button>
        ))}
      {product.reports.length > 0 && (
        <details>
          <summary>Discovery sources</summary>
          {product.reports.map((v) => (
            <p key={v.id}>
              {v.source} · {["reader","recon","national"].includes(v.kind)?new Date(v.at).toISOString().slice(0,10):date(v.at)}
              <br />
              {v.kind === "report" ? v.payload : v.kind==="reader"?"Shopper report · #"+v.code:JSON.parse(v.payload).name}
            </p>
          ))}
        </details>
      )}
      {product.scores.length > 0 && (
        <details>
          <summary>Prior rankings</summary>
          {product.scores.map((v) => (
            <p key={v.id}>
              v{v.version} · {date(v.at)} · Penny {v.penny} · Availability{" "}
              {v.availability} · Trip {v.trip}
            </p>
          ))}
        </details>
      )}
    </div>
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
    [sort, order] = useState("trip"),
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
                    <small>SKU {r.sku}</small>
                  </button>
                </div>
                <div className="storecell">
                  {setMap[r.store]?.name || "#" + r.store}
                  <small>
                    #{r.store} · {r.mi.toFixed(1)} mi
                  </small>
                </div>
                <span className="location">{loc(r)}</span>
                <span className="retail">{r.base ? usd(r.base) : "—"}</span>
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
