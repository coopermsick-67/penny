// Phone checks in real Chromium. SHOTS=folder saves pictures.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { createApp } from "../server.js";
const { chromium } = createRequire(import.meta.url)("playwright");
const dir = mkdtempSync(join(tmpdir(), "ps-")), app = createApp({ dataDir: dir });
await new Promise((r) => app.server.listen(0, "127.0.0.1", r));
const url = `http://localhost:${app.server.address().port}/`, browser = await chromium.launch(), shots = process.env.SHOTS;
const errors = [];
const noOverflow = async (p, what) => assert.ok(await p.evaluate(() => [document.documentElement, document.querySelector("#sheet")].every((e) => e.scrollWidth <= e.clientWidth + 0)), what + " overflows");
for (const [name, w, h, scheme] of [["small", 375, 667, "light"], ["phone", 390, 844, "light"], ["dark", 390, 844, "dark"], ["narrow", 320, 568, "light"], ["desktop", 1280, 800, "light"]]) {
  const p = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 2, colorScheme: scheme });
  p.on("console", (m) => m.type() === "error" && errors.push(m.text())); p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(url); await p.waitForSelector(".card");
  for (const seg of ["penny", "clearance", "all"]) {
    await p.click(`[data-seg=${seg}]`); await noOverflow(p, `${name} ${seg}`);
    const full = await p.evaluate(() => { const c = [...document.querySelectorAll(".card")].map((e) => e.getBoundingClientRect()); return [c[0].top, c.filter((r) => r.bottom <= innerHeight).length, Math.max(...[...document.querySelectorAll(".card")].map((e) => e.querySelectorAll(".badge").length))]; });
    assert.ok(full[0] < 170, "first card is right under the controls"); assert.ok(full[2] <= 2, "at most 2 badges");
    if (h >= 667) assert.ok(full[1] >= 3, `${name} ${seg}: ${full[1]} whole cards`);
    console.log(`ok ${name} ${w}x${h} ${seg}: first card at ${Math.round(full[0])}px, ${full[1]} whole cards, no overflow`);
  }
  const header = await p.evaluate(() => [...document.querySelectorAll("header button, header input")].map((e) => e.innerText || e.placeholder)); assert.deepEqual(header, ["Filter", "Search name or SKU", "All", "PENNY", "Clearance"]);
  const small = await p.evaluate(() => [...document.querySelectorAll("button,select,input")].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 40).length); assert.equal(small, 0, "tap targets");
  if (shots && name !== "small" && name !== "narrow") { await p.click("[data-seg=penny]"); await p.waitForTimeout(300); await p.screenshot({ path: join(shots, `${name}-penny.png`) }); await p.click("[data-seg=clearance]"); await p.waitForTimeout(300); await p.screenshot({ path: join(shots, `${name}-clearance.png`) }); }
  if (name === "phone") {
    await p.click("#filter"); await noOverflow(p, "filter"); if (shots) await p.screenshot({ path: join(shots, "phone-filter.png") });
    for (const m of ["scan", "route", "calibration", "sales", "coverage"]) { await p.click(`[data-more=${m}]`); await noOverflow(p, m); if (shots && m === "route") await p.screenshot({ path: join(shots, "phone-route.png") }); await p.click("#back"); }
    await p.click("[data-show=archived]"); await p.click("[data-do=close]"); assert.ok(await p.locator(".card").count() > 0); await p.click("[data-seg=penny]");
    const q = async (t) => { await p.fill("#search", t); return p.locator(".card").allInnerTexts(); };
    assert.match((await q("1010206761"))[0], /PENNY \$0\.01\s*CONFIRMED/); assert.match((await q("1012594747"))[0], /RANG NORMAL\s*Rang \$18\.03/); assert.match((await q("1012612078"))[0], /UNVERIFIED\s*Reported \$37\.25, not proven here/);
    assert.match((await q("1014896259"))[0], /FINGERPRINT\s*Retail \$165\.00, scan to confirm/);
    await p.locator(".details").first().click(); await noOverflow(p, "details"); if (shots) await p.screenshot({ path: join(shots, "phone-details.png") });
    await p.fill("#seen", "165"); await p.click("[data-label=rang_normal]"); await p.waitForSelector("text=Penny score 5 of 100");
    await p.click("[data-undo=label]"); await p.waitForSelector("text=Undone");
    await p.click("#close"); await p.fill("#search", ""); await p.click("#filter"); await p.click("[data-more=scan]");
    const csv = join(dir, "s.csv"); writeFileSync(csv, `store,sku,name,price,clearance,status,penny,observedAt\n3844,1099000001,Browser test faucet,200,80,CLEARANCE,false,${new Date().toISOString()}\n`);
    await p.setInputFiles("#csv", csv); await p.waitForSelector("text=1 rows saved and checked"); await p.click("#close");
    await p.fill("#search", "Browser test"); assert.match((await p.locator(".card").allInnerTexts())[0], /60% OFF\s*\$80\.00, was \$200\.00/);
    await p.goBack().catch(() => {});
    console.log("ok filter, more, search, labels, undo and import on a phone");
  }
  await p.close();
}
// The phone copy works from a file with no server.
const phone = join(dir, "phone.html"); writeFileSync(phone, await (await fetch(url + "phone.html")).text()); app.server.close();
const p = await browser.newPage({ viewport: { width: 390, height: 844 } }); p.on("pageerror", (e) => errors.push(String(e)));
await p.goto("file://" + phone); await p.waitForSelector(".card"); await p.locator(".details").first().click(); assert.equal(await p.locator("[data-label]").count(), 0);
console.log("ok phone copy opens offline");
assert.deepEqual(errors, []);
await browser.close(); app.store.close();
