// Builds the program: node package.mjs [win32|darwin|linux] [x64|arm64]
import { packager } from "@electron/packager";
import { readdirSync, cpSync, rmSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
const here = fileURLToPath(new URL(".", import.meta.url)), stage = join(here, "dist/stage");
const [platform = process.platform, arch = process.arch] = process.argv.slice(2);
rmSync(stage, { recursive: true, force: true }); mkdirSync(stage, { recursive: true });
cpSync(join(here, "../vercel.json"), join(stage, "vercel.json"));
for (const f of ["main.cjs", "phone.cjs", "preload.cjs", "renderer"]) cpSync(join(here, f), join(stage, f), { recursive: true });
cpSync(join(here, "../app"), join(stage, "app"), { recursive: true });
cpSync(join(here, "../scanner"), join(stage, "scanner"), { recursive: true, filter: p => !/[\\/](tests|manifest\.json|package\.json|popup\.\w+|content\.js|README\.txt|DIRECTORY\.md|.*\.bat)$/.test(p) });
const { name, productName, version, description, main, devDependencies } = JSON.parse(readFileSync(join(here, "package.json")));
writeFileSync(join(stage, "package.json"), JSON.stringify({ name, productName, version, description, main }));
const out = await packager({ dir: stage, out: join(here, "dist"), name: "PennyScope", platform, arch, overwrite: true, asar: true, prune: false, electronVersion: devDependencies.electron.replace(/^\D/, ""),
  icon: platform === "win32" ? join(here, "icon.ico") : undefined, appCopyright: "", win32metadata: { CompanyName: "PennyScope", FileDescription: "PennyScope" },
  afterExtract: [({ buildPath }) => { if (platform !== "darwin") for (const f of readLocales(buildPath)) rmSync(f); }] });
function readLocales(dir) { try { return readdirSync(join(dir, "locales")).filter(f => !/^en-US/.test(f)).map(f => join(dir, "locales", f)); } catch { return []; } }
console.log(out.join("\n"));
