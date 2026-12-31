"use client";
import { useEffect, useState, useRef } from "react";
import {
  Plus,
  Minus,
  LocateFixed,
  MapPin,
  Navigation,
  Store,
  X,
} from "lucide-react";
export const directions = (s) =>
  "https://www.google.com/maps/dir/?api=1&destination=" +
  encodeURIComponent(s.address + ", " + s.city + ", " + s.state + " " + s.zip) +
  "&travelmode=driving";
const cache = {};
export default function Geo({ center, stores, radius, open, full = false }) {
  const box = useRef(),
    can = useRef(),
    hold = useRef(),
    [dim, setDim] = useState([560, 300]),
    [zoom, setZoom] = useState(1),
    [pan, setPan] = useState([0, 0]),
    [focus, setFocus] = useState(null),
    [lines, setLines] = useState([]);
  const [w, h] = dim,
    refLat = center.lat,
    refLon = center.lon,
    r = Math.max(4, Math.max(...stores.map((s) => s.mi), radius * 0.6)),
    scale = Math.max(1, Math.min(w, h) / 2 / (r * 1.17)) * zoom;
  const sy = 69.093 * scale,
    sx = sy * Math.cos((refLat * Math.PI) / 180),
    x0 = w / 2 + pan[0],
    y0 = h / 2 + pan[1] + 7;
  const px = (x) => x0 + (x - refLon) * sx,
    py = (y) => y0 - (y - refLat) * sy;
  useEffect(() => {
    let o = new ResizeObserver(([e]) =>
      setDim([e.contentRect.width, e.contentRect.height]),
    );
    o.observe(box.current);
    return () => o.disconnect();
  }, []);
  useEffect(() => {
    let live = true;
    (async () => {
      let index = await (await fetch("/roads/index.json")).json();
      const tiles = index.filter((k) => {
        const [x, y] = k.split("_").map(Number);
        return (
          Math.abs(x + 0.5 - refLon / 5) < 1.25 &&
          Math.abs(y + 0.5 - refLat / 5) < 1.22
        );
      });
      const data = await Promise.all(
        tiles.map(
          (k) =>
            (cache[k] ??= fetch("/roads/" + k + ".json").then((r) => r.json())),
        ),
      );
      if (live) setLines(data.flat());
    })().catch(() => setLines([]));
    return () => {
      live = false;
    };
  }, [refLat, refLon]);
  useEffect(() => {
    const c = can.current,
      ctx = c.getContext("2d"),
      dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = w * dpr;
    c.height = h * dpr;
    ctx.scale(dpr, dpr);
    ctx.fillStyle = "#1b2024";
    ctx.fillRect(0, 0, w, h);
    for (let type of [0, 1, 2]) {
      ctx.beginPath();
      for (let [t, x, y, maxX, maxY, p] of lines) {
        if (
          type !== t ||
          px(x) > w ||
          px(maxX) < 0 ||
          py(maxY) > h ||
          py(y) < 0
        )
          continue;
        ctx.moveTo(px(p[0]), py(p[1]));
        for (let i = 2; i < p.length; i += 2)
          ctx.lineTo(px(p[i]), py(p[i + 1]));
      }
      ctx.strokeStyle = ["#363d40", "#50565b", "#3b5968"][type];
      ctx.lineWidth = [0.85, 1.8, 2.5][type];
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(x0, y0, radius * scale, 0, Math.PI * 2);
    ctx.fillStyle = "#ff7b2510";
    ctx.fill();
    ctx.setLineDash([5, 5]);
    ctx.strokeStyle = "#fb8a4566";
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.textAlign = "center";
    ctx.lineWidth = 4;
    ctx.strokeStyle = "#1b2024";
    ctx.fillStyle = "#b1b5ba";
    const used = [];
    for (const s of [...stores].sort((a, b) =>
      a.city === b.city ? 0 : b.city.length - a.city.length,
    )) {
      if (used.some((u) => u[0] === s.city)) continue;
      let x = px(s.lon),
        y = py(s.lat) + 26;
      if (
        y < 10 ||
        x < 20 ||
        x > w - 20 ||
        y > h - 10 ||
        used.some((u) => Math.abs(u[1] - x) < 85 && Math.abs(u[2] - y) < 28) ||
        stores.some(
          (t) => Math.abs(px(t.lon) - x) < 40 && Math.abs(py(t.lat) - y) < 14,
        )
      )
        continue;
      ctx.font = "550 12px Inter, sans-serif";
      ctx.strokeText(s.city, x, y);
      ctx.fillText(s.city, x, y);
      used.push([s.city, x, y]);
    }
  }, [dim, pan, zoom, lines, stores]);
  function end() {
    hold.current = null;
  }
  return (
    <div className={"geo " + (full ? "large" : "")} ref={box}>
      <canvas
        ref={can}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          hold.current = [e.clientX - pan[0], e.clientY - pan[1]];
          setFocus(null);
        }}
        onPointerMove={(e) => {
          if (hold.current)
            setPan([e.clientX - hold.current[0], e.clientY - hold.current[1]]);
        }}
        onPointerUp={end}
        onPointerCancel={end}
      />
      <span className="origin" style={{ left: x0, top: y0 }} />
      {[...stores].reverse().map((s) => (
        <button
          key={s.store}
          className={
            "pin " +
            (!s.fresh ? "none" : "") +
            (focus?.store === s.store ? " here" : "")
          }
          style={{ left: px(s.lon), top: py(s.lat) }}
          aria-label={"Map • " + s.name}
          title={s.name + " #" + s.store}
          onClick={() => setFocus(s)}
        >
          <MapPin size={26} fill="currentColor" />
          <b />
        </button>
      ))}
      <div className="zoom">
        <button
          aria-label="Zoom in"
          onClick={() => {
            if (zoom < 8) {
              setZoom(zoom * 1.4);
              setPan(pan.map((x) => x * 1.4));
            }
          }}
        >
          <Plus />
        </button>
        <button
          aria-label="Zoom out"
          onClick={() => {
            if (zoom > 0.48) {
              setZoom(zoom / 1.4);
              setPan(pan.map((x) => x / 1.4));
            }
          }}
        >
          <Minus />
        </button>
        <button
          aria-label="Recenter"
          onClick={() => {
            setPan([0, 0]);
            setZoom(1);
            setFocus(null);
          }}
        >
          <LocateFixed />
        </button>
      </div>
      {!focus ? (
        <div className="mapkey">
          <i />
          Recent data
          <i />
          No recent data
        </div>
      ) : (
        <div className="pop">
          <button onClick={() => setFocus(null)} aria-label="Dismiss">
            <X />
          </button>
          <strong>
            {focus.name} #{focus.store}
          </strong>
          <small>
            {focus.address} · {focus.mi.toFixed(1)} mi
          </small>
          <div className="row">
            <button className="text" onClick={() => open(focus)}>
              <Store /> {focus.flags} flags
            </button>
            <a href={directions(focus)} target="_blank" rel="noreferrer">
              <Navigation /> Directions
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
