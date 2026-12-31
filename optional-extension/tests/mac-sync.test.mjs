import test from 'node:test';
import assert from 'node:assert/strict';
import { syncRows, transferRows, TRACKER_ORIGIN, uploadBatchInPage } from '../mac-sync.js';
const now = Date.parse('2026-12-31T16:00:00Z');
const valid = {store:'3844',sku:'0000012345',itemId:'123456789',name:'Fixture',price:25,clearance:null,penny:true,status:'CLEARANCE',observedAt:'2026-12-31T15:00:00Z',source:'test',stockSource:'pickup_anchor',stockLocationId:'3844',pickupQty:3,privateNote:'do not send',feedback:'confirmed'};
test('sync uses recent timestamped observations and sends only allowed fields',()=>{
  const [row] = syncRows([valid,{...valid,sku:'0000012346',observedAt:'2026-12-20T00:00:00Z'},{...valid,sku:'0000012347',observedAt:'invalid'}],now-48*3600000,now);
  assert.equal(row.sku,valid.sku); assert.equal(row.observedAt,valid.observedAt); assert.equal(row.stockLocationId,'3844');
  assert.equal(row.privateNote,undefined); assert.equal(row.feedback,undefined);
  assert.equal(TRACKER_ORIGIN,'https://mac-penny-intelligence-v8.coopdogg67.chatgpt.site');
});
test('transfer sends bounded batches and totals successful and rejected rows',async()=>{
  const data=Array.from({length:125},(_,i)=>({...valid,sku:String(1000000000+i)})); const sizes=[];
  const r=await transferRows(data,async batch=>{sizes.push(batch.length);return {observed:batch.length-1,added:0,issues:[{line:1,reason:'fixture'}]}});
  assert.deepEqual(sizes,[60,60,5]); assert.equal(r.processed,125);assert.equal(r.observed,122);assert.equal(r.rejected,3);assert.deepEqual(r.issues.map(x=>x.line),[1,61,121]);
});
test('failed batches stop without reporting success',async()=>{
  let calls=0;await assert.rejects(transferRows(Array(61).fill(valid),async()=>{if(++calls===2)throw Error('offline');return {observed:60,issues:[]}}),/Stopped after 60\/61 rows/);
});


test('page transfer requires the exact site origin and never marks a flag as verified',async()=>{
  const oldFetch=globalThis.fetch, oldLocation=globalThis.location; let called=0;
  try {
    globalThis.fetch=async (url,opts)=>{called++;assert.equal(url,'/api/import');assert.equal(opts.credentials,'same-origin');assert.equal(JSON.parse(opts.body).attest,false);return Response.json({observed:1,issues:[]});};
    globalThis.location={origin:'https://www.homedepot.com'};
    let r=await uploadBatchInPage([valid]);assert.equal(r.ok,false);assert.equal(called,0);
    globalThis.location={origin:TRACKER_ORIGIN};
    r=await uploadBatchInPage([valid]);assert.equal(r.ok,true);assert.equal(called,1);
  } finally {globalThis.fetch=oldFetch;globalThis.location=oldLocation;}
});
