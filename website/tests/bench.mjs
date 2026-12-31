import { connect } from "./sqlite.mjs";
import { performance } from "node:perf_hooks";
const db = connect().sqlite;
const run = (n, sql) => {
  let start = performance.now();
  db.exec(sql);
  console.log(n, Math.round(performance.now() - start) + "ms");
};
run(
  "Insert 100k products",
  `WITH RECURSIVE cnt(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM cnt WHERE i<100000) INSERT INTO products (sku,name,source) SELECT printf('%010d',i),'QA fixture '||i,'QA only' FROM cnt`,
);
run(
  "Insert 2M observations",
  `WITH RECURSIVE cnt(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM cnt WHERE i<20) INSERT INTO price_observations(id,store,sku,at,source,local,trust) SELECT p.sku||'-'||i,printf('%04d',(cast(sku as integer)%50)+1),p.sku,i,'QA',i+1,'import' FROM products p CROSS JOIN cnt`,
);
for (let [label, sql] of [
  ["SKU lookup", "select name from products where sku=?"],
  [
    "pair history",
    'select * from price_observations where store=printf("%04d",(cast(? as integer)%50)+1) and sku=? order by at desc limit 40'.replace(
      '"%04d"',
      "'%04d'",
    ),
  ],
]) {
  const q = db.prepare(sql),
    times = [];
  for (let i = 0; i < 1000; i++) {
    let s = String(((7919 * i) % 99999) + 1).padStart(10, "0"),
      t = performance.now();
    const found = q.all(...(label === "pair history" ? [s, s] : [s]));
    times.push(performance.now() - t);
    if (found.length !== (label === "pair history" ? 20 : 1))
      throw Error("bad lookup");
  }
  times.sort((a, b) => a - b);
  console.log(
    label,
    "median",
    times[500].toFixed(4),
    "p95",
    times[950].toFixed(4),
    "ms",
  );
}
console.log(
  "MB",
  db
    .prepare(
      "select page_count*page_size/1048576 size from pragma_page_count(),pragma_page_size()",
    )
    .get().size,
);
