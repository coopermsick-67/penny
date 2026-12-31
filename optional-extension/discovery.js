// No network in this module. Search results carry two different identifiers.
export const skuOK = s => /^(?:\d{6}|\d{10})$/.test(s) && !/^0+$/.test(s);
export const itemOK = i => /^\d{9}$/.test(i) && !/^0+$/.test(i);
export const validPair = (sku,id) => skuOK(sku) && itemOK(id);
export const THEMES = [
  "clearance lighting", "clearance bathroom faucets", "clearance tools", "clearance flooring",
  "outdoor solar lights", "clearance ceiling fans", "patio furniture clearance", "clearance kitchen faucets",
  "bathroom vanities clearance", "clearance power tools", "clearance chandeliers", "clearance rugs",
  "door locks clearance", "clearance garden tools", "clearance storage", "clearance outdoor lighting",
  "closeout tile", "bath accessories clearance", "clearance air filters", "tool combo kits",
  "clearance wall sconces", "landscape lighting kits", "holiday gift tools", "clearance light bulbs",
  "outdoor power equipment clearance", "clearance paint", "clearance blinds", "shower head clearance",
  "clearance hardware", "floor lamps clearance", "clearance shelving", "clearance smart home"
];
export function topics(custom=[],month=new Date().getMonth()) {
  const seasonal = month===11 || month<2 ? ["Christmas clearance","holiday lights","artificial Christmas trees","holiday decor"]
    : month<5 ? ["outdoor heaters","snow blowers","holiday storage","garden tools"]
    : month<9 ? ["patio umbrellas","outdoor cushions","grill clearance","pool accessories"]
    : ["Halloween decorations","outdoor holiday lights","lawn mower clearance","portable fans"];
  return [...new Set([...custom,...seasonal,...THEMES])];
}
// Share the existing lookup budget. Themed searches rotate across runs.
export function discoveryQueries({cap,cursor=0,custom=[],pending=[],month}) {
  const themes=topics(custom,month);
  const budget=Math.max(0,Math.trunc(cap));
  const ids=[...new Set(pending.map(String).filter(itemOK))].slice(0,Math.min(12,Math.floor(budget/3)));
  const size=Math.min(budget-ids.length, 6);
  const list=Array.from({length:size},(_,i)=>themes[(cursor+i)%themes.length]);
  return {keywords:[...ids,...list],next:(cursor+size)%themes.length};
}

// A title, UPC, search term or old variant is never an identity match.
export function collectResults(results, mapped, limit=96) {
  const owners=new Map(), bySku=new Map(), byId=new Map(), candidates=new Map();
  for(const [k,v] of Object.entries(mapped)) if(itemOK(v)) owners.set(String(v),k);
  const ambiguous=new Set();
  for(const group of results) {
    if(group.error || group.blocked) continue;
    const term=String(group.sku||"");
    for (const hit of group.products||[]) {
      const sku=String(hit.storeSku??"").trim(),itemId=String(hit.itemId??"").trim();
      if(!validPair(sku,itemId) || (itemOK(term)&&term!==itemId)) continue;
      if(bySku.has(sku)&&bySku.get(sku)!==itemId) ambiguous.add(sku);
      if(byId.has(itemId)&&byId.get(itemId)!==sku){ambiguous.add(sku);ambiguous.add(byId.get(itemId));}
      if((owners.has(itemId)&&owners.get(itemId)!==sku) || (mapped[sku]&&String(mapped[sku])!==itemId)) ambiguous.add(sku);
      bySku.set(sku,itemId); byId.set(itemId,sku);
      const direct=term===sku || term===itemId;
      const priority=direct?2:skuOK(term)?0:1;
      if ((candidates.get(sku)?.priority??-1) >= priority) continue;
      candidates.set(sku,{sku,itemId,name:String(hit.name||"").trim().slice(0,180),priority});
    }
  }
  const rows=[];
  let extras=0;
  for(const item of [...candidates.values()].sort((a,b)=>b.priority-a.priority)){
    if(ambiguous.has(item.sku) || mapped[item.sku]) continue;
    if(item.priority!==2 && extras++>=limit) continue;
    const {sku,itemId,name}=item;
    rows.push({sku,itemId,name,source:"PennyTool product search",link:"https://www.homedepot.com/p/"+itemId});
  }
  return {rows,conflicts:ambiguous.size};
}

