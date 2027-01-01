// Run from the website root using node --import tsx tests/scan-dashboard.mjs.
import {strict as assert} from 'node:assert';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {Panel} from "../app/radar.jsx";
import {CloudResults} from '../app/cloud.jsx';
import {connect} from './sqlite.mjs';
import {handle} from '../worker/api.mjs';
import {productRows} from '../worker/cloud.mjs';
const DB=connect(),sql=DB.sqlite;
const page=data=>renderToStaticMarkup(createElement(CloudResults,{data}));
if(process.argv.includes('--read-only')){
  let response='';
  for await(const data of process.stdin)response+=data;
  const status=JSON.parse(response);
  if(status.mode==="owner"){
    const output=renderToStaticMarkup(createElement(Panel,{data:status}));
    for(const r of status.page.rows)assert(output.includes(r.sku));
    assert(output.includes("What to recheck"));
    console.log("Rendered owner scope",status.area.count,"stores",status.page.rows.length,"cards");
    sql.close();
    process.exit(0);
  }
  const view=page(status);
  for(const row of status.community.reports.slice(0,6)){
    assert(view.includes(row.store));
    assert(view.includes(row.sku));
  }
  assert(view.includes("Shopper sightings"));
  console.log("Rendered",status.community.reports.length,"store reports,",
    status.coverage.exact.length,"current exact prices and",status.leads.length,"national leads.");
  sql.close();
  process.exit(0);
}

async function post(route,body={}){
  const req=new Request('https://local.invalid/api/'+route,{method:'POST',headers:{'Content-Type':'application/json','X-MAC':'v8'},body:JSON.stringify(body)});
  const res=await handle(req,{DB,PENNYSCOPE_SOURCE_MODE:"authorized-external",MAC_FEED_URL:'https://prices.invalid/feed'});
  const data=await res.json();
  assert.equal(res.status,200,data.error);
  return data;
}
while(!(await post('bootstrap')).ready){}
const sku='1000012345',internet='323123456',store='3844';
const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York'}).format(Date.now());
const label=new Date(day).toLocaleDateString('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
const product={itemId:internet,identifiers:{storeSkuNumber:sku},pricing:{value:15,clearance:{value:.01}},fulfillment:{fulfillmentOptions:[{type:'pickup',services:[{locations:[{isAnchor:true,locationId:'3813'}]}]}]}};
assert.equal(productRows([product],[{sku,internet}],store,new Date().toISOString()).length,0);
const clock=Date.now();
let price=12,step=0;
globalThis.fetch=async(url,options)=>{
  url=String(url);
  assert.equal(options.redirect,'error');
  if(url.endsWith('items.json'))return Response.json([{sku,lastSeenAt:day,states:{OH:1},name:'Scanner fixture',internetNumber:internet}]);
  if(url.endsWith('/item/'+sku+'/'))return new Response('SKU 1000-012-345 <h2>Penny Recon reader reports</h2>Rang $0.01 — Milford, Ohio (store 3844), '+label);
  if(url==='https://prices.invalid/feed')return Response.json({rows:[{sku:"1000012398",name:"Local price test",store,observedAt:new Date(clock-5000+step*1000).toISOString(),localPrice:price,regularPrice:30,source:"Price fixture"}]});
  if(url.includes("pennypinchinmom"))return new Response('',{status:503});
  return Response.json({data:null,error:[{message:'Generic Errors API errors'}]},{status:206});
};
const scan=()=>{
  sql.exec("DELETE FROM preferences WHERE key='cloudLookupLock'");
  step++;
  return post("cloud-scan");
};
const first=await scan();
assert.equal(first.community.reports[0].today,true);
assert.equal(first.coverage.exact.length,0);
assert(page(first).includes("Milford #3844"));
assert(page(first).includes("Today"));
price=.01;
const second=await scan();
assert.equal(second.coverage.exact.length,1);
assert(page(second).includes("$0.01 · Local price"));
assert.equal(second.coverage.exact[0].sku,"1000012398");
await scan();
const notes=(await post('snapshot')).notes;
assert.equal(notes.filter(x=>x.id.startsWith("reader-alert-")).length,1);
assert.equal(notes.filter(x=>x.sku==="1000012398"&&x.message.startsWith("$0.01 reported")).length,1);
await post("settings",{zip:"10001",radius:50});
const far=await post('cloud-status');
assert.equal(far.community.reports.length,0);
assert.equal(far.coverage.exact.length,0);
assert(!page(far).includes("Milford #3844"));
await post("settings",{zip:"45150",radius:50});
price=8;
const final=await scan();
assert.equal(final.coverage.exact.length,0);
assert(!page(final).includes("$0.01 · Local price"));
assert(page(final).includes("Milford #3844"));
sql.close();
console.log("Dashboard, location switching, wrong store, price drops, alerts and withdrawals passed");
