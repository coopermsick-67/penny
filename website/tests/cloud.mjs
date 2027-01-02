import {strict as assert} from "node:assert";
import {connect} from "./sqlite.mjs";
import {bootstrap} from "../worker/store.mjs";
import {addNational,cloudScan,productRows} from "../worker/cloud.mjs";
const db=connect();while(!(await bootstrap(db,true)).ready){}
const item={sku:"1000012345",internet:"323123456"};
const product={itemId:item.internet,identifiers:{storeSkuNumber:item.sku},pricing:{value:100,clearance:null},fulfillment:{anchorStoreStatusType:"CLEARANCE",fulfillmentOptions:[{type:"delivery",fulfillable:true}]}};
const [row]=productRows([product],[item],"3844",new Date().toISOString());assert.equal(row.penny,false,"ship-to-home only is not a penny signal");
const onShelf=structuredClone(product);onShelf.fulfillment.fulfillmentOptions.push({type:"pickup",fulfillable:true,services:[{type:"bopis",locations:[{isAnchor:true,locationId:"3844",type:"store",inventory:{quantity:3,isInStock:true}}]}]});
const [shelf]=productRows([onShelf],[item],"3844",new Date().toISOString());assert.equal(shelf.penny,true);assert.equal(shelf.stockQty,3);
assert.equal(row.clearance,null);assert.equal(row.stockQty,null);
assert.equal(productRows([product],[{...item,sku:"111111"}],"3844","").length,0);
assert.equal(await addNational(db,[{sku:item.sku,at:Date.now()-1000},{sku:"12"}]),1);assert.equal(await addNational(db),0);
let n=0;globalThis.fetch=async url=>{if(url.includes("pennyrecon"))return new Response("",{status:503});n++;return new Response("",{status:403})};
const a=await cloudScan(db);assert.equal(a.latest.rows,0);assert.equal(a.latest.next,1);assert.equal(a.leads.length,1);assert.equal(n,1);assert(a.latest.hold>Date.now());assert((await cloudScan(db)).cooldown);assert.equal(n,1);
db.sqlite.close();console.log("Cloud store signal, variant checks, deduplication, hold and cooldown passed");
