// Functions injected into retailer or PennyScope tabs. Each one must be fully
// self-contained, because Chrome serialises the source and runs it there.

// Reads one clearance listing page by page. One request at a time, with a
// pause between pages. HTTP 401, 403 or 429 ends the sweep at once.
export async function sweepInPage(store, query, nav, pageSize, maxPages, stopAbove, label) {
  if (location.origin !== "https://www.homedepot.com") throw Error("Home Depot tab changed");
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const out = { products: [], total: null, dimensions: null, blocked: "", error: "", requests: 0, split: false };
  let empty = 0;
  for (let page = 0; page < maxPages; page++) {
    while (document.documentElement.dataset.pennytoolPause === "1") await sleep(500);
    try { localStorage.setItem("pennytool_progress", label + " - clearance page " + (page + 1) + (out.total ? "/" + Math.ceil(out.total / pageSize) : "")); } catch (e) { /* progress only */ }
    let model = null;
    for (let attempt = 0; attempt < 3 && !model; attempt++) {
      if (attempt) await sleep(attempt * 6000 + Math.random() * 1500);
      try {
        out.requests++;
        const r = await fetch("https://apionline.homedepot.com/federation-gateway/graphql?opname=searchModel", {
          method: "POST", credentials: "include", signal: AbortSignal.timeout(25000),
          headers: { "Content-Type": "application/json", "x-experience-name": "general-merchandise" },
          body: JSON.stringify({ operationName: "searchModel", query,
            variables: { navParam: nav, storeId: store, pageSize, startIndex: page * pageSize, storefilter: "IN_STORE", channel: "DESKTOP" } }) });
        if ([401, 403, 429].includes(r.status)) { out.blocked = "HTTP " + r.status; return out; }
        const d = await r.json().catch(() => null);
        model = (r.status === 200 && d && d.data && d.data.searchModel) || null;
        out.error = model ? "" : String((d && d.errors && d.errors[0] && d.errors[0].message) || "HTTP " + r.status).slice(0, 120);
      } catch (e) { out.error = String(e.name === "TimeoutError" ? "timeout 25s" : e.message || e).slice(0, 120); }
    }
    if (!model) return out;
    if (page === 0) {
      out.total = Number(model.searchReport && model.searchReport.totalProducts) || 0;
      out.dimensions = (model.dimensions || []).filter(x => x && x.label === "Category");
      if (stopAbove && out.total > stopAbove) { out.split = true; return out; }
    }
    const list = Array.isArray(model.products) ? model.products : [];
    out.products.push(...list);
    if (!list.length && ++empty >= 2) break;
    if ((page + 1) * pageSize >= out.total) break;
    await sleep(900 + Math.random() * 900);
  }
  return out;
}

// Reads the product data block a lowes.com page already contains.
export function readLowesPage() {
  const out = { url: location.href, title: document.title, head: (document.body && document.body.innerText || "").slice(0, 400), state: null, cards: [], cookieStore: "" };
  if (location.origin !== "https://www.lowes.com") return { ...out, title: "Access denied", head: "Left lowes.com" };
  out.cookieStore = (document.cookie.match(/(?:^|;\s*)sn=(\d{1,4})(?:;|$)/) || [])[1] || "";
  const KEEP = ["itemList", "productList", "productDetails", "productId", "pagination", "itemCount", "productCount", "totalCount", "storeDetails", "storeInfo"];
  const pick = s => {
    if (!s || typeof s !== "object") return null;
    const root = s.props && s.props.pageProps ? { ...s, ...s.props.pageProps } : s;
    const small = {};
    for (const k of KEEP) if (root[k] != null) small[k] = root[k];
    return small.itemList || small.productList || small.productDetails ? small : s;
  };
  const encode = s => { try { const t = JSON.stringify(s); return t && t.length < 20000000 ? t : null; } catch (e) { return null; } };
  if (window.__PRELOADED_STATE__) out.state = encode(pick(window.__PRELOADED_STATE__));
  if (!out.state) for (const el of document.scripts) {
    const t = el.textContent || "";
    if (!/__PRELOADED_STATE__/.test(t) && el.id !== "__NEXT_DATA__") continue;
    const from = t.indexOf("{", Math.max(0, t.indexOf("__PRELOADED_STATE__"))), to = t.lastIndexOf("}");
    try { out.state = encode(pick(JSON.parse(t.slice(from, to + 1)))); } catch (e) { /* not plain JSON */ }
    if (out.state) break;
  }
  const seen = new Set();
  for (const a of document.querySelectorAll('a[href*="/pd/"]')) {
    if (seen.size >= 120) break;
    const href = a.href.split("?")[0];
    if (seen.has(href)) continue;
    let card = a;
    for (let i = 0; i < 7 && card.parentElement; i++) {
      if (/\$\s*\d/.test(card.innerText || "")) break;
      const up = card.parentElement;
      if (new Set([...up.querySelectorAll('a[href*="/pd/"]')].map(x => x.href.split("?")[0])).size > 1) break;
      card = up;
    }
    const text = (card.innerText || "").slice(0, 600);
    if (!/\$\s*\d/.test(text)) continue;
    seen.add(href);
    out.cards.push({ href, text, name: (a.getAttribute("aria-label") || a.innerText || "").trim().slice(0, 180) });
  }
  return out;
}

// Presses the page's own "set as my store" button, if it offers one.
export function chooseLowesStore() {
  if (location.origin !== "https://www.lowes.com") return false;
  const button = [...document.querySelectorAll("button, [role='button']")]
    .find(b => /^(set (as |this )?(as )?my store|make (this )?my store|set store|shop this store)$/i.test((b.innerText || b.getAttribute("aria-label") || "").trim()));
  if (!button) return false;
  button.click();
  return true;
}

// Hands results to your own PennyScope page. Data stays in that browser.
export function deliverInPage(payload, origin) {
  if (location.origin !== origin) return { ok: false, error: "The site tab changed." };
  if (!document.querySelector('meta[name="application-name"][content="PennyScope"]')) return { ok: false, error: "That page is not PennyScope. Sign in or check the address in Settings." };
  try {
    localStorage.setItem("pennyscope.inbox", JSON.stringify(payload));
    window.dispatchEvent(new Event("pennyscope-inbox"));
    return { ok: true };
  } catch (e) { return { ok: false, error: "The browser refused to store the results." }; }
}
