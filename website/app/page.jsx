"use client";
import Cloud from "./cloud";
import PriceRadar from "./radar";
import Discovery from "./discovery";
import { useState, useEffect, useMemo, useRef } from "react";
import {
  LayoutDashboard,
  Tags,
  Store,
  Map as MapIcon,
  ScanBarcode,
  Layers3,
  Bookmark,
  History,
  Route,
  ClipboardCheck,
  ChartNoAxesColumn,
  Database,
  Activity,
  Settings2,
  MapPin,
  Search,
  ChevronDown,
  ChevronRight,
  ScanLine,
  Bell,
  Menu,
  LockKeyhole,
  Star,
  LocateFixed,
  Navigation,
  ArrowUpRight,
  Check,
  Download,
  RefreshCcw,
  LoaderCircle,
  ShieldCheck,
  Upload,
  Clock,
  Percent,
  SquareStack,
  Radio,
  Expand,
  Target,
  Coins,
  Tag,
  Shield,
  FolderOpen,
  CheckCheck,
  FileSearch,
  SlidersHorizontal,
  ExternalLink,
  TriangleAlert,
  TrendingDown,
  Boxes,
  Radar,
  Scan,
  CalendarClock,
} from "lucide-react";
import Geo, { directions } from "./geo";
import {
  Scanner,
  Verify,
  Modal,
  post,
  Photo,
  Badge,
  Metric,
  Empty,
  date,
  num,
  usd,
  ago,
  place,
  download,
} from "./common";
import { Trips, Stats, Bulk, Activity as Job } from "./tools";
import { Board, Detail, Checks } from "./deals";
import { summarize, score, labels, kOf, DAY, radii } from "../lib/engine.mjs";
const nav = [
  ["Dashboard", LayoutDashboard],
  ["Penny Leads", Coins],
  ["Hidden Clearance", Tags],
  ["Store Explorer", Store],
  ["Interactive Map", MapIcon],
  ["SKU Scanner", ScanBarcode],
  ["Import Scanner Data", Layers3],
  ["Watchlist", Bookmark],
  ["Price History", History],
  ["Trip Planner", Route],
  ["Verification History", ClipboardCheck],
  ["Analytics", ChartNoAxesColumn],
  ["Data Sources", Database],
  ["Review Activity", Activity],
  ["Settings", Settings2],
];
function Logo() {
  return (
    <div className="logo">
      <img alt="" src="/favicon.svg" />
      <div>
        <b>PennyScope</b>
        <span>CLEARANCE TRACKER</span>
      </div>
    </div>
  );
}
function LocationForm({ d, save, locate, toast }) {
  const [zip, set] = useState(d.settings.zip),
    [radius, choose] = useState(d.settings.radius);
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault();
        save({ zip, radius });
      }}
    >
      <label>
        US ZIP code
        <input
          required
          value={zip}
          inputMode="numeric"
          maxLength={5}
          pattern="[0-9]{5}"
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <label>
        Search radius
        <select value={radius} onChange={(e) => choose(+e.target.value)}>
          {radii.map((n) => (
            <option value={n} key={n}>
              {n} miles
            </option>
          ))}
        </select>
      </label>
      <button className="primary">Apply search area</button>
      <button
        type="button"
        className="secondary"
        onClick={() =>
          navigator.geolocation
            ? navigator.geolocation.getCurrentPosition(
                (p) =>
                  locate(
                    { lat: p.coords.latitude, lon: p.coords.longitude },
                    radius,
                  ),
                () => toast("Location unavailable. Search by ZIP instead."),
              )
            : toast("Location unavailable")
        }
      >
        <LocateFixed />
        Use my location once
      </button>
      <p>
        ZIP distances start at a representative point. Device coordinates are
        used for this search only.
      </p>
    </form>
  );
}
function QuickSearch({ term, initial, open, toast, go }) {
  const [v, edit] = useState(term || ""),
    [rows, set] = useState(null),
    [offset, page] = useState(0);
  useEffect(() => {
    let live = true;
    let t = setTimeout(
      () =>
        post("lookup", { query: v, offset })
          .then((r) => {
            if (live) set(r.list);
          })
          .catch((e) => toast(e.message)),
      170,
    );
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [v, offset]);
  return (
    <div className="stack">
      <input
        type="search"
        placeholder="Product, brand, model, UPC or SKU"
        autoFocus
        value={v}
        onChange={(e) => {
          page(0);
          edit(e.target.value);
        }}
      />
      {rows?.length === 0 ? (
        <Empty>
          No catalog match.{" "}
          <button className="text" onClick={() => go(6, v)}>
            Add this identifier
          </button>
        </Empty>
      ) : (
        rows?.slice(0, 50).map((p) => (
          <button
            className="line left"
            key={p.sku}
            onClick={() => open(p.sku, initial)}
          >
            <Photo r={p} />
            <div>
              <b>{p.name || "Unresolved catalog SKU"}</b>
              <small>
                SKU {p.sku}
                {p.internet ? " · Internet #" + p.internet : ""}
              </small>
            </div>
            <ChevronRight />
          </button>
        ))
      )}
      <div className="between">
        {!!offset && (
          <button className="text" onClick={() => page(offset - 50)}>
            Previous
          </button>
        )}
        {rows?.length === 51 && (
          <button className="text" onClick={() => page(offset + 50)}>
            Next 50
          </button>
        )}
      </div>
    </div>
  );
}
export default function App() {
  const [d, data] = useState(null),
    [raw, replace] = useState([]),
    [page, setPage] = useState(0),
    [modal, setModal] = useState(""),
    [msg, notify] = useState(""),
    [issue, error] = useState(""),
    [init, status] = useState("Opening private workspace…"),
    [loaded, ready] = useState(false),
    [item, inspect] = useState(null),
    [preset, prefill] = useState(""),
    [selection, select] = useState([]),
    [storepick, focus] = useState(""),
    [working, run] = useState(null),
    [older, history] = useState(false),
    [historyBusy, fetching] = useState(false),
    [sterm, search] = useState(""),
    [checking, setCheck] = useState(null),
    [clock, tick] = useState(0),
    [refresh, workingOn] = useState(false);
  const coords = useRef(null),
    started = useRef(false),
    active = useRef(false),
    token = useRef(0),
    temp = useRef(),
    sequence = useRef(0);
  function toast(m) {
    notify(m);
    clearTimeout(temp.current);
    temp.current = setTimeout(() => notify(""), 4500);
  }
  async function load(area = coords.current, withHistory = older) {
    let n = ++token.current;
    try {
      let snap = await post("snapshot", area || {});
      if (n !== token.current) return;
      data(snap);
      ready(false);
      error("");
      let after = null,
        list = [];
      do {
        const p = await post("pairs", {
          stores: snap.stores.map((s) => s.store),
          history: withHistory,
          after,
        });
        if (n !== token.current) return;
        list.push(...p.rows);
        after = p.next;
        status("Reading observations · " + num(list.length));
      } while (after && list.length < 100000);
      if (after) toast("Showing the first 100,000 pairs. Narrow the area.");
      for (let w of snap.watch
        .filter(
          (w) =>
            snap.stores.some((s) => s.store === w.store) &&
            !list.some((r) => kOf(r) === kOf(w)),
        )
        .slice(0, 80)) {
        const detail = await post("product", w);
        let p = detail.product;
        if (p)
          list.push({
            ...p,
            ...w,
            at: 0,
            online: null,
            web: p.online,
            source: p.source,
          });
      }
      if (n !== token.current) return;
      replace(list);
      ready(true);
      history(withHistory);
      if (
        !active.current &&
        snap.jobs.some((j) => ["running", "retry", "queued"].includes(j.state))
      )
        review(
          snap.jobs.find((j) =>
            ["running", "retry", "queued"].includes(j.state),
          ),
        );
    } catch (e) {
      error(e.message);
      toast(e.message);
    }
  }
  async function boot() {
    try {
      error("");
      let a = await post("bootstrap");
      while (!a.ready) {
        status("Importing saved evidence · " + a.page + " / " + a.pages);
        a = await post("bootstrap");
      }
      await load();
    } catch (e) {
      error(e.message);
    }
  }
  useEffect(() => {
    if (!started.current) {
      started.current = true;
      boot();
    }
    const key = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setModal("Search catalog");
      }
    };
    window.addEventListener("keydown", key);
    const timer = setInterval(() => tick(Date.now()), 60000);
    return () => {
      window.removeEventListener("keydown", key);
      clearInterval(timer);
    };
  }, []);
  useEffect(() => {
    if (d && loaded && [8, 9].includes(page) && !older && !historyBusy) {
      fetching(true);
      load(coords.current, true).finally(() => fetching(false));
    }
  }, [page, loaded]);
  const watch = useMemo(() => new Set(d?.watch.map(kOf)), [d?.watch]);
  const ranked = useMemo(
    () => (d ? summarize(raw, d.visits, d.stores) : []),
    [raw, d?.visits, d?.stores, clock],
  );
  const signals = useMemo(
      () => ranked.filter((x) => [1, 2, 3, 4].includes(x.label)),
      [ranked],
    ),
    deals = useMemo(
      () => ranked.filter((x) => [5, 6].includes(x.label)),
      [ranked],
    );
  const stores = useMemo(
    () =>
      d
        ? d.stores.map((s) => ({
            ...s,
            ...d.stats.find((t) => s.store === t.store),
            flags: signals.filter((r) => r.store === s.store).length,
            sales: deals.filter((r) => r.store === s.store).length,
            favorite: d.settings.favorites.includes(s.store),
          }))
        : [],
    [d, signals, deals],
  );
  const initial = storepick || selection[0] || stores[0]?.store || "";
  const [exporting, setExporting] = useState(false);
  async function exportMissing(ids) {
    setExporting(true);
    try {
      const { skus, gaps } = await post("scan-list", { stores: ids });
      if (!skus.length) return toast("Every selected pair has a recent local price.");
      const scope = ids.length === 1 ? ids[0] : ids.length + "-stores";
      download("PennyScope-" + scope + "-recheck.txt", skus.join("\n") + "\n", "text/plain");
      toast(num(skus.length) + " SKUs covering " + num(gaps) + " missing store prices");
    } catch (e) {
      toast(e.message);
    } finally {
      setExporting(false);
    }
  }
  function go(n, p = "", id = "") {
    setPage(n);
    setModal("");
    prefill(p);
    focus(id);
    window.scrollTo(0, 0);
  }
  function close() {
    setModal("");
    sequence.current++;
  }
  async function save(patch) {
    try {
      const settings = await post("settings", patch);
      if (patch.zip) {
        coords.current = null;
        select([]);
        focus("");
        replace([]);
        close();
        await load(null, [8, 9].includes(page));
      } else data((a) => ({ ...a, settings }));
      toast("Preferences saved");
    } catch (e) {
      toast(e.message);
    }
  }
  async function open(sku, store) {
    if (!store) return toast("Choose a store in your area first.");
    const id = ++sequence.current;
    try {
      const p = await post("product", { sku, store });
      if (sequence.current !== id) return;
      if (!p.product) return toast("Catalog match unavailable");
      let current = p.others.find((x) => x.store === store) || {
        store,
        sku,
        at: 0,
        source: p.product.source,
      };
      let row =
        ranked.find((r) => kOf(r) === store + "/" + sku) ||
        summarize(
          [{ ...p.product, web: p.product.online, online: null, ...current }],
          p.visits,
          stores,
        )[0];
      inspect({ r: row, product: p });
      setModal("Product evidence");
    } catch (e) {
      toast(e.message);
    }
  }
  async function toggle(r) {
    try {
      let add = !watch.has(kOf(r));
      await post("watch", { sku: r.sku, store: r.store, save: add });
      data((x) => ({
        ...x,
        watch: add
          ? x.watch.concat({ store: r.store, sku: r.sku })
          : x.watch.filter((y) => kOf(y) !== kOf(r)),
      }));
      if (add && !ranked.some((x) => kOf(x) === kOf(r)))
        replace((a) => a.concat(r));
      toast(add ? "Saved to watchlist" : "Removed from watchlist");
    } catch (e) {
      toast(e.message);
    }
  }
  async function check(v) {
    try {
      await post("verify", {
        store: v.store,
        sku: v.sku,
        outcome: v.outcome,
        note: v.note,
        file: v.file,
        price: v.price,
        mi: v.mi,
      });
      close();
      toast("Field check saved");
      await load();
    } catch (e) {
      toast(e.message);
    }
  }
  async function review(job = null, mode = "full") {
    if (active.current) return;
    active.current = true;
    close();
    try {
      let j =
        job ||
        (await post("scan", {
          mode,
          stores: selection.length ? selection : stores.map((s) => s.store),
        }));
      run(j);
      let retries = 0;
      while (["running", "queued", "retry"].includes(j.state)) {
        if (j.state === "retry") {
          if (++retries > 5)
            throw Error("Review paused after retries. See Review Activity.");
          await new Promise((r) => setTimeout(r, 1200));
        }
        j = await post("advance", { id: j.id });
        run(j);
      }
      await load();
      toast("Review finished · " + num(j.covered) + " recent records");
    } catch (e) {
      toast(e.message);
      error(e.message);
    } finally {
      active.current = false;
      run(null);
    }
  }
  async function backup() {
    workingOn(true);
    try {
      const tables = (await (await fetch("/api/export")).json()).tables;
      const files = {};
      for (let t of tables) {
        let a = [];
        for (;;) {
          let r = await (
            await fetch("/api/export?table=" + t + "&offset=" + a.length)
          ).json();
          if (!r.rows) throw Error("Recovery export interrupted");
          a.push(...r.rows);
          if (r.rows.length < 500) break;
        }
        files[t] = a;
      }
      download(
        "PennyScope-V8-recovery.json",
        JSON.stringify(files),
        "application/json",
      );
    } catch (e) {
      toast(e.message);
    } finally {
      workingOn(false);
    }
  }
  useEffect(() => {
    if (!loaded || !d?.settings?.increment) return;
    const runIfDue = () => {
      if (
        active.current ||
        document.visibilityState !== "visible" ||
        !stores.length
      )
        return;
      const last = d.jobs.find((j) => j.state.startsWith("complete"));
      if (!last || Date.now() - last.updated >= d.settings.increment * 3600000)
        review(null, "incremental");
    };
    const task = setInterval(runIfDue, 60000);
    document.addEventListener("visibilitychange", runIfDue);
    return () => {
      clearInterval(task);
      document.removeEventListener("visibilitychange", runIfDue);
    };
  }, [d, loaded, selection]);
  if (!d || (!loaded && !raw.length && !issue))
    return (
      <div className="boot">
        <Logo />
        {issue ? (
          <>
            <p>{issue}</p>
            <button onClick={boot} className="primary">
              Retry
            </button>
          </>
        ) : (
          <p className="row">
            <LoaderCircle className="spin" />
            {init}
          </p>
        )}
      </div>
    );
  const menu = (
    <>
      <div className="brand">
        <Logo />
        
      </div>
      <nav>
        {nav.map(([n, I], i) => (
          <div key={n}>
            {[0, 5, 10, 12].includes(i) && (
              <div className="navtitle">
                {{ 0: "Overview", 5: "Tools", 10: "Insights", 12: "System" }[i]}
              </div>
            )}
            <button
              onClick={() => go(i)}
              className={i === page ? "chosen" : ""}
            >
              <I />
              {n}
              {i === 7 && watch.size > 0 && (
                <span className="count">{watch.size}</span>
              )}
            </button>
          </div>
        ))}
      </nav>
      <div className="private">
        <LockKeyhole />
        Owner private
      </div>
    </>
  );
  const last = Math.max(...stores.map((s) => s.last || 0), 0);
  const area = () => setModal("Search area"),
    catalog = () => {
      prefill("");
      setModal("Search catalog");
    },
    near = (s) => {
      go(1, "", s.store);
    };
  const props = { stores, open, toggle, watch };
  const deep = deals.filter((r) => r.label === 5),
    fresh = stores.reduce((n, s) => n + (s.fresh || 0), 0),
    pricesKnown = stores.reduce((n, s) => n + (s.prices || 0), 0),
    scopePairs = stores.length * d.catalog.n;
  const highest = [...signals, ...deals].sort(
    (a, b) =>
      b.trip - a.trip ||
      Number(!!b.image) - Number(!!a.image) ||
      b.base - a.base,
  );
  const top = [];
  for (const r of highest) {
    if (!top.some((x) => x.sku === r.sku)) top.push(r);
    if (top.length === 6) break;
  }
  const storeView = stores
    .filter(
      (s) =>
        page !== 3 ||
        [s.name, s.city, s.state, s.store, s.zip]
          .join(" ")
          .toLowerCase()
          .includes(sterm.toLowerCase()),
    )
    .sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.mi - b.mi);
  const activity = d.jobs.find((j) => j.state === "complete");
  const summary = [
    "Local price signals and store coverage",
    "Local flags and price checks from the last 24 hours",
    "Discounts supported by two local price fields",
    "Choose one or more stores for your next review",
    "Straight-line distance from the search center",
    "Look up a product at the exact store",
    "Add identifiers and compare saved evidence",
    "Products saved in this search area",
    "Current and historical observations",
    "Compare stops and save a field guide",
    "Recorded field outcomes across stores",
    "Measured outcomes and coverage",
    "Sources, observation dates and access limits",
    "Saved evidence reviews and feed attempts",
    "Search, cost and refresh preferences",
  ];
  const scanBtn = (
    <button
      className="primary"
      disabled={!!working || !stores.length || !loaded}
      onClick={() => setModal("Review data")}
    >
      {working ? <LoaderCircle className="spin" /> : <ScanLine />}
      {working ? "Reviewing…" : "Review data"}
    </button>
  );
  const geo = (
    <Geo
      key={d.center.lat + ":" + d.center.lon + ":" + d.settings.radius}
      stores={stores}
      radius={coords.current?.radius || d.settings.radius}
      center={d.center}
      open={near}
      full={page === 4}
    />
  );
  const storeList = (
    <section className="panel nearby">
      <div className="panelhead">
        <h2>Nearby stores</h2>
        <button onClick={() => go(3)} className="text">
          View all
        </button>
      </div>
      <div className="storelines">
        {!stores.length ? (
          <Empty>
            No directory locations in this radius.{" "}
            <button className="text" onClick={area}>
              Change area
            </button>
          </Empty>
        ) : (
          storeView.slice(0, 5).map((s) => (
            <button className="near" key={s.store} onClick={() => near(s)}>
              <span className="storeicon">
                <Store />
              </span>
              <div className="grow left">
                <b>{s.name}</b>
                <small>
                  #{s.store} · {s.mi.toFixed(1)} mi
                </small>
              </div>
              <span className="flagcount">
                {loaded ? num(s.flags) : "…"} <small>signals</small>
              </span>
              <ChevronRight />
            </button>
          ))
        )}
      </div>
    </section>
  );
  let content;
  switch (page) {
    case 0:
      content = (
        <>
          {d.ownerSources ? <PriceRadar key={d.settings.zip+"/"+d.settings.radius} d={d} open={open} reload={()=>load()} upload={()=>go(6)}/> : <>
          <Cloud key={d.settings.zip+"/"+d.settings.radius} d={d} open={open} reload={()=>load()}/>
          <details className="panel pad"><summary>Optional desktop scanner</summary><Discovery key={d.settings.zip+"-"+d.settings.radius} d={d} open={open} reload={()=>load()} gps={!!coords.current} area={area}/></details></>}
          <section className="panel pad stack" aria-label="Price coverage">
            <div className="between wrap">
              <div><h2>Price coverage</h2><small>{d.feedConfigured ? "A price feed is configured. Check its status in Data Sources." : "Counts cover the area selected on the map. The radar uses your saved ZIP."}</small></div>
              <button className="secondary" onClick={() => go(6)}><Upload /> Import scanner export</button>
            </div>
            <div className="fields">
              <div><small>Store and SKU pairs</small><strong>{num(scopePairs)}</strong></div>
              <div><small>Recent observations</small><strong>{num(fresh)}</strong></div>
              <div><small>Recent local prices</small><strong>{num(pricesKnown)} / {num(scopePairs)}</strong></div>
              <div><small>Missing recent prices</small><strong>{num(Math.max(0, scopePairs - pricesKnown))}</strong></div>
            </div>
            <p>Observations can contain flags without a price. Local prices include recent price observations and field checks from the past 24 hours. Counts cover this search area.</p>
          </section>
          <div className="metrics">
            <Metric
              title="Penny signals"
              value={signals.length}
              detail={
                signals.filter((x) => x.located).length + " with aisle & bay"
              }
              icon={Coins}
              color="orange"
              onClick={() => go(1)}
            />
            <Metric
              title="Deep clearance"
              value={deep.length}
              detail="75% off or more"
              icon={Tags}
              color="purple"
              onClick={() => go(2)}
            />
            <Metric
              title="Register verified"
              value={signals.filter((x) => x.label === 1).length}
              detail="Past 24 hours"
              icon={ShieldCheck}
              color="mint"
              onClick={() => go(10)}
            />
            <Metric
              title="Stores nearby"
              value={stores.length}
              detail={
                stores.filter((s) => s.fresh).length + " with recent data"
              }
              icon={Store}
              color="blue"
              onClick={() => go(3)}
            />
          </div>
          <div className="overview">
            <section className="panel map">
              <div className="panelhead">
                <h2>Store map</h2>
                <button
                  onClick={() => go(4)}
                  className="text light"
                  aria-label="Expand map"
                >
                  <Expand />
                </button>
              </div>
              {geo}
            </section>
            {storeList}
          </div>
          <Board {...props} home rows={top} expand={() => go(1)} />
          <p className="caption">
            Heuristic rankings · {num(fresh)} recent observations across{" "}
            {num(stores.length * d.catalog.n)} store and SKU pairs. A flag alone
            does not verify a penny price.
          </p>
        </>
      );
      break;
    case 1:
    case 2:
    case 7:
    case 8:
      content = (
        <>
          {page === 1 && (
            <div className="notice">
              <InfoIcon />A flag can mean a missing clearance price. Check the
              exact item in store before relying on it.
            </div>
          )}
          {(page === 8 || page === 7) && (
            <button className="secondary self" onClick={catalog}>
              <Search />
              Search {num(d.catalog.n)} catalog SKUs
            </button>
          )}
          <Board
            key={page + storepick}
            keyName={page}
            {...props}
            rows={
              page === 1
                ? signals
                : page === 2
                  ? deals
                  : page === 7
                    ? ranked.filter((x) => watch.has(kOf(x)))
                    : ranked.slice()
            }
            initial={storepick}
          />
        </>
      );
      break;
    case 3:
      content = (
        <>
          <div className="panel pad between wrap">
            <input
              type="search"
              placeholder="Store name, number or ZIP"
              value={sterm}
              onChange={(e) => search(e.target.value)}
            />
            <button
              className="text"
              onClick={() =>
                select(selection.length ? [] : stores.map((s) => s.store))
              }
            >
              {selection.length
                ? "Clear " + selection.length + " selected"
                : "Select all " + stores.length}
            </button>
            <button
              className="text"
              onClick={() =>
                select(stores.filter((s) => s.favorite).map((s) => s.store))
              }
            >
              Select favorites
            </button>
          </div>
          <section className="panel pad stack">
            <h3>Price checks due</h3>
            <div>Get one SKU per line for your scanner. Each SKU lacks a clear local price in the last 24 hours at one or more chosen stores. Recent penny and clearance leads come first.</div>
            <div className="between wrap">
              <small>Includes unverified IDs. Import results in Import Scanner Data.</small>
              <button className="primary" disabled={exporting || !stores.length}
                onClick={() => exportMissing(selection.length ? selection : stores.map(s => s.store))}>
                {exporting ? "Preparing…" : "Download TXT · " + (selection.length || stores.length) + " stores"}
              </button>
            </div>
          </section>
          <div className="branches">
            {storeView.map((s) => (
              <section className="panel pad stack" key={s.store}>
                <div className="row">
                  <input
                    aria-label={"Select " + s.name}
                    type="checkbox"
                    checked={selection.includes(s.store)}
                    onChange={(e) =>
                      select(
                        e.target.checked
                          ? [...selection, s.store]
                          : selection.filter((x) => x !== s.store),
                      )
                    }
                  />
                  <div className="grow">
                    <h3>
                      {s.name} #{s.store}
                    </h3>
                    <small>{s.mi.toFixed(1)} mi</small>
                  </div>
                  <button
                    aria-label="Favorite"
                    className={"icon " + (s.favorite ? "on" : "")}
                    onClick={() =>
                      save({
                        favorites: s.favorite
                          ? d.settings.favorites.filter((x) => x !== s.store)
                          : [...d.settings.favorites, s.store],
                      })
                    }
                  >
                    <Star fill={s.favorite ? "currentColor" : "none"} />
                  </button>
                </div>
                <div>
                  {s.address}
                  <br />
                  {s.city}, {s.state} {s.zip}
                  <small>{s.hours || "Hours unknown"} · Check holidays</small>
                </div>
                <div className="fields">
                  {Object.entries({
                    "Penny signals": s.flags,
                    Clearance: s.sales,
                    "New pairs · 24h": s.discovered || 0,
                    "Coverage · 24h":
                      (((s.fresh || 0) / Math.max(1,d.catalog.n)) * 100).toFixed(2) + "%",
                    "Local prices · 24h": s.prices || 0,
                    "Positive pickup · 12h": s.stocked || 0,
                    "Last observation": ago(s.last),
                    "Last review": ago(
                      d.jobs.find(
                        (j) =>
                          j.state === "complete" &&
                          JSON.parse(j.scope).includes(s.store),
                      )?.updated,
                    ),
                  }).map(([k, v]) => (
                    <div key={k}>
                      <small>{k}</small>
                      <b>{v}</b>
                    </div>
                  ))}
                </div>
                <div className="between">
                  <button className="text" disabled={exporting} onClick={() => exportMissing([s.store])}>SKU list</button>
                  <button className="text" onClick={() => near(s)}>
                    Signals
                  </button>
                  <button className="text" onClick={() => go(2, "", s.store)}>
                    Clearance
                  </button>
                  <a target="_blank" rel="noreferrer" href={s.link}>
                    Hours
                  </a>
                  <a
                    href={directions(s)}
                    aria-label="Directions"
                    target="_blank"
                    rel="noreferrer"
                  >
                    <Navigation />
                  </a>
                </div>
              </section>
            ))}
          </div>
          {!storeView.length && <Empty>No stores match.</Empty>}
        </>
      );
      break;
    case 4:
      content = (
        <>
          <section className="panel">{geo}</section>
          <p>
            Drag to pan. Select a pin for store details. Roads and boundaries
            from the U.S. Census Bureau. ZIP references from Census and{" "}
            <a
              href="https://www.geonames.org/"
              target="_blank"
              rel="noreferrer"
            >
              GeoNames
            </a>
            .
          </p>
        </>
      );
      break;
    case 5:
      content = stores.length ? (
        <Scanner
          key={initial}
          stores={stores}
          initial={initial}
          open={open}
          toast={toast}
          add={(v) => go(6, v)}
        />
      ) : (
        <button className="secondary" onClick={area}>
          Choose search area
        </button>
      );
      break;
    case 6:
      content = (
        <Bulk
          preset={preset}
          reload={() => load()}
          toast={toast}
          stores={stores}
        />
      );
      break;
    case 9:
      content = (
        <Trips
          stores={stores}
          center={d.center}
          prices={ranked}
          watch={watch}
          cost={d.settings.cost}
          open={open}
          check={check}
          toast={toast}
        />
      );
      break;
    case 10:
      content = (
        <section className="panel pad">
          <Checks visits={d.visits} open={open} />
        </section>
      );
      break;
    case 11:
      content = <Stats d={d} stores={stores} prices={ranked} />;
      break;
    case 12:
      content = (
        <>
          <section className="panel pad stack">
            <h2>Evidence coverage</h2>
            <p>
              {num(d.catalog.n)} catalog identifiers · {num(d.catalog.mapped)}{" "}
              with names and Internet numbers · {num(d.observed)} price and
              history records · {num(d.pending)} unmatched submissions
            </p>
            {d.waiting?.length > 0 && (
              <details>
                <summary>Unmatched identifiers · most recent 100</summary>
                {d.waiting.map((a) => (
                  <div className="line wrap" key={a.id}>
                    <div className="grow">
                      {a.source} · {a.code}
                    </div>
                    <button
                      className="text"
                      onClick={() => go(6, "sku," + a.source + "\n," + a.code)}
                    >
                      Link SKU
                    </button>
                  </div>
                ))}
              </details>
            )}
            <p>
              Imported flags are unverified. Recent means within 24 hours for
              prices and 12 hours for pickup inventory. The store directory is a
              December 2026 snapshot. ZIP reference data includes Census areas
              and{" "}
              <a
                href="https://www.geonames.org/"
                rel="noreferrer"
                target="_blank"
              >
                GeoNames
              </a>
              .
            </p>
            {d.sources.map((s) => (
              <div key={s.id} className="line wrap">
                <div className="grow">
                  <b>{s.name}</b>
                  <small>{s.note}</small>
                </div>
                <div>
                  {s.status}
                  <small>
                    {s.lastOk ? date(s.lastOk) : "No refresh timestamp"}
                  </small>
                </div>
              </div>
            ))}
          </section>
          <section className="panel pad">
            <h2>Online discoveries</h2>
            <p>Web prices are separate from store observations.</p>
            {d.web.map((w) => {
              let o = JSON.parse(w.payload);
              return (
                <div className="line wrap" key={w.id}>
                  <button
                    className="grow left"
                    disabled={!w.sku}
                    onClick={() => open(w.sku, initial)}
                  >
                    {o.name}
                    <small>
                      {w.sku ? "SKU " + w.sku : "No local SKU"} · {date(w.at)}
                    </small>
                  </button>
                  <a href={o.link} target="_blank" rel="noreferrer">
                    {usd(o.price)} <ExternalLink />
                  </a>
                </div>
              );
            })}
          </section>
        </>
      );
      break;
    case 13:
      content = (
        <>
          {working && <Job j={working} resume={review} />}{" "}
          {!d.jobs.length && !working && <Empty>No reviews yet.</Empty>}
          {d.jobs
            .filter((j) => j.id !== working?.id)
            .map((j) => (
              <Job key={j.id} j={j} resume={review} />
            ))}
          <section className="panel pad">
            <h2>Failures and rejected batches</h2>
            {!d.failures.length ? (
              <Empty>No recorded failures</Empty>
            ) : (
              d.failures.map((e) => (
                <p key={e.id}>
                  {date(e.at)} · {e.source} · {e.detail}
                </p>
              ))
            )}
          </section>
        </>
      );
      break;
    case 14:
      content = (
        <>
          <section className="panel pad stack">
            <h2>Search area</h2>
            <LocationForm
              {...{ d, toast, save }}
              locate={(c, r) => {
                coords.current = { coords: c, radius: r };
                select([]);
                focus("");
                load(coords.current, false);
                go(0);
              }}
            />
          </section>
          <form
            className="panel pad stack"
            onSubmit={(e) => {
              e.preventDefault();
              let f = new FormData(e.target);
              save({
                cost: Number(f.get("cost")),
                increment: Number(f.get("increment")),
              });
            }}
          >
            <h2>Monitoring & travel</h2>
            <label>
              Estimated driving cost per mile ($)
              <input
                type="number"
                step=".01"
                required
                min="0"
                max="19.99"
                name="cost"
                defaultValue={d.settings.cost}
              />
            </label>
            <label>
              Additional reviews while open
              <select name="increment" defaultValue={d.settings.increment}>
                {[0, 4, 8, 12].map((v) => (
                  <option key={v} value={v}>
                    {v ? "Every " + v + " hours" : "Daily review only"}
                  </option>
                ))}
              </select>
            </label>
            <p>
              The private hosted task reviews saved records each morning at 7 AM Eastern. Standalone installs need their own schedule.
              Optional intervals run while this tab is visible and check for
              missed intervals on return. A review cannot access registers.
            </p>
            <button className="primary">Save settings</button>
          </form>
          <section className="panel pad stack">
            <h2>Private data</h2>
            <p>
              Export all database tables as JSON. Receipt images stay in private
              object storage and can be downloaded from Verification History.
            </p>
            <button className="secondary" disabled={refresh} onClick={backup}>
              <Download />
              {refresh ? "Preparing recovery file…" : "Export recovery file"}
            </button>
          </section>
        </>
      );
      break;
  }
  return (
    <>
      <aside>{menu}</aside>
      <main>
        <header>
          <button
            className="mobile icon"
            onClick={() => setModal("Navigation")}
            aria-label="Menu"
          >
            <Menu />
          </button>
          <div className="mobile">
            <Logo />
          </div>
          <button
            className="global"
            aria-label="Search catalog"
            onClick={catalog}
          >
            <Search />
            <span>Search products, SKUs, or UPCs</span>
            <kbd>⌘ K</kbd>
          </button>
          <div className="spacer" />
          <button className="area" onClick={area}>
            <MapPin />
            <b>{coords.current ? "GPS" : d.center.zip}</b>
            <span>·</span>
            {coords.current?.radius || d.settings.radius} mi
            <ChevronDown />
          </button>
          <button
            className="icon bell"
            aria-label="Notifications"
            onClick={() => setModal("Notifications")}
          >
            <Bell />
            {d.notes.some((v) => !v.seen) && <i />}
          </button>
          <button
            aria-label="Settings"
            className="avatar"
            onClick={() => go(14)}
          >
            CS
          </button>
        </header>
        <article className={"page p" + page}>
          <div className="heading">
            <div>
              <h1>{nav[page][0]}</h1>
              <p>
                {page === 0 ? (
                  <>
                    <MapPin />
                    {d.center.city || d.center.zip}
                    {d.center.state ? ", " + d.center.state : ""}
                    <span className="dot">·</span>
                    {last
                      ? "Latest evidence " + ago(last)
                      : "No recent observations"}
                  </>
                ) : (
                  summary[page]
                )}
              </p>
            </div>
            <div className="row actions">
              {[0, 3, 13].includes(page) && !(page===0 && d.ownerSources) && (
                <>
                  <button className="secondary import" onClick={() => go(6)}>
                    <Upload />
                    Import
                  </button>
                  {scanBtn}
                </>
              )}
              {[1, 2, 4, 5, 7, 8, 9].includes(page) && (
                <button className="secondary" onClick={area}>
                  <MapPin />
                  Area
                </button>
              )}
            </div>
          </div>
          {issue && (
            <button className="notice" onClick={() => load()}>
              {issue} · Retry
            </button>
          )}
          {!loaded && (
            <div className="notice">
              <LoaderCircle className="spin" />
              Loading store observations…
            </div>
          )}
          {working && page !== 13 && (
            <button className="panel pad stack" onClick={() => go(13)}>
              <b>
                Reviewing saved evidence · {working.stores} of {JSON.parse(working.scope).length} stores
              </b>
              <progress value={working.stores} max={JSON.parse(working.scope).length || 1} />
            </button>
          )}
          {content}
        </article>
      </main>
      <div className="bottom">
        {[0, 1, 5, 9, -1].map((v, i) => {
          let I = nav[v]?.[1] || Menu;
          return (
            <button
              key={v}
              className={(v === page ? "on " : "") + (v === 5 ? "scan" : "")}
              onClick={() => (v < 0 ? setModal("Navigation") : go(v))}
            >
              <I />
              {["Home", "Pennies", "Scan", "Trip", "More"][i]}
            </button>
          );
        })}
      </div>
      {modal && (
        <Modal
          title={modal}
          close={close}
          key={modal + (modal === "Product evidence" ? kOf(item.r) : "")}
          big={modal === "Product evidence"}
        >
          {msg && (
            <p className="notice" role="status">
              {msg}
            </p>
          )}
          {modal === "Navigation" && menu}
          {modal === "Search catalog" && (
            <QuickSearch
              term={preset}
              initial={initial}
              open={open}
              toast={toast}
              go={go}
            />
          )}
          {modal === "Search area" && (
            <LocationForm
              {...{ d, save, toast }}
              locate={(c, r) => {
                coords.current = { coords: c, radius: r };
                select([]);
                focus("");
                close();
                load(coords.current, false);
              }}
            />
          )}
          {modal === "Product evidence" && item && (
            <Detail
              {...props}
              {...item}
              verify={(v) => {
                setCheck(v);
                setModal("Record field check");
              }}
            />
          )}
          {modal === "Record field check" && (
            <Verify item={checking} save={check} toast={toast} />
          )}
          {modal === "Review data" && (
            <div className="stack">
              <h3>
                {num(selection.length || stores.length)} stores ·{" "}
                {num(d.catalog.n)} SKUs
              </h3>
              <p>
                Review existing observations, detect changes and show missing
                coverage. {d.feedConfigured ? "A feed is configured and may add records." : "Import a new scan or log a price to add evidence."}
              </p>
              <button className="primary" onClick={() => review()}>
                <ScanLine />
                Run full review
              </button>
              <button
                className="secondary"
                onClick={() => review(null, "incremental")}
              >
                Review recent changes & watchlist
              </button>
              <button className="text" onClick={() => go(3)}>
                Choose stores
              </button>
            </div>
          )}
          {modal === "Notifications" && (
            <div className="stack">
              {d.notes.length ? (
                <>
                  <button
                    className="text"
                    onClick={async () => {
                      await post("read");
                      data((a) => ({
                        ...a,
                        notes: a.notes.map((n) => ({ ...n, seen: 1 })),
                      }));
                    }}
                  >
                    Mark all read
                  </button>
                  {d.notes
                    .slice()
                    .sort((a, b) => +watch.has(kOf(b)) - +watch.has(kOf(a)))
                    .map((n) => (
                      <button
                        key={n.id}
                        className="line left"
                        onClick={() => open(n.sku, n.store)}
                      >
                        <div>
                          <strong>
                            {watch.has(kOf(n)) ? "Watchlist · " : ""}
                            {n.message}
                          </strong>
                          <small>
                            #{n.store} · SKU {n.sku} · {ago(n.at)}
                          </small>
                        </div>
                      </button>
                    ))}
                </>
              ) : (
                <Empty>No price changes recorded since setup.</Empty>
              )}
            </div>
          )}
        </Modal>
      )}
      {msg && (
        <div role="status" className="toast">
          {msg}
        </div>
      )}
    </>
  );
}
function InfoIcon() {
  return <FileSearch size={18} />;
}
