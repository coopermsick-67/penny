"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Bell, Bookmark, ChevronDown, ChevronRight, ClipboardCheck, ClipboardPlus, Database, Download, ExternalLink, History, LoaderCircle, LocateFixed, LockKeyhole, Map as MapIcon, MapPin, Menu, Navigation, Radar, RefreshCw, Route, ScanBarcode, Search, Settings2, Star, Store, Tags } from "lucide-react";
import Cloud from "./cloud";
import Discovery from "./discovery";
import Geo, { directions } from "./geo";
import PriceRadar, { Entry } from "./radar";
import { Scanner, Verify, Modal, post, Photo, Empty, date, num, usd, ago, download } from "./common";
import { Activity as Job } from "./tools";
import { Board, Checks, Record } from "./deals";
import { Browse, FilterSheet, Watchlist, startFilters } from "./browse";
import { Item } from "./item";
import { Trip } from "./trip";
import { keep, kept, forget, hold, sendHeld, waiting, worker } from "./offline";
import { Update } from "./update";
import { buildDeals, isPenny } from "../lib/deals.mjs";
import { summarize, kOf, radii, idOK, isLowes, plainId } from "../lib/engine.mjs";

const views = {
  deals: ["Deals", Tags], stores: ["Stores", Store], trip: ["Trip", Route], more: ["More", Menu],
  update: ["Update prices", RefreshCw, "Scan, import, and review held prices"], log: ["Log a price", ClipboardPlus, "Save a shelf tag or register price"],
  barcode: ["Barcode lookup", ScanBarcode, "Find a product with the camera or a number"], watch: ["Saved items", Bookmark, "Items you are watching"],
  checks: ["Register checks", ClipboardCheck, "What you checked and how it turned out"], history: ["All saved prices", History, "Every store and SKU on file"],
  radar: ["Recheck radar", Radar, "Price changes and review of saved records"], data: ["Data and activity", Database, "Sources, reviews and failures"], settings: ["Settings", Settings2, "Area, driving cost and backup"],
};
const TABS = ["deals", "stores", "trip", "more"], EXTRA = Object.keys(views).filter((k) => !TABS.includes(k));

