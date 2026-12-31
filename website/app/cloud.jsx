"use client";
import {useEffect,useState} from "react";
import {post,ago,num} from "./common";
import {Radar} from "lucide-react";
export default function Cloud({d,open,reload}){
 const [data,set]=useState(null),[busy,lock]=useState(false),[error,fail]=useState(""),[limit,more]=useState(8);
 useEffect(()=>{let live=true;const read=()=>post("cloud-status").then(x=>{if(live)set(x)}).catch(e=>{if(live)fail(e.message)});
 read();const timer=setInterval(()=>{if(!document.hidden)read()},60000);
 return()=>{live=false;clearInterval(timer)}},[]);
 async function scan(){
  lock(true);fail("");
  try{const s=await post("cloud-scan");set(s);if(s.cooldown)fail("A scan started in the last 15 minutes. Check back shortly.");else await reload()}
  catch(e){fail(e.message)}finally{lock(false)}
 }
 const r=data?.latest;
 return <section className="panel pad stack">
  <div className="between wrap"><h2>Cloud discovery</h2><button className="primary" disabled={busy} onClick={scan}><Radar/>{busy?"Checking sources…":"Scan now"}</button></div>
  <p>Hourly checks · Saved ZIP {d.settings.zip} · {d.settings.radius} mi · {d.stores.length} nearby stores. Each scan requests a rotating sample of up to 12 products per store, up to 20 stores per run.</p>
  {error&&<p role="alert" className="warn">{error}</p>}
  {r?<><small>Last attempt · {ago(r.at)} · ZIP {r.zip} · {r.radius} miles · {r.attempted??r.checked} stores attempted</small>
   <div className="fields">{[["Stores with new direct data",r.checked+" / "+r.stores],["New observations",num(r.rows)],["Exact $0.01 · 24h at scan",r.exact==null?"—":num(r.exact)],["New scan flags",num(r.flags)]].map(([k,v])=><div key={k}><small>{k}</small><strong>{v}</strong></div>)}</div>
   {r.feedConfigured!=null&&<small>{r.feedConfigured?"Backup feed · "+num(r.feedRows||0)+" new observations":"No backup store price feed connected"}</small>}
   {r.hold>Date.now()&&<p className="warn">Store lookup paused until {new Date(r.hold).toLocaleString()}.</p>}
   {r.issues.map(x=><p className="warn" key={x}>{x}</p>)}
   {!r.rows&&<p>No new local observations from this scan. Local availability is unknown. Saved prices and national reports may still be visible.</p>}</>:<small>{data?"No cloud scan recorded yet.":"Checking sources…"}</small>}
  <div className="between wrap"><h3>National penny reports</h3><a href="https://pennypinchinmom.com/home-depot-penny-list/" target="_blank" rel="noreferrer">Source</a></div>
  <small>These reports do not establish local price or stock. Select a SKU to review a matching local signal from the past 24 hours, or check the nearest store.</small>
  {data?.leads.slice(0,limit).map(v=><button key={v.sku} className="line left" disabled={!d.stores.length} onClick={()=>open(v.sku,v.matchedStore||d.stores[0].store)}><span className="grow">{v.name||"Store SKU "+v.sku}<small>{v.matchedStore?"Local signal #"+v.matchedStore+" · ":""}SKU {v.sku} · Reported {new Date(v.at).toISOString().slice(0,10)}</small></span></button>)}
  {data&&!data.leads.length&&<small>No dated reports imported yet.</small>}
  {limit<data?.leads.length&&<button className="text" onClick={()=>more(limit+12)}>Show more</button>}
 </section>
}
