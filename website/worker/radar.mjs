// Price evidence and leads have separate queries. The ranking never writes prices.
import { q, put, config, locate, recentPrices, notEmpty } from "./store.mjs";
import { DAY, H, FLOOR_SQL, clean, isFloor, floorText } from "../lib/engine.mjs";

const windowDays = 7;
const scopeSql = `WITH area AS (
  SELECT value store FROM json_each(?)
), bounds AS (SELECT ? AS t, ? AS fresh, ? AS oldest, ? AS stockTime),
checks AS (
  SELECT v.store,v.sku,v.outcome,v.at,
    row_number() OVER(PARTITION BY v.store,v.sku ORDER BY v.at DESC,v.rowid DESC) rn
  FROM verifications v JOIN area USING(store) CROSS JOIN bounds b
  WHERE v.at BETWEEN b.oldest AND b.t AND v.outcome IN
    ('cent','bought','other','wrong','miss','out','removed','blocked','found','aisle')
), base AS (
  SELECT a.store,a.sku,a.at,a.local,a.base,a.flag,a.drops,a.previous,
    a.at>=b.fresh AS fresh,
    CASE WHEN a.locationAt BETWEEN b.oldest AND b.t AND coalesce(c.outcome,'')!='aisle' THEN a.aisle END aisle,
    CASE WHEN a.locationAt BETWEEN b.oldest AND b.t AND coalesce(c.outcome,'')!='aisle' THEN a.bay END bay,
    CASE WHEN a.stockAt BETWEEN b.stockTime AND b.t THEN
      CASE WHEN a.stock IN ('out_of_stock','unavailable') THEN 0 ELSE a.qty END END qty,
    a.status='CLEARANCE' AND a.local IS NULL AND a.previous>1 AND EXISTS(
      SELECT 1 FROM price_observations h WHERE h.store=a.store AND h.sku=a.sku
      AND h.at BETWEEN b.t-30*86400000 AND a.at-1 AND h.local=a.previous
      AND h.trust IN ('local','scanner','import') AND h.base>h.local
    ) AS removed,
    a.local>${FLOOR_SQL("a.store")} AND a.local*4<=a.base AS deep, a.local>${FLOOR_SQL("a.store")} AND a.local*2<=a.base AS half
  FROM store_products a JOIN area USING(store) CROSS JOIN bounds b
  LEFT JOIN checks c ON c.sku=a.sku AND c.store=a.store AND c.rn=1
  WHERE a.at BETWEEN b.oldest AND b.t AND a.issue IS NULL
    AND coalesce(a.status,'') NOT IN ('REVIEW','AISLEBAY','INACTIVE','DELETED','RECALLED','BLOCKED','DISCONTINUED')
    AND (a.local IS NULL OR a.local>${FLOOR_SQL("a.store")})
    AND (a.flag=1 OR (a.status='CLEARANCE' AND a.local IS NULL) OR (a.local>1 AND a.local*2<=a.base))
    AND NOT EXISTS (SELECT 1 FROM verifications v WHERE v.sku=a.sku AND v.store=a.store
      AND v.at BETWEEN a.at AND b.t AND v.outcome IN ('cent','bought','other','wrong'))
    AND NOT EXISTS (SELECT 1 FROM verifications v WHERE v.sku=a.sku AND v.store=a.store
      AND v.at BETWEEN b.fresh AND b.t AND v.outcome IN ('bought','miss','out','removed','blocked','wrong')
      AND NOT EXISTS (SELECT 1 FROM verifications f WHERE f.sku=v.sku AND f.store=v.store
        AND f.at>v.at AND f.at<=b.t AND f.outcome='found'))
), evidence AS (
  SELECT *, CASE WHEN removed THEN 'removed' WHEN deep THEN 'deep' WHEN half THEN 'sale'
    WHEN flag=1 AND local IS NULL THEN 'flag' END kind
  FROM base
), peers AS (
  SELECT sku, count(*) n, sum(fresh) recent FROM evidence
  WHERE kind IN ('removed','flag') GROUP BY sku
), cents AS (
  SELECT json_extract(value,'$.sku') sku, count(*) n, min(json_extract(value,'$.store')) sample
  FROM json_each(?) GROUP BY sku
), ranked AS (
  SELECT e.*, coalesce(c.n,0) nearbyCents, c.sample,
    coalesce(p.n,0)-(e.kind NOT IN ('deep','sale')) AS peers,
    coalesce(p.recent,0)-(e.kind NOT IN ('deep','sale') AND e.fresh) AS freshPeers,
    CASE WHEN e.kind='removed' THEN 5 WHEN e.kind='flag' THEN 3 ELSE 1 END
    + CASE WHEN c.n>0 THEN 5 ELSE 0 END
    + CASE WHEN e.aisle IS NOT NULL AND e.bay IS NOT NULL THEN 3 ELSE 0 END
    + CASE WHEN e.qty>0 THEN 4 WHEN e.qty=0 THEN -5 ELSE 0 END
    + min(2,e.drops) + min(2,coalesce(p.recent,0)-(e.kind NOT IN ('deep','sale') AND e.fresh))
    + CASE WHEN e.kind='deep' AND 10*e.local<=e.base THEN 2 ELSE 0 END AS priority
  FROM evidence e LEFT JOIN peers p USING(sku) LEFT JOIN cents c USING(sku)
  WHERE e.kind IS NOT NULL AND (e.kind!='flag' OR c.n>0 OR e.qty>0 OR (e.aisle IS NOT NULL AND e.bay IS NOT NULL)
    OR coalesce(p.n,0)>1)
)`;

