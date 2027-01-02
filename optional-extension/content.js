// Runs on Home Depot product pages and on lowes.com. Shows what your scans
// know about the product, and saves markdowns from Lowe's pages you open.
(() => {
  const lowes = location.hostname === "www.lowes.com";
  const money = v => "$" + Number(v).toFixed(2);
  const send = msg => chrome.runtime.sendMessage(msg).catch(() => null);
  let shown = "";

  async function chip() {
    const id = location.pathname.match(lowes ? /^\/pd\/[^/]+\/(\d{5,12})/ : /^\/p\/(?:.*\/)?(\d{9})(?:\/|$)/)?.[1];
    if (!id || id === shown) return;
    shown = id;
    document.getElementById("pennyscope-chip")?.remove();
    const info = await send({ action: "itemInfo", retailer: lowes ? "lowes" : "homedepot", id });
    if (!info || !info.ok || !info.rows.length) return;
    const host = document.createElement("div");
    host.id = "pennyscope-chip";
    const root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = ":host{position:fixed;left:16px;bottom:16px;z-index:2147483000}div{font:13px/1.45 system-ui,sans-serif;background:#ffd60a;color:#16181d;border-radius:4px;padding:10px 12px;max-width:290px;box-shadow:0 4px 18px rgba(0,0,0,.28)}b{display:block;font-size:14px}p{margin:4px 0 0}button{float:right;margin:-4px -6px 0 8px;border:0;background:none;font-size:18px;line-height:1;cursor:pointer;color:inherit}";
    const box = document.createElement("div"), close = document.createElement("button"), title = document.createElement("b");
    close.textContent = "×"; close.setAttribute("aria-label", "Close"); close.onclick = () => host.remove();
    title.textContent = info.listed ? "On your penny list" : "Seen by PennyScope";
    box.append(close, title);
    for (const r of info.rows.slice(0, 5)) {
      const p = document.createElement("p"), days = Math.floor((Date.now() - Date.parse(r.at)) / 86400000);
      p.textContent = r.store + ": " + (r.clearance != null ? money(r.clearance) + (r.pct ? ", " + r.pct + "% off" : "") : r.stage === "price_gone" ? "clearance price gone, check it" : r.stage === "penny" ? "no clearance price, check it" : "no markdown") +
        (r.stock != null ? ", " + r.stock + " on shelf" : "") + (r.aisle ? ", aisle " + r.aisle.replace("/", " bay ") : "") + (days > 0 ? " (" + days + "d ago)" : "");
      box.append(p);
    }
    root.append(style, box);
    document.documentElement.append(host);
  }

  // Lowe's pages carry their product data in a script block. This reads that
  // block only. It makes no requests of its own.
  function harvest() {
    if (!/^\/(search|pl|pd|c|l|savings|collections)(\/|$)/.test(location.pathname)) return;
    for (const el of document.scripts) {
      const t = el.textContent || "", at = t.indexOf("__PRELOADED_STATE__");
      if (at < 0 && el.id !== "__NEXT_DATA__") continue;
      try {
        const s = JSON.parse(t.slice(t.indexOf("{", Math.max(0, at)), t.lastIndexOf("}") + 1));
        const root = s.props && s.props.pageProps ? { ...s, ...s.props.pageProps } : s, small = {};
        for (const k of ["itemList", "productList", "productDetails", "productId", "pagination", "itemCount", "storeDetails", "storeInfo"]) if (root[k] != null) small[k] = root[k];
        if (!small.itemList && !small.productList && !small.productDetails) return;
        send({ action: "lowesPage", page: { title: document.title, head: "", cards: [], state: JSON.stringify(small),
          cookieStore: (document.cookie.match(/(?:^|;\s*)sn=(\d{1,4})(?:;|$)/) || [])[1] || "" } });
        return;
      } catch (e) { /* not plain JSON, nothing to read */ }
    }
  }
  if (lowes) harvest();
  chip();
  setInterval(chip, 1500); // Both sites change products without a page load.
})();
