import { communityStatus, syncCommunity } from "./community.mjs";
import {all,one,q,config,locate,ingest,put,recentPrices} from "./store.mjs";
const listURL="https://pennypinchinmom.com/home-depot-penny-list/";
const H=3600000;
const read=async db=>JSON.parse((await one(db,"SELECT value FROM preferences WHERE key='cloudReport'"))?.value||"null");
export async function cloudStatus(db){
  const latest=await read(db);
  const prefs=await config(db);
  const {stores}=await locate(db,prefs.zip,prefs.radius);
  const ids=JSON.stringify(stores.map(s=>s.store));
  const now=Date.now();
  const leads=await all(db,`WITH merged AS (
    SELECT sku,at,source,kind,rowid sortKey,
      row_number() OVER(PARTITION BY sku ORDER BY at DESC,kind DESC) rn
    FROM discovery_history WHERE kind IN ('national','recon') AND at BETWEEN ? AND ?
    ) SELECT h.sku,p.name,h.at,h.source,h.kind,p.internet,
    (SELECT a.store FROM store_products a WHERE a.sku=h.sku AND a.store IN (SELECT value FROM json_each(?))
    AND a.at BETWEEN ? AND ? AND a.issue IS NULL AND (a.flag=1 OR a.local=1 OR (a.local>0 AND 4*a.local<=a.base))
    ORDER BY (a.local=1) DESC,a.flag DESC,a.at DESC LIMIT 1) AS matchedStore FROM merged h JOIN products p USING(sku)
    WHERE h.rn=1 ORDER BY (matchedStore IS NOT NULL) DESC,h.at DESC,h.sortKey DESC LIMIT 150`,now-45*24*H,now,ids,now-24*H,now);
  const prices=await recentPrices(db,stores.map(s=>s.store),now);
  const exact=prices.filter(p=>p.cents===1).sort((a,b)=>b.observed-a.observed);
  const names=new Map((await all(db,"SELECT sku,name FROM products WHERE sku IN (SELECT value FROM json_each(?))",JSON.stringify(exact.map(x=>x.sku)))).map(p=>[p.sku,p.name]));
  return {latest,leads,community:await communityStatus(db,stores,now),
    area:{zip:prefs.zip,radius:prefs.radius,count:stores.length,first:stores[0]?.store},
    coverage:{priced:prices.length,stores:new Set(prices.map(r=>r.store)).size,
      exact:exact.map(r=>({...r,name:names.get(r.sku)}))}};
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
    if(!Array.isArray(options))continue;
    const anchors=options.filter(o=>o?.type==="pickup").flatMap(o=>o.services||[]).flatMap(s=>s?.locations||[])
      .filter(l=>l?.isAnchor===true&&!/warehouse|distribution|online|dc/i.test(l.type||""));
    if(anchors.some(l=>String(l.locationId).padStart(4,"0")!==store))continue;
    const pickup=anchors[0];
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
export async function cloudScan(db,env={}){
  const now=Date.now(),prefs=await config(db);
  const {stores}=await locate(db,prefs.zip,prefs.radius);
  const lock=await one(db,`INSERT INTO preferences(key,value) VALUES('cloudLookupLock',?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE CAST(value AS INTEGER)<=? RETURNING value`,String(now+15*60000),now);
  if(!lock){
    // The independent reader update can be due during a retailer cooldown.
    await syncCommunity(db).catch(()=>null);
    return {...await cloudStatus(db),cooldown:true};
  }
  const old=await read(db);
  const result={parserV2:true,at:now,zip:prefs.zip,radius:prefs.radius,stores:stores.length,checked:0,rows:0,prices:0,exact:0,feedConfigured:!!env.MAC_FEED_URL,flags:0,added:0,issues:[],cursor:old?.cursor||0,hold:old?.hold||0,listAt:old?.listAt||0};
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
    (SELECT sku,max(at) stamp FROM (SELECT sku,at FROM watchlists WHERE store IN (select value from json_each(?)) UNION ALL SELECT sku,at FROM discovery_history WHERE kind IN ('national','recon') OR (kind='reader' AND code IN (SELECT value FROM json_each(?)) AND json_extract(CASE WHEN json_valid(payload) THEN payload END,'$.outcome')='penny')) GROUP BY sku) a USING(sku)
    WHERE length(p.internet)=9 ORDER BY a.stamp DESC,p.sku LIMIT 200`,area,area);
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
        const {products,invalid,partial}=await lookupStore(store,items,result);
        if(partial)result.issues.push("Store #"+store+" · Partial response, using complete records only");
        const rows=productRows(products.filter((p,i)=>!invalid.has(i)),items,store,new Date().toISOString());
        if(invalid.size)result.issues.push("Store #"+store+" · "+invalid.size+" incomplete products excluded");
        if(rows.length){
          const saved=await ingest(db,rows,"auto",false,"cloud");
          const good=rows.filter((r,j)=>!saved.issues.some(x=>x.line===j+1));
          result.rows+=saved.observed;
          result.prices+=good.filter(x=>x.clearance>0).length;
          result.flags+=good.filter(x=>x.penny).length;
          if(saved.observed) result.checked++;
        }else if(!invalid.size){
          result.issues.push("Store #"+store+" · No matching prices returned");
        }
      }catch(e){
        result.issues.push("Store #"+store+" · "+String(e.message).slice(0,180));
        if(result.hold>now||result.stop||result.issues.length>=3)break;
      }
    }
    result.next=(start+attempted)%stores.length;
    if(start+attempted>=stores.length || (!result.checked && !result.hold))result.cursor++;
  }else result.issues.push("No mapped items or stores");
  if(result.checked && !result.hold && !result.stop && Date.now()-now<15000){
    try{const mapping=await mapNext(db);if(mapping.mapped)result.mapped=1;
      if(mapping.http)result.issues.push("SKU lookup unavailable · HTTP "+mapping.http);
      result.hold=Math.max(result.hold,(await read(db))?.hold||0);
    }catch{result.issues.push("SKU lookup unavailable")}
  }
  try{await syncCommunity(db)}catch{result.issues.push("Shopper reports unavailable")}
  if(env.MAC_FEED_URL){
    try{await readFeed(db,env,result,stores)}
    catch{result.issues.push("Backup price feed unavailable or invalid")}
  }
  result.exact=(await recentPrices(db,stores.map(s=>s.store),Date.now())).filter(p=>p.cents===1).length;
  if(!result.attempted)result.next=old?.next||0;
  await q(db,"INSERT INTO preferences(key,value) VALUES('cloudReport',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",JSON.stringify(result)).run();
  return cloudStatus(db);
}
const BASIC = `query mediaPriceInventory($itemIds:[String!]!,$storeId:String!){products(itemIds:$itemIds){itemId identifiers{productLabel storeSkuNumber} pricing(storeId:$storeId){value clearance{value}} fulfillment(storeId:$storeId){anchorStoreStatusType fulfillmentOptions{type fulfillable}}}}`;

const QUERY = `query mediaPriceInventory($itemIds:[String!]!,$storeId:String!){products(itemIds:$itemIds){itemId identifiers{productLabel storeSkuNumber} pricing(storeId:$storeId){value clearance{value}} fulfillment(storeId:$storeId){anchorStoreStatusType fulfillmentOptions{type fulfillable services{type locations{isAnchor locationId type inventory{quantity isInStock isOutOfStock isLimitedQuantity isUnavailable maxAllowedBopisQty} storeName}}}}}}`;
function requestPrices(store,items,query=QUERY){
  return fetch("https://apionline.homedepot.com/federation-gateway/graphql?opname=mediaPriceInventory",{
    method:"POST",headers:{"Content-Type":"application/json","x-experience-name":"general-merchandise"},
    redirect:"error",signal:AbortSignal.timeout(6000),
    body:JSON.stringify({operationName:"mediaPriceInventory",variables:{itemIds:items.map(x=>x.internet),storeId:store},query})});
}
function diagnosis(data){
  const error=errorsOf(data)[0];
  const message=String(error?.message||error?.description||data?.message||(typeof error==="string"?error:"")||"").replace(/https?:\/\/\S+|[A-Za-z0-9._=-]{18,}/g,"…").slice(0,145);
  return {fields:Object.keys(data||{}).slice(0,6),errorFields:Object.keys(error||{}).slice(0,8),code:String(error?.extensions?.code||error?.code||error?.status||"").slice(0,50),message};
}
export async function mapNext(db){
  const now=Date.now(),old=await read(db);
  if(old?.hold>now)return {paused:true};
  const prefs=await config(db),{stores}=await locate(db,prefs.zip,prefs.radius);
  const store=stores[0]?.store;
  if(!store)return {error:"No nearby store"};
  const rows=await all(db,`SELECT p.sku FROM products p LEFT JOIN discovery_history h ON h.sku=p.sku AND h.kind='national'
    WHERE nullif(p.internet,'') IS NULL ORDER BY h.at DESC,p.sku LIMIT 4000`);
  if(!rows.length)return {complete:true};
  const lock=await one(db,`INSERT INTO preferences(key,value) VALUES('mappingLock',?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE CAST(value AS INTEGER)<=? RETURNING value`,String(now+3600000),now);
  if(!lock)return {cooldown:true};
  const pos=await one(db,`INSERT INTO preferences(key,value) VALUES('mappingPosition','0')
    ON CONFLICT(key) DO UPDATE SET value=CAST(value AS INTEGER)+1 RETURNING value`);
  const {sku}=rows[Number(pos.value)%rows.length];
  const query=`query searchModel($keyword:String,$storeId:String,$pageSize:Int,$startIndex:Int,$storefilter:StoreFilter=ALL,$channel:Channel=DESKTOP){searchModel(keyword:$keyword,storeId:$storeId,storefilter:$storefilter,channel:$channel){products(pageSize:$pageSize,startIndex:$startIndex){itemId identifiers{storeSkuNumber productLabel canonicalUrl}}}}`;
  const response=await fetch("https://apionline.homedepot.com/federation-gateway/graphql?opname=searchModel",{
    method:"POST",redirect:"error",signal:AbortSignal.timeout(6000),
    headers:{"Content-Type":"application/json","x-experience-name":"search-desktop"},
    body:JSON.stringify({operationName:"searchModel",variables:{keyword:sku,storeId:store,pageSize:24,startIndex:0,storefilter:"ALL",channel:"DESKTOP"},query})});
  const data=await response.json().catch(()=>null),info=diagnosis(data);
  if([401,403,429].includes(response.status)||/forbidden|access denied|unauthori|rate limit|authenticat/i.test(info.message))
    await q(db,"UPDATE preferences SET value=json_set(value,'$.hold',?) WHERE key='cloudReport'",now+24*H).run();
  const products=data?.data?.searchModel?.products;
  if(!response.ok||response.status===206||errorsOf(data).length||!Array.isArray(products))return {http:response.status};
  const exact=products.filter(x=>String(x?.identifiers?.storeSkuNumber)===sku&&/^\d{9}$/.test(x.itemId));
  if(exact.length!==1)return {sku,mapped:false};
  const item=exact[0];
  const saved=await ingest(db,[{sku,itemId:item.itemId,name:item.identifiers.productLabel,source:"PennyScope SKU lookup"}],"auto",false,"cloud");
  return {sku,mapped:!saved.issues.length};
}

function errorsOf(data){
  return [data?.errors,data?.error].flat().filter(Boolean);
}
async function lookupStore(store,items,result){
  for(const query of [QUERY,BASIC]){
    const response=await requestPrices(store,items,query);
    const data=await response.json().catch(()=>null);
    const {code,message}=diagnosis(data);
    const reason=code+" "+message;
    const errors=errorsOf(data),products=data?.data?.products;
    const globalError=errors.some(e=>e?.path?.[0]!=="products"||!Number.isInteger(e.path[1])||e.path[1]<0||e.path[1]>=products?.length);
    if([401,403,429].includes(response.status)||/forbidden|access denied|unauthori|rate.limit|authenticat|blocked|too many requests/i.test(reason)){
      result.hold=Date.now()+24*H;
      throw Error("Store access restricted (HTTP "+response.status+"). Paused for 24 hours.");
    }
    if(query===QUERY && [200,400].includes(response.status) && /cannot query field|unknown field|validation.failed/i.test(reason))continue;
    if(!response.ok||!Array.isArray(products)||globalError||response.status===206&&!errors.length){
      if(response.status===206||globalError||!response.ok)result.stop=true;
      throw Error(["HTTP "+response.status,code,message||"No usable product data"].filter(Boolean).join(" · "));
    }
    return {products,invalid:new Set(errors.map(e=>e.path[1])),partial:response.status===206};
  }
}
async function readFeed(db,env,result,stores){
  const url=new URL(env.MAC_FEED_URL);
  if(url.protocol!=="https:"||url.username||url.password)throw Error();
  const res=await fetch(url,{headers:env.MAC_FEED_TOKEN?{Authorization:"Bearer "+env.MAC_FEED_TOKEN}:{},redirect:"error",signal:AbortSignal.timeout(8000)});
  result.feedRows=0;
  if(res.status===304)return;
  if(res.status!==200||Number(res.headers.get("content-length"))>4000000)throw Error();
  const bytes=await res.arrayBuffer();
  if(bytes.byteLength>4000000)throw Error();
  const {rows}=JSON.parse(new TextDecoder().decode(bytes));
  if(!Array.isArray(rows)||rows.length>2000)throw Error();
  const area=new Set(stores.map(s=>s.store)),now=Date.now();
  const recent=rows.filter(r=>{
    const at=Date.parse(r?.observedAt);
    return area.has(String(r?.store).padStart(4,"0"))&&r?.sku&&r.source&&Number(r.localPrice)>0&&at<=now&&at>=now-24*H;
  });
  for(let i=0;i<recent.length;i+=80){
    const saved=await ingest(db,recent.slice(i,i+80),"auto",true,"feed");
    result.feedRows+=saved.observed;
    result.rows+=saved.observed;
    result.added+=saved.added;
    if(saved.issues.length)result.issues.push(saved.issues.length+" feed records rejected at offset "+i);
  }
}
