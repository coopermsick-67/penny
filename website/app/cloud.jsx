"use client";
import React, {useEffect,useRef,useState} from "react";
import {post,ago,num,usd} from "./common";
import {Radar,ExternalLink} from "lucide-react";

function displayDay(day){
  return new Date(day+"T00:00:00Z").toLocaleDateString("en-US",{timeZone:"UTC",month:"short",day:"numeric",year:"numeric"});
}
function Report({report:r,open}){
  const value=r.challenged?"Conflicting reports":r.outcome==="full"?"Full price":usd(r.cents)+" reported";
  return <div className="ps-report">
    <button className="left" onClick={()=>open(r.sku,r.store)}>
      <small className={r.today&&!r.challenged?"green":""}>
        {r.today?"Today":"Earlier"} · {displayDay(r.day)} · {value}
      </small>
      <strong>{r.name||"SKU "+r.sku}</strong>
      <small>{r.storeName} #{r.store} · SKU {r.sku}{r.aisle?" · Aisle "+r.aisle+" / "+(r.bay||"?"):""}</small>
    </button>
    <a href={r.source} rel="noreferrer" target="_blank">Report <ExternalLink size={14}/></a>
  </div>;
}
export default function Cloud({d,open,reload}){
  const [data,set]=useState(null),[busy,lock]=useState(false),[error,fail]=useState(""),[limit,more]=useState(6);
  const request=useRef(0),reloadRef=useRef(reload),scanning=useRef(false),marker=useRef([d.settings.cloudReport?.at,d.settings.readerReport?.at].join("/"));
  useEffect(()=>{reloadRef.current=reload},[reload]);
  useEffect(()=>{
    async function read(){
      if(scanning.current)return;
      const id=++request.current;
      try{
        const next=await post("cloud-status");
        if(id!==request.current)return;
        const key=[next.latest?.at,next.community?.run?.at].join("/");
        set(next);fail("");
        if(key!==marker.current){marker.current=key;await reloadRef.current()}
      }catch(e){if(id===request.current)fail(e.message)}
    }
    function visible(){if(!document.hidden)read()}
    read();
    const timer=setInterval(visible,60000);
    document.addEventListener("visibilitychange",visible);
    return()=>{request.current++;clearInterval(timer);document.removeEventListener("visibilitychange",visible)};
  },[d.settings.zip,d.settings.radius]);
  async function scan(){
    scanning.current=true;lock(true);fail("");
    const id=++request.current;
    try{
      const s=await post("cloud-scan");
      if(id!==request.current)return;
      marker.current=[s.latest?.at,s.community?.run?.at].join("/");
      set(s);
      if(s.cooldown)fail("Store lookup is cooling down. The latest available results are shown.");
      await reload();
    }catch(e){fail(e.message)}finally{scanning.current=false;lock(false)}
  }
  return <section className="panel pad stack ps-scan" aria-label="PennyScope cloud scanner">
    <div className="between wrap">
      <div><h2>Local penny reports</h2>
        <small>Saved ZIP {d.settings.zip} · {d.settings.radius} mi{data?.area?" · "+data.area.count+" stores":""} · Hourly schedule</small>
      </div>
      <button className="primary" disabled={busy} onClick={scan}><Radar/>{busy?"Checking…":"Scan now"}</button>
    </div>
    {error&&<p role="alert" className="warn">{error}</p>}
    {!data&&<small>Checking sources…</small>}
    {data&&<CloudResults data={data} open={open} limit={limit} more={more}/>}
  </section>
}

