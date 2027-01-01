# PennyScope audit, January 1, 2027

Line numbers are from the zip `PennyScope-full-2027-01-01`. **A** is `server/src/actions.ts`, **U** is `client/src/App.tsx`, **S** is `scan-connector/background.js`, **C** is `scan-connector/core.js`.

## Why it was not working

1. **The scanner searched before it priced.** Up to 1,200 SKU searches ran first (S, `lookupUnmapped` call in `startRun`). One refusal ended the run with zero prices, and Resume repeated the same searches. On a fake site that refuses searches, the old scanner saved 0 prices and the new one saved 2,876.
2. **A refusal threw away prices already collected at that store** (S, `result.stats.blocked` branch).
3. **3,600 of its requests could never find a deal.** They asked for aisles of SKUs with no Internet number, so no price (C, `deepAisleUnmapped: true`).
4. **50-74% clearance was missing.** The starting data has 2 such rows out of 546, and the scanner skipped aisles for anything under 75% (S, `c * 4 <= p`).
5. **The default screen showed 2 items at Milford, both already bought.** The Hunt gate hid every open lead, including Paige.
6. **Imports lost their own proof.** A scan imported through the app was marked Unverified unless its filename contained "pennytool" (A:142, A:7872).

## Score, self-graded on the same rubric

| Category (50 each) | Before | After |
|---|---|---|
| Data accuracy | 27 | 44 |
| Scan coverage | 15 | 26 |
| Scoring honesty | 24 | 42 |
| Mobile UX | 31 | 45 |
| Photo coverage | 36 | 37 |
| Import reliability | 16 | 46 |
| Performance | 22 | 46 |
| Code quality | 14 | 42 |
| Security | 28 | 43 |
| Resale usefulness | 28 | 34 |
| **Total** | **241** | **405** |

Coverage stays low because 72% of the catalog still cannot be priced. Photos barely moved because no new photos were obtained.

## Counts

| | Before | After |
|---|---|---|
| Store and SKU rows | 2,448 | 2,448 |
| Clearance shown as verified | 556 | 546 at 50%+, every one traced |
| Verified with no source row | 9 | 0 |
| Penny Hunt list, all stores | 36 | 253 |
| Penny Hunt list, Milford | 2, both bought | 19, 3 of them bought |
| Dashboard response, same machine | 1.2 s | 0.004 s, or 0.07 s after a change |
| Server code | 8,325-line file, mostly dated one-time imports | about 700 lines |
| Tests for this app | 0 | 25, plus 2 browser runs |

"Before" verified counts come from the December 31 snapshot. 36 is the figure in the January 1 summary. The longer Hunt list is a looser gate (score 60 rather than 75, no aisle required), not proof of more pennies.

## Defects found and fixed

**Made-up or wrong numbers**
- Percent off was rounded: $0.01 against $135.38 showed 100%, and 49.996% counted as 50% (A:156, A:1000, A:1006, C `pctOff`, `bandOf`). Now floored from cents.
- The price trend was backwards, so a rising price earned "declining" points (A:890).
- A fingerprint was stored as a 1 cent price (A:504, A:529).
- Regular and clearance prices could come from different dates (A:7949).
- A missing scan time became "now" (A:2737, A:2758), and stock time was always "now" (A:2096, A:2104, A:2115).
- $0.00 and negative prices counted as pennies (A:2712).
- Nine West Chester prices were verified with no source row: 1005557854, 420344, 420034, 1000030213, 1008464234, 1011162203, 1003097311, 1013994961, 1009748041. Now Unverified.
- Accuracy counted associate lookups as register hits and tag prices as misses (A:2549, C `labelOutcome`).
- Route profit used the penny score as if it were a chance (A:1402). It now uses your record: 5 of 44 leads rang $0.01.
- Catalog counts were typed in by hand (A:28, A:8212). Now counted.

**Imports**
- Rows were written one at a time with no undo and no repeat-file check (A:7892). Now one transaction, read back and compared, or undone.
- Clearance from 25% off was let in (A:2716). A scan showing a regular price never retired an old lead.

**Screen**
- Up to ten badges on a card (U:488), pinch zoom blocked and an old title (`client/index.html:5`), long explanation panels (U:2420 on).
- Starting labels overrode your later ones and could not be undone (A:183).

**Build**
- It needed a private package that is not in the zip and had no tests.

## Checks

- Doherty 1010206761: confirmed, 100. Paige 1014896259: fingerprint, 83. Grill cover 1012594747: rang normal, 5. Kohler 1012612078: unverified, no percent.
- All 546 verified clearance rows matched to a dated source row, 0 errors. `npm test` prints a sample of 20.
- 16 rows at exactly 75% were checked as possible derived prices. All came from scan rows.
- 375x667 and 390x844: no sideways scroll, first card at 163 px, 3 and 4 whole cards.

## Exact photos

| | Have | Total |
|---|---|---|
| Penny | 476 | 601 |
| Clearance 75%+ | 477 | 544 |
| Clearance 50-74% | 2 | 2 |
| Under $1 | 148 | 167 |
| Dollar deals | 61 | 95 |
| Unverified | 31 | 57 |

An item can be in more than one row. 54 SKUs still need a photo and show a labeled placeholder. Home Depot refused an automated photo download, so none were added. The next scan asks for them by exact SKU from your own browser.

## Worth checking by hand

- The grill cover and the Bratten sink are both recorded as ringing $18.03 at Milford, one day apart. One may be a copy mistake.
- SKUs 1005492729 and 1008088959 share one photo. Both are the Glacier Bay Ryden faucet.

## Not proven, and limits

- **The new scanner has not run on the live site.** It was tested in real Chrome against a fake Home Depot. The photo lookup and "Save products on this page" depend on field names I could not confirm live.
- **Home Depot can still refuse scans.** There is no workaround in here. Fewer requests should help, but that is not measured.
- 1,553 of 5,433 SKUs can be price checked. The rest need an Internet number.
- Expect almost no 50-74% items until you run a new scan.
- This is a separate local app. It does not update your hosted tracker, and changes made there after the December 31 snapshot are not here, apart from that day's scan.
- Resale percentages are assumptions corrected by three recorded sales.
- I read the main server, scanner and screen code. I did not read every line of the dated import functions (A:3036-3400, A:4378-7239) or all of U. None of that code was carried over.
