export function productRows(products,requested,store,observedAt){
  const known=new Map(requested.map(p=>[p.internet,p.sku]));
  const rows=[];
  for(const p of products){
    const sku=String(p?.identifiers?.storeSkuNumber||""),itemId=String(p?.itemId||"");
    if(!sku||known.get(itemId)!==sku||!p.pricing||!p.fulfillment) continue;
    if(p.fulfillment.anchorStoreStatusType==="CLEARANCE" && !Object.hasOwn(p.pricing,"clearance"))continue;
    const price=p.pricing.value,clearance=p.pricing.clearance?.value??null;
    const state=p.fulfillment.anchorStoreStatusType;
    if(!(price>0)&&!(clearance>0) && !(state==="CLEARANCE" && p.pricing.clearance===null))continue;
    const options=p.fulfillment.fulfillmentOptions||[];
    if(!Array.isArray(options))continue;
    const anchors=options.filter(o=>o?.type==="pickup").flatMap(o=>o.services||[]).flatMap(s=>s?.locations||[])
      .filter(l=>l?.isAnchor===true&&!/warehouse|distribution|online|dc/i.test(l.type||""));
    if(anchors.some(l=>String(l.locationId).padStart(4,"0")!==store))continue;
    const pickup=anchors[0];
    const inv=pickup?.inventory,qty=inv?.quantity;
    const stockQty=Number.isInteger(qty)&&qty>=0&&qty<=250&&!inv.isOutOfStock&&!inv.isUnavailable?qty:null;
    const status=state;
    // An empty product or absent pricing field is not evidence of a withdrawal.
    if(!(price>0)&&!(clearance>0)&&!pickup)continue;
    const delivery=options.some(o=>o?.type==="delivery"&&o.fulfillable===true);
    rows.push({sku,itemId,store,name:p.identifiers.productLabel,observedAt,price,clearance,status,
      source:"PennyScope store lookup",stockQty,stockSource:pickup?"pickup_anchor":"unknown",stockLocationId:pickup?store:"",
      availability:inv?.isOutOfStock?"out_of_stock":inv?.isUnavailable?"unavailable":inv?.isInStock?"in_stock":"unknown",
      // A clearance item that only ships from a warehouse also has no store price, so shelf stock is required.
      penny:status==="CLEARANCE"&&clearance==null&&stockQty>0,deliveryFulfillable:delivery});
  }
  return rows;
}
// Shared with the JSON importer. A partial response can lose isolated rows
// only if every error identifies its exact product index.
export function splitResponse(status,body) {
  const products=body?.data?.products;
  if(![200,206].includes(status)||!Array.isArray(products))return null;
  const errors=[body?.errors,body?.error].flat().filter(Boolean);
  if(status===206&&!errors.length)return null;
  const invalid=new Set();
  for(const error of errors){
    const i=error?.path?.[1];
    if(error?.path?.[0]!=="products"||!Number.isInteger(i)||i<0||i>=products.length)return null;
    invalid.add(i);
  }
  return {products,invalid,partial:status===206||!!errors.length};
}

export function readBatches(batches,now=Date.now()){
  if(!Array.isArray(batches)||!batches.length)throw Error("A saved response needs at least one store batch.");
  const rows=[],issues=[];
  for(const [index,b] of batches.entries()){
    const store=String(b?.store||"").padStart(4,"0"), at=Date.parse(b?.observedAt);
    const result=splitResponse(b?.httpStatus,b?.body);
    if(!result||!/^\d{4}$/.test(store)||store==="0000"||!Array.isArray(b?.requested)||
      !b.requested.length||!Number.isFinite(at)||at>now||!/(Z|[+-]\d\d:\d\d)$/.test(b.observedAt)){
      issues.push("Batch "+(index+1)+" · incomplete response or missing original identity/time");continue;
    }
    const matched=b.requested.every(x=>/^\d{9}$/.test(x?.internet)&&/^(\d{6}|\d{10})$/.test(x?.sku));
    const known=new Set(b.requested.map(x=>String(x?.internet)));
    if(!matched||known.size!==b.requested.length){
      issues.push("Batch "+(index+1)+" · invalid request mapping");continue;
    }
    const ids=new Map();
    for(const p of result.products)ids.set(String(p?.itemId),(ids.get(String(p?.itemId))||0)+1);
    const complete=result.products.filter((p,i)=>!result.invalid.has(i)&&ids.get(String(p?.itemId))===1);
    const accepted=productRows(complete,b.requested.map(x=>({internet:String(x.internet),sku:String(x.sku)})),store,b.observedAt);
    if(!accepted.length||accepted.length!==result.products.length||accepted.length!==b.requested.length)
      issues.push("Batch "+(index+1)+" · "+accepted.length+" complete matches");
    rows.push(...accepted.map(r=>({...r,source:"homedepot_graphql_mediaPriceInventory"})));
  }
  return {rows,issues};
}