// Every screen has its own address, so Back and links work.
const toHash = (v, sku = "", store = "", text = "") => "#/" + [v, sku, store].filter(Boolean).map(encodeURIComponent).join("/") + (text ? "?q=" + encodeURIComponent(text) : "");
function readHash() {
  const [path, query] = location.hash.replace(/^#\//, "").split("?"), [view, sku = "", store = ""] = path.split("/").map((v) => { try { return decodeURIComponent(v); } catch { return ""; } });
  const text = new URLSearchParams(query).get("q") || "";
  return view === "item" && idOK(sku) ? { view, sku, store, text } : { view: Object.hasOwn(views, view) ? view : "deals", sku: "", store: "", text };
}
const Logo = () => <span className="logo"><img alt="" src="/favicon.svg" /><b>PennyScope</b></span>;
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
      {!rows ? <p>Searching...</p> : rows.length === 0 ? (
        <Empty>
          No catalog match.{" "}
          <button className="text" onClick={() => go("update", "", "", v)}>
            Add this identifier
          </button>
        </Empty>
      ) : (
        rows.slice(0, 50).map((p) => (
          <button
            className="line left"
            key={p.sku}
            onClick={() => open(p.sku, initial)}
          >
            <Photo r={p} />
            <div>
              <b>{p.name || "Unresolved catalog SKU"}</b>
              <small>
                {isLowes(p.sku) ? "Lowe's item" : "SKU"} {plainId(p.sku)}
                {p.internet ? " · Internet #" + plainId(p.internet) : ""}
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
  const [d, data] = useState(null), [raw, setRaw] = useState(null), [sales, setSales] = useState([]), [pairs, setPairs] = useState(null);
  const [nav, setNav] = useState({ view: "deals", sku: "", store: "", text: "" }), [f, setF] = useState(startFilters);
  const [modal, setModal] = useState(""), [msg, notify] = useState(""), [issue, error] = useState(""), [init, status] = useState("Opening PennyScope...");
  const [find, setFind] = useState(""), [checking, setCheck] = useState(null), [working, run] = useState(null), [busy, setBusy] = useState(false), [clock, tick] = useState(0), [map, showMap] = useState(false), [version, bump] = useState(0), [saved, setSaved] = useState(0), [held, setHeld] = useState(0);
  const coords = useRef(null), active = useRef(false), token = useRef(0), timer = useRef(), scroll = useRef({}), here = useRef("");
  const close = () => setModal("");
  function toast(m) { notify(m); clearTimeout(timer.current); timer.current = setTimeout(() => notify(""), 4500); }
  function go(view, sku, store, text) { close(); const next = toHash(view, sku, store, text); if (next === location.hash) window.scrollTo(0, 0); else location.hash = next; }
  function open(sku, store = "", swap = false) {
    close();
    const next = toHash("item", sku, [store, f.store].find((s) => /\d/.test(s) && isLowes(s) === isLowes(sku)) || d?.stores.find((s) => isLowes(s.store) === isLowes(sku))?.store);
    if (swap) { history.replaceState(history.state, "", next); setNav(readHash()); window.scrollTo(0, 0); } else location.hash = next;
  }
  const catalog = (text = "") => { setFind(text); setModal("Search every saved SKU"); };

  const load = (area) => fetchAll(area).catch(() => {});
  async function fetchAll(area = coords.current) {
    const n = ++token.current;
    try {
      const [snap, deals] = await Promise.all([post("snapshot", area || {}), post("deals", area || {})]);
      if (n !== token.current) return;
      data(snap); setRaw(deals); setSales(deals.sales); setPairs(null); error(""); setSaved(0); bump((v) => v + 1); tick(Date.now());
    } catch (e) { if (n === token.current) error(e.message); throw e; }
  }
  // The copy for stores with no signal follows every change made here.
  useEffect(() => { if (d && raw && !saved && !coords.current) keep("last", { snap: d, deals: { ...raw, sales }, at: raw.now }); }, [d, raw, sales, saved]);
  // Sales used to live in one browser. Move them to the account once, then clear them here.
  async function moveSales() {
    try {
      const keys = Object.keys(localStorage).filter((k) => k.startsWith("pennyscope:sales:v1:"));
      for (const k of keys) {
        const list = JSON.parse(localStorage.getItem(k) || "[]").filter((s) => s?.sku && Number.isSafeInteger(s.sold) && s.sold > 0 && s.at > 0);
        if (list.length) setSales((await post("sales", { sales: list.slice(-100).map(({ sku, sold, retail, at }) => ({ sku, sold, retail, at })) })).sales);
        localStorage.removeItem(k);
      }
    } catch {}
  }
  async function boot() {
    try {
      error("");
      const old = d ? null : await kept("last");
      if (old?.snap && old?.deals) { data(old.snap); setRaw(old.deals); setSales(old.deals.sales); tick(Date.now()); setSaved(old.at); }
      setHeld((await waiting()).length);
      // Almost always nothing is new on the server, so the prices load at the same time.
      const first = fetchAll().then(() => null, (e) => e);
      let a = await post("bootstrap"), again = !a.ready || a.changed;
      while (!a.ready) { status("Loading saved prices, " + a.page + " of " + a.pages); a = await post("bootstrap"); }
      const r = await sendHeld(post); setHeld((await waiting()).length);
      if (r.sent) toast(num(r.sent) + (r.sent === 1 ? " saved result" : " saved results") + " sent"); if (r.refused) toast(num(r.refused) + (r.refused === 1 ? " saved result was refused" : " saved results were refused"));
      const failed = await first;
      if (again || r.sent) await fetchAll(); else if (failed) throw failed;
      await moveSales();
    } catch (e) { error(e.message); }
  }
  useEffect(() => {
    boot(); worker();
    window.history.scrollRestoration = "manual";
    const move = () => { close(); setNav(readHash()); };
    const keep = () => { scroll.current[here.current] = window.scrollY; };
    const key = (e) => { if ((e.metaKey || e.ctrlKey) && e.key === "k") { e.preventDefault(); catalog(""); } };
    here.current = location.hash; setNav(readHash());
    window.addEventListener("hashchange", move); window.addEventListener("scroll", keep, { passive: true }); window.addEventListener("keydown", key);
    const minute = setInterval(() => { if (!document.hidden) tick(Date.now()); }, 60000);
    return () => { window.removeEventListener("hashchange", move); window.removeEventListener("scroll", keep); window.removeEventListener("keydown", key); clearInterval(minute); };
  }, []);
  useEffect(() => { here.current = location.hash; window.scrollTo(0, nav.view === "deals" ? scroll.current[location.hash] || 0 : 0); }, [nav]);

  const stores = d?.stores ?? [];
  const built = useMemo(() => (raw ? buildDeals({ ...raw, sales }, Math.max(raw.now, clock)) : null), [raw, sales, clock]);
  const watch = useMemo(() => new Set(d?.watch.map(kOf)), [d?.watch]);
  const ranked = useMemo(() => (d && pairs ? summarize(pairs, d.visits, d.stores) : []), [pairs, d]);
  const counts = useMemo(() => {
    const m = {};
    for (const i of built?.items ?? []) for (const r of i.rows) if (!r.aside && (isPenny(r) || r.kind === "clearance")) { m[r.store] ??= { penny: 0, sale: 0 }; m[r.store][isPenny(r) ? "penny" : "sale"]++; }
    return m;
  }, [built]);
  // The full list is large, so it loads only on the screen that shows it.
  useEffect(() => {
    if (nav.view !== "history" || !d || pairs) return;
    let live = true;
    (async () => {
      try {
        const list = []; let after = null;
        do { const p = await post("pairs", { stores: d.stores.map((s) => s.store), history: true, after }); if (!live) return; list.push(...p.rows); after = p.next; } while (after && list.length < 100000);
        setPairs(list);
      } catch (e) { toast(e.message); }
    })();
    return () => { live = false; };
  }, [nav.view, d, pairs]);

  async function save(patch) {
    try {
      const settings = await post("settings", patch);
      if (patch.zip) { coords.current = null; close(); setF({ ...f, store: "" }); await load(null); } else data((a) => ({ ...a, settings }));
      toast("Saved");
    } catch (e) { toast(e.message); }
  }
  async function locateMe(c, r) { coords.current = { coords: c, radius: r }; close(); setF({ ...f, store: "" }); await load(coords.current); }
  async function toggle(r) {
    try {
      const add = !watch.has(kOf(r));
      await post("watch", { sku: r.sku, store: r.store, save: add });
      data((x) => ({ ...x, watch: add ? x.watch.concat({ store: r.store, sku: r.sku }) : x.watch.filter((y) => kOf(y) !== kOf(r)) }));
      toast(add ? "Saved" : "Removed");
      if (add && !built?.items.some((i) => i.sku === r.sku)) setRaw(await post("deals", coords.current || {}));
    } catch (e) { toast(e.message); }
  }
  async function check(v) {
    const x = { id: crypto.randomUUID(), at: Date.now(), store: v.store, sku: v.sku, outcome: v.outcome, note: v.note, file: v.file, price: v.price, mi: v.mi };
    try {
      await post("verify", x);
      close(); toast("Result saved"); await load();
    } catch (e) {
      if (!e.offline || !(await hold(x))) return toast(e.message);
      setHeld((await waiting()).length); close(); toast("No connection. Kept on this device and sent when you are back online.");
    }
  }
  async function exportMissing(ids) {
    setBusy(true);
    try {
      const { skus, gaps } = await post("scan-list", { stores: ids });
      if (!skus.length) return toast("Every selected pair has a recent local price.");
      const scope = ids.length === 1 ? ids[0] : ids.length + "-stores";
      download("PennyScope-" + scope + "-recheck.txt", skus.map(plainId).join("\n") + "\n", "text/plain");
      toast(num(skus.length) + " SKUs covering " + num(gaps) + " missing store prices");
    } catch (e) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function review(job = null, mode = "full") {
    if (active.current) return;
    active.current = true;
    try {
      let j =
        job ||
        (await post("scan", {
          mode,
          stores: d.stores.map((s) => s.store),
        }));
      run(j);
      let retries = 0;
      while (["running", "queued", "retry"].includes(j.state)) {
        if (j.state === "retry") {
          if (++retries > 5)
            throw Error("Review paused after retries. See Data and activity.");
          await new Promise((r) => setTimeout(r, 1200));
        }
        j = await post("advance", { id: j.id });
        run(j);
      }
      await load();
      toast("Review finished · " + num(j.covered) + " recent records");
    } catch (e) {
      toast(e.message);
    } finally {
      active.current = false;
      run(null);
    }
  }

  async function backup() {
    setBusy(true);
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
        "PennyScope-recovery-" + new Date().toISOString().slice(0, 10) + ".json",
        JSON.stringify(files),
        "application/json",
      );
    } catch (e) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  }

  // Adds back rows that are missing. It never replaces or deletes what is here.
  async function restore(file) {
    if (!file) return;
    setBusy(true);
    try {
      let files; try { files = JSON.parse(await file.text()); } catch { throw Error("This is not a PennyScope recovery file."); }
      const { tables } = await (await fetch("/api/export")).json(), names = tables.filter((t) => Array.isArray(files?.[t]) && files[t].length);
      if (!names.includes("products")) throw Error("This is not a PennyScope recovery file.");
      let added = 0;
      for (const t of names) for (let i = 0; i < files[t].length; i += 200) {
        toast("Restoring " + t.replaceAll("_", " ") + ", " + num(i) + " of " + num(files[t].length));
        added += (await post("restore", { table: t, rows: files[t].slice(i, i + 200) })).added;
      }
      await load(); toast(added ? num(added) + (added === 1 ? " missing record restored" : " missing records restored") : "Nothing was missing");
    } catch (e) { toast(e.message); } finally { setBusy(false); }
  }

  const bootNow = useRef(); bootNow.current = boot;
  useEffect(() => { const back = () => bootNow.current(); window.addEventListener("online", back); return () => window.removeEventListener("online", back); }, []);

  useEffect(() => {
    if (!d?.settings?.increment) return;
    const due = () => {
      if (active.current || document.visibilityState !== "visible" || !d.stores.length) return;
      const last = d.jobs.find((j) => j.state.startsWith("complete"));
      if (!last || Date.now() - last.updated >= d.settings.increment * 3600000) review(null, "incremental");
    };
    const task = setInterval(due, 60000);
    document.addEventListener("visibilitychange", due);
    return () => { clearInterval(task); document.removeEventListener("visibilitychange", due); };
  }, [d]);

  if (!d || !built)
    return <div className="boot"><Logo />{issue ? <><p>{issue}</p>{/sign in/i.test(issue) && <a className="primary" target="_top" href="/signin-with-chatgpt?return_to=/">Sign in with ChatGPT</a>}<button onClick={boot} className={/sign in/i.test(issue) ? "secondary" : "primary"}>Retry</button></> : <p className="row"><LoaderCircle className="spin" />{init}</p>}</div>;

  const view = nav.view, initial = (/\d/.test(f.store) && f.store) || stores[0]?.store || "", last = Math.max(0, ...d.stats.map((s) => s.last || 0));
  const area = () => setModal("Search area"), tab = TABS.includes(view) ? view : view === "item" ? "deals" : "more";
  const row = (k) => { const [name, I, hint] = views[k]; return <button key={k} className="line left" onClick={() => go(k)}><I /><span className="grow"><b>{name}</b><small>{hint}</small></span>{k === "update" && raw.held > 0 && <i className="tag off">{raw.held} to review</i>}<ChevronRight size={16} /></button>; };
  const areaForm = <LocationForm d={d} save={save} toast={toast} locate={locateMe} />;
  let content;
  if (view === "deals") content = <Browse built={built} stores={stores} f={f} set={setF} open={open} held={raw.held} catalog={catalog} go={(v) => (v === "filter" ? setModal("Filter") : go(v))} />;
  else if (view === "item") content = <Item raw={raw} record={built.record} key={nav.sku} sku={nav.sku} store={nav.store} version={version} {...{ stores, sales, setSales, watch, toggle, open, toast }} verify={(v) => { setCheck(v); setModal("Record result"); }} onPhoto={(sku, image) => setRaw((r) => ({ ...r, products: r.products.map((p) => (p.sku === sku ? { ...p, image } : p)) }))} />;
  else if (view === "stores") content = (
    <>
      <div className="row wrap"><button className="secondary" onClick={area}><MapPin />{d.center.zip || "My location"}, {coords.current?.radius || d.settings.radius} mi</button><button className="secondary" aria-expanded={map} onClick={() => showMap(!map)}><MapIcon />{map ? "Hide map" : "Map"}</button></div>
      {map && <section className="panel"><Geo key={d.center.lat + ":" + d.center.lon} stores={stores.map((s) => ({ ...s, ...d.stats.find((t) => t.store === s.store) }))} radius={coords.current?.radius || d.settings.radius} center={d.center} open={(s) => { setF({ ...f, store: s.store, q: "" }); go("deals"); }} full /></section>}
      {!stores.length && <Empty>No stores in this area. Try a larger radius.</Empty>}
      <section className="panel">{[...stores].sort((a, b) => d.settings.favorites.includes(b.store) - d.settings.favorites.includes(a.store) || a.mi - b.mi).map((s) => {
        const stat = d.stats.find((t) => t.store === s.store), c = counts[s.store] ?? { penny: 0, sale: 0 }, fav = d.settings.favorites.includes(s.store);
        return (
          <div className="storeline" key={s.store}>
            <button className="grow left" onClick={() => { setF({ ...f, store: s.store, q: "" }); go("deals"); }}><b>{s.name}</b><small>{s.mi.toFixed(1)} mi · {c.penny} penny {c.penny === 1 ? "lead" : "leads"} · {c.sale} clearance · {stat?.last ? "" + ago(stat.last) : "never scanned"}</small></button>
            <button className={"icon " + (fav ? "on" : "")} aria-label={(fav ? "Remove favorite " : "Favorite ") + s.name} aria-pressed={fav} onClick={() => save({ favorites: fav ? d.settings.favorites.filter((x) => x !== s.store) : [...d.settings.favorites, s.store] })}><Star fill={fav ? "currentColor" : "none"} /></button>
            <a className="icon" href={directions(s)} aria-label={"Directions to " + s.name} target="_blank" rel="noreferrer"><Navigation /></a>
            <details><summary>Address and hours</summary><p>{s.address}, {s.city}, {s.state} {s.zip}<br />{s.hours || "Hours unknown"}. Check holidays. <a target="_blank" rel="noreferrer" href={s.link}>Store page</a></p><button className="text" disabled={busy} onClick={() => exportMissing([s.store])}>Download SKUs to rescan</button></details>
          </div>
        );
      })}</section>
      <p>Map data from the U.S. Census Bureau and <a href="https://www.geonames.org/" target="_blank" rel="noreferrer">GeoNames</a>.</p>
    </>
  );
  else if (view === "trip") content = <Trip {...{ built, stores, watch, open, check, toast }} center={d.center} cost={d.settings.cost} />;
  else if (view === "more") content = <><section className="panel menu">{EXTRA.map(row)}</section><p className="row"><LockKeyhole size={16} />Private to your account</p></>;
  else if (view === "update") content = <Update key={nav.text} last={last} preset={nav.text} reload={load} toast={toast} version={version} />;
  else if (view === "log") content = stores.length ? <section className="panel pad"><Entry data={{ area: { zip: d.settings.zip, radius: d.settings.radius, first: stores[0].store }, places: stores }} chosen={initial} done={async (r) => { toast(usd(r.cents) + " saved for " + plainId(r.sku)); await load(); open(r.sku, r.store); }} /></section> : <Empty>No stores in this area.</Empty>;
  else if (view === "barcode") content = stores.length ? <Scanner stores={stores} initial={initial} open={open} toast={toast} add={(v) => go("update", "", "", v)} /> : <Empty>No stores in this area.</Empty>;
  else if (view === "watch") content = <Watchlist {...{ built, d, stores, open, catalog }} />;
  else if (view === "checks") content = <><Record visits={d.visits} record={built.record} stores={stores} /><section className="panel pad"><h2>Every check</h2><Checks visits={d.visits} stores={stores} open={open} /></section></>;
  else if (view === "history") content = pairs ? <Board {...{ stores, open, toggle, watch }} rows={ranked} initial={/\d/.test(f.store) ? f.store : ""} /> : <div className="notice"><LoaderCircle className="spin" />Loading every saved price...</div>;
  else if (view === "radar") content = d.ownerSources ? <PriceRadar key={d.settings.zip + "/" + d.settings.radius} d={d} open={open} reload={load} upload={() => go("update")} /> : <><Cloud d={d} open={open} reload={load} /><Discovery d={d} open={open} reload={load} toast={toast} /></>;
  else if (view === "data") content = (
    <>
      <section className="panel pad stack"><h2>Review saved records</h2><p>Looks for changes in prices already saved. It does not fetch new prices.</p><div className="row wrap"><button className="primary" disabled={!!working || !stores.length} onClick={() => review()}><RefreshCw />{working ? "Reviewing..." : "Run full review"}</button><button className="secondary" disabled={!!working || !stores.length} onClick={() => review(null, "incremental")}>Recent changes only</button></div></section>
      {working && <Job j={working} resume={review} />}
      {d.jobs.filter((j) => j.id !== working?.id).slice(0, 5).map((j) => <Job key={j.id} j={j} resume={review} />)}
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
                      onClick={() => go("update", "", "", "sku," + a.source + "\n," + a.code)}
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
                    onClick={() => open(w.sku)}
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
  else content = (
    <>
      <section className="panel pad stack"><h2>Search area</h2>{areaForm}</section>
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
            <h2>Driving and reviews</h2>
            <label>
              Driving cost per mile ($)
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
              Extra reviews run only while this page is open. A review looks at saved prices. It does not get new ones.
            </p>
            <button className="primary">Save settings</button>
          </form>
          <section className="panel pad stack">
            <h2>Backup</h2>
            <p>Save a copy before every update of this site. Restore adds missing records back and never replaces newer ones. Receipt photos are not in the file.</p>
            <div className="row wrap">
              <button className="secondary" disabled={busy} onClick={backup}><Download />{busy ? "Working..." : "Save a backup"}</button>
              <label className="btn">Restore a backup<input className="hide" type="file" disabled={busy} accept="application/json,.json" onChange={(e) => { restore(e.target.files[0]); e.target.value = ""; }} /></label>
            </div>
            <p>The last prices stay on this device so the site opens without a signal.</p>
            <button className="text self" onClick={async () => { await forget("last"); toast("Copy on this device removed. It comes back with the next update."); }}>Remove the copy on this device</button>
          </section>
    </>
  );
  return (
    <>
      <aside><div className="brand"><Logo /></div><nav>{[...TABS.slice(0, 3), ...EXTRA].map((k) => { const [name, I] = views[k]; return <button key={k} onClick={() => go(k)} aria-current={k === view || (view === "item" && k === "deals") ? "page" : undefined} className={k === view || (view === "item" && k === "deals") ? "chosen" : ""}><I />{name}</button>; })}</nav></aside>
      <main>
        <header>
          <button className="home" aria-label="PennyScope deals" onClick={() => go("deals")}><Logo /></button>
          <div className="spacer" />
          <button className="area" onClick={area} aria-label={"Change area, " + (coords.current ? "GPS" : d.center.zip)}><MapPin /><b>{coords.current ? "GPS" : d.center.zip}</b><ChevronDown /></button>
          <button className="icon" aria-label="Search every saved SKU" onClick={() => catalog("")}><Search /></button>
          <button className="icon bell" aria-label="Alerts" onClick={() => setModal("Alerts")}><Bell />{d.notes.some((v) => !v.seen) && <i />}</button>
        </header>
        <article className={"page v-" + view}>
          {view === "deals" ? <h1 className="hide">Deals</h1> : view === "item" ? <button className="text self" onClick={() => (window.history.length > 1 ? window.history.back() : go("deals"))}>Back</button> : <div className="heading">{!TABS.includes(view) && <button className="text" onClick={() => go("more")}>More</button>}<h1>{views[view][0]}</h1></div>}
          {issue && <button className="notice" onClick={boot}>{issue}{saved ? " Showing what was saved " + ago(saved) + "." : ""}{held ? " " + num(held) + (held === 1 ? " result is" : " results are") + " waiting to send." : ""} Tap to retry.</button>}
          {content}
        </article>
      </main>
      <div className="bottom" role="navigation" aria-label="Main">{TABS.map((k) => { const [name, I] = views[k]; return <button key={k} className={k === tab ? "on" : ""} aria-current={k === tab ? "page" : undefined} onClick={() => go(k)}><I />{name}</button>; })}</div>
      {modal && (
        <Modal title={modal} close={close} key={modal}>
          {modal === "Filter" && <FilterSheet built={built} f={f} set={setF} close={close} />}
          {modal === "Search every saved SKU" && <QuickSearch term={find} initial={initial} open={open} toast={toast} go={go} />}
          {modal === "Search area" && areaForm}
          {modal === "Record result" && checking && <Verify item={checking} save={check} toast={toast} />}
          {modal === "Alerts" && <div className="stack">{d.notes.length ? <><button className="secondary self" onClick={async () => { await post("read"); data((a) => ({ ...a, notes: a.notes.map((n) => ({ ...n, seen: 1 })) })); }}>Mark all read</button>{[...d.notes].sort((a, b) => +watch.has(kOf(b)) - +watch.has(kOf(a))).map((n) => <button key={n.id} className="line left" onClick={() => open(n.sku, n.store)}><span><b>{watch.has(kOf(n)) ? "Saved item: " : ""}{n.message}</b><small>{stores.find((s) => s.store === n.store)?.name ?? "#" + n.store} · SKU {n.sku} · {ago(n.at)}</small></span></button>)}</> : <Empty>No price changes yet.</Empty>}</div>}
          {msg && <p className="notice" role="status">{msg}</p>}
        </Modal>
      )}
      {msg && !modal && <div role="status" className="toast">{msg}</div>}
    </>
  );
}
