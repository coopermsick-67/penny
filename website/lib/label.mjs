// Only suggest a value if the cropped label contains one unambiguous candidate.
// Recognition is local. Users must check the draft before saving it.
export function labelDraft(text, lowes = false) {
  const raw=String(text).slice(0,6000);
  const skus=new Set([...raw.matchAll(/\b(?:STORE\s*)?SKU\s*[:#-]?\s*(\d{4}[ -]?\d{3}[ -]?\d{3}|\d{3}[ -]?\d{3})\b/gi),
    ...(lowes ? raw.matchAll(/\bITEM\s*(?:NO\.?|NUMBER)?\s*[:#-]*\s*(\d{4,8})\b/gi) : [])]
    .map(m=>m[1].replace(/[ -]/g,"")).filter(s=>!/^0+$/.test(s)));
  const prices=new Set([...raw.matchAll(/(?:^|[^\d.,-])\$\s*(\d{1,6}\.\d{2})(?![\d.,])/gm)]
    .map(m=>m[1]).filter(x=>Number(x)>0));
  return {sku:skus.size===1?[...skus][0]:"",amount:prices.size===1?[...prices][0]:""};
}
