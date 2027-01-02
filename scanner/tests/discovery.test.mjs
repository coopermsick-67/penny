import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {collectResults,combinePlan,withinRadius,discoveryQueries,selectTargets} from '../discovery.js';
const storeSku='1000012345',itemId='345000001',other='1000012346',hit={storeSku,itemId,name:"Fixture"};
test("New search matches, variants and collisions",()=>{
 const get=(products,mapped={},term="lights")=>collectResults([{sku:term,products}],mapped).rows;
 assert.equal(get([hit,hit]).length,1);
 assert.equal(get([hit,{...hit,storeSku:other}]).length,0);
 assert.equal(get([hit,{...hit,itemId:"345000002"}]).length,0);
 assert.equal(get([hit],{[other]:itemId}).length,0);
 assert.equal(get([hit],{},"345000002").length,0);
 assert.equal(get([{...hit,storeSku:itemId}]).length,0);
});
test("US ZIPs preserve leading zeros and include the 19th Milford store",()=>{
 const [db,zips]=["stores","zips"].map(f=>JSON.parse(readFileSync(f+".json")));
 for(const [zip,n] of Object.entries({"45150":19,"90210":77,"10001":98,"02108":49,"00901":9,"96913":1,"99501":4})) assert.equal(withinRadius(db,zips[zip],50).length,n);
 assert.equal(withinRadius(db,zips["45150"],50).at(-1).id,"3843");
});
test("Discovery rotates within budget and honors watches",()=>{
 const q=discoveryQueries({cap:6,pending:[itemId]});
 assert.equal(q.keywords.length,6);assert.equal(q.keywords[0],itemId);
 assert.notDeepEqual(q.keywords,discoveryQueries({cap:6,cursor:q.next}).keywords);
 const plan=combinePlan([],{},{version:1,stores:[],zip:"45150",radius:50,catalog:[[storeSku,itemId],[other,"345000002"]],pending:[],targets:[[other,10]]});
 assert.deepEqual(selectTargets({...plan,limit:1,focus:true}).picks,[other]);
});