export function combinePlan(catalog,mapped,plan) {
  if(!plan || plan.version!==1 || !Array.isArray(plan.catalog) || !Array.isArray(plan.stores) ||
    !Array.isArray(plan.targets) || !Array.isArray(plan.pending) || !/^\d{5}$/.test(plan.zip) ||
    ![5,10,15,25,35,50,75,100].includes(plan.radius) ||
    !plan.stores.every(s=>/^\d{4}$/.test(s.id)) || plan.stores.length>500)
    throw Error("Update your MAC site and sign in.");
  const next={...mapped}, known=new Set(catalog.filter(skuOK));
  const remote=new Map(), blocked=new Set();
  for(const [k,id] of plan.catalog){
    if(!skuOK(k)) continue;
    known.add(k);
    if(!itemOK(id)) continue;
    if(remote.has(id)&&remote.get(id)!==k){blocked.add(k);blocked.add(remote.get(id));}
    if(next[k]&&String(next[k])!==id) blocked.add(k);
    remote.set(id,k);
    next[k]=id;
  }
  for(const [k,id] of Object.entries(next)) if(remote.has(id)&&remote.get(id)!==k) blocked.add(k);
  for(const k of blocked) delete next[k];
  const targets=plan.targets.filter(([k])=>known.has(k)&&!blocked.has(k));
  return {catalog:[...known],mapped:next,targets,blocked};
}
export function selectTargets({catalog,mapped,hot={},targets=[],limit=240,offset=0,focus=false}) {
  const candidates=new Set(catalog);
  const group = [], reserved = [], due = [];
  for(const [sku,rank] of targets){
    if(!candidates.has(sku)) continue;
    if(!mapped[sku]) { if(rank>=8) due.push(sku); continue; }
    if(rank===10) reserved.push(sku);
    else group.push([sku,rank===9?150:rank===8?140:rank*16]);
  }
  for (const [sku,data] of Object.entries(hot))
    if (mapped[sku] && candidates.has(sku)) group.push([sku,data.priority||1]);
  const ranked=[...new Set(group.sort((a,b)=>b[1]-a[1]).map(r=>r[0]))].filter(s=>!reserved.includes(s));
  const capacity=Math.max(0,limit-reserved.length);
  const fixed=ranked.splice(0,Math.floor(capacity*0.65));
  const rest=focus?[...new Set([...ranked,...catalog.filter(s=>mapped[s]&&!fixed.includes(s)&&!reserved.includes(s))])]:ranked;
  const start=rest.length ? offset%rest.length : 0;
  const rotating=rest.slice(start).concat(rest.slice(0,start)).slice(0,capacity-fixed.length);
  const picks=[...new Set([...reserved,...fixed,...rotating])].slice(0,limit);
  return {picks,due,next:rest.length?(start+rotating.length)%rest.length:0};
}

export function withinRadius(stores,point,radius){
  const rad=Math.PI/180;
  return stores.map(({id,name,lat,lon})=>{
    const dlat=(lat-point[0])*rad,dlon=(lon-point[1])*rad;
    const a=Math.sin(dlat/2)**2+Math.cos(lat*rad)*Math.cos(point[0]*rad)*Math.sin(dlon/2)**2;
    return {id,name,mi:7917.5226*Math.asin(Math.sqrt(Math.min(1,a)))};
  }).filter(s=>s.mi<=radius+1e-9).sort((a,b)=>a.mi-b.mi);
}
export async function localStores(zip,radius) {
  if(!/^\d{5}$/.test(zip)||![5,10,15,25,35,50,75,100].includes(radius)) throw Error("Check ZIP and radius");
  const [zips,stores]=await Promise.all(["zips.json","stores.json"].map(f=>fetch(chrome.runtime.getURL(f)).then(r=>r.json())));
  if(!zips[zip]) throw Error("ZIP missing from the directory. Try a nearby residential ZIP.");
  return withinRadius(stores,zips[zip],radius);
}
