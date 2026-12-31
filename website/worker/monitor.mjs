import {scheduleInfo,configure,claimDue} from "./continuous.mjs";
import { all, one, q, uuid, notEmpty, config, locate } from "./store.mjs";
import { clean, DAY } from "../lib/engine.mjs";

const MIN = 60000;
const modes = ["discovery","watch","morning","deep"];
const scopeOf = r => r ? {...r,scope: JSON.parse(r.scope)} : null;
const ready = (run, now) => {
  if (!run) return null;
  if (run.state === "waiting" && now - run.created >= 30*MIN)
    return {...run,state:"expired",detail:"No scanner accepted this request within 30 minutes."};
  if (run.state === "running" && now - run.updated >= 30*MIN)
    return {...run,state:"interrupted",detail:"No progress for 30 minutes. Check the extension before retrying."};
  return run;
};

export async function plan(db, request = {}) {
  const prefs = await config(db);
  const zip = request.zip ?? prefs.zip, radius = request.radius ?? prefs.radius;
  const {stores} = await locate(db,zip,radius);
  const ids = stores.map(s=>s.store), scope = JSON.stringify(ids);
  const now = Date.now();
  const [items,targets,waiting] = (await db.batch([
    q(db,`SELECT p.sku,p.internet FROM products p ORDER BY p.priority DESC, p.valid DESC, p.sku LIMIT 100001`),
    q(db,`WITH targets AS (
      SELECT sku, 10 AS rank, at FROM watchlists WHERE store IN (SELECT value FROM json_each(?))
      UNION ALL SELECT sku, 9, at FROM discovery_history WHERE kind IN ('catalog','mapping') AND at>=?
      UNION ALL SELECT sku, 8, webAt FROM products WHERE webAt>=?
      UNION ALL SELECT sku, CASE WHEN local=1 THEN 7 WHEN flag=1 AND qty>0 AND stockAt>=? THEN 6
        WHEN local>0 AND local*10<=base THEN 5 WHEN flag=1 AND aisle IS NOT NULL THEN 4
        WHEN local>0 AND local*4<=base THEN 3 WHEN flag=1 THEN 2 ELSE 1 END, at
      FROM store_products WHERE store IN (SELECT value FROM json_each(?)) AND issue IS NULL
        AND at BETWEEN ? AND ? AND (flag=1 OR local=1 OR (local>0 AND local*4<=base) OR (status='CLEARANCE' AND local IS NULL AND previous>1))
    ) SELECT sku,max(rank) priority,max(at) at FROM targets GROUP BY sku
    ORDER BY priority DESC,at DESC,sku LIMIT 3000`,scope,now-7*DAY,now-7*DAY,now-DAY/2,scope,now-7*DAY,now),
    q(db,"SELECT code FROM discovery_history WHERE kind='pending' AND source='internet' ORDER BY at DESC LIMIT 500"),
  ])).map(x=>x.results);
  notEmpty(items.length<=100000, "Catalog is above the scanner limit");
  return {version:1,zip,radius,stores:stores.map(s=>({id:s.store,name:s.name})),
    catalog:items.map(p=>[p.sku,p.internet]),targets:targets.map(r=>[r.sku,r.priority]),
    pending:waiting.map(r=>r.code)};
}
export async function monitor(db, a) {
  const now = Date.now();
  switch(a.action) {
    case "schedule": return configure(db,a.hours,now);
    case "status": {
      const [last, pulse, recent] = (await db.batch([
        q(db,"SELECT * FROM monitor_runs ORDER BY created DESC,rowid DESC LIMIT 6"),
        q(db,"SELECT lastOk,status FROM data_sources WHERE id='monitor-heartbeat'"),
        q(db,`SELECT h.sku,h.at,h.kind,h.source,p.name,p.internet,p.link
          FROM discovery_history h JOIN products p ON p.sku=h.sku
          WHERE h.kind IN ('catalog','mapping') ORDER BY h.at DESC,h.rowid DESC LIMIT 500`),
      ])).map(r=>r.results);
      return {schedule:await scheduleInfo(db,now),runs:last.map(r=>ready(scopeOf(r),now)),pulse:pulse[0]||null,recent,now};
    }
    case "request": {
      notEmpty(["discovery","watch","deep"].includes(a.mode),"Invalid scan mode");
      const prefs = await config(db);
      notEmpty(a.zip===prefs.zip && a.radius===prefs.radius,"The saved area has changed. Reload the page.");
      const {stores} = await locate(db,prefs.zip,prefs.radius);
      const requested = a.stores == null ? stores.map(s=>s.store) : a.stores;
      notEmpty(Array.isArray(requested) && requested.length && requested.length<=500 &&
        requested.every(id=>stores.some(s=>s.store===id)), "Select stores in your saved ZIP area.");
      const scope = stores.map(s=>s.store).filter(id=>requested.includes(id));
      const id = uuid();
      const r = await one(db,`INSERT INTO monitor_runs(id,created,updated,state,mode,zip,radius,scope)
        SELECT ?,?,?,'waiting',?,?,?,? WHERE NOT EXISTS (
          SELECT 1 FROM monitor_runs WHERE state IN ('waiting','running') AND updated>?)
        RETURNING *`,id,now,now,a.mode,prefs.zip,prefs.radius,JSON.stringify(scope),now-30*MIN);
      notEmpty(r, "A scan is already waiting or in progress.");
      return {run:scopeOf(r)};
    }
    case "cancel": {
      const r=await one(db,"UPDATE monitor_runs SET state='cancelled',updated=? WHERE id=? AND state='waiting' RETURNING *",now,clean(a.id));
      notEmpty(r,"Already claimed or cancelled. Use the extension to pause a running scan.");
      return {run:scopeOf(r)};
    }
    case "poll": {
      const status = a.busy ? "Busy" : "Listening";
      await q(db,`INSERT INTO data_sources(id,name,kind,lastOk,lastTry,status,note)
        VALUES('monitor-heartbeat','PennyTool desktop','connection',?,?,?,'Last check for scan requests. No price observations implied.')
        ON CONFLICT(id) DO UPDATE SET lastOk=excluded.lastOk,lastTry=excluded.lastTry,status=excluded.status`,now,now,status).run();
      if(a.busy) return {run:null};
      const r = await one(db,`UPDATE monitor_runs SET state='running',updated=?,detail='Accepted by PennyTool'
          WHERE id=(SELECT id FROM monitor_runs WHERE state='waiting' AND created>? ORDER BY created LIMIT 1)
          AND state='waiting' RETURNING *`,now,now-30*MIN);
      return {run:scopeOf(r||await claimDue(db,now))};
    }
    case "report": {
      const id=clean(a.id,80);
      notEmpty(/^[a-z0-9-]{4,80}$/.test(id) && modes.includes(a.mode),"Invalid run");
      const previous=await one(db,"SELECT * FROM monitor_runs WHERE id=?",id);
      const state=a.state;
      notEmpty(["running","complete","partial","blocked","failed"].includes(state),"Invalid status");
      const counts=[a.done,a.skus,a.rows,a.discovered].map(x=>x??0);
      notEmpty(counts.every(n=>Number.isSafeInteger(n)&&n>=0&&n<=1e8),"Invalid counts");
      const scope=previous ? JSON.parse(previous.scope) : a.scope;
      notEmpty(Array.isArray(scope)&&scope.length>0&&scope.length<=500&&
        scope.every(s=>typeof s==="string"&&/^\d{4}$/.test(s))&&counts[0]<=scope.length,"Invalid store list");
      if (!previous) {
        notEmpty(/^run-\d+$/.test(id),"No matching scan request");
        const found = await one(db,"SELECT COUNT(*) n FROM stores WHERE store IN (SELECT value FROM json_each(?))",JSON.stringify(scope));
        notEmpty(found.n===scope.length,"Invalid scanner locations");
      } else {
        notEmpty(["running","blocked","partial"].includes(previous.state)&&previous.mode===a.mode&&counts[0]>=previous.done,"Run is closed or progress is invalid");
      }
      if (state==="complete") notEmpty(counts[0]===scope.length && counts[2]>0,"Scan incomplete");
      await q(db,`INSERT INTO monitor_runs(id,created,updated,state,mode,zip,radius,scope,done,skus,rows,discovered,detail)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated,state=excluded.state,
        done=excluded.done,skus=excluded.skus,rows=excluded.rows,discovered=excluded.discovered,detail=excluded.detail
        WHERE monitor_runs.state IN ('running','blocked','partial') AND excluded.done>=monitor_runs.done`,
        id,now,now,state,a.mode,/^\d{5}$/.test(a.zip)?a.zip:"",Number.isInteger(a.radius)?a.radius:0,JSON.stringify(scope),
        ...counts,clean(a.detail,240)).run();
      return {saved:true};
    }
    default: throw Error("Invalid monitor action");
  }
}
