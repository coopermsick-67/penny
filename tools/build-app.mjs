// Rebuilds the data files the interface needs from the scanner's own copies.
// Run after changing scanner/stores.json, lowes-stores.json, zips.json or lists.js.
import { readFileSync, writeFileSync } from "node:fs";
const read = f => JSON.parse(readFileSync(new URL("../scanner/" + f, import.meta.url)));
const write = (f, text) => writeFileSync(new URL("../app/" + f, import.meta.url), text);
const r3 = n => Math.round(n * 1000) / 1000;
write("stores.json", JSON.stringify({
  homedepot: read("stores.json").map(s => [s.id, s.name, r3(s.lat), r3(s.lon)]),
  lowes: read("lowes-stores.json").map(s => [s.id, s.name.replace(/^Lowe's (of )?/, ""), r3(s.lat), r3(s.lon), [s.address, s.city, s.state + " " + s.zip].filter(x => x && x.trim()).join(", ")])
}));
write("zips.txt", Object.entries(read("zips.json")).map(([zip, [lat, lon, city, state]]) => [zip, r3(lat), r3(lon), city + ", " + state].join("|")).join("\n"));
write("lists.js", "// Copied from scanner/lists.js by tools/build-app.mjs. Edit that file instead.\n" + readFileSync(new URL("../scanner/lists.js", import.meta.url), "utf8"));
