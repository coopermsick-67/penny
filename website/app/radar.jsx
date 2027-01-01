"use client";
import React, {useEffect,useRef,useState} from "react";
import {RefreshCw,ChevronRight,Download,MapPin} from "lucide-react";
import {labelDraft} from "../lib/label.mjs";
import {isLowes,plainId,floorText} from "../lib/engine.mjs";
import {post,ago,num,usd,date,download,place,script,Photo} from "./common";

const kinds = {focus:"Priority rechecks",removed:"Price disappeared",fresh:"Observed in 24 hours",
  nearby:"Signals in multiple stores",half:"50%+ off",deep:"75%+ off",flag:"Scanner flags",mapped:"Aisle and bay",
  history:"Older than 24 hours",all:"All leads"};
const names={sale:"Clearance",flag:"Flag only",deep:"Deep markdown",removed:"Price disappeared"};
const stock=x=>x.qty==null?"Stock unknown":x.qty===0?"No pickup stock":x.qty+" for pickup";
function savePage(page) {
  const rows=[["Store","Store SKU","Name","Reason","Observed UTC","Previous USD","Observed USD","Aisle","Bay","Other signals","Other penny prices","Pickup"],
    ...page.rows.map(x=>[x.store,x.sku,x.name,names[x.kind],new Date(x.at).toISOString(),
      x.previous?usd(x.previous):"",x.local?usd(x.local):"",x.aisle,x.bay,x.peers,x.nearbyCents,stock(x)])];
  const quote=v=>'"'+String(v??"").replace(/^(\s*[=+@\-]|[\t\r\n])/,"'$1").replaceAll('"','""')+'"';
  download("PennyScope-rechecks.csv","\ufeff"+rows.map(r=>r.map(quote).join(",")).join("\r\n"),"text/csv;charset=utf-8");
}

export function Entry({data,chosen,done}){
  const [method,select]=useState("shelf"),[busy,lock]=useState(false),[error,fail]=useState("");
  const formRef=useRef(null),[at,pick]=useState(chosen||data.area.first),lowes=isLowes(at),[draft,setDraft]=useState("");
  async function readLabel(file){
    if(!file||busy)return;
    let worker;
    lock(true);fail("");setDraft("");
    try{
      if(file.size>8000000)throw Error("Choose a cropped label below 8 MB.");
      if(!window.Tesseract)await script("/vendor/tesseract.min.js");
      const path=location.origin+"/vendor/";
      worker=await window.Tesseract.createWorker("eng",1,{
        workerPath:path+"worker.min.js",corePath:path+"tesseract-core-lstm.wasm.js",
        langPath:path.slice(0,-1),workerBlobURL:false,cacheMethod:"none",
        errorHandler:()=>fail("Could not read the label. Enter it manually.")
      });
      const result=labelDraft((await worker.recognize(file)).data.text,lowes);
      if(!formRef.current)return;
      if(!result.sku&&!result.amount)throw Error("No unique SKU or price found. Enter both manually.");
      const fields=formRef.current.elements;
      fields.namedItem("sku").value=result.sku;
      fields.namedItem("amount").value=result.amount;
      setDraft("Review the suggested "+(result.sku&&result.amount?"SKU and price":result.sku?"SKU":"price")+" and fill in missing fields.");
    }catch(e){fail(e.message||"Could not read the label. Enter it manually.")}
    finally{await worker?.terminate();lock(false)}
  }
  async function save(event){
    event.preventDefault();
    if(busy)return;
    const form=event.currentTarget, fields=Object.fromEntries(new FormData(form));
    lock(true);fail("");
    try{
      const result=await post("field-check",{...fields,zip:data.area.zip,radius:data.area.radius,
        confirm:fields.confirm==="on",method});
      form.reset();select("shelf");done(result);
    }catch(e){fail(e.message)}finally{lock(false)}
  }
  return <form ref={formRef} className="ps-entry stack" onSubmit={save}>
    <h3>Log a price you just checked</h3>
    {method==="shelf"&&<div>
      <label className="btn">Read a shelf label
        <input hidden type="file" accept="image/png,image/jpeg,image/webp" disabled={busy}
          onChange={e=>{readLabel(e.target.files?.[0]);e.target.value=""}}/>
      </label>
      <small>Use a cropped photo with one SKU and one price. The photo stays on this device.</small>
      {draft&&<p role="status">{draft}</p>}
    </div>}
    <div className="ps-form">
      <label>Store<select required name="store" value={at} onChange={e=>pick(e.target.value)}>
        {data.places.map(s=><option key={s.store} value={s.store}>{place(s)}</option>)}</select></label>
      <label>{lowes?"Lowe's item number":"Store SKU"}<input required name="sku" inputMode="numeric" maxLength={12} placeholder={lowes?"Item # on the tag":"6 or 10 digits"}/></label>
      <label>Product name<input name="name" maxLength={180} placeholder="Required for new SKUs"/></label>
      <label>Price source<select name="method" value={method} disabled={busy} onChange={e=>{
        select(e.target.value);formRef.current.elements.namedItem("amount").value="";setDraft("");
      }}>
        <option value="shelf">Shelf label</option><option value="register">Register or receipt</option></select></label>
      <label>Unit price ($)<input required name="amount" inputMode="decimal" placeholder="Actual unit price"/></label>
      <label>Regular price ($)<input name="regular" inputMode="decimal" placeholder="Optional"/></label>
      <label>Aisle<input name="aisle" maxLength={25} placeholder="Optional"/></label>
      <label>Bay<input name="bay" maxLength={18} placeholder="Optional"/></label>
    </div>
    {method==="shelf"&&draft&&<label className="row"><input type="checkbox" required/>I checked the suggested values against this label.</label>}
    {method==="register"&&<label className="row"><input type="checkbox" required name="confirm"/>
      I checked this exact SKU at this register just now.</label>}
    {error&&<span className="warn" role="alert">{error}</span>}
    <button className="primary self" disabled={busy}>{busy?"Working…":"Save price"}</button>
  </form>;
}

