"use client";
import React, { useState, useEffect, useRef } from "react";
import { X, Box, ScanLine, Camera, ImagePlus, ClipboardCheck } from "lucide-react";
import { labels, gtin, typed, outcomes, outcomeText, floorOf, floorText, isLowes, plainId, cents } from "../lib/engine.mjs";
export const num = (n) => Number(n || 0).toLocaleString("en-US");
export const usd = (v) => (v == null ? "Unknown" : (v < 0 ? "-$" : "$") + (Math.abs(v) / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
export const date = (t) =>
  t
    ? new Date(t).toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "Unknown";
export function ago(t) {
  if (!t) return "Never";
  const m = Math.max(0, Math.floor((Date.now() - t) / 60000));
  return !m
    ? "Just now"
    : m < 60
      ? m + "m ago"
      : m < 1440
        ? Math.floor(m / 60) + "h ago"
        : Math.floor(m / 1440) + "d ago";
}
export const place = (s) => s.name + " #" + plainId(s.store);
export const loc = (r) =>
  r.aisle ? r.aisle + (r.bay ? " / " + r.bay : "") : "Unknown";
export async function post(route, data = {}) {
  const b = data instanceof Blob;
  let r;
  try { r = await fetch("/api/" + route, {
    method: "POST",
    headers: {
      "X-MAC": "v8",
      ...(!b ? { "Content-Type": "application/json" } : {}),
    },
    body: b ? data : JSON.stringify(data),
  }); } catch { throw Object.assign(Error("No connection."), { offline: true }); }
  if (!r.headers.get("content-type")?.includes("json"))
    throw Error(
      "Cannot reach the private service. Check your connection and reload.",
    );
  const j = await r.json();
  if (!r.ok) throw Error(j.error || "Request failed");
  return j;
}
export function download(name, value, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([value], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}
export function csv(rows) {
  const data = [
    ["Store", "SKU", "Product", "Brand", "Internet", "UPC", "Aisle", "Bay", "What was seen", "Price USD", "Regular USD", "Stock", "Last seen UTC", "Source"],
    ...rows.map((x) => [
      x.store, plainId(x.sku), x.name, x.brand, plainId(x.internet), x.upc, x.aisle, x.bay, x.evidence,
      x.local == null ? "" : (x.local / 100).toFixed(2), x.base == null ? "" : (x.base / 100).toFixed(2), x.liveQty,
      x.at ? new Date(x.at).toISOString() : "", x.source,
    ]),
  ];
  download(
    "PennyScope-field-list.csv",
    "\ufeff" +
      data
        .map((row) =>
          row
            .map(
              (v) =>
                '"' +
                String(v ?? "")
                  .replace(/^([=+@\-\t\r])/, "'$1")
                  .replaceAll('"', '""') +
                '"',
            )
            .join(","),
        )
        .join("\r\n"),
    "text/csv;charset=utf-8",
  );
}
export const script = (src) =>
  new Promise((ok, no) => {
    let t = document.createElement("script");
    t.src = src;
    t.onload = ok;
    t.onerror = () => no(Error("Could not load scanner library"));
    document.head.append(t);
  });
const small = (src) => (/^\/img\/[^/]+\.jpg$/.test(src) ? src.replace("/img/", "/img/s/").replace(".jpg", ".webp") : src);
export function Photo({ r, big = false }) {
  const [failed, fail] = useState("");
  return r.image && failed !== r.image ? (
    <img className="photo" src={big ? r.image : small(r.image)} loading={big ? "eager" : "lazy"} decoding="async" alt="" onError={() => fail(r.image)} />
  ) : (
    <span className="photo no" role="img" aria-label="No photo yet">
      <Box size={23} />
    </span>
  );
}
export function Badge({ label }) {
  return (
    <span className={"badge b" + label}>{labels[label] || "Unchecked"}</span>
  );
}
export function Modal({ children, title, close, big = false }) {
  const ref = useRef();
  useEffect(() => {
    const d = ref.current;
    d.showModal();
    document.body.style.overflow = "hidden";
    return () => {
      d.close();
      document.body.style.overflow = "";
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={big ? "big" : ""}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="modal">
        <div className="between">
          <h2>{title}</h2>
          <button className="icon" aria-label="Close" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}
export function Empty({ children }) {
  return <div className="empty">{children}</div>;
}
export function SelectStore({ stores, value, onChange, all = false }) {
  return (
    <select
      aria-label="Store"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {all && <option value="">All stores</option>}
      {stores.map((s) => (
        <option value={s.store} key={s.store}>
          {place(s)} · {s.mi.toFixed(1)} mi
        </option>
      ))}
    </select>
  );
}
export function Scanner({ stores, initial, open, toast, add }) {
  const [store, setStore] = useState(initial),
    [code, set] = useState(""),
    [results, show] = useState(null),
    [busy, setBusy] = useState(false),
    [camera, cam] = useState(false);
  const [kind, choose] = useState("auto"),
    video = useRef(),
    control = useRef(),
    active = useRef(0);
  function stop() {
    active.current++;
    control.current?.stop();
    if (video.current?.srcObject)
      video.current.srcObject.getTracks().forEach((t) => t.stop());
    cam(false);
  }
  useEffect(() => () => stop(), []);
  async function lookup(s, k = kind) {
    stop();
    set(s);
    show(null);
    if (!s.trim()) return;
    const parsed = typed(s, k);
    if (!parsed && !(k === "auto" && /^\d{3,8}$/.test(s.trim())))
      return toast("Check the identifier type and barcode checksum.");
    setBusy(true);
    try {
      let a = await post("lookup", {
        query: s,
        kind: k,
      });
      show(a.list);
      if (a.list.length === 1 && store) open(a.list[0].sku, store);
    } catch (e) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function read(photo) {
    stop();
    let token = active.current;
    try {
      if (!window.ZXingBrowser) await script("/vendor/zxing.js");
      const reader = new window.ZXingBrowser.BrowserMultiFormatOneDReader();
      if (photo) {
        const url = URL.createObjectURL(photo);
        try {
          const r = await reader.decodeFromImageUrl(url);
          await lookup(r.getText(), "upc");
        } finally {
          URL.revokeObjectURL(url);
        }
        return;
      }
      cam(true);
      let handle = await reader.decodeFromConstraints(
        {
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1280 },
          },
          audio: false,
        },
        video.current,
        (r) => {
          if (r && active.current === token && gtin(r.getText()))
            lookup(r.getText(), "upc");
        },
      );
      if (token === active.current) control.current = handle;
      else handle.stop();
    } catch {
      stop();
      toast(
        photo
          ? "No UPC decoded. Try a sharper image."
          : "Allow camera access or use a barcode photo.",
      );
    }
  }
  return (
    <section className="panel pad scanner stack">
      <SelectStore stores={stores} value={store} onChange={setStore} />
      <div className={"camera " + (camera ? "started" : "")}>
        <video ref={video} muted playsInline />
        {!camera && (
          <>
            <ScanLine size={66} />
            <h2>Scan a product barcode</h2>
            <span>Hold the UPC inside the frame</span>
          </>
        )}
      </div>
      <div className="row">
        <button
          className="primary grow"
          onClick={() => (camera ? stop() : read())}
        >
          <Camera />
          {camera ? "Stop camera" : "Open camera"}
        </button>
        <label className="btn">
          <ImagePlus />
          Photo
          <input
            hidden
            type="file"
            accept="image/*"
            onChange={(e) => e.target.files[0] && read(e.target.files[0])}
          />
        </label>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          lookup(code);
        }}
        className="stack"
      >
        <select
          aria-label="Identifier type"
          value={kind}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="auto">Detect identifier type</option>
          {["sku", "upc", "internet", "model", "url"].map((k) => (
            <option key={k} value={k}>
              {k.toUpperCase()}
            </option>
          ))}
        </select>
        <input
          placeholder="Enter SKU, UPC, model or product URL"
          value={code}
          onChange={(e) => {
            set(e.target.value);
            show(null);
          }}
        />
        <button className="secondary" disabled={busy || !code}>
          {busy ? "Looking up…" : "Look up product"}
        </button>
      </form>
      {results &&
        (results.length === 0 ? (
          <>
            <p>
              No exact match in the catalog. This says nothing about price or
              stock.
            </p>
            <button className="text" onClick={() => add(code)}>
              Add identifier
            </button>
          </>
        ) : (
          results.map((p) => (
            <button
              key={p.sku}
              className="line"
              onClick={() => open(p.sku, store)}
            >
              <Photo r={p} />
              {p.name || plainId(p.sku)} · {plainId(p.sku)}
            </button>
          ))
        ))}
    </section>
  );
}
const QUICK = ["cent", "bought", "other", "miss"];
export function Verify({ item, save, toast }) {
  const [type, set] = useState(""),
    [note, write] = useState(""),
    [price, amount] = useState(""),
    [image, pick] = useState(null),
    [ocr, read] = useState(""),
    [busy, block] = useState(false);
  const lock = useRef(false);
  async function submit(e) {
    e.preventDefault();
    if (lock.current) return;
    try {
      lock.current = true;
      block(true);
      let paid = type === "other" ? cents(price) : null;
      if (type === "other" && !(paid > floorOf(item.store)))
        throw Error("Enter the actual price above " + floorText(item.store));
      let file = image ? (await post("receipt", image)).file : null;
      await save({
        sku: item.sku,
        store: item.store,
        mi: item.mi,
        outcome: type,
        price: paid,
        note,
        file,
      });
    } catch (e) {
      toast(e.message);
    } finally {
      block(false);
      lock.current = false;
    }
  }
  async function readPhoto() {
    let worker;
    try {
      block(true);
      if (!window.Tesseract) await script("/vendor/tesseract.min.js");
      const path = location.origin + "/vendor/";
      worker = await window.Tesseract.createWorker("eng", 1, {
        workerPath: path + "worker.min.js",
        corePath: path + "tesseract-core-lstm.wasm.js",
        langPath: path.slice(0, -1),
        workerBlobURL: false,
        cacheMethod: "none",
        errorHandler: () =>
          toast("OCR unavailable. Enter the result manually."),
      });
      const result = await worker.recognize(image);
      read(result.data.text || "No readable text");
    } catch {
      toast("OCR unavailable. Confirm the item manually.");
    } finally {
      await worker?.terminate();
      block(false);
    }
  }
  return (
    <form className="stack" onSubmit={submit}>
      <strong>
        Store #{plainId(item.store)} · {isLowes(item.sku) ? "Item" : "SKU"} {plainId(item.sku)}
      </strong>
      <p>{item.name}</p>
      <div className="quick" role="group" aria-label="What happened?">
        {[["cent", "Rang " + floorText(item.store)], ["bought", "Bought at " + floorText(item.store)], ["other", "Rang another price"], ["miss", "Could not find it"]].map(([k, t]) => (
          <button type="button" key={k} className={type === k ? "primary" : "secondary"} aria-pressed={type === k} onClick={() => set(k)}>{t}</button>
        ))}
      </div>
      <label>
        Something else
        <select value={QUICK.includes(type) ? "" : type} onChange={(e) => set(e.target.value)}>
          <option value="">Choose</option>
          {Object.keys(outcomes).filter((k) => !QUICK.includes(k)).map((k) => <option value={k} key={k}>{outcomeText(k, item.store)}</option>)}
        </select>
      </label>
      {type === "other" && (
        <label>
          Price paid or checked ($)
          <input
            required
            inputMode="decimal"
            value={price}
            onChange={(e) => amount(e.target.value)}
          />
        </label>
      )}
      <label>
        Notes
        <input
          value={note}
          maxLength={500}
          onChange={(e) => write(e.target.value)}
          placeholder="Optional location or checkout details"
        />
      </label>
      <label>
        Receipt photo, optional
        <input
          type="file"
          accept="image/jpeg,image/png"
          required={type === "receipt"}
          onChange={(e) => pick(e.target.files[0])}
        />
      </label>
      {image && (
        <button
          type="button"
          className="secondary"
          disabled={busy}
          onClick={readPhoto}
        >
          Read receipt on device
        </button>
      )}
      {ocr && <textarea readOnly value={ocr} />}
      {image && <label className="row"><input required type="checkbox" />Personal details on this receipt are covered.</label>}
      <small>Save only what you checked yourself, for this exact item and store.</small>
      <button disabled={busy || !type} className="primary">
        <ClipboardCheck />
        {busy ? "Saving..." : "Save result"}
      </button>
    </form>
  );
}
