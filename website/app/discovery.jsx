"use client";
import {useEffect,useState,useRef} from "react";
import {post,ago,num} from "./common";
import {Radar,RefreshCcw} from "lucide-react";

export default function Discovery({d,open,reload,gps,area}) {
  const [state,set]=useState(null),[mode,choose]=useState("discovery"),[store,pick]=useState(""),[error,fail]=useState(""),[busy,lock]=useState(false),[limit,more]=useState(10);
  const prev=useRef(null),seq=useRef(0);
  async function refresh(){
    const id=++seq.current;
    try {
      const s=await post("monitor",{action:"status"});
      if (id!==seq.current) return;
      const run=s.runs[0];
      set(s);fail("");
      if(prev.current && prev.current!==run?.updated && ["complete","partial","blocked"].includes(run?.state)) reload();
      prev.current=run?.updated || -1;
    }catch(e){if(id===seq.current)fail(e.message);}
  }
  useEffect(()=>{refresh();const timer=setInterval(()=>{if(!document.hidden)refresh()},15000);return ()=>{clearInterval(timer);seq.current++}},[]);
  const run=state?.runs[0],pulse=state?.pulse,active=["waiting","running"].includes(run?.state);
  async function update(action,hours) {
    lock(true);
    try {
      await post("monitor",{action,hours,id:run?.id,mode,zip:d.settings.zip,radius:d.settings.radius,stores:store?[store]:undefined});
      await refresh();
    }catch(e){fail(e.message)}finally{lock(false)}
  }
  const schedule=state?.schedule,online=pulse&&state.now-pulse.lastOk<150000;
  const recent=state?.recent||[];
  return <section className="panel pad stack">
    <div className="between wrap"><h2>SKU discovery</h2><button className="text" onClick={()=>{refresh();reload()}}><RefreshCcw/> Refresh</button></div>
    <p>{!state?"Checking connection…":pulse && state.now-pulse.lastOk<150000?"Desktop scanner · "+pulse.status+" · "+ago(pulse.lastOk):"Desktop scanner offline · Open this site in Chrome with PennyTool 6.3 enabled and sign in to Home Depot."}</p>
    {schedule&&<div className="stack" aria-label="Continuous scanning">
      <div className="between wrap">
        <h3>Desktop schedule</h3>
        <select aria-label="Automatic discovery interval" disabled={busy} value={schedule.hours} onChange={e=>update("schedule",Number(e.target.value))}>
          <option value="0">Off</option>
          {[1,2,4,6,12].map(h=><option key={h} value={h}>{h===1?"Hourly":"Every "+h+" hours"}</option>)}
        </select>
      </div>
      <p role="status">{!schedule.hours?"Automatic site requests paused":schedule.held?"On hold · Resolve the failed scan in Chrome and resume or run a manual check":!online?"Waiting for desktop scanner":active?"Scan in progress or queued":schedule.due<=state.now?"Due on the next idle check":"Next eligible scan "+new Date(schedule.due).toLocaleString()}</p>
      <small>Discovery covers all stores within {schedule.radius} miles of saved ZIP {schedule.zip}. The interval starts after the last scan finishes. Keep the computer awake and this site open in signed-in Chrome. Desktop schedules run separately.</small>
      <small>Last scanner upload · {schedule.sync?.lastOk?ago(schedule.sync.lastOk)+" · "+schedule.sync.status:"None received from 6.3"} · Check Price coverage for fresh local prices.</small>
    </div>}
    {gps?<button className="secondary" onClick={area}>Save a ZIP before requesting a scan</button>:<div className="row wrap">
      <select aria-label="Scan type" value={mode} onChange={e=>choose(e.target.value)}>
        <option value="discovery">Discover new SKUs</option><option value="watch">Watchlist</option><option value="deep">Full catalog</option>
      </select>
      <select aria-label="Scan location" value={store} onChange={e=>pick(e.target.value)}>
        <option value="">All {d.stores.length} stores · {d.settings.zip}</option>
        {d.stores.map(s=><option key={s.store} value={s.store}>{s.name} #{s.store}</option>)}
      </select>
      <button className="primary" disabled={!state||busy||active||!d.stores.length} onClick={()=>update("request")}><Radar/> Request scan</button>
    </div>}
    <small>Chrome checks for requests every minute while PennyScope is open. Unclaimed requests expire in 30 minutes. Discovery searches for product IDs and checks a rotating selection of mapped items.</small>
    {error&&<p role="alert" className="warn">{error}</p>}
    {run&&<div className="stack" aria-live="polite">
      <div className="between wrap"><b>{run.id.startsWith("auto-")?"Scheduled ":""}{run.mode} · {run.state} · {run.zip||"Manual stores"}</b><small>{ago(run.updated)}</small></div>
      <progress max={run.scope.length} value={run.done}/>
      <p>{run.done}/{run.scope.length} stores · {num(run.rows)} product responses · {run.discovered} new scanner SKUs</p>
      {run.detail&&<small>{run.detail}</small>}
      {run.state==="waiting"&&<button className="secondary self" disabled={busy} onClick={()=>update("cancel")}>Cancel request</button>}
    </div>}
    <details><summary>Recent catalog additions and matches ({recent.length}{recent.length===500?"+":""})</summary>
      <p>These are catalog changes across all stores. Open an item to check local evidence.</p>
      {recent.slice(0,limit).map(r=><button key={r.kind+r.sku} className="line left" disabled={!d.stores.length} onClick={()=>open(r.sku,store||d.stores[0]?.store)}>
        <span className="grow">{r.name||"SKU "+r.sku}<small>{r.kind==="catalog"?"New SKU":"Internet number matched"} · {r.sku} · {ago(r.at)}</small></span>
      </button>)}
      {limit<recent.length&&<button className="text" onClick={()=>more(limit+25)}>Show more</button>}
    </details>
  </section>
}