const sorts = " ORDER BY fresh DESC, priority DESC, at DESC, store, sku";
const orders = { priority: sorts, recent: " ORDER BY at DESC, store, sku",
  discount: " ORDER BY CASE WHEN local>0 AND base>local THEN 1.0*local/base ELSE 2 END, at DESC, store, sku",
  price: " ORDER BY local IS NULL, local, at DESC, store, sku" };
const filters = {
  focus:"kind='removed' OR nearbyCents>0 OR (fresh AND (qty>0 OR (freshPeers>0 AND aisle IS NOT NULL AND bay IS NOT NULL)))",
  all:"1", fresh:"fresh=1", history:"fresh=0", removed:"kind='removed'",
  nearby:"nearbyCents>0 OR peers>0", mapped:"aisle IS NOT NULL AND bay IS NOT NULL",
  deep:"deep=1", half:"half=1", flag:"kind='flag'"
};
function options(stores,args) {
  const kind=args.filter??"focus", store=args.store??"", offset=args.offset??0, sort=args.sort??"priority", term=clean(args.term,90);
  notEmpty(Object.hasOwn(orders,sort)&&typeof sort==="string","Unknown sort order");
  notEmpty(Object.hasOwn(filters,kind)&&typeof kind==="string","Unknown lead filter");
  notEmpty(store===""||stores.some(s=>s.store===store),"Store outside the saved area");
  notEmpty(Number.isSafeInteger(offset)&&offset>=0&&offset<10000000,"Invalid page");
  return {kind,store,offset,sort,term};
}

