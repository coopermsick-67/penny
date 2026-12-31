import {TRACKER_ORIGIN} from "./mac-sync.js";

// Executes only in the exact signed-in private MAC tab, including after navigation.
export async function siteRequestInPage(route,body) {
  if (location.origin!=="https://mac-penny-intelligence-v8.coopdogg67.chatgpt.site" ||
      !["monitor","monitor-plan"].includes(route)) return {ok:false,error:"Wrong site or request."};
  try {
    const res=await fetch("/api/"+route,{method:"POST",credentials:"same-origin",redirect:"error",
      headers:{"Content-Type":"application/json","X-MAC":"v8"},body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
    if(!res.headers.get("content-type")?.includes("json")) throw Error();
    const data=await res.json();
    return res.ok ? {ok:true,data} : {ok:false,error:String(data.error||"Request failed").slice(0,180)};
  }catch{return {ok:false,error:"MAC is unavailable. Sign in to your private site and retry."};}
}

export async function trackerCall(route, body, create=false) {
  const tabs=await chrome.tabs.query({url:TRACKER_ORIGIN+"/*"});
  let tab=tabs.find(t=>t.status==="complete"&&!t.discarded), created=false;
  if (!tab && create && !tabs.length) {
    tab=await chrome.tabs.create({url:TRACKER_ORIGIN+"/",active:false}); created=true;
  } else if(!tab) throw Error("Keep MAC open and signed in for scan requests.");
  try{
    const end=Date.now()+20000;
    do {
      tab=await chrome.tabs.get(tab.id);
      if(tab.status==="complete"&&!tab.discarded) break;
      await new Promise(resolve=>setTimeout(resolve,500));
    }while(Date.now()<end);
    if (tab.status!=="complete"||new URL(tab.url).origin!==TRACKER_ORIGIN)
      throw Error("Open MAC and sign in.");
    const [r]=await chrome.scripting.executeScript({target:{tabId:tab.id},world:"MAIN",func:siteRequestInPage,args:[route,body]});
    if(!r?.result?.ok) throw Error(r?.result?.error||"Sign in to MAC and retry.");
    return r.result.data;
  } finally {
    if(created) {
      const current=await chrome.tabs.get(tab.id).catch(()=>null);
      if(current&&!current.active&&current.url===TRACKER_ORIGIN+"/") await chrome.tabs.remove(tab.id).catch(()=>{});
    }
  }
}
