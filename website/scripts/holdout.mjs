/* Offline comparison of immutable predictions, never re-scores using the outcome. */
import fs from "node:fs";
const [file, cutoff] = process.argv.slice(2);
if (!file || !Date.parse(cutoff))
  throw Error("Supply recovery JSON and a preregistered UTC test start date");
const rows = JSON.parse(fs.readFileSync(file)).verifications || [],
  groups = {},
  seen = new Set();
for (let r of rows.sort((a, b) => a.at - b.at)) {
  if (
    r.legacy ||
    !r.forecast ||
    r.at < Date.parse(cutoff) ||
    !["other", "cent", "bought"].includes(r.outcome)
  )
    continue;
  const f = JSON.parse(r.forecast);
  if (
    !f.evidenceAt ||
    f.evidenceAt >= r.at ||
    f.age > 24 ||
    f.prior ||
    [1, 7].includes(f.label)
  )
    continue;
  const key = [f.version, r.store, r.sku].join("/");
  if (seen.has(key)) continue;
  seen.add(key);
  let g = (groups[f.version] ??= { tp: 0, fp: 0, tn: 0, fn: 0 });
  g[
    [2, 3, 4].includes(f.label)
      ? r.price === 1
        ? "tp"
        : "fp"
      : r.price === 1
        ? "fn"
        : "tn"
  ]++;
}
for (let [v, g] of Object.entries(groups))
  console.log(
    v,
    g,
    "precision",
    g.tp + g.fp ? g.tp / (g.tp + g.fp) : null,
    "FPR",
    g.fp + g.tn ? g.fp / (g.fp + g.tn) : null,
  );
if (Object.keys(groups).length < 2)
  console.log("Insufficient held-out versions for comparison");