// SQL performs the store comparison BEFORE the display filter. No network calls.
export async function radar(db,args={},review=false) {
  const now=Date.now(), prefs=await config(db);
  const {stores}=await locate(db,prefs.zip,prefs.radius,null,true);
  const area={zip:prefs.zip,radius:prefs.radius,count:stores.length,first:stores[0]?.store};
  if(args.zip!=null)notEmpty(args.zip===area.zip && args.radius===area.radius,"Search area changed. Refresh the page.");
  const {kind,store,offset,sort,term}=options(stores,args);
  const ids=stores.map(s=>s.store), prices=await recentPrices(db,ids,now);
  const exact=prices.filter(r=>isFloor(r.store,r.cents)).sort((a,b)=>b.observed-a.observed);
  const scope=JSON.stringify(ids), params=[scope,now,now-DAY,now-windowDays*DAY,now-12*H,
    JSON.stringify(exact.map(({sku,store})=>({sku,store})))];
  const limit=6;
  const sql=scopeSql+` SELECT r.*,p.name,p.internet,p.image FROM ranked r JOIN products p USING(sku)
    WHERE (${filters[kind]}) AND (?='' OR store=?)
    AND (?='' OR instr(lower(coalesce(p.name,'')||' '||r.sku||' '||coalesce(p.model,'')||' '||coalesce(p.internet,'')||' '||coalesce(p.upc,'')),lower(?))>0)`+orders[sort]+" LIMIT ? OFFSET ?";
  const queries=[
    q(db,sql,...params,store,store,term,term,limit+1,offset),
    q(db,scopeSql+` SELECT store,count(*) n,sum(fresh) fresh,sum(kind='removed') removed,
      sum(kind='deep') deep,sum(peers>0 OR nearbyCents>0) nearby FROM ranked GROUP BY store`,...params),
    q(db,`SELECT store,count(*) n,max(at) latest FROM store_products
          WHERE store IN (SELECT value FROM json_each(?)) AND at>0 AND at<=? GROUP BY store`,scope,now),
    q(db,"SELECT name,sku FROM products WHERE sku IN (SELECT value FROM json_each(?))",JSON.stringify(exact.map(x=>x.sku))),
    q(db,`SELECT h.sku,p.name,h.at,h.kind,
          (SELECT s.store FROM store_products s JOIN json_each(?) z ON z.value=s.store WHERE s.sku=h.sku
           ORDER BY s.at DESC,z.key LIMIT 1) store FROM discovery_history h JOIN products p USING(sku)
          WHERE h.kind IN ('catalog','mapping') AND h.at BETWEEN ? AND ?
          AND EXISTS(SELECT 1 FROM store_products s WHERE s.sku=h.sku AND s.store IN (SELECT value FROM json_each(?)))
          ORDER BY h.at DESC,h.sku LIMIT 20`,scope,now-windowDays*DAY,now,scope)
  ];
  if(review)queries.push(q(db,scopeSql+` SELECT sku,store,at,kind FROM ranked
    WHERE fresh=1 AND (kind='removed' OR nearbyCents>0) AND coalesce(qty,1)>0`+sorts+" LIMIT 150",...params));
  const [rows,groups,saved,names,newItems,alerts]=(await db.batch(queries)).map(x=>x.results);
  const bySku=new Map(names.map(p=>[p.sku,p.name]));
  const listed=exact.map(r=>({...r,name:bySku.get(r.sku)}));
  const totals={n:0,fresh:0,removed:0,deep:0,nearby:0};
  for(const g of groups)for(const k of Object.keys(totals))totals[k]+=Number(g[k]||0);
  const places=stores.map(({store,name,mi})=>({
    store,name,mi,leads:groups.find(g=>g.store===store)?.n||0,
    saved:saved.find(g=>g.store===store)?.n||0,latest:saved.find(g=>g.store===store)?.latest||null,
    prices:prices.filter(r=>r.store===store).length
  }));
  const coverage={priced:prices.length,stores:new Set(prices.map(r=>r.store)).size,exact:listed};
  const previous=prefs.radarReview, same=previous?.zip===area.zip && previous.radius===area.radius;
  let latest=same?previous:null;
  if(review) {
    const notes=alerts.map(r=>({id:["radar",r.store,r.sku,r.kind,r.at].join("-"),store:r.store,sku:r.sku,at:now,
      message:r.kind==="removed"?"Clearance amount disappeared · recheck price":floorText(r.store)+" nearby · this store needs a check"}));
    latest={...area,at:now,reviewed:saved.reduce((n,s)=>n+s.n,0),withHistory:saved.length,
      leads:totals.n,fresh:totals.fresh,exact:listed.length,priced:coverage.priced};
    const ops=[];
    for(let i=0;i<notes.length;i+=80)ops.push(put(db,"notifications",notes.slice(i,i+80)));
    ops.push(q(db,`INSERT INTO preferences(key,value) VALUES('radarReview',?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE json_extract(preferences.value,'$.at')<=?`,
      JSON.stringify(latest),now));
    const writes=await db.batch(ops);
    latest.newAlerts=writes.slice(0,-1).reduce((n,r)=>n+r.meta.changes,0);
  }
  const blocked=prefs.cloudReport;
  return {mode:"owner",now,area,latest,coverage,places,totals,newItems,
    previousAttempt:blocked?.zip===area.zip && blocked.radius===area.radius?
      {at:blocked.at,issues:blocked.issues||[],checked:blocked.checked}:null,
    page:{store,filter:kind,sort,term,offset,next:rows.length>limit?offset+limit:null,rows:rows.slice(0,limit)}};
}
