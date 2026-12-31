import {all,one,q,config,locate,ingest,put} from "./store.mjs";
const listURL="https://pennypinchinmom.com/home-depot-penny-list/";
const H=3600000;
const read=async db=>JSON.parse((await one(db,"SELECT value FROM preferences WHERE key='cloudReport'"))?.value||"null");
export async function cloudStatus(db){
  const latest=await read(db);
  const prefs=await config(db);
  const {stores}=await locate(db,prefs.zip,prefs.radius);
  const ids=JSON.stringify(stores.map(s=>s.store));
  const leads=await all(db,`SELECT h.sku,p.name,h.at,h.source,p.internet,
    (SELECT a.store FROM store_products a WHERE a.sku=h.sku AND a.store IN (SELECT value FROM json_each(?))
    AND a.at BETWEEN ? AND ? AND a.issue IS NULL AND (a.flag=1 OR a.local=1 OR (a.local>0 AND 4*a.local<=a.base))
    ORDER BY (a.local=1) DESC,a.flag DESC,a.at DESC LIMIT 1) AS matchedStore FROM discovery_history h JOIN products p USING(sku)
    WHERE h.kind='national' ORDER BY (matchedStore IS NOT NULL) DESC,h.at DESC,h.rowid DESC LIMIT 80`,ids,Date.now()-24*H,Date.now());
  return {latest,leads};
}
export function parseList(html){
  const t=html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,' ').replace(/<[^>]*>/g,' ').replace(/&nbsp;|&#160;/gi,' ').replace(/\s+/g,' ');
  const found=new Map();
  let date=0;
  for(const m of t.matchAll(/Home Depot Deals for (\d{1,2})\/(\d{1,2})\/(20\d\d)|\bSKU\s*[:#]\s*(\d{4}-?\d{3}-?\d{3}|\d{3}-?\d{3})\b/gi)){
    if(m[1]){date=Date.UTC(+m[3],+m[1]-1,+m[2]);continue}
    const sku=m[4].replaceAll("-","");
    if(date && date<=Date.now() && date>Date.now()-45*24*H && !/^0+$/.test(sku)) found.set(sku,Math.max(date,found.get(sku)||0));
  }
  return [...found].slice(0,100).map(([sku,at])=>({sku,at}));
}
export async function addNational(db,items){
  const rows=items.filter(r=>/^(?:\d{6}|\d{10})$/.test(r.sku)&&Number.isSafeInteger(r.at)&&r.at<=Date.now()&&r.at>Date.now()-45*24*H).slice(0,100);
  if(!rows.length) return 0;
  const result=await ingest(db,rows.map(r=>({sku:r.sku,source:listURL})),"auto",false,"national");
  await put(db,"discovery_history",rows.map(({sku,at})=>({id:"national-"+sku,sku,at,source:listURL,code:sku,kind:"national",payload:"{}"})),
    "ON CONFLICT(id) DO UPDATE SET at=excluded.at WHERE excluded.at>discovery_history.at").run();
  return result.added;
}
export function productRows(products,requested,store,observedAt){
  const known=new Map(requested.map(p=>[p.internet,p.sku]));
  const rows=[];
  for(const p of products){
    const sku=String(p?.identifiers?.storeSkuNumber||""),itemId=String(p?.itemId||"");
    if(!sku||known.get(itemId)!==sku||!p.pricing||!p.fulfillment) continue;
    const price=p.pricing.value,clearance=p.pricing.clearance?.value??null;
    if(!(price>0)&&!(clearance>0))continue;
    const options=p.fulfillment.fulfillmentOptions||[];
    const pickup=options.filter(o=>o?.type==="pickup").flatMap(o=>o.services||[]).flatMap(s=>s?.locations||[])
      .find(l=>l?.isAnchor===true&&String(l.locationId).padStart(4,"0")===store&&!/warehouse|distribution|online|dc/i.test(l.type||""));
    const inv=pickup?.inventory,qty=inv?.quantity;
    const stockQty=Number.isInteger(qty)&&qty>=0&&qty<=250&&!inv.isOutOfStock&&!inv.isUnavailable?qty:null;
    const status=p.fulfillment.anchorStoreStatusType;
    const delivery=options.some(o=>o?.type==="delivery"&&o.fulfillable===true);
    rows.push({sku,itemId,store,name:p.identifiers.productLabel,observedAt,price,clearance,status,
      source:"PennyScope store lookup",stockQty,stockSource:pickup?"pickup_anchor":"unknown",stockLocationId:pickup?store:"",
      availability:inv?.isOutOfStock?"out_of_stock":inv?.isUnavailable?"unavailable":inv?.isInStock?"in_stock":"unknown",
      penny:status==="CLEARANCE"&&clearance==null&&(delivery||stockQty>0),deliveryFulfillable:delivery});
  }
  return rows;
}
export async function cloudScan(db){
  const now=Date.now(),prefs=await config(db);
  const {stores}=await locate(db,prefs.zip,prefs.radius);
  const lock=await one(db,`INSERT INTO preferences(key,value) VALUES('cloudLookupLock',?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE CAST(value AS INTEGER)<=? RETURNING value`,String(now+15*60000),now);
  if(!lock)return {...await cloudStatus(db),cooldown:true};
  const old=await read(db);
  const result={parserV2:true,at:now,zip:prefs.zip,radius:prefs.radius,stores:stores.length,checked:0,rows:0,prices:0,flags:0,added:0,issues:[],cursor:old?.cursor||0,hold:old?.hold||0,listAt:old?.listAt||0};
  if(now-result.listAt>=6*H || !old?.parserV2){
    result.listAt=now;
    try{
      const response=await fetch(listURL,{redirect:"error",signal:AbortSignal.timeout(7000)});
      if(!response.ok)throw Error("HTTP "+response.status);
      const html=await response.text();
      if(html.length>3000000)throw Error("Page too large");
      const items=parseList(html);
      if(!items.length) throw Error("No dated SKUs found");
      result.added=await addNational(db,items);
      result.listCount=items.length;
    }catch(e){result.listError=String(e.message).slice(0,90)}
  }else {result.listCount=old?.listCount;result.listError=old?.listError}
  if(result.listError)result.issues.push("National list · "+result.listError);
  const catalog=await all(db,`SELECT sku,internet FROM products WHERE length(internet)=9 ORDER BY sku`);
  const area=JSON.stringify(stores.map(s=>s.store));
  const priority=await all(db,`SELECT p.sku,p.internet FROM products p JOIN
    (SELECT sku,max(at) stamp FROM (SELECT sku,at FROM watchlists WHERE store IN (select value from json_each(?)) UNION ALL SELECT sku,at FROM discovery_history WHERE kind='national') GROUP BY sku) a USING(sku)
    WHERE length(p.internet)=9 ORDER BY a.stamp DESC,p.sku LIMIT 200`,area);
  const slice=(a,n)=>a.length?Array.from({length:Math.min(a.length,n)},(_,i)=>a[(result.cursor*n+i)%a.length]):[];
  const items=[...new Map([...slice(priority,4),...slice(catalog,priority.length?8:12)].map(x=>[x.sku,x])).values()];
  if(result.hold>now)result.issues.push("Store source paused after access or rate restriction");
  else if(items.length && stores.length){
    const start=old?.zip===prefs.zip && old.radius===prefs.radius ? (old.next||0)%stores.length:0;
    let attempted=0;
    const deadline=Date.now()+16000;
    for(let i=0;i<Math.min(20,stores.length)&&Date.now()<deadline;i++){
      const store=stores[(start+i)%stores.length].store;
      attempted++;
      result.attempted=attempted;
      try{
        const response=await fetch("https://apionline.homedepot.com/federation-gateway/graphql?opname=mediaPriceInventory",{
          method:"POST",headers:{"Content-Type":"application/json","x-experience-name":"general-merchandise"},redirect:"error",signal:AbortSignal.timeout(6000),
          body:JSON.stringify({operationName:"mediaPriceInventory",query:QUERY,variables:{storeId:store,itemIds:items.map(x=>x.internet)}})});
        if([401,403,429].includes(response.status))result.hold=now+24*H;
        if(!response.ok)throw Error("HTTP "+response.status);
        const data=await response.json();
        const products=data.data?.products;
        const errors=data.errors||[];
        const invalid=new Set(errors.filter(e=>e?.path?.[0]==="products" && Number.isInteger(e.path[1])).map(e=>e.path[1]));
        if(!Array.isArray(products)||errors.some(e=>e?.path?.[0]!=="products"||!Number.isInteger(e.path?.[1]))){
          const msg=String(data.errors?.[0]?.message||"");
          if(/forbidden|access denied|unauthori|rate limit|authenticat/i.test(msg)) result.hold=now+24*H;
          const reason=result.hold>now?"Store access unavailable":/cannot query|validat|argument|field/i.test(msg)?"Unsupported product fields":/experience|header/i.test(msg)?"Product source requires client configuration":"No usable inventory response";
          throw Error(reason);
        }
        const rows=productRows(products.filter((p,i)=>!invalid.has(i)),items,store,new Date().toISOString());
        if(invalid.size)result.issues.push("Store #"+store+" · "+invalid.size+" incomplete products excluded");
        if(rows.length){
          const saved=await ingest(db,rows,"auto",false,"cloud");
          const good=rows.filter((r,j)=>!saved.issues.some(x=>x.line===j+1));
          result.rows+=saved.observed;
          result.prices+=good.filter(x=>x.clearance>0).length;
          result.flags+=good.filter(x=>x.penny).length;
        }
        result.checked++;
      }catch(e){result.issues.push("Store #"+store+" · "+String(e.message).slice(0,85));break}
    }
    result.next=(start+attempted)%stores.length;
    if(start+attempted>=stores.length || (!result.checked && !result.hold))result.cursor++;
  }else result.issues.push("No mapped items or stores");
  if(!result.attempted)result.next=old?.next||0;
  await q(db,"INSERT INTO preferences(key,value) VALUES('cloudReport',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",JSON.stringify(result)).run();
  return cloudStatus(db);
}
const QUERY = `query mediaPriceInventory($itemIds:[String!]!,$storeId:String!){products(itemIds:$itemIds){itemId identifiers{productLabel storeSkuNumber} pricing(storeId:$storeId){value clearance{value}} fulfillment(storeId:$storeId){anchorStoreStatusType fulfillmentOptions{type fulfillable}}}}`;
