"use client";
import React, { useState, useEffect, useRef } from "react";
import {
  X,
  Box,
  Check,
  Bookmark,
  MapPin,
  ScanLine,
  Camera,
  ImagePlus,
  LoaderCircle,
  ClipboardCheck,
  FileText,
  TriangleAlert,
} from "lucide-react";
import { labels, gtin, typed, outcomes, outcomeText, floorOf, floorText, isLowes, plainId, cents } from "../lib/engine.mjs";
export const num = (n) => Number(n || 0).toLocaleString("en-US");
export const usd = (v) => (v == null ? "Unknown" : "$" + (v / 100).toFixed(2));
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
  const r = await fetch("/api/" + route, {
    method: "POST",
    headers: {
      "X-MAC": "v8",
      ...(!b ? { "Content-Type": "application/json" } : {}),
    },
    body: b ? data : JSON.stringify(data),
  });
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
    [
      "Store",
      "SKU",
      "Product",
      "Brand",
      "Internet",
      "UPC",
      "Aisle",
      "Bay",
      "Classification",
      "Local USD",
      "Reference USD",
      "Inventory",
      "Penny score",
      "Availability score",
      "Trip",
      "Last observed UTC",
      "Source",
    ],
    ...rows.map((x) => [
      x.store,
      x.sku,
      x.name,
      x.brand,
      x.internet,
      x.upc,
      x.aisle,
      x.bay,
      labels[x.label],
      x.local == null ? "" : usd(x.local),
      x.base == null ? "" : usd(x.base),
      x.liveQty,
      x.penny,
      x.availability,
      x.trip,
      x.at ? new Date(x.at).toISOString() : "",
      x.source,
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
export function Photo({ r }) {
  const [failed, fail] = useState("");
  return r.image && failed !== r.image ? (
    <img className="photo" src={r.image} loading="lazy" alt="" onError={() => fail(r.image)} />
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
export function Metric({ title, value, detail, icon: I, color, onClick }) {
  return (
    <button className={"metric " + color} onClick={onClick}>
      <div className="between">
        <span>{title}</span>
        <I />
      </div>
      <strong>{num(value)}</strong>
      <small>{detail}</small>
    </button>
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
      <label>
        What happened?
        <select required value={type} onChange={(e) => set(e.target.value)}>
          <option value="" disabled>Choose the result</option>
          {Object.keys(outcomes).map((k) => (
            <option value={k} key={k}>
              {outcomeText(k, item.store)}
            </option>
          ))}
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
        Redacted receipt · JPEG or PNG, up to 8 MB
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
      <label className="row">
        <input required type="checkbox" />I checked this exact item and store.
        Any attached receipt is redacted.
      </label>
      <button disabled={busy} className="primary">
        <ClipboardCheck />
        {busy ? "Working…" : "Save field check"}
      </button>
    </form>
  );
}
