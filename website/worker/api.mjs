import {radar} from "./radar.mjs";
import {deals,sales,held} from "./deals.mjs";
import guide from "../data/refresh-guide.mjs";
import {capture,inbox} from "./intake.mjs";
import { syncCommunity } from "./community.mjs";
import {
  all,
  one,
  notEmpty,
  put,
  bootstrap,
  config,
  locate,
  snapshot,
  scanList,
  pairs,
  lookup,
  detail,
  ingest,
  record,
  q,
  uuid,
  tables,
  logFailure,
} from "./store.mjs";
import {cloudStatus,cloudScan,addNational} from "./cloud.mjs";
import { plan, monitor } from "./monitor.mjs";
import { start, advance } from "./jobs.mjs";
import { idOK, storeOK, clean, radii } from "../lib/engine.mjs";
async function image(req) {
  notEmpty(Number(req.headers.get("content-length")) <= 8000000, "Maximum 8 MB");
  const b = new Uint8Array(await req.arrayBuffer());
  const type = b[0] === 255 && b[1] === 216 && b[2] === 255 ? "image/jpeg" : b[0] === 137 && b[1] === 80 && b[2] === 78 && b[3] === 71 ? "image/png" : null;
  notEmpty(b.length <= 8000000 && type, "Use a JPEG or PNG under 8 MB");
  return { bytes: b, type };
}
export async function handle(req, env) {
  const url = new URL(req.url),
    route = url.pathname.slice(5),
    db = env.DB;
  const json = (data, status = 200) =>
    Response.json(data, {
      status,
      headers: {
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  const origin = req.headers.get("origin");
  if (
    (origin && new URL(origin).host !== url.host) ||
    req.headers.get("sec-fetch-site") === "cross-site"
  )
    return json({ error: "Cross-origin request blocked" }, 403);
  if (
    req.method !== "GET" &&
    (req.method !== "POST" || req.headers.get("x-mac") !== "v8")
  )
    return json({ error: "Unsupported request" }, 403);
  try {
    if (route === "status") return json(await bootstrap(db, false));
    if (route === "refresh-guide" && req.method === "GET")
      return new Response(guide, { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "private,no-store" } });
    if (route === "photo") {
      const sku = url.searchParams.get("sku") || "";
      notEmpty(idOK(sku) && (await one(db, "SELECT 1 FROM products WHERE sku=?", sku)), "Unknown SKU");
      if (req.method === "GET") {
        const obj = await env.BUCKET.get("photos/" + sku);
        if (!obj) return json({ error: "Photo missing" }, 404);
        return new Response(obj.body, { headers: { "content-type": obj.httpMetadata.contentType, "cache-control": "private,max-age=86400", "X-Content-Type-Options": "nosniff" } });
      }
      const b = await image(req);
      await env.BUCKET.put("photos/" + sku, b.bytes, { httpMetadata: { contentType: b.type } });
      const path = "/api/photo?sku=" + sku + "&v=" + Date.now();
      await q(db, "UPDATE products SET image=? WHERE sku=?", path, sku).run();
      return json({ image: path });
    }
    if (route === "receipt") {
      if (req.method === "GET") {
        const key = url.searchParams.get("id");
        if (
          !/^[a-f0-9-]{36}$/.test(key) ||
          !(await one(db, "SELECT 1 FROM verifications WHERE file=?", key))
        )
          return json({ error: "Receipt unavailable" }, 404);
        const obj = await env.BUCKET.get("receipts/" + key);
        if (!obj) return json({ error: "Receipt missing" }, 404);
        return new Response(obj.body, {
          headers: {
            "content-type": obj.httpMetadata.contentType,
            "cache-control": "private,no-store",
            "X-Content-Type-Options": "nosniff",
          },
        });
      }
      const { bytes, type } = await image(req);
      const file = uuid();
      await env.BUCKET.put("receipts/" + file, bytes, {
        httpMetadata: { contentType: type },
      });
      return json({ file });
    }
    if (route === "export" && req.method === "GET") {
      const t = url.searchParams.get("table");
      if (!t) return json({ tables });
      notEmpty(tables.includes(t), "Invalid table");
      const offset = Math.max(
        0,
        Math.floor(Number(url.searchParams.get("offset")) || 0),
      );
      return json({
        table: t,
        rows: await all(
          db,
          "SELECT * FROM " + t + " ORDER BY rowid LIMIT 500 OFFSET ?",
          offset,
        ),
      });
    }
    if (req.method !== "POST") return json({ error: "POST required" }, 405);
    notEmpty(
      (req.headers.get("content-type") || "").startsWith("application/json") &&
        Number(req.headers.get("content-length") || 0) <= 1600000,
      "Expected JSON under 1.6 MB",
    );
    const args = await req.json();
    if (route === "bootstrap") return json(await bootstrap(db, true));
    // Only the server can select legacy integrations. A request body, stored
    // preference or leftover feed URL cannot enable any paid/metered source.
    const owner = env.PENNYSCOPE_SOURCE_MODE !== "authorized-external";
    if (route === "snapshot") return json({ ...(await snapshot(db, args)), ownerSources: owner, feedConfigured: !owner && !!env.MAC_FEED_URL });
    if (route === "deals") return json(await deals(db, args));
    if (route === "sales") return json(await sales(db, args));
    if (route === "held") return json(await held(db, args));
    if (route === "field-check") return json(await capture(db,args));
    if (route === "inbox") return json(await inbox(db,args));
    if (owner) {
      if (route === "cloud-scan" || route === "cloud-status")
        return json(await radar(db,args,route === "cloud-scan"));
      if (["community-scan","cloud-list","discover"].includes(route))
        return json({error:"External sources are off in owner mode."},403);
      if (route === "monitor" && args.action === "poll") return json({run:null});
      if (route === "monitor" && ["request","schedule"].includes(args.action) && !(args.action === "schedule" && args.hours===0))
        return json({error:"Desktop scan requests are off in owner mode."},403);
    }
    if (route === "cloud-status") return json(await cloudStatus(db));
    if (route === "cloud-scan") return json(await cloudScan(db,env));
    if (route === "community-scan") return json(await syncCommunity(db));
    if (route === "cloud-list") return json({added:await addNational(db,args.items)});
    if (route === "monitor-plan") return json(await plan(db,args));
    if (route === "monitor") return json(await monitor(db,args));
    if (route === "scan-list") return json(await scanList(db, args));
    if (route === "pairs") return json(await pairs(db, args));
    if (route === "lookup") return json(await lookup(db, args));
    if (route === "product")
      return json(await detail(db, clean(args.sku), clean(args.store)));
    if (route === "import" || route === "discover") {
      try {
        return json(
          await ingest(
            db,
            args.rows,
            args.kind || "auto",
            route === "import" && args.attest === true,
            route === "discover" ? "web" : args.scanner === "pennytool-6.3" ? "scanner" : "import",
          ),
        );
      } catch (e) {
        await logFailure(db, "import", route, e);
        throw e;
      }
    }
    if (route === "failure") {
      await logFailure(
        db,
        "scheduled",
        clean(args.source, 80),
        clean(args.detail, 350),
      );
      return json({ saved: true });
    }
    if (route === "restore") {
      notEmpty(tables.includes(args.table) && Array.isArray(args.rows) && args.rows.length && args.rows.length <= 200, "Invalid recovery data");
      const columns = (await all(db, "SELECT name FROM pragma_table_info(?)", args.table)).map((c) => c.name);
      const rows = args.rows.map((r) => Object.fromEntries(columns.map((c) => [c, r && typeof r[c] !== "object" ? r[c] ?? null : null])));
      const before = (await one(db, "SELECT count(*) n FROM " + args.table)).n;
      await put(db, args.table, rows).run();
      return json({ added: (await one(db, "SELECT count(*) n FROM " + args.table)).n - before });
    }
    if (route === "verify") return json(await record(db, args));
    if (route === "scan") return json(await start(db, args));
    if (route === "advance") return json(await advance(owner ? {DB:db} : env, clean(args.id)));
    if (route === "activity")
      return json({
        job: await one(
          db,
          "SELECT * FROM scan_jobs WHERE id=?",
          clean(args.id),
        ),
        tasks: await all(
          db,
          "SELECT * FROM scan_queue WHERE job=? ORDER BY priority DESC",
          clean(args.id),
        ),
      });
    if (route === "read") {
      await q(db, "UPDATE notifications SET seen=1 WHERE seen=0").run();
      return json({ ok: true });
    }
    if (route === "watch") {
      notEmpty(
        idOK(args.sku) &&
          (await one(
            db,
            "SELECT 1 FROM stores,products WHERE store=? AND sku=?",
            args.store,
            args.sku,
          )),
        "Unknown product or location",
      );
      await (
        args.save
          ? q(
              db,
              "INSERT OR IGNORE INTO watchlists(store,sku,at) VALUES(?,?,?)",
              args.store,
              args.sku,
              Date.now(),
            )
          : q(
              db,
              "DELETE FROM watchlists WHERE store=? AND sku=?",
              args.store,
              args.sku,
            )
      ).run();
      return json({ ok: true });
    }
    if (route === "settings") {
      let ops = [];
      if (args.zip != null) await locate(db, args.zip, args.radius);
      for (const [k, v] of Object.entries(args)) {
        notEmpty(
          {
            zip: () => /^\d{5}$/.test(v),
            radius: () => radii.includes(v),
            favorites: () =>
              Array.isArray(v) &&
              v.length <= 500 &&
              v.every((s) => storeOK(s)),
            cost: () => Number.isFinite(v) && v >= 0 && v < 20,
            increment: () => [0, 4, 8, 12].includes(v),
          }[k]?.(),
          "Invalid preference",
        );
        ops.push(
          q(
            db,
            "INSERT INTO preferences(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            k,
            JSON.stringify(v),
          ),
        );
      }
      if (ops.length) await db.batch(ops);
      return json(await config(db));
    }
    return json({ error: "Unknown route" }, 404);
  } catch (e) {
    const msg = String(e.message || "Request failed");
    if (msg.includes("D1_")) {
      console.error(msg.slice(0, 300));
      return json(
        { error: "Database request failed. Retry or check activity." },
        503,
      );
    }
    return json({ error: msg.slice(0, 260) }, 400);
  }
}