export function CloudResults({data,open,limit=6,more}){
  const [now]=useState(()=>Date.now());
  const area=data?.area, c=data?.community, prices=data?.coverage, last=data?.latest;
  const r=last?.zip===area?.zip&&last?.radius===area?.radius?last:null;
  const run=c?.run?.zip===area?.zip&&c?.run?.radius===area?.radius?c?.run:null;
  const reports=c?.reports||[];
  const pennies=reports.filter(x=>x.outcome==="penny"&&!x.challenged);
  const today=pennies.filter(x=>x.today);
  const other=reports.filter(x=>x.outcome!=="penny"||x.challenged);
  return <>
      <div className="fields">
        <div><small>Shopper reports today · ET</small><strong>{run?.indexed?num(today.length):"None"}</strong></div>
        <div><small>Local $0.01 prices · 24h</small><strong>{prices?.priced?num(prices.exact.length):"None"}</strong></div>
        <div><small>Stores with prices · 24h</small><strong>{prices?.stores??0} / {area?.count}</strong></div>
        <div><small>Last store attempt</small><strong>{ago(r?.at)}</strong></div>
      </div>
      {!r?.checked&&<p className="warn">{r?"The last scan received no new data directly from Home Depot.":"No direct scan recorded for this area yet."} {prices?.priced?"The 24-hour counts include saved data.":"Current local pricing is unknown."}</p>}
      {prices?.exact.map(x=><button key={x.store+x.sku} className="line left" onClick={()=>open(x.sku,x.store)}>
        <span><strong className="green">$0.01 · {x.verified?"Register check":"Local price"}</strong> · {x.name||x.sku}
        <small>#{x.store} · SKU {x.sku} · {ago(x.observed)}</small></span></button>)}
      <div>
        <div className="between wrap"><h3>Shopper sightings</h3><a href="https://www.pennyrecon.com/" target="_blank" rel="noreferrer">Penny Recon <ExternalLink size={14}/></a></div>
        <small>Reported at a specific store in the past 30 days. Dates follow the report. Stock and current price are unverified.</small>
        {run?.issues?.length>0&&<small className="warn">Some shopper data was unavailable. See source status below.</small>}
        {pennies.slice(0,limit).map(x=><Report key={x.store+x.sku} report={x} open={open}/>)}
        {pennies.length>limit&&<button className="text" onClick={()=>more(limit+10)}>Show older sightings</button>}
        {!pennies.length&&<p>{run?.indexed?"No matching penny sightings in the reports checked so far.":"Waiting for a shopper report check in this area."}</p>}
        {other.length>0&&<details><summary>Other outcomes and conflicting reports ({other.length})</summary>
          {other.map(x=><Report key={x.store+x.sku} report={x} open={open}/>)}</details>}
      </div>
      <details>
        <summary>Source status and scan coverage</summary>
        {run&&<p>Shopper index · {ago(run.at)} · {num(run.indexed)} recent SKUs · {num(run.checked)} item pages checked · {num(run.queued)} pending · {num(run.mapped)} newly linked IDs · {num(run.rejected)} excluded</p>}
        {r&&<p>Home Depot · {r.attempted??0} stores attempted · {r.checked} with new observations · {r.flags} flags. Up to 12 products per store and 20 stores per scan.</p>}
        {r&&<p>{r.feedConfigured?"Backup feed · "+num(r.feedRows)+" new observations":"No backup store price feed connected."}</p>}
        {r?.hold>now&&<p className="warn">Store lookup paused until {new Date(r.hold).toLocaleString()}.</p>}
        {[...run?.issues||[],...r?.issues||[]].map((x,i)=><p className="warn" key={i}>{x}</p>)}
      </details>
      <details>
        <summary>National leads ({data.leads.length})</summary>
        <p>Check the local price before traveling. A match means the SKU also has a local flag or deep discount from the past day.</p>
        {data.leads.slice(0,limit).map(v=><div className="ps-report" key={v.sku}>
          <button disabled={!area?.first} onClick={()=>open(v.sku,v.matchedStore||area.first)}>
            {v.name||"Store SKU "+v.sku}
            <small>{v.matchedStore?"Local signal #"+v.matchedStore+" · ":""}SKU {v.sku} · {new Date(v.at).toISOString().slice(0,10)}</small>
          </button>
          <a href={v.kind==="recon"?"https://www.pennyrecon.com/item/"+v.sku+"/":"https://pennypinchinmom.com/home-depot-penny-list/"} target="_blank" rel="noreferrer">Source <ExternalLink size={14}/></a>
        </div>)}
        {limit<data.leads.length&&<button className="text" onClick={()=>more(limit+20)}>Show more</button>}
      </details>
  </>;
}
