// Run with node --import tsx tests/radar.mjs. No network or real database.
import assert from "node:assert/strict";
import {createElement} from "react";
import {renderToStaticMarkup} from "react-dom/server";
import {connect} from "./sqlite.mjs";
import {Panel} from "../app/radar.jsx";
import {handle} from "../worker/api.mjs";
import {DAY,H} from "../lib/engine.mjs";
import {readBatches} from "../lib/observations.mjs";
import {labelDraft} from "../lib/label.mjs";
assert.deepEqual(labelDraft("STORE SKU # 1000-444-812 $0.01"),{sku:"1000444812",amount:"0.01"});
assert.deepEqual(labelDraft("SKU 123456 was $75.00 now $1.00"),{sku:"123456",amount:""});
assert.deepEqual(labelDraft("UPC 012345678905 $0.001"),{sku:"",amount:""});
assert.deepEqual(labelDraft("SKU 123456 SKU 567891 $0.00"),{sku:"",amount:""});
const DB=connect(),sql=DB.sqlite,epoch=Date.parse("2027-01-17T02:00:00Z");
let now=epoch,calls=0;
Date.now=()=>now;
globalThis.fetch=async()=>{calls++;throw Error("Unexpected external request")};
async function post(route,body={},code=200) {
  const r=await handle(new Request("https://local.invalid/api/"+route,{method:"POST",
    headers:{"Content-Type":"application/json","X-MAC":"v8"},body:JSON.stringify(body)}),
    {DB,MAC_FEED_URL:"https://unused.invalid"});
  const data=await r.json();
  assert.equal(r.status,code,route+" "+data.error);
  return data;
}
const render=data=>renderToStaticMarkup(createElement(Panel,{data}));
while(!(await post("bootstrap")).ready){}
const area={zip:"45150",radius:50}, store="3844", sku="0000177711", second="3812";
const review=(args={})=>post("cloud-scan",args);
const status=(args={})=>post("cloud-status",args);
const baseline=await review();
assert.equal(baseline.mode,"owner");
assert.equal(baseline.area.count,19);
assert.equal(baseline.totals.n,0);
assert.match(render(baseline),/Current store prices unknown/);
await post("community-scan",{},403);
await post("cloud-list",{items:[]},403);
await post("discover",{},403);
await post("monitor",{action:"request",mode:"deep",...area},403);
assert.equal((await post("monitor",{action:"poll"})).run,null);
assert.equal((await post("snapshot")).feedConfigured,false);
const job=await post("scan",{stores:[store]});
await post("advance",{id:job.id});
await post("cloud-status",{store:"9999"},400);
await post("cloud-status",{filter:"all; DROP TABLE products"},400);
await post("cloud-status",{offset:-1},400);
const check={sku,store,...area,method:"shelf",name:"Owner fixture",amount:"2.50",regular:"50.00",aisle:"18",bay:"004"};
for (const patch of [{sku:"0"},{sku:"000000"},{name:""},{store:"9999"},{amount:"0"},{amount:"0.001"},{regular:"1"},{method:"register"}])
  await post("field-check",{...check,...patch},400);
assert.equal((await post("field-check",check)).added,1);
assert.equal((await status({filter:"deep"})).page.rows[0].local,250);
const iso=(ms=now)=>new Date(ms).toISOString();
const blank={sku,store,observedAt:iso(),price:50,source:"Private test",status:"CLEARANCE"};
const ingest=rows=>post("import",{rows});
now+=2000;
await ingest([{...blank,observedAt:iso()},{...blank,store:second,penny:true,aisle:"6/11",observedAt:iso()},
  {...blank,sku:"0000177720",observedAt:iso()}, // Missing alone is insufficient.
  {...blank,sku:"0000177721",observedAt:iso(),stockQty:0}, // Unanchored.
  {...blank,sku:"0000177722",clearance:0,observedAt:iso()},
  {...blank,sku:"0000177723",penny:true,status:"INACTIVE",aisle:"1/2",observedAt:iso()}]);
