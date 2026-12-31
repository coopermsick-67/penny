/* Create a new local SQLite database from a V8 recovery export. Never overwrite an existing database. */
import fs from "node:fs";
import { connect } from "../tests/sqlite.mjs";
const [src, dst] = process.argv.slice(2);
if (!src || !dst || fs.existsSync(dst))
  throw Error("Supply export JSON and a new destination");
const backup = JSON.parse(fs.readFileSync(src)),
  db = connect(dst).sqlite;
const tables = db
  .prepare(
    "select name from sqlite_master where type='table' and name not like 'sqlite_%'",
  )
  .all()
  .map((x) => x.name);
db.exec("BEGIN");
try {
  for (let t of tables) {
    if (t === "monitor_runs" && !(t in backup)) continue;
    if (!Array.isArray(backup[t])) throw Error("Missing " + t);
    const keys = db
      .prepare("pragma table_info(" + t + ")")
      .all()
      .map((x) => x.name);
    const put = db.prepare(
      "insert into " + t + " values(" + keys.map(() => "?").join(",") + ")",
    );
    for (let row of backup[t]) put.run(...keys.map((k) => row[k] ?? null));
  }
  db.exec("COMMIT");
  console.log(db.prepare("pragma integrity_check").all());
} catch (e) {
  db.exec("ROLLBACK");
  throw e;
} finally {
  db.close();
}
