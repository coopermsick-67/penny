// PennyScope local server. Node 22.13 or newer, no packages to install.
import { createServer } from "node:http";
import { mkdirSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { join, extname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { openStore, UserError } from "./lib/store.js";
import { ImportError } from "./lib/importer.js";
import { toCsv } from "./lib/csv.js";
import { CLEARANCE_BANDS } from "./lib/rules.js";

const root = fileURLToPath(new URL(".", import.meta.url));
const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".jpg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: https://images.thdstatic.com https://mobileimages.lowes.com; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const sniff = (b) => (b[0] === 0xff && b[1] === 0xd8 ? ".jpg" : b.subarray(0, 8).toString("hex") === "89504e470d0a1a0a" ? ".png" : b.subarray(0, 4).toString() === "RIFF" && b.subarray(8, 12).toString() === "WEBP" ? ".webp" : null);

export function createApp({ dataDir, clock }) {
  const userPhotos = join(dataDir, "photos");
  mkdirSync(userPhotos, { recursive: true });
  const store = openStore(join(dataDir, "pennyscope.db"), clock);
  let packed = null, packedFor = null;
  const body = async (req, max) => {
    const parts = []; let n = 0;
    for await (const c of req) { n += c.length; if (n > max) throw new UserError("That file is too large."); parts.push(c); }
    return Buffer.concat(parts);
  };
  const photoFile = (p) => { const m = /^(products|photos)\/([\w.-]+)$/.exec(p || ""); return m ? join(m[1] === "products" ? join(root, "public/products") : userPhotos, basename(m[2])) : null; };

  /** One self-contained read-only page for the phone. */
  function phoneCopy() {
    const s = store.state(), keep = new Set(["penny", "not_penny", "unverified", ...CLEARANCE_BANDS]);
    const items = s.items.filter((i) => keep.has(i.band)), used = new Set(items.map((i) => i.sku));
    const products = Object.fromEntries(Object.entries(s.products).filter(([k]) => used.has(k)).map(([k, p]) => {
      const f = photoFile(p.photo);
      return [k, { ...p, photo: f && existsSync(f) ? `data:${MIME[extname(f)]};base64,${readFileSync(f).toString("base64")}` : p.photo.startsWith("https:") ? p.photo : "" }];
    }));
    const js = readFileSync(join(root, "public/app.js"), "utf8"), css = readFileSync(join(root, "public/app.css"), "utf8");
    const data = JSON.stringify({ ...s, items, products, readOnly: true }).replace(/</g, "\\u003c");
    return readFileSync(join(root, "public/index.html"), "utf8")
      .replace('<link rel="stylesheet" href="app.css">', () => `<style>${css}</style>`)
      .replace('<script type="module" src="app.js"></script>', () => `<script>window.__STATE__=${data}</script><script type="module">${js}</script>`);
  }
  const itemsCsv = () => { const cols = ["store", "sku", "name", "band", "signal", "was", "now", "verified", "pct", "reported", "priceSource", "priceAt", "loc", "stock", "score", "label", "lastSeen", "source"]; const d = (c) => (c == null ? "" : (c / 100).toFixed(2)); return toCsv(cols, store.state().items.map((i) => ({ ...i, was: d(i.was), now: d(i.now), reported: d(i.reported) }))); };

  async function handle(req, res) {
    const send = (code, type, data, extra = {}) => { res.writeHead(code, { "content-type": type, "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "content-security-policy": CSP, "cache-control": "no-store", ...extra }); res.end(data); };
    const json = (code, v) => send(code, "application/json", JSON.stringify(v));
    // Loopback names only. This stops another website from reaching the app through DNS tricks.
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host || "")) return json(403, { error: "Open PennyScope at localhost." });
    const url = new URL(req.url, "http://localhost"), path = url.pathname;
    try {
      if (req.method === "POST") {
        const origin = req.headers.origin;
        if (req.headers["x-pennyscope"] !== "1" || (origin && origin !== `http://${req.headers.host}`)) return json(403, { error: "Refused." });
        if (path === "/api/import") return json(200, store.import(decodeURIComponent(req.headers["x-filename"] || "scan.csv"), (await body(req, 60e6)).toString("utf8")));
        if (path === "/api/photo") {
          const sku = url.searchParams.get("sku") || "", data = await body(req, 8e6), ext = sniff(data);
          if (!/^L?\d{3,10}$/.test(sku) || !store.state().products[sku]) return json(400, { error: "Unknown SKU." });
          if (!ext) return json(400, { error: "Use a JPG, PNG or WEBP photo." });
          const name = `${sku}-${Date.now()}${ext}`;
          writeFileSync(join(userPhotos, name), data);
          return json(200, store.photo(sku, "photos/" + name));
        }
        const action = { "/api/label": "label", "/api/sale": "sale", "/api/undo": "undo" }[path];
        if (!action) return json(404, { error: "Not found." });
        let args; try { args = JSON.parse((await body(req, 1e5)).toString("utf8")); } catch (e) { if (e instanceof UserError) throw e; return json(400, { error: "Bad request." }); }
        return json(200, store[action](args && typeof args === "object" ? args : {}));
      }
      if (req.method !== "GET" && req.method !== "HEAD") return json(405, { error: "Not allowed." });
      if (path === "/api/state") {
        const s = store.state();
        if (packedFor !== s) { packed = gzipSync(JSON.stringify(s), { level: 5 }); packedFor = s; }
        return send(200, "application/json", packed, { "content-encoding": "gzip" });
      }
      if (path === "/api/history") return json(200, store.history(url.searchParams.get("store") || "", url.searchParams.get("sku") || ""));
      if (path === "/phone.html") return send(200, MIME[".html"], phoneCopy(), { "content-disposition": 'attachment; filename="pennyscope-phone.html"', "content-security-policy": "sandbox" });
      if (path === "/items.csv") return send(200, "text/csv; charset=utf-8", itemsCsv(), { "content-disposition": 'attachment; filename="pennyscope-items.csv"' });
      const file = path === "/" ? join(root, "public/index.html") : ["/app.js", "/app.css"].includes(path) ? join(root, "public", path) : photoFile(path.slice(1));
      if (!file || !existsSync(file)) return send(404, "text/plain", "Not found");
      return send(200, MIME[extname(file)] ?? "application/octet-stream", readFileSync(file), photoFile(path.slice(1)) ? { "cache-control": "private, max-age=86400" } : {});
    } catch (e) {
      if (e instanceof UserError || e instanceof ImportError) return json(400, { error: e.message });
      console.error(e); return json(500, { error: "Something went wrong. Nothing was saved." });
    }
  }
  return { server: createServer(handle), store };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 4515, dataDir = process.env.PENNYSCOPE_DATA || join(root, "userdata");
  createApp({ dataDir }).server.listen(port, "127.0.0.1", () => console.log(`PennyScope is running. Open http://localhost:${port}`));
}
