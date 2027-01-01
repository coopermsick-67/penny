# PennyScope

Finds penny ($0.01) and 50%+ clearance leads at 18 Home Depot stores, and $0.02 and 50%+ clearance leads at 19 Lowe's stores, within 50 miles of 45150. It runs on your computer. Your data stays there.

## Start

1. Install Node 22.13 or newer from nodejs.org.
2. In this folder run `node server.js`. There is nothing else to install.
3. Open http://localhost:4515.

Your data is saved in `userdata/`. Copy that folder to back it up.

## Scan

See [scan-connector/README.md](scan-connector/README.md) for setup, Home Depot, Lowe's and continuous scanning.

To load a scan here, open **Files and settings** in the scanner and choose **Download full results CSV**. Then in PennyScope open Filter, Scan center, **Import scan CSV**.

### How long it takes

A full Home Depot scan is 2,160 price requests (1,438 SKUs, 12 at a time, 18 stores), plus aisles for deals only, plus up to 300 SKU searches at the end. The older scanner took 12 minutes on its one recorded full run. This version sends fewer requests but has not been timed on the live site.

### Files from another price service

The same import accepts any CSV that has store, SKU, regular price, clearance price and a time on every row. Column names such as `storeId`, `storeSkuNumber`, `originalPrice`, `clearancePrice` and `scrapedAt` work.

## In the store

Filter, **Save a phone copy** downloads one file. Send it to your phone and open it there. It is read only, so record register checks on the computer.

## Rules it follows

- A percent off needs a regular and a clearance price from the same row, store and time.
- A fingerprint means clearance status with no price, whether or not the item can be ordered. Only a register scan proves a penny, and only for that store.
- The penny score ranks leads. It is not a chance. Accuracy stays "not measured" until 30 scored register checks.
- Resale prices, profit, speed and the Monday Route are estimates and say so.

## Tests

`npm test` needs only Node. `npm run test:browser` also needs Playwright with Chromium. The scanner tests use a fake Home Depot and a fake Lowe's.

## Layout

`server.js` web server. `lib/` rules, scoring, resale, import, route. `public/` the screen and photos. `scan-connector/` the Chrome scanner. `data/` starting data, with the original rows in `data/source/`. `tools/build-seed.js` rebuilds `data/seed.json`.
