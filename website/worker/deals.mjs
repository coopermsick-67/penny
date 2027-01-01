// Evidence for the Deals screen. Read-only except for sales, photos and held rows.
import { all, one, q, put, uuid, notEmpty, config, locate, ingest } from "./store.mjs";
import { DAY, FLOOR_SQL, clean, idOK, internetOK, linkOf } from "../lib/engine.mjs";
import { categoryOf } from "../lib/resale.mjs";

export const listSales = async (db) => (await all(db, "SELECT id,sku,at,payload FROM discovery_history WHERE kind='sale' ORDER BY at DESC LIMIT 5000"))
  .map((r) => ({ id: r.id, sku: r.sku, at: r.at, ...JSON.parse(r.payload) }));

export async function deals(db, args) {
  const prefs = await config(db), now = Date.now();
  const { stores } = await locate(db, args.zip || prefs.zip, Number(args.radius || prefs.radius), args.coords, true);
  const scope = JSON.stringify(stores.map((s) => s.store));
  const found = await all(db, `SELECT store,sku,at,local,base,flag,status,aisle,bay,qty,stockAt,previous,issue,source FROM store_products
    WHERE store IN (SELECT value FROM json_each(?)) AND (
      (at>=? AND at<=? AND issue IS NULL AND (flag=1 OR (local>0 AND local<=${FLOOR_SQL("store")}) OR (local>1 AND local*2<=base) OR (status='CLEARANCE' AND local IS NULL)))
      OR (store,sku) IN (SELECT store,sku FROM watchlists)
      OR (store,sku) IN (SELECT store,sku FROM verifications WHERE outcome IN ('cent','bought','other')))
    ORDER BY at DESC LIMIT 20001`, scope, now - 30 * DAY, now + 60000);
  const checks = await all(db, `SELECT store,sku,at,day,outcome,price FROM verifications WHERE store IN (SELECT value FROM json_each(?)) ORDER BY day DESC,at DESC LIMIT 5000`, scope);
  // The last real scan of that item in the week before each register result shows which signals work.
  const scans = await all(db, `SELECT v.store,v.sku,v.day,o.at,o.status,o.flag,o.local FROM verifications v JOIN price_observations o ON o.store=v.store AND o.sku=v.sku
    WHERE v.outcome IN ('cent','bought','other') AND v.store IN (SELECT value FROM json_each(?)) AND o.trust!='context' AND o.status NOT IN ('ARCHIVE','AISLEBAY','')
      AND o.source NOT LIKE 'Owner %' AND o.at<=CASE WHEN v.at>0 THEN v.at-60000 ELSE unixepoch(v.day||'T17:00:00Z')*1000 END AND o.at>=unixepoch(v.day||'T00:00:00Z')*1000-${7 * DAY}
    ORDER BY o.at`, scope);
  const before = new Map(scans.map((s) => [s.store + "/" + s.sku + "/" + s.day, { status: s.status, flag: s.flag, local: s.local }]));
  for (const c of checks) c.before = before.get(c.store + "/" + c.sku + "/" + c.day) ?? null;
  const skus = [...new Set([...found, ...checks].map((r) => r.sku))];
  const [products, sales, held] = await Promise.all([
    all(db, "SELECT sku,name,brand,model,internet,upc,image,link FROM products WHERE sku IN (SELECT value FROM json_each(?))", JSON.stringify(skus)),
    listSales(db), one(db, "SELECT count(*) n FROM discovery_history WHERE kind='held'"),
  ]);
  return { now, truncated: found.length > 20000, pairs: found.slice(0, 20000), checks, products, sales, held: held.n, stores: stores.map(({ store, name, mi }) => ({ store, name, mi })) };
}

export async function sales(db, args) {
  if (args.remove) await q(db, "DELETE FROM discovery_history WHERE kind='sale' AND id=?", clean(args.remove, 80)).run();
  else if (args.sales) {
    notEmpty(Array.isArray(args.sales) && args.sales.length && args.sales.length <= 100, "Record 1 to 100 sales at a time");
    const rows = [];
    for (const s of args.sales) {
      notEmpty(idOK(s?.sku) && Number.isSafeInteger(s.sold) && s.sold > 0 && s.sold < 1e8, "Enter the SKU and the actual sold price");
      const at = Number(s.at) || Date.now();
      notEmpty(at > 1e12 && at <= Date.now() + 60000, "Check the sale date");
      const product = notEmpty(await one(db, "SELECT name FROM products WHERE sku=?", s.sku), "Unknown SKU");
      const retail = Number.isSafeInteger(s.retail) && s.retail > 0 ? s.retail : null;
      // Sales moved over from a browser keep one id each, so a repeat cannot double count.
      rows.push({ id: s.at ? ["sale", s.sku, at, s.sold].join("-") : "sale-" + uuid(), sku: s.sku, kind: "sale", code: String(s.sold), at, source: "Owner sale",
        payload: JSON.stringify({ sold: s.sold, retail, qty: 1, category: categoryOf(product.name).label }) });
    }
    await put(db, "discovery_history", rows).run();
  }
  return { sales: await listSales(db) };
}

// Price rows whose Home Depot listing number disagrees with the catalog wait here.
export async function held(db, args) {
  if (args.sku) {
    notEmpty(idOK(args.sku) && internetOK(args.internet) && ["accept", "discard"].includes(args.action), "Choose a held item");
    const rows = await all(db, "SELECT id,payload FROM discovery_history WHERE kind='held' AND sku=? AND code=?", args.sku, args.internet);
    notEmpty(rows.length, "This item is no longer held");
    if (args.action === "accept") {
      notEmpty(!(await one(db, "SELECT 1 FROM product_identifiers WHERE kind='internet' AND code=? AND sku!=?", args.internet, args.sku)), "That listing already belongs to another SKU. Discard it or fix the other SKU first.");
      await db.batch([
        q(db, "DELETE FROM product_identifiers WHERE kind='internet' AND sku=?", args.sku),
        q(db, "INSERT OR IGNORE INTO product_identifiers(sku,kind,code) VALUES(?,'internet',?)", args.sku, args.internet),
        q(db, "UPDATE products SET internet=?,link=? WHERE sku=?", args.internet, linkOf(args.internet), args.sku),
      ]);
      const parsed = rows.map((r) => JSON.parse(r.payload));
      for (const channel of new Set(parsed.map((r) => r.channel))) {
        const list = parsed.filter((r) => r.channel === channel).map((r) => r.row);
        for (let i = 0; i < list.length; i += 60) {
          const saved = await ingest(db, list.slice(i, i + 60), "auto", false, channel);
          notEmpty(!saved.issues.length, saved.issues[0]?.reason);
        }
      }
    }
    await q(db, "DELETE FROM discovery_history WHERE kind='held' AND sku=? AND code=?", args.sku, args.internet).run();
  }
  const list = await all(db, `SELECT h.sku,h.code internet,p.name,p.internet current,count(*) n,max(h.at) at,min(h.payload) sample
    FROM discovery_history h LEFT JOIN products p USING(sku) WHERE h.kind='held' GROUP BY h.sku,h.code ORDER BY at DESC LIMIT 200`);
  return { held: list.map(({ sample, ...r }) => { const { row } = JSON.parse(sample); return { ...r, scannedName: row.name ?? null, price: row.price ?? null, clearance: row.clearance ?? null }; }) };
}