export function Panel({data,open,change,busy}){
  const {area,places,latest,coverage,totals,page,newItems}=data;
  const byId=new Map(places.map(s=>[s.store,s]));
  const address=x=>byId.get(x.store)?.name+" #"+plainId(x.store);
  const archived=data.previousAttempt;
  const [term,type]=useState(page.term||"");
  const registered=coverage.exact.filter(x=>x.verified).length;
  const newest=places.reduce((a,b)=>Math.max(a,b.latest||0),0);
  return <>
    <div className="fields ps-metrics">
      <div><small>Penny prices · 24h</small><strong className={coverage.exact.length?"green":""}>{coverage.priced?num(coverage.exact.length):"None"}</strong></div>
      <div><small>Register penny checks · 24h</small><strong>{num(registered)}</strong></div>
      <div><small>Stores priced · 24h</small><strong>{coverage.stores} / {area.count}</strong></div>
      <div><small>Prices removed · 7d</small><strong>{num(totals.removed)}</strong></div>
    </div>
    <div className="ps-explain">
      <strong>{coverage.priced?num(coverage.priced)+" store prices in the last 24 hours":"Current store prices unknown"}</strong>
      <p>Using your exports and price checks. Live retailer pricing is disconnected.
        {newest?" Latest store observation "+ago(newest)+".":""}</p>
      <small>{latest?"Last review "+ago(latest.at)+" · "+num(latest.reviewed)+" saved pairs across "+latest.withHistory+" of "+area.count+" stores":"No review recorded for this area"}</small>
    </div>
    {coverage.exact.map(x=><button key={x.store+x.sku} className="ps-hit left" onClick={()=>open(x.sku,x.store)}>
      <strong className="green">{floorText(x.store)} · {x.verified?"Register check":"Listed price · register unverified"}</strong>
      <b>{x.name||x.sku}</b><small>{address(x)} · SKU {plainId(x.sku)} · {ago(x.observed)} · Check remaining stock</small>
    </button>)}
    <div className="ps-group">
      <div className="between wrap"><h3>What to recheck</h3>
        <button className="text" disabled={busy||!page.rows.length} onClick={()=>savePage(page)}><Download/> Save page</button>
      </div>
      <p>Ranked by price changes, nearby evidence and shelf location. Every lead needs a local check.</p>
      <form className="ps-search" onSubmit={e=>{e.preventDefault();change({term:term.trim(),offset:0})}}>
        <input type="search" aria-label="Search rechecks" placeholder="Product, SKU or model" maxLength={90} value={term} onChange={e=>{type(e.target.value);if(!e.target.value&&page.term)change({term:"",offset:0})}}/>
        <button className="secondary" disabled={busy}>Search</button>
      </form>
      <div className="ps-filters">
        <select value={page.store} disabled={busy} aria-label="Filter rechecks by store" onChange={e=>change({store:e.target.value,offset:0})}>
          <option value="">All {area.count} stores</option>
          {places.map(s=><option value={s.store} key={s.store}>{place(s)} · {s.mi.toFixed(1)} mi</option>)}</select>
        <select value={page.filter} disabled={busy} aria-label="Filter by evidence" onChange={e=>change({filter:e.target.value,offset:0})}>
          {Object.entries(kinds).map(([key,name])=><option key={key} value={key}>{name}</option>)}</select>
        <select value={page.sort} disabled={busy} aria-label="Sort rechecks" onChange={e=>change({sort:e.target.value,offset:0})}>
          <option value="priority">Priority</option><option value="discount">Biggest discount</option><option value="price">Lowest price</option><option value="recent">Newest</option></select>
      </div>
    </div>
    {!page.rows.length&&<p role="status">No matches in this view. {totals.n?<button className="text" onClick={()=>{type("");change({filter:"all",term:"",store:"",offset:0})}}>Browse all {num(totals.n)} leads</button>:"Add an export or a new store price to get started."}</p>}
    <div className="ps-list">
      {page.rows.map(x=><button key={x.store+x.sku} className="ps-lead left" onClick={()=>open(x.sku,x.store)}>
        <Photo r={x}/><span className="ps-product">
          <small className="ps-type">{names[x.kind]}{x.kind==="removed"?" · was "+usd(x.previous):x.half?" · "+usd(x.local)+" · "+Math.floor(100*(x.base-x.local)/x.base)+"% off":""}
            <span className={x.fresh?"":"muted"}>{x.fresh?"Recent":"Historical"} · {ago(x.at)}</span></small>
          <b>{x.name||"SKU "+plainId(x.sku)}</b>
          <small>{address(x)} · SKU {plainId(x.sku)} · {stock(x)}</small>
          {(x.peers>0||x.nearbyCents>0)&&<small>
            {x.nearbyCents>0?floorText(x.sample)+" at #"+plainId(x.sample)+" in the last day. ":""}
            {x.peers>0?num(x.peers)+" other "+(x.peers===1?"store":"stores")+" flagged or lost a price this week.":""}
          </small>}
        </span>
        <span className="ps-where">
          {x.aisle&&<b><MapPin size={15}/> {x.aisle}{x.bay?" / "+x.bay:""}</b>}
          <small>{byId.get(x.store)?.mi.toFixed(1)} mi</small>
        </span><ChevronRight size={16}/>
      </button>)}
    </div>
    {(page.next!=null||page.offset>0)&&<div className="between">
      <button className="secondary" disabled={busy||!page.offset} onClick={()=>change({offset:Math.max(0,page.offset-6)})}>Previous</button>
      <small>Page {Math.floor(page.offset/6)+1}</small>
      <button className="secondary" disabled={busy||page.next==null} onClick={()=>change({offset:page.next})}>Next</button>
    </div>}
    <details><summary>New SKUs and ID matches · 7 days</summary>
      <p>Up to 20 catalog changes linked to stores in this search area.</p>
      {!newItems.length&&<p>No recent additions with store records.</p>}
      {newItems.map(x=><button key={x.kind+x.sku} className="ps-hit left" onClick={()=>open(x.sku,x.store||area.first)}>
        <b>{x.name||x.sku}</b><small>{x.kind==="catalog"?"New SKU":"ID matched"} · {x.sku} · {ago(x.at)}</small>
      </button>)}
    </details>
    <details><summary>Coverage and source history</summary>
      <p>Priority includes removed markdowns, nearby penny prices or recent leads with pickup or location support. Historical records never count as current prices. Missing inventory stays unknown.</p>
      {archived&&<p>Last direct attempt · {date(archived.at)} · {archived.checked||0} stores returned data. {archived.issues.join(" · ")}</p>}
      {places.map(s=><div className="ps-store" key={s.store}><b>{place(s)}</b>
        <small>{num(s.prices)} prices · 24h · {num(s.leads)} leads · 7d · {s.saved?num(s.saved)+" saved pairs":"No store history"}</small>
      </div>)}
    </details>
  </>;
}

