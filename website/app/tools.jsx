"use client";
import { useState, useEffect, useRef } from "react";
import {
  Check,
  CloudUpload,
  Download,
  ArrowUpDown,
  MapPin,
  MapPinned,
  Navigation,
  Bookmark,
  Star,
  FileDown,
  Printer,
  Upload,
  ChevronDown,
  Settings,
  ScanLine,
  Filter,
  Search,
  Info,
  Boxes,
  TrendingDown,
  ShieldCheck,
  Plus,
  TriangleAlert,
} from "lucide-react";
import {
  date,
  ago,
  num,
  usd,
  Photo,
  loc,
  place,
  post,
  script,
  Empty,
  Badge,
  csv,
  download,
} from "./common";
import { outcomes, miles, labels, kOf, DAY, VERSION } from "../lib/engine.mjs";
import { readBatches } from "../lib/observations.mjs";
import { directions } from "./geo";
export function Bulk({ preset = "", reload, toast, stores }) {
  const [text, edit] = useState(preset),
    [kind, set] = useState("auto"),
    [attest, check] = useState(false),
    [progress, update] = useState(null),
    [busy, block] = useState(false),
    [filename, file] = useState(""),
    [error, fail] = useState("");
  const key = useRef(0);
  async function submit() {
    block(true);
    fail("");
    update(null);
    try {
      let t = text.trim().replace(/^\ufeff/, "");
      let rows, partial=[];
      if (/^[[{]/.test(t)) {
        let d = JSON.parse(t);
        if(d?.format==="pennyscope-responses-v1"){
          const parsed=readBatches(d.batches);
          rows=parsed.rows;partial=parsed.issues;
          if(!rows.length)throw Error("No usable products in this response. No prices were changed.");
        }else rows = Array.isArray(d)
          ? d
          : d.rows || d.results || d.products || d.observations || [d];
      } else if (
        /(?:^|,|\t)"?(?:sku|store[ _]?sku|upc|store|itemid|model|productname|url|internet)"?(?:,|\t|$)/i.test(
          t.split(/\r?\n/)[0],
        )
      ) {
        if (!window.Papa) await script("/vendor/csv.js");
        let parsed = window.Papa.parse(t, {
          header: true,
          skipEmptyLines: "greedy",
          transformHeader: (v) => v.trim(),
          dynamicTyping: false,
          delimiter: t.includes("\t") ? "\t" : ",",
        });
        if (parsed.errors.length)
          throw Error(
            "CSV row " +
              (1 + (parsed.errors[0].row || 0)) +
              " · " +
              parsed.errors[0].message,
          );
        rows = parsed.data;
      } else
        rows = t.split(kind === "model" ? /[\n,]+/ : /[\s,;]+/).filter(Boolean);
      if (filename)
        rows = rows.map((r) =>
          typeof r === "object" && r && !r.source
            ? { ...r, source: filename }
            : r,
        );
      if (!Array.isArray(rows) || !rows.length)
        throw Error("No records to import");
      let p = {
        done: 0,
        total: rows.length,
        added: 0,
        observed: 0,
        discoveries: 0,
        issues: [], partial,
      };
      update({ ...p });
      while (p.done < rows.length) {
        const batch = rows.slice(
          p.done,
          p.done + (typeof rows[p.done] === "string" ? 250 : 60),
        );
        let result;
        for (let retry = 0; retry < 3; retry++) {
          try {
            const scanner=batch.every(r=>(r?.source==="homedepot_graphql_mediaPriceInventory" || r?.source==="lowes_page") && r?.store && r?.itemId) ? "pennytool-6.3" : undefined;
            result = await post("import", { kind, attest, rows: batch, scanner });
            break;
          } catch (e) {
            if (retry === 2 || /conflict|invalid/i.test(e.message)) throw e;
            await new Promise((r) => setTimeout(r, 500 * 2 ** retry));
          }
        }
        for (let k of ["added", "observed", "discoveries"]) p[k] += result[k];
        p.issues = p.issues.concat(
          result.issues.map((v) => ({ ...v, line: v.line + p.done })),
        );
        p.done += batch.length;
        update({ ...p });
      }
      await reload();
      toast("Import processed");
    } catch (e) {
      fail(
        e.message +
          " Accepted batches are retained. Resubmitting the same rows is safe.",
      );
    } finally {
      block(false);
    }
  }
  return (
    <section className="panel pad stack">
      <h2>Import a scan file</h2>
      <p>
        Choose the CSV from the scanner. Importing the same file twice is safe.
      </p>
      <label className="drop">
        <CloudUpload size={28} />
        {filename || "Choose a CSV, TXT or JSON file"}
        <input
          hidden
          type="file"
          accept=".txt,.csv,.json"
          onChange={async (e) => {
            const f = e.target.files[0];
            if (f) {
              file(f.name);
              edit(await f.text());
            }
          }}
        />
      </label>
      <select
        aria-label="List identifier type"
        value={kind}
        onChange={(e) => set(e.target.value)}
      >
        <option value="auto">Detect identifiers</option>
        {["sku", "upc", "internet", "model", "url"].map((k) => (
          <option key={k} value={k}>
            {k.toUpperCase()}
          </option>
        ))}
      </select>
      <textarea
        value={text}
        onChange={(e) => edit(e.target.value)}
        placeholder="Paste a list or JSON export here"
        rows={7}
      />
      <details>
        <summary>Accepted fields and matching rules</summary>
        <p>
          Use sku, name, brand, model, department, itemId, upc, url. For a store
          result, supply store, sku, observedAt with time zone, source,
          regularPrice, localPrice or clearance, penny, aisle, bay, stockSource,
          stockLocationId and stockQty as available. Prices are in dollars. UPCs
          must pass their check digit. Standalone non-SKU identifiers wait for
          an exact link. Add a row with both identifiers to link them.
          For saved multi-store JSON, use pennyscope-responses-v1 with batches of store, observedAt, requested SKU and Internet IDs, httpStatus and body. Only complete matched records from successful or individually scoped partial responses are used.
        </p>
      </details>
      <label className="row">
        <input
          type="checkbox"
          checked={attest}
          onChange={(e) => check(e.target.checked)}
        />
        This file comes from an authorized local source with actual store
        prices. Leave off for estimates or third-party flags.
      </label>
      <button
        disabled={busy || !text.trim()}
        onClick={submit}
        className="primary"
      >
        <Upload />
        {busy ? "Processing…" : "Import and check"}
      </button>
      {progress && (
        <>
          <progress max={progress.total} value={progress.done} />
          {progress.partial.length>0&&<details><summary>{progress.partial.length} incomplete store batches</summary>
            {progress.partial.map(t=><p key={t}>{t}</p>)}</details>}
          <p>
            {num(progress.done)} / {num(progress.total)} processed ·{" "}
            {num(progress.added)} new SKUs · {num(progress.observed)} new
            observations · {num(progress.discoveries)} pending identifiers ·{" "}
            {num(progress.issues.length)} rejected
          </p>
          {progress.issues.length > 0 && (
            <details>
              <summary>Rejected rows</summary>
              {progress.issues.map((i, n) => (
                <div key={n}>
                  Row {i.line}: {i.reason}
                </div>
              ))}
            </details>
          )}
        </>
      )}
      {error && <span className="warn">{error}</span>}
    </section>
  );
}
export function Activity({ j, resume }) {
  let scopeCount = JSON.parse(j.scope).length,
    pct = scopeCount ? j.stores / scopeCount : 0,
    active = ["running", "queued", "retry"].includes(j.state),
    elapsed = Math.max(0, (j.updated - j.start) / 1000);
  return (
    <section className="panel pad stack">
      <div className="between">
        <h3>{j.mode === "full" ? "Full review" : "Incremental review"}</h3>
        <small>{date(j.start)}</small>
      </div>
      <div className="between">
        <strong>
          {j.state} · {(pct * 100).toFixed(1)}%
        </strong>
        {active && (
          <button className="text" onClick={() => resume(j)}>
            Resume
          </button>
        )}
      </div>
      <progress max={Math.max(1, scopeCount)} value={j.stores} />
      <div className="fields">
        {Object.entries({
          "Stores reviewed": j.stores + " / " + scopeCount,
          "Recent saved observations": num(j.covered),
          "Feed requests OK": j.ok,
          "Failed attempts": j.failed,
          "First-time raw flags or cents": j.flags,
          "First-time markdowns": j.deals,
          ETA:
            active && pct && elapsed
              ? Math.ceil((elapsed * (1 - pct)) / pct) + " s"
              : "None",
          "Last activity": ago(j.updated),
        }).map(([k, v]) => (
          <div key={k}>
            <small>{k}</small>
            {v}
          </div>
        ))}
      </div>
      <p>
        {j.info} Progress counts stores reviewed. It does not indicate that every product was checked or that any new retailer prices were retrieved.
      </p>
    </section>
  );
}
export function Stats({ d, stores, prices }) {
  const [dimension, set] = useState("store");
  const groups = {},
    total = {},
    used = new Set();
  const ratio = (n, t) =>
    t
      ? Math.round((100 * (n || 0)) / t) + "% (" + (n || 0) + "/" + t + ")"
      : "None";
  for (const r of [...d.visits].reverse()) {
    const f = JSON.parse(r.forecast || "{}"),
      p = r,
      y = ["bought", "cent"].includes(r.outcome);
    const k =
      {
        store: "#" + r.store,
        brand: p.brand,
        department: p.dept,
        source: f.source,
        version: r.legacy ? "Legacy" : f.version,
        confidence:
          f.penny == null
            ? "Unscored"
            : Math.floor(f.penny / 20) * 20 +
              " to " +
              Math.min(100, Math.floor(f.penny / 20) * 20 + 19),
      }[dimension] || "Unknown";
    const key = kOf(r) + "/" + f.version,
      qualifies =
        f.evidenceAt &&
        f.age >= 0 &&
        f.age <= 24 &&
        !r.legacy &&
        !f.prior &&
        !used.has(key) &&
        [2, 3, 4, 5, 6, 0].includes(f.label) &&
        (y || r.outcome === "other");
    if (qualifies) used.add(key);
    for (const a of [total, (groups[k] ??= {})]) {
      const add = (k, n = 1) => (a[k] = (a[k] || 0) + n);
      add("checks");
      if (y || r.outcome === "other") {
        add("prices");
        if (y) add("cent");
      }
      if (
        [
          "bought",
          "cent",
          "other",
          "found",
          "blocked",
          "out",
          "miss",
          "removed",
        ].includes(r.outcome)
      ) {
        add("visits");
        if (["bought", "cent", "other", "found", "blocked"].includes(r.outcome))
          add("found");
      }
      if (
        !r.legacy &&
        [
          "bought",
          "cent",
          "other",
          "found",
          "blocked",
          "out",
          "miss",
          "removed",
        ].includes(r.outcome)
      ) {
        add("trips");
        if (r.outcome === "bought") add("purchases");
      }
      if (qualifies) {
        const positive = [2, 3, 4].includes(f.label);
        if (positive) {
          add("positive");
          if (y) {
            add("tp");
            add("age", f.age);
          } else add("fp");
        }
        if (!y) add("negative");
      }
    }
  }
  return (
    <>
      <section className="panel pad stack">
        <h2>Field outcomes</h2>
        <div className="fields">
          {Object.entries({
            "Penny precision": ratio(total.tp, total.positive),
            "False-positive rate": ratio(total.fp, total.negative),
            "Physical find rate": ratio(total.found, total.visits),
            "Visits with a penny purchase": ratio(total.purchases, total.trips),
            "Average lead age at success": total.tp
              ? (total.age / total.tp).toFixed(1) + " h"
              : "None",
            "Documented one-cent checks": ratio(total.cent, total.prices),
          }).map(([k, v]) => (
            <div key={k}>
              <small>{k}</small>
              <strong>{v}</strong>
            </div>
          ))}
        </div>
        <p>
          Precision requires a prior prediction and an exact price check within
          24 hours. A miss affects the find rate only. The purchase measure uses
          PennyScope visit logs. Legacy price checks describe a selected sample.
        </p>
      </section>
      <section className="panel pad stack">
        <div className="between">
          <h2>Performance by group</h2>
          <select
            aria-label="Group by"
            value={dimension}
            onChange={(e) => set(e.target.value)}
          >
            {[
              "store",
              "brand",
              "department",
              "source",
              "confidence",
              "version",
            ].map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </div>
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>Group</th>
                <th>Checks</th>
                <th>Price precision</th>
                <th>False positive</th>
                <th>Found</th>
                <th>Purchased</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(groups).map(([k, a]) => (
                <tr key={k}>
                  <td>{k}</td>
                  <td>{a.checks}</td>
                  <td>{ratio(a.tp, a.positive)}</td>
                  <td>{ratio(a.fp, a.negative)}</td>
                  <td>{ratio(a.found, a.visits)}</td>
                  <td>{ratio(a.purchases, a.trips)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          Scoring v{VERSION} · Heuristic evidence rankings. A dash means no
          eligible observations. No held-out PennyScope comparison is available yet.
        </p>
      </section>
    </>
  );
}
