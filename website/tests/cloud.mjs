import {strict as assert} from "node:assert";
import {connect} from "./sqlite.mjs";
import {bootstrap} from "../worker/store.mjs";
import {cloudScan,parseList,productRows} from "../worker/cloud.mjs";
const db=connect();while(!(await bootstrap(db,true)).ready){}
const date=new Date().toLocaleDateString("en-US",{timeZone:"UTC"});
const html="Home Depot Deals for "+date+" <li>SKU: 1000-012-345</li> SKU: 1000012345 SKU: 123456789";
assert.equal(parseList(html).length,1);
const item={sku:"1000012345",internet:"323123456"};
const product={itemId:item.internet,identifiers:{storeSkuNumber:item.sku},pricing:{value:100,clearance:null},fulfillment:{anchorStoreStatusType:"CLEARANCE",fulfillmentOptions:[{type:"delivery",fulfillable:true}]}};
const [row]=productRows([product],[item],"3844",new Date().toISOString());assert.equal(row.penny,true);assert.equal(row.clearance,null);assert.equal(row.stockQty,null);
assert.equal(productRows([product],[{...item,sku:"111111"}],"3844","").length,0);
let n=0;globalThis.fetch=async url=>{if(url.includes("pennyrecon"))return new Response("",{status:503});n++;return url.includes("pennypinchinmom")?new Response(html):new Response("",{status:403})};
const a=await cloudScan(db);assert.equal(a.latest.rows,0);assert.equal(a.latest.next,1);assert.equal(a.leads.length,1);assert.equal(n,2);assert(a.latest.hold>Date.now());assert((await cloudScan(db)).cooldown);assert.equal(n,2);
db.sqlite.close();console.log("Cloud source parser, variant checks, deduplication, hold and cooldown passed");