export default function Radar({d,open,reload,upload}){
  const [data,set]=useState(null), [busy,lock]=useState(false), [error,fail]=useState("");
  const controls=useRef({filter:"all",store:"",term:"",sort:"priority",offset:0}),request=useRef(0),pending=useRef(false);
  const zip=d.settings.zip, radius=d.settings.radius, snapshot=d.settings.radarReview?.at;
  async function read(patch={},scan=false,background=false){
    if(background && pending.current)return;
    const id=++request.current, next={...controls.current,...patch};
    pending.current=true;
    if(!background)lock(true);
    fail("");
    try{
      const result=await post(scan?"cloud-scan":"cloud-status",{...next,zip,radius});
      if(id!==request.current)return;
      set(result); controls.current=next;
      if(scan||(result.latest?.at && result.latest.at!==snapshot))await reload();
    }catch(e){if(id===request.current)fail(e.message)}
    finally{if(id===request.current){pending.current=false;lock(false)}}
  }
  useEffect(()=>{
    read();
    function refresh(){if(!document.hidden)read({},false,true)}
    const interval=setInterval(refresh,60000);
    document.addEventListener("visibilitychange",refresh);
    return ()=>{clearInterval(interval);document.removeEventListener("visibilitychange",refresh);request.current++;pending.current=false};
  },[zip,radius,d.observed,d.visits[0]?.id,snapshot]);
  return <section className="panel pad stack ps-scan ps-radar" aria-label="PennyScope price review">
    <div className="between wrap"><div><h2>Local price radar</h2>
      <small>Saved ZIP {zip} · {radius} mi{data?" · "+data.area.count+" stores":""}</small></div>
      <div className="row wrap">
        <button className="secondary" onClick={upload}>Import scans</button>
        <button className="primary" disabled={busy} onClick={()=>read({offset:0},true)}><RefreshCw/>{busy?"Reviewing…":"Review saved prices"}</button>
      </div>
    </div>
    {error&&<p role="alert" className="warn">{error}</p>}
    {data?<Panel data={data} open={open} change={p=>read(p)} busy={busy}/>:!error&&<p>Checking saved observations…</p>}
  </section>;
}
