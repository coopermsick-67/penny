// Runs every test file at the same time and prints one line for each. replay.mjs needs a CSV of yours, so run it by hand.
import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
const names = readdirSync("tests").filter((f) => f.endsWith(".mjs") && !["sqlite.mjs", "replay.mjs"].includes(f));
const run = (f) => new Promise((done) => {
  const p = spawn(process.execPath, ["--import", "tsx", "tests/" + f]);
  let text = "";
  for (const s of [p.stdout, p.stderr]) s.on("data", (d) => (text += d));
  p.on("close", (code) => { console.log((code ? "FAIL " : "ok   ") + f); if (code) console.log(text.slice(-3000)); done(code); });
});
const codes = await Promise.all(names.map(run));
console.log(codes.filter((c) => !c).length + " of " + names.length + " passed");
process.exit(codes.some(Boolean) ? 1 : 0);
