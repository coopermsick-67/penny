// Sends saved scan rows to your private PennyScope website, in your signed-in tab.
// Only the fields listed here leave the extension.
export const TRACKER_ORIGIN = 'https://mac-penny-intelligence-v8.coopdogg67.chatgpt.site';
const FIELDS = ['store','sku','itemId','name','price','clearance','status','penny','aisle','stockQty','pickupQty','availability','stockSource','stockLocationId','observedAt','source','aisleObservedAt','aisleSource','deliveryFulfillable','pickupFulfillable','brand','model','url','photoUrl'];
export function syncRows(rows, cutoff = 0, now = Date.now()) {
  return rows.filter(r => {
    const observed = Date.parse(r.observedAt || '');
    const seen = Date.parse(r.lastSeenAt || '');
    const aisle = Date.parse(r.aisleObservedAt || '');
    const newest = Math.max(Number.isFinite(observed) ? observed : 0, Number.isFinite(seen) ? seen : 0, Number.isFinite(aisle) ? aisle : 0);
    return Number.isFinite(observed) && observed <= now + 60000 && newest >= cutoff;
  }).map(r => Object.fromEntries(FIELDS.filter(k => r[k] !== undefined).map(k => [k, r[k]])));
}
export async function transferRows(rows, postBatch, onProgress = () => {}) {
  const result = { total: rows.length, processed: 0, added: 0, observed: 0, rejected: 0, issues: [] };
  for (let i = 0; i < rows.length; i += 60) {
    const page = rows.slice(i, i + 60);
    let response;
    try { response = await postBatch(page); }
    catch (e) { throw new Error('Stopped after ' + result.processed + '/' + result.total + ' rows. ' + String(e.message || e)); }
    if (!response || !Array.isArray(response.issues) || !Number.isInteger(response.observed))
      throw new Error('Stopped after ' + result.processed + '/' + result.total + ' rows. The website returned an invalid response.');
    result.added += response.added || 0;
    result.observed += response.observed;
    result.rejected += response.issues.length;
    result.issues.push(...response.issues.slice(0, Math.max(0, 10-result.issues.length)).map(x => ({...x, line: x.line + i})));
    result.processed += page.length;
    await onProgress(result);
  }
  return result;
}

// Deals first, then one row per other product so the website can learn its name.
export function rowsToSend(state, deals, cutoff = 0) {
  const have = new Set(deals.map(r => r.sku)), names = [];
  for (const r of [...state].sort((a, b) => String(b.observedAt).localeCompare(String(a.observedAt))))
    if (r.status !== 'AISLEBAY' && r.name && !have.has(r.sku)) { have.add(r.sku); names.push(r); }
  return syncRows([...deals, ...names], cutoff);
}

// Runs in the tracker tab, so the origin check must stay inside this function.
export async function uploadBatchInPage(data) {
  if (location.origin !== 'https://mac-penny-intelligence-v8.coopdogg67.chatgpt.site')
    return {ok:false,error:'The website tab changed. Open PennyScope and retry.'};
  try {
    const r = await fetch('/api/import', {
      method:'POST', credentials:'same-origin', redirect:'error', signal:AbortSignal.timeout(15000),
      headers:{'Content-Type':'application/json','X-MAC':'v8'},
      body:JSON.stringify({rows:data,attest:false,scanner:"pennytool-6.3"})
    });
    if (!r.ok || !r.headers.get('content-type')?.includes('json'))
      return {ok:false,error:'The website returned HTTP '+r.status+'. Sign in there and retry.'};
    return {ok:true,data:await r.json()};
  } catch { return {ok:false,error:'Cannot reach the website. Sign in there and retry.'}; }
}
