// Penny Recon publishes an index of SKUs with state totals. Only an individual
// reader's dated report with a store number can become a local lead.
import { all, one, q, put, ingest, locate, config } from "./store.mjs";
import { clean, idOK, listing, DAY } from "../lib/engine.mjs";

const origin = "https://www.pennyrecon.com";
const itemUrl = sku => origin + "/item/" + sku + "/";
const windowDays = 30;
const maxPages = 6;
const usStates = "Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|District of Columbia|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming|Puerto Rico|Virgin Islands|Guam".split("|");
const codes = "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY PR VI GU".split(" ");
const regions = new Map(usStates.map((s,i)=>[codes[i],s]));
const easternDay = now => new Intl.DateTimeFormat("sv-SE",{timeZone:"America/New_York"}).format(now);
const month = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const dateKey = at => new Date(at).toISOString().slice(0,10);
const onlyDay = s => /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) && dateKey(Date.parse(s))===s;
const validSku = s => idOK(s) && !/^0+$/.test(s);

export function indexRows(index, now=Date.now()){
  if(!Array.isArray(index))throw Error("Unrecognized SKU list");
  const rows=new Map(), conflicts=new Set();
  for(const x of index){
    const sku=clean(x?.sku), day=String(x?.lastSeenAt||"").slice(0,10);
    if(!validSku(sku)||!onlyDay(day)||Date.parse(day)>now||Date.parse(day)<now-(windowDays+1)*DAY)continue;
    const itemId=clean(x.internetNumber);
    if(itemId&&(!/^\d{9}$/.test(itemId)||(x.hdUrl&&listing(x.hdUrl)!==itemId)))continue;
    const states=Object.keys(x.states||{}).filter(k=>regions.has(k)&&Number(x.states[k])>0);
    const previous=rows.get(sku);
    if(previous&&previous.itemId!==itemId)conflicts.add(sku);
    if(!previous||day>previous.day)rows.set(sku,{sku,day,states,itemId,
      name:clean(x.name),brand:clean(x.brand,70),model:clean(x.modelNumber,70),source:itemUrl(sku)});
  }
  for(const sku of conflicts)rows.delete(sku);
  return [...rows.values()].sort((a,b)=>b.day.localeCompare(a.day)||a.sku.localeCompare(b.sku));
}

