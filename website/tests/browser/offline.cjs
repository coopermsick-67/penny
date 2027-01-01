// The built site in Chromium: what still works with no signal, and backup and restore.
// Start the site first, then: node tests/browser/offline.cjs [address]
const { chromium } = require("playwright"), assert = require("node:assert"), { readFileSync, writeFileSync } = require("node:fs"), { join } = require("node:path"), { tmpdir } = require("node:os");
const base = process.argv[2] || "http://localhost:8788/";
(async () => {
  const browser = await chromium.launch(), ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: true }), page = await ctx.newPage(), errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const api = (route, body = {}) => page.evaluate(([r, b]) => fetch("/api/" + r, { method: "POST", headers: { "X-MAC": "v8", "Content-Type": "application/json" }, body: JSON.stringify(b) }).then((x) => x.json()), [route, body]);
  await page.goto(base); await page.waitForSelector(".dc");
  await page.evaluate(() => navigator.serviceWorker.ready); await page.reload(); await page.waitForSelector(".dc"); await page.waitForTimeout(1500);

  // No signal: the page opens, the cards are there, and a result is kept.
  await ctx.setOffline(true); await page.reload(); await page.waitForSelector(".dc", { timeout: 8000 });
  await page.getByText(/Showing what was saved/).waitFor(); console.log("ok opens with no signal:", await page.locator(".dc").count(), "cards");
  await page.locator(".dc").nth(4).click(); await page.waitForSelector(".item-top", { timeout: 8000 });
  await page.getByRole("button", { name: "Record result" }).click(); await page.getByRole("button", { name: "Could not find it" }).click(); await page.getByRole("button", { name: "Save result" }).click();
  await page.getByText(/Kept on this device/).waitFor(); await page.getByText(/1 result is waiting to send/).waitFor(); console.log("ok result kept on the device");
  const [, sku, store] = new URL(page.url()).hash.match(/item\/(\w+)\/(\w+)/);
  await ctx.setOffline(false); await page.getByText(/1 saved result sent/).waitFor({ timeout: 10000 }); await page.waitForTimeout(1200);
  const mine = (await api("product", { sku, store })).visits.filter((v) => v.store === store && v.outcome === "miss");
  assert.equal(mine.length, 1); assert.equal(await page.getByText(/waiting to send/).count(), 0); console.log("ok sent once when the signal returned");

  // Backup, then restore the same file: nothing changes.
  await page.goto(base + "#/settings"); const [file] = await Promise.all([page.waitForEvent("download", { timeout: 60000 }), page.getByRole("button", { name: "Save a backup" }).click()]);
  const path = join(tmpdir(), "pennyscope-backup-test.json"); await file.saveAs(path); const data = JSON.parse(readFileSync(path, "utf8")); assert.ok(data.products.length > 5000 && data.verifications.some((v) => v.id === mine[0].id || v.sku === sku));
  const input = page.locator('input[type=file][accept*=json]'), small = { products: data.products.slice(0, 300), verifications: data.verifications };
  writeFileSync(path, JSON.stringify(small)); await input.setInputFiles(path); await page.getByText("Nothing was missing").waitFor({ timeout: 20000 });
  const fresh = { ...data.verifications[0], id: crypto.randomUUID() }; writeFileSync(path, JSON.stringify({ ...small, verifications: [...small.verifications, fresh] }));
  await input.setInputFiles(path); await page.getByText("1 missing record restored").waitFor({ timeout: 20000 });
  writeFileSync(path, "{}"); await input.setInputFiles(path); await page.getByText("This is not a PennyScope recovery file.").waitFor(); console.log("ok backup and restore");
  assert.deepEqual(errors, []); await browser.close();
})().catch((e) => { console.log("FAIL", e.message.slice(0, 900)); process.exit(1); });
