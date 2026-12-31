// In-memory regressions. Never issue retailer requests or change the hosted DB.
import assert from 'node:assert/strict';
import {connect} from './sqlite.mjs';
import {bootstrap,one} from '../worker/store.mjs';
import {cloudScan,mapNext} from '../worker/cloud.mjs';
import {score} from '../lib/engine.mjs';

const db=connect();
while(!(await bootstrap(db,true)).ready){}
const sql=db.sqlite;
const clock=Date.now();
const ts=new Date(clock).toISOString();
const item={sku:"1000012345",store:"3844",localPrice:0.01,regularPrice:10,observedAt:ts,source:"Test feed"};
const env={MAC_FEED_URL:'https://example.invalid/prices',MAC_FEED_TOKEN:'test-only'};
let requests=0;
globalThis.fetch=async (url,options)=>{
  if(String(url)===env.MAC_FEED_URL){
    assert.equal(options.headers.Authorization,'Bearer test-only');
    assert.equal(options.redirect,'error');
    return Response.json({rows:[item,{...item,store:"9999"},{...item,sku:"1000012346",observedAt:new Date(clock-86401000).toISOString()}]});
  }
  assert(!options.headers?.Authorization);
  if(String(url).includes("pennypinchinmom"))return new Response("",{status:503});
  requests++;
  return Response.json({data:null,error:[{message:"Incomplete response"}]},{status:206});
};
const scan=await cloudScan(db,env);
assert.equal(requests,1);
assert.equal(scan.latest.checked,0);
assert.equal(scan.latest.feedRows,1);
assert.equal(scan.latest.exact,1);
assert(scan.latest.issues.some(x=>x.includes('HTTP 206')&&x.includes("Incomplete response")));
const current=()=>one(db,'SELECT * FROM store_products WHERE sku=? AND store=?',item.sku,item.store);
assert.equal(score(await current()).label,2);
assert.equal(score(await current(),{},clock+25*3600000).label,7);
const alerts=()=>sql.prepare("SELECT COUNT(*) n FROM notifications WHERE sku=? AND message LIKE 'One cent reported%'").get(item.sku).n;
assert.equal(alerts(),1);
assert((await cloudScan(db,env)).cooldown);
const reset=()=>sql.exec("DELETE FROM preferences WHERE key IN ('cloudLookupLock','cloudReport')");
reset();
assert.equal((await cloudScan(db,env)).latest.feedRows,0);
assert.equal(alerts(),1);
reset();
let primaryStore,prices;
globalThis.fetch=async (url,options)=>{
  if(url.includes("pennypinchinmom"))return new Response("",{status:503});
  const {variables,operationName}=JSON.parse(options.body);
  if(operationName==="searchModel"){
    return Response.json({data:{searchModel:{products:[{itemId:"222222222",identifiers:{storeSkuNumber:variables.keyword,productLabel:"Test"}}]}}});
  }
  if(primaryStore)return Response.json({data:{products:[]}});
  primaryStore=variables.storeId;
  prices=variables.itemIds.slice(0,3).map((itemId,i)=>({
    itemId,identifiers:{storeSkuNumber:sql.prepare("SELECT sku FROM products WHERE internet=?").get(itemId).sku},
    pricing:{value:10,clearance:{value:i===2?0.02:0.01}},fulfillment:{anchorStoreStatusType:"CLEARANCE",fulfillmentOptions:[]}
  }));
  return Response.json({data:{products:prices},error:[{path:["products",1,"pricing"],message:"Unavailable"}]},{status:206});
};
const partial=await cloudScan(db);
assert.equal(partial.latest.rows,2);
assert.equal(partial.latest.checked,1);
assert.equal(partial.latest.mapped,1);
const signals=sql.prepare("SELECT sku FROM penny_signals WHERE source='PennyScope store lookup' AND kind='price'").all();
assert.deepEqual(signals.map(x=>x.sku),[prices[0].identifiers.storeSkuNumber]);
assert((await mapNext(db)).cooldown);
reset();
globalThis.fetch=async url=>url.includes("pennypinchinmom")?new Response("",{status:503}):Response.json({data:null,error:[{message:"Access denied"}]},{status:206});
assert((await cloudScan(db)).latest.hold>clock);
sql.close();
console.log("Partial errors, feed failover, source isolation, freshness, duplicate suppression, SKU mapping and access hold passed");