let data=await review();
assert.equal(data.totals.n,2);
assert.equal(data.totals.removed,1);
assert.equal(data.latest.newAlerts,1);
assert.equal((await review()).latest.newAlerts,0);
const removed=data.page.rows.find(r=>r.kind==="removed");
assert.equal(removed.previous,250);
assert.equal(removed.peers,1);
assert.equal(removed.local,null);
assert.equal(data.coverage.exact.length,0);
assert.equal((await status({store,filter:"removed"})).page.rows[0].freshPeers,1);
assert.match(render(data),/Price disappeared/);
assert.match(render(data),/Stock unknown/);
assert.equal(data.newItems.find(r=>r.sku===sku).store,store);
now+=2000;
await post("field-check",{...check,method:"register",confirm:true,amount:".01"});
data=await review();
assert.equal(data.coverage.exact.length,1);
assert.equal(data.coverage.exact[0].verified,1);
assert.equal(data.page.rows[0].store,second);
assert.equal(data.page.rows[0].nearbyCents,1);
assert.equal(data.page.rows[0].local,null);
assert.match(render(data),/Register check/);
assert.match(render(data),/\$0.01 at #3844/);
assert.equal((await review()).latest.newAlerts,0);
now+=2000;
await post("field-check",{...check,method:"register",confirm:true,amount:"19.99"});
assert.equal((await status()).coverage.exact.length,0);
now+=2000;
const shelf=await post("field-check",{...check,sku:"0000177733",amount:"0.01"});
assert(!shelf.verified);
assert.match(render(await status()),/register unverified/);
const response={httpStatus:206,store,observedAt:iso(),requested:[{internet:"123451111",sku:"1000001111"},{internet:"123452222",sku:"1000002222"}]};
const products=response.requested.map(it=>({itemId:it.internet,identifiers:{storeSkuNumber:it.sku},pricing:{value:9,clearance:{value:0.01}},fulfillment:{fulfillmentOptions:[]}}));
const generic={...response,body:{data:null,errors:[{message:"Generic Errors API errors"}]}};
const partial={...response,body:{data:{products},errors:[{path:["products",0,"pricing"]}]}};
const fromFile=readBatches([generic,partial]);
assert.equal(fromFile.issues.length,2);
assert.deepEqual(fromFile.rows.map(r=>r.sku),["1000002222"]);
assert.equal(readBatches([{...generic,body:{...generic.body,data:{products}}}]).rows.length,0);
assert.equal(readBatches([{...partial,httpStatus:403}]).rows.length,0);
assert.equal(readBatches([{...partial,observedAt:iso(now+DAY)}]).rows.length,0);
assert.equal(readBatches([{...partial,body:{data:{products}}}]).rows.length,0);
const file="a".repeat(64);
const f={file,part:0,rows:[{...blank,sku:"0000177744",itemId:"999771144",source:"homedepot_graphql_mediaPriceInventory",
  clearance:"0.01",observedAt:iso()},{...blank,sku:"0000177755",source:"Estimate",clearance:0.01},
  {...blank,sku:"0000177766",itemId:"999771166",source:"homedepot_graphql_mediaPriceInventory",regularPrice:0.01},
  {...blank,observedAt:iso(now+DAY)},{}]};
assert.deepEqual((await post("inbox",{file})).processed,[]);
const receipt=await post("inbox",f);
assert.equal(receipt.issues.length,2);
assert.equal(receipt.observed,3);
assert((await post("inbox",f)).duplicate);
assert.deepEqual((await post("inbox",{file})).processed,[0]);
assert.deepEqual((await status()).coverage.exact.map(r=>r.sku).sort(),["0000177733","0000177744"]);
await post("inbox",{file:"../",part:1,rows:[]},400);
now+=2000;
await ingest(Array.from({length:16},(_,i)=>({...blank,sku:"00001778"+String(i).padStart(2,"0"),observedAt:iso(),penny:true,aisle:"3/12"})));
const a=await status({filter:"flag"}),b=await status({filter:"flag",offset:a.page.next});
assert.equal(a.page.rows.length,6);
assert(!a.page.rows.some(x=>b.page.rows.some(y=>x.sku===y.sku)));
await post("verify",{sku:a.page.rows[0].sku,store:a.page.rows[0].store,outcome:"out"});
assert(!(await status({filter:"flag"})).page.rows.some(x=>x.sku===a.page.rows[0].sku));
await post("settings",{zip:"10001",radius:50});
assert.equal((await status()).coverage.exact.length,0);
assert.equal((await status()).latest,null);
await post("cloud-scan",area,400);
await post("settings",area);
now+=DAY+1;
data=await review();
assert.equal(data.coverage.exact.length,0);
assert.equal(data.totals.fresh,0);
assert(data.totals.n>0);
assert.equal(data.latest.newAlerts,0);
now+=7*DAY;
assert.equal((await status()).totals.n,0);
assert.equal(calls,0);
sql.close();
console.log("Radar passed • zero remote requests, 19 stores, field capture, new SKUs, withdrawals, cross-store isolation, alerts, import replay, paging, ZIP changes, expiration and UI.");
