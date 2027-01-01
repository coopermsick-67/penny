import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
export function connect(path = ":memory:") {
  const sqlite = new DatabaseSync(path);
  sqlite.exec("PRAGMA journal_mode=WAL");
  if (
    !sqlite
      .prepare("SELECT name FROM sqlite_master WHERE name='products'")
      .get()
  )
    for (const file of readdirSync(new URL("../drizzle/", import.meta.url))
      .filter((x) => x.endsWith(".sql"))
      .sort())
      sqlite.exec(readFileSync(new URL("../drizzle/" + file, import.meta.url), "utf-8"));
  return {
    sqlite,
    prepare(sql) {
      let st = sqlite.prepare(sql);
      return {
        bind(...args) {
          return {
            all() {
              let results = st.all(...args);
              return {
                results,
                meta: { changes: sqlite.prepare("select changes() c").get().c },
              };
            },
            first() {
              return st.get(...args) || null;
            },
            run() {
              return st.run(...args);
            },
          };
        },
      };
    },
    async batch(ops) {
      sqlite.exec("BEGIN");
      try {
        let r = ops.map((o) => o.all());
        sqlite.exec("COMMIT");
        return r;
      } catch (e) {
        sqlite.exec("ROLLBACK");
        throw e;
      }
    },
  };
}
