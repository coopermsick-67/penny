# PennyScope

Finds penny ($0.01) and 50%+ clearance leads at the 18 Home Depot stores within 50 miles of 45150. It runs on your computer. Your data stays there.

## Start

1. Install Node 22.13 or newer from nodejs.org.
2. In this folder run `node server.js`. There is nothing else to install.
3. Open http://localhost:4515.

Your data is saved in `userdata/`. Copy that folder to back it up.

## Scan

1. In Chrome open `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and pick the `scan-connector` folder here. Remove the old scanner first.
2. Sign in at homedepot.com and leave that tab open.
3. Click the PennyScope toolbar button. Choose **Penny and clearance** or **Clearance 50%+ only**, then **Run scan**.
4. Choose **Download Full Results CSV**.
5. In PennyScope open Filter, Scan center, **Import scan CSV**.

If Home Depot refuses a request the scan stops and keeps everything priced so far. Import that, and press **Resume** later for the rest. The scanner does not disguise itself or retry a refusal.

**Save products on this page** reads the Home Depot page you have open and sends nothing. Use it on clearance pages to add SKUs that are not in the catalog.

### How long it takes

A full scan is 2,160 price requests (1,438 SKUs, 12 at a time, 18 stores), plus aisles for deals only, plus up to 300 SKU searches at the end. The older scanner took 12 minutes on its one recorded full run. This version sends fewer requests but has not been timed on the live site.

### Files from another price service

The same import accepts any CSV that has store, SKU, regular price, clearance price and a time on every row. Column names such as `storeId`, `storeSkuNumber`, `originalPrice`, `clearancePrice` and `scrapedAt` work.

## In the store

Filter, **Save a phone copy** downloads one file. Send it to your phone and open it there. It is read only, so record register checks on the computer.

## Rules it follows

- A percent off needs a regular and a clearance price from the same row, store and time.
- A fingerprint means clearance status with no price. Only a register scan proves a penny, and only for that store.
- The penny score ranks leads. It is not a chance. Accuracy stays "not measured" until 30 scored register checks.
- Resale prices, profit, speed and the Monday Route are estimates and say so.

## Tests

`npm test` needs only Node. `npm run test:browser` also needs Playwright with Chromium. The scanner test uses a fake Home Depot.

## Layout

`server.js` web server. `lib/` rules, scoring, resale, import, route. `public/` the screen and photos. `scan-connector/` the Chrome scanner. `data/` starting data, with the original rows in `data/source/`. `tools/build-seed.js` rebuilds `data/seed.json`.
