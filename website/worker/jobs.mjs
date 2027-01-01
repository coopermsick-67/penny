import {
  all,
  q,
  one,
  uuid,
  notEmpty,
  put,
  logFailure,
  ingest,
  config,
  locate,
  replace,
} from "./store.mjs";
import { score, DAY, H, VERSION, clean, FLOOR_SQL } from "../lib/engine.mjs";
export async function start(db, args) {
  const active = await one(
    db,
    "SELECT * FROM scan_jobs WHERE state in ('queued','running','retry') ORDER BY start LIMIT 1",
  );
  if (active) return active;
  const settings = await config(db),
    now = Date.now();
  let mode = args.mode === "incremental" ? "incremental" : "full";
  if (args.mode === "scheduled") {
    const recent = await one(
      db,
      "SELECT max(updated) t,max(case when mode='full' then updated end) f FROM scan_jobs WHERE state like 'complete%'",
    );
    if (!recent.f || now - recent.f >= 22 * H) mode = "full";
    else if (!settings.increment || recent.t > now - settings.increment * H)
      return { state: "skipped", info: "Refresh interval not reached" };
    else mode = "incremental";
  }
  const target =
    args.stores ||
    (await locate(db, settings.zip, settings.radius)).stores.map(
      (s) => s.store,
    );
  notEmpty(
    Array.isArray(target) && target.length > 0 && target.length <= 500,
    "Choose a store",
  );
  const rows = await all(
    db,
    `SELECT store,(SELECT count(*) FROM store_products a WHERE a.store=s.store) n,(SELECT count(*) FROM watchlists w WHERE w.store=s.store) watched,(SELECT count(*) FROM store_products a WHERE a.store=s.store and at>=?) fresh FROM stores s WHERE store IN (select value from json_each(?))`,
    now - 2 * DAY,
    JSON.stringify(target),
  );
  notEmpty(rows.length === new Set(target).size, "Unknown store");
  const id = uuid();
  const tasks = rows.map((r) => ({
    id: id + r.store,
    job: id,
    store: r.store,
    priority: r.watched * 10000 + r.fresh,
    attempt: 0,
    ready: now,
    state: "queued",
    total: mode === "full" ? r.n : 0,
    checked: 0,
  }));
  if (mode === "incremental") {
    const counts = await all(
      db,
      "SELECT store,count(*) n FROM store_products a WHERE at>=? OR EXISTS(SELECT 1 FROM watchlists w WHERE w.store=a.store AND w.sku=a.sku) GROUP BY store",
      now - 2 * DAY,
    );
    for (let t of tasks)
      t.total = counts.find((c) => c.store === t.store)?.n || 0;
  }
  const total = tasks.reduce((a, b) => a + b.total, 0);
  const j = {
    id,
    start: now,
    updated: now,
    state: "queued",
    mode,
    scope: JSON.stringify(rows.map((s) => s.store)),
    total,
    done: 0,
    stores: 0,
    ok: 0,
    failed: 0,
    flags: 0,
    deals: 0,
    covered: 0,
    lease: 0,
    info: "Reviewing saved observations. This review does not count unknown store-SKU pairs as checked.",
  };
  const ops = [
    q(
      db,
      "INSERT OR IGNORE INTO preferences(key,value) VALUES('activeJob',?)",
      JSON.stringify(id),
    ),
    q(
      db,
      "INSERT INTO scan_jobs SELECT " +
        Object.keys(j)
          .map(() => "?")
          .join(",") +
        " WHERE EXISTS (select 1 from preferences where key='activeJob' and value=?)",
      ...Object.values(j),
      JSON.stringify(id),
    ),
  ];
  for (let i = 0; i < tasks.length; i += 100)
    ops.push(
      q(
        db,
        "INSERT INTO scan_queue(id,job,store,priority,attempt,ready,state,total,checked) SELECT json_extract(value,'$.id'),?,json_extract(value,'$.store'),json_extract(value,'$.priority'),0,?,'queued',json_extract(value,'$.total'),0 FROM json_each(?) WHERE EXISTS (SELECT 1 FROM scan_jobs WHERE id=?)",
        id,
        now,
        JSON.stringify(tasks.slice(i, i + 100)),
        id,
      ),
    );
  await db.batch(ops);
  return await one(
    db,
    "SELECT * FROM scan_jobs WHERE state IN ('queued','running','retry') ORDER BY start LIMIT 1",
  );
}
export async function source(env, j) {
  const db = env.DB;
  if (!env.MAC_FEED_URL) {
    await q(db, "UPDATE scan_jobs SET info='No live feed connected. Saved observations only.' WHERE id=?", j.id).run();
    return;
  }
  const url = new URL(env.MAC_FEED_URL);
  notEmpty(
    url.protocol === "https:" && !url.username && !url.password,
    "Feed must use HTTPS",
  );
  const last = await one(db, "SELECT * FROM data_sources WHERE id='feed'");
  if (last?.lastTry > Date.now() - 15 * 60000) {
    await q(
      db,
      "UPDATE scan_jobs SET info='Feed cooldown. Reviewing saved evidence.' WHERE id=?",
      j.id,
    ).run();
    return;
  }
  await q(
    db,
    "UPDATE data_sources SET lastTry=?,status='Requesting' WHERE id='feed'",
    Date.now(),
  ).run();
  let errors = 0;
  for (let i = 0; i < 3; i++) {
    try {
      if (i) await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** i));
      const r = await fetch(url, {
        headers: env.MAC_FEED_TOKEN
          ? { Authorization: "Bearer " + env.MAC_FEED_TOKEN }
          : {},
        redirect: "error",
        signal: AbortSignal.timeout(8000),
      });
      if (r.status === 304) {
        await q(
          db,
          "UPDATE scan_jobs SET ok=ok+1,info='Feed unchanged' WHERE id=?",
          j.id,
        ).run();
        return;
      }
      if (!r.ok) throw Error("Feed HTTP " + r.status);
      if (Number(r.headers.get("content-length")) > 4000000)
        throw Error("Feed exceeds 4 MB");
      const bytes = await r.text();
      notEmpty(bytes.length < 4000000, "Feed too large");
      const doc = JSON.parse(bytes);
      notEmpty(
        Array.isArray(doc.rows) &&
          doc.rows.length > 0 &&
          doc.rows.length <= 2000,
        "Expected 1–2,000 feed rows",
      );
      let n = 0;
      for (let k = 0; k < doc.rows.length; k += 80) {
        const z = await ingest(
          db,
          doc.rows.slice(k, k + 80),
          "auto",
          true,
          "feed",
        );
        n += z.observed;
        if (z.issues.length) errors += z.issues.length;
      }
      await q(
        db,
        "UPDATE scan_jobs SET ok=ok+1,info=? WHERE id=?",
        "Feed received · " +
          n +
          " new observations · " +
          errors +
          " row errors",
        j.id,
      ).run();
      return;
    } catch (e) {
      const msg = /^Feed HTTP \d+$/.test(e.message)
        ? e.message
        : "Authorized feed unavailable or invalid";
      await logFailure(db, j.id, "Feed", msg, i + 1);
      await q(
        db,
        "UPDATE data_sources SET status='Failed',note=? WHERE id='feed'",
        msg,
      ).run();
      await q(
        db,
        "UPDATE scan_jobs SET failed=failed+1,info='Feed failed. Reviewing saved evidence.' WHERE id=?",
        j.id,
      ).run();
      if (/HTTP 4/.test(msg)) break;
    }
  }
}
export async function advance(env, id) {
  const db = env.DB,
    now = Date.now();
  const job = await one(
    db,
    "UPDATE scan_jobs SET state='running',lease=?,updated=? WHERE id=? AND lease<? AND state IN ('queued','running','retry') RETURNING *",
    now + 60000,
    now,
    id,
    now,
  );
  if (!job) return one(db, "SELECT * FROM scan_jobs WHERE id=?", id);
  try {
    if (!job.done && !job.stores) await source(env, job);
    const tasks = await all(
      db,
      "SELECT * FROM scan_queue WHERE job=? AND state='queued' AND ready<=? ORDER BY priority DESC LIMIT 4",
      id,
      now,
    );
    for (const t of tasks) {
      try {
        const where =
          job.mode === "full"
            ? ""
            : " AND (a.at>=" +
              String(job.start - 2 * DAY) +
              " OR EXISTS(SELECT 1 FROM watchlists w WHERE w.store=a.store AND w.sku=a.sku))";
        const [s, flags, sales] = (
          await db.batch([
            q(
              db,
              `SELECT count(*) covered FROM store_products a WHERE store=? AND at>=? ${where}`,
              t.store,
              job.start - DAY,
            ),
            q(
              db,
              `SELECT COUNT(*) n FROM store_products a WHERE store=? AND (flag=1 or (local>0 AND local<=${FLOOR_SQL("store")})) AND issue IS NULL AND at>=? AND NOT EXISTS (SELECT 1 FROM price_observations b WHERE b.store=a.store AND b.sku=a.sku AND b.at<a.at AND (b.flag=1 or (b.local>0 AND b.local<=${FLOOR_SQL("b.store")}))) ${where}`,
              t.store,
              Math.max(
                job.start - DAY,
                (
                  await one(
                    db,
                    "select max(start) ts from scan_jobs where state like 'complete%' and id<>? and exists(select 1 from json_each(scope) where value=?)",
                    id,
                    t.store,
                  )
                )?.ts || 0,
              ),
            ),
            q(
              db,
              `SELECT count(*) n FROM store_products a WHERE store=? AND local>${FLOOR_SQL("store")} AND local<base AND issue IS NULL AND at>=? AND NOT EXISTS(SELECT 1 FROM clearance_events b WHERE b.store=a.store AND b.sku=a.sku AND b.at<a.at) ${where}`,
              t.store,
              Math.max(
                job.start - DAY,
                (
                  await one(
                    db,
                    "select max(start) ts from scan_jobs where state like 'complete%' and id<>? and exists(select 1 from json_each(scope) where value=?)",
                    id,
                    t.store,
                  )
                )?.ts || 0,
              ),
            ),
          ])
        ).map((r) => r.results[0]);
        const update = [
          q(
            db,
            "UPDATE scan_jobs SET done=done+?,stores=stores+1,covered=covered+?,flags=flags+?,deals=deals+?,updated=? WHERE id=? AND EXISTS(SELECT 1 FROM scan_queue WHERE id=? AND state='queued')",
            t.total,
            s.covered,
            flags.n,
            sales.n,
            Date.now(),
            id,
            t.id,
          ),
          q(
            db,
            "UPDATE scan_queue SET state='complete',checked=? WHERE id=? AND state='queued'",
            s.covered,
            t.id,
          ),
        ];
        await db.batch(update);
      } catch (e) {
        await logFailure(db, id, t.store, e, t.attempt + 1);
        await db.batch([
          q(
            db,
            "UPDATE scan_queue SET state=?,attempt=attempt+1,ready=? WHERE id=?",
            t.attempt >= 2 ? "failed" : "queued",
            Date.now() + 1000 * 2 ** t.attempt,
            t.id,
          ),
          q(db, "UPDATE scan_jobs SET failed=failed+1 WHERE id=?", id),
        ]);
      }
    }
    const left = await one(
      db,
      "SELECT count(*) n,min(ready) wake FROM scan_queue WHERE job=? AND state='queued'",
      id,
    );
    const ops = [
      q(
        db,
        "UPDATE scan_jobs SET state=CASE WHEN ?=0 THEN (case when failed>0 then 'complete with gaps' else 'complete' end) ELSE ? END,lease=0,updated=? WHERE id=?",
        left.n,
        left.wake > Date.now() ? "retry" : "running",
        Date.now(),
        id,
      ),
    ];
    if (!left.n)
      ops.push(
        q(
          db,
          "DELETE FROM preferences WHERE key='activeJob' AND value=?",
          JSON.stringify(id),
        ),
      );
    await db.batch(ops);
  } catch (e) {
    await logFailure(db, id, "Queue", e);
    await q(
      db,
      "UPDATE scan_jobs SET lease=0,failed=failed+1,state='retry',updated=? WHERE id=?",
      Date.now(),
      id,
    ).run();
  }
  return one(db, "SELECT * FROM scan_jobs WHERE id=?", id);
}
