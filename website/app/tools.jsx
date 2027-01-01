"use client";
import { useState, useRef } from "react";
import { CloudUpload, Upload } from "lucide-react";
import { date, ago, num, post, script } from "./common";

import { readBatches } from "../lib/observations.mjs";

export function Bulk({ preset = "", reload, toast }) {
  const [text, edit] = useState(preset),
    [kind, set] = useState("auto"),
    [attest, check] = useState(false),
    [progress, update] = useState(null),
    [busy, block] = useState(false),
    [filename, file] = useState(""),
    [error, fail] = useState("");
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