function toText(html){
  return html.replace(/<!--[\s\S]*?-->/g," ").replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1>/gi," ")
    .replace(/<[^>]{1,2000}>/g," ").replace(/&(?:nbsp|#160|#xA0);/gi," ")
    .replace(/&(?:mdash|ndash|#821[12]|#x201[34]);/gi,"—").replace(/&#(?:36|x24);/gi,"$")
    .replace(/\s+/g," ").trim();
}
export function parseReports(html,sku,stores,now=Date.now()){
  if(!idOK(sku))throw Error("Invalid product");
  const text=toText(html);
  const shown=text.match(/\bSKU\s*[:#]?\s*(\d{4}-?\d{3}-?\d{3}|\d{3}-?\d{3})\b/i)?.[1];
  if(shown?.replaceAll("-","")!==sku)throw Error("Product identity unavailable");
  const block=text.split(/Penny Recon reader reports/i)[1]?.split(/Reported in |Scanned this one\?|Related items/i)[0]||"";
  const area=new Map(stores.map(s=>[s.store,s]));
  const found=[];
  for(const m of block.matchAll(/\b(Rang\s+\$0\.01|Full price|Clearance\s+\$[0-9,]+\.\d\d)\s*[—–-]\s*([^()]{1,100}?)\s*\(store\s*#?(\d{3,4})\)\s*,\s*([A-Z][a-z]{2}) (\d{1,2}), (20\d\d)\b/gi)){
    const store=m[3].padStart(4,"0"), match=area.get(store);
    if(!match)continue;
    const state=m[2].split(",").pop().trim().toLowerCase();
    if(![match.state,regions.get(match.state)].some(s=>s&&s.toLowerCase()===state))continue;
    const mm=month.findIndex(x=>x.toLowerCase()===m[4].toLowerCase())+1;
    const day=m[6]+"-"+String(mm).padStart(2,"0")+"-"+m[5].padStart(2,"0");
    if(!onlyDay(day)||day>easternDay(now)||Date.parse(day)<Date.parse(easternDay(now))-windowDays*DAY)continue;
    const penny=/^rang/i.test(m[1]);
    const cents=penny?1:/^full/i.test(m[1])?null:Number(m[1].split("$")[1].replace(/[,.]/g,""));
    if(!penny&&cents!==null&&(!Number.isSafeInteger(cents)||cents<=1||cents>1e8))continue;
    const outcome=penny?"penny":cents==null?"full":"clearance";
    const id=["reader",sku,store,day,outcome,cents].join("-");
    found.push({id,sku,kind:"reader",code:store,at:Date.parse(day),source:itemUrl(sku),
      payload:JSON.stringify({day,outcome,cents})});
  }
  return [...new Map(found.map(r=>[r.id,r])).values()];
}

async function loadPublic(url,max,deadline){
  const timeout=Math.min(6000,deadline-Date.now());
  if(timeout<200)throw Error("Time limit");
  const response=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(timeout)});
  if(response.status!==200)throw Error("HTTP "+response.status);
  if(Number(response.headers.get("content-length"))>max)throw Error("Page too large");
  const reader=response.body?.getReader();
  if(!reader)throw Error("Empty response");
  const decode=new TextDecoder();
  let total=0,content="";
  while(true){
    const {value,done}=await reader.read();
    if(done)break;
    total+=value.byteLength;
    if(total>max){await reader.cancel();throw Error("Page too large")}
    content+=decode.decode(value,{stream:true});
  }
  return content+decode.decode();
}

const metadata=async db=>JSON.parse((await one(db,"SELECT value FROM preferences WHERE key='readerReport'"))?.value||"null");
export async function nearbyReports(db,stores,now=Date.now()){
  const ids=JSON.stringify(stores.map(s=>s.store)), today=easternDay(now);
  const results=await all(db,`WITH reports AS (
    SELECT h.sku,h.code store,h.at,h.source,h.payload,
      row_number() OVER (PARTITION BY h.code,h.sku ORDER BY h.at DESC,
        (json_extract(CASE WHEN json_valid(h.payload) THEN h.payload END,'$.outcome')='penny') ASC,h.rowid DESC) rn,
      max(json_extract(CASE WHEN json_valid(h.payload) THEN h.payload END,'$.outcome')='penny') OVER (PARTITION BY h.code,h.sku) priorPenny
    FROM discovery_history h WHERE h.kind='reader' AND h.at BETWEEN ? AND ?
      AND h.code IN (SELECT value FROM json_each(?))
  )
  SELECT r.*,p.name,p.internet,s.name storeName,s.state,
    a.at observedAt,a.local,a.issue,a.flag,a.aisle,a.bay,a.locationAt,
    (SELECT v.outcome FROM verifications v WHERE v.store=r.store AND v.sku=r.sku
      AND v.at>=r.at AND v.outcome IN ('wrong','other','cent','bought','out','removed')
      ORDER BY v.at DESC,v.rowid DESC LIMIT 1) AS checkResult
  FROM reports r JOIN products p ON p.sku=r.sku JOIN stores s ON s.store=r.store
  LEFT JOIN store_products a ON a.store=r.store AND a.sku=r.sku
  WHERE r.rn=1 ORDER BY r.at DESC,r.sku,r.store`, Date.parse(today)-windowDays*DAY, Date.parse(today),ids);
  return results.map(r=>{
    const {day,cents,outcome}=JSON.parse(r.payload);
    const challenged=!!r.priorPenny&&(outcome!=="penny"||["wrong","other","out","removed"].includes(r.checkResult)||
      (r.observedAt>=r.at&&(r.local>1||!!r.issue)));
    return {sku:r.sku,store:r.store,storeName:r.storeName,state:r.state,name:r.name,
      source:r.source,day,cents,outcome,challenged,today:day===today,
      aisle:r.locationAt>=now-DAY?r.aisle:null,bay:r.locationAt>=now-DAY?r.bay:null};
  });
}

export async function communityStatus(db,stores,now=Date.now()){
  return {run:await metadata(db),reports:await nearbyReports(db,stores,now),today:easternDay(now)};
}
const safeError=e=>/^(HTTP \d+|Time limit|Page too large|Product identity unavailable|Empty response|Unrecognized SKU list|No recent records)$/.test(e.message)?e.message:"Source temporarily unavailable";

export async function syncCommunity(db){
  const prefs=await config(db),{stores}=await locate(db,prefs.zip,prefs.radius);
  const now=Date.now(),deadline=now+18000;
  const lock=await one(db,`INSERT INTO preferences(key,value) VALUES('readerLock',?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE CAST(value AS INTEGER)<=? RETURNING value`,String(now+50*60000),now);
  if(!lock)return {...await communityStatus(db,stores),cooldown:true};
  const run={at:now,zip:prefs.zip,radius:prefs.radius,added:0,mapped:0,checked:0,found:0,alerts:0,issues:[]};
  try{
    const list=indexRows(JSON.parse(await loadPublic(origin+"/data/items.json",4000000,deadline)),now);
    if(!list.length)throw Error("No recent records");
    run.indexed=list.length;
    const states=new Set(stores.map(s=>s.state));
    const nearby=row=>row.states.some(s=>states.has(s));
    const known=await all(db,`SELECT p.sku,p.internet,h.at lastSeen,json_extract(CASE WHEN json_valid(h.payload) THEN h.payload END,'$.checked') checked,
      json_extract(CASE WHEN json_valid(h.payload) THEN h.payload END,'$.area') area FROM products p
      LEFT JOIN discovery_history h ON h.id='recon-'||p.sku WHERE p.sku IN (SELECT value FROM json_each(?))`,JSON.stringify(list.map(r=>r.sku)));
    const prior=new Map(known.map(p=>[p.sku,p]));
    const area=prefs.zip+"/"+prefs.radius;
    const fresh=r=>!prior.has(r.sku)||Date.parse(r.day)>Number(prior.get(r.sku).lastSeen);
    const rows=list.filter(fresh).sort((a,b)=>Number(nearby(b))-Number(nearby(a))).slice(0,120);
    const skip=new Set();
    if(rows.length){
      const saved=await ingest(db,rows,"auto",false,"community");
      run.mapped=saved.mapped;
      run.added=saved.added;
      for(const issue of saved.issues)skip.add(rows[issue.line-1]?.sku);
      if(skip.size)run.rejected=skip.size;
    }
    const records=rows.filter(r=>!skip.has(r.sku)).map(r=>({id:"recon-"+r.sku,sku:r.sku,kind:"recon",
      code:r.sku,source:r.source,at:Date.parse(r.day),payload:JSON.stringify({states:r.states})}));
    if(records.length)await put(db,"discovery_history",records,
      "ON CONFLICT(id) DO UPDATE SET at=excluded.at,payload=excluded.payload WHERE excluded.at>discovery_history.at").run();
    const imported=new Set(records.map(r=>r.sku));
    const candidates=list.filter(r=>nearby(r)&&(!fresh(r)||imported.has(r.sku))&&!skip.has(r.sku));
    run.candidates=candidates.length;
    const due=candidates.filter(r=>{
      const last=prior.get(r.sku);
      // Same-day reports can change even if the index's date is unchanged.
      const interval=Date.parse(r.day)>=Date.parse(easternDay(now))-DAY?3*3600000:DAY;
      return fresh(r)||!last?.checked||last.area!==area||now-last.checked>=interval;
    });
    const local=[],visited=[];
    for(const item of due.slice(0,maxPages)){
      if(Date.now()>deadline-500)break;
      try{
        const html=await loadPublic(item.source,900000,deadline);
        const reports=parseReports(html,item.sku,stores,now);
        local.push(...reports);
        visited.push("recon-"+item.sku);
        run.checked++;
      }catch(e){
        run.issues.push(item.sku+" · "+safeError(e));
        if(/HTTP (40[13]|429)|Time limit/.test(e.message)||run.issues.length>=2)break;
      }
    }
    run.found=local.length;
    if(local.length){
      const reports=await put(db,"discovery_history",local).run();
      run.inserted=reports.meta?.changes??reports.changes??0;
    }
    if(visited.length)await q(db,"UPDATE discovery_history SET payload=json_set(payload,'$.checked',?,'$.area',?) WHERE id IN (SELECT value FROM json_each(?))",now,area,JSON.stringify(visited)).run();
    run.queued=due.length-run.checked;
    const current=await nearbyReports(db,stores,now);
    const disputed=current.filter(x=>x.today&&x.challenged).map(x=>"reader-alert-"+x.store+"-"+x.sku+"-"+x.day);
    if(disputed.length)await q(db,"UPDATE notifications SET message=? WHERE id IN (SELECT value FROM json_each(?))","Conflicting price reports · verify in store",JSON.stringify(disputed)).run();
    const previousNotes=new Set((await all(db,"SELECT id FROM notifications WHERE id LIKE 'reader-alert-%' AND at>=?",now-2*DAY)).map(n=>n.id));
    const notes=current.filter(x=>x.today&&x.outcome==="penny"&&!x.challenged).map(x=>({
      id:["reader-alert",x.store,x.sku,x.day].join("-"),store:x.store,sku:x.sku,at:now,
      message:"Shopper reported $0.01 on "+x.day+" · Check price in store"})).filter(n=>!previousNotes.has(n.id));
    if(notes.length){
      const out=await put(db,"notifications",notes).run();
      run.alerts=out.meta?.changes??out.changes??0;
      run.newAlerts=notes.map(n=>({store:n.store,sku:n.sku}));
    }
  }catch(e){run.issues.push(safeError(e))}
  if(run.issues.some(m=>/HTTP (40[13]|429)/.test(m))){
    run.retryAt=now+DAY;
    await q(db,"UPDATE preferences SET value=? WHERE key='readerLock'",String(run.retryAt)).run();
  }
  await q(db,"INSERT INTO preferences(key,value) VALUES('readerReport',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",JSON.stringify(run)).run();
  return communityStatus(db,stores);
}
