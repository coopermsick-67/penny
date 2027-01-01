import { cents, idOK, clean, isFloor, isLowes, skuFor } from "../lib/engine.mjs";
import { config, locate, ingest, record, notEmpty, one, q } from "./store.mjs";

// A human records the result at the time of the check. Neither a photo nor a
// scanner flag is sufficient to select the register outcome automatically.
export async function capture(db, args) {
  const {zip,radius}=await config(db);
  const {stores}=await locate(db,zip,radius,null,true);
  const store=clean(args.store), sku=skuFor(store,args.sku);
  notEmpty(zip===args.zip && radius===args.radius && stores.some(s=>s.store===store),"Check the current ZIP and store.");
  notEmpty(idOK(sku)&&!/^0+$/.test(sku)&&isLowes(sku)===isLowes(store),isLowes(store)?"Use the Lowe's item number on the shelf tag.":"Use the six or ten digit store SKU.");
  const name=clean(args.name,180);
  const amount=cents(args.amount), regular=cents(args.regular);
  const source=args.method;
  notEmpty(["shelf","register"].includes(source)&&amount>0&&amount<1e9,"Enter the actual amount paid or shown.");
  notEmpty(!regular||regular>=amount,"Regular price must be at least the observed amount.");
  notEmpty(regular!==0,"Regular price must be positive.");
  const known=await one(db,"SELECT sku FROM products WHERE sku=?",sku);
  notEmpty(known||name,"Give this new SKU a product name.");
  const now=Date.now();
  const row={store,sku,name,localPrice:amount/100,regularPrice:regular==null?null:regular/100,
    observedAt:new Date(now).toISOString(),source:source==="shelf"?"Owner shelf label":"Owner register reading",
    aisle:clean(args.aisle,25),bay:clean(args.bay,18),status:regular>amount?"CLEARANCE":"OBSERVED"};
  if(source==="register")notEmpty(args.confirm===true,"Confirm the register reading.");
  const saved=await ingest(db,[row],"auto",true,"field");
  notEmpty(!saved.issues.length,saved.issues[0]?.reason||"Could not record the check.");
  // A register observation is also a field verification. Never verify a label.
  if(source==="register")await record(db,{store,sku,outcome:isFloor(store,amount)?"cent":"other",price:amount,note:"Owner register reading"});
  return {sku,store,added:saved.added,observed:saved.observed,verified:source==="register",cents:amount};
}

// Per-file, per-page receipts let an unattended import resume after interruption.
// Save a receipt only after ingest commits. The observations themselves are
// idempotent, so a retry is safe even if receipt storage failed.
export async function inbox(db,args) {
  const {file,part,rows}=args;
  notEmpty(typeof file==="string"&&/^[a-f0-9]{64}$/.test(file),"Use the file SHA-256 in lowercase.");
  const prefix="inbox-"+file+"-";
  if(part==null){
    const pages=await q(db,"SELECT code,payload FROM discovery_history WHERE kind='inbox' AND id GLOB ?",prefix+"*").all();
    return {processed:pages.results.map(r=>Number(r.code)).sort((a,b)=>a-b)};
  }
  notEmpty(Number.isSafeInteger(part)&&part>=0&&part<=1000000,"Invalid part");
  const id=prefix+part;
  const previous=await one(db,"SELECT payload FROM discovery_history WHERE id=?",id);
  if(previous)return {...JSON.parse(previous.payload),duplicate:true};
  notEmpty(Array.isArray(rows)&&rows.length&&rows.length<=60,"One through 60 observations per part.");
  const input=rows.map(r=>{
    if(!r || typeof r!=="object" || Array.isArray(r) || !r.sku || !r.store || !r.observedAt || !r.source ||
      Date.parse(r.observedAt)>Date.now())return {};
    // Keep a bounded set of scanner columns. No arbitrary export payloads,
    // payment details or file paths are copied into the catalog.
    return Object.fromEntries(["sku","store","itemId","name","price","regularPrice","clearance","localPrice","status",
      "penny","flagPennyFingerprint","aisle","bay","stockQty","pickupQty","availability","stockSource","stockLocationId",
      "deliveryFulfillable","observedAt","source","aisleObservedAt"].filter(k=>r[k]!=null&&r[k]!=="").map(k=>[k,r[k]]));
  });
  const result=await ingest(db,input,"auto",false,"scanner");
  const receipt={part,added:result.added,observed:result.observed,accepted:result.accepted,issues:result.issues};
  await q(db,`INSERT OR IGNORE INTO discovery_history (id,sku,kind,code,at,source,payload)
    VALUES(?,NULL,'inbox',?,?,'Private scanner export',?)`,id,String(part),Date.now(),JSON.stringify(receipt)).run();
  return receipt;
}
