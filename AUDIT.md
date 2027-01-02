# Audit, 2 January 2027

## Scanner faults fixed

1. Most "penny fingerprint" flags were false. Any clearance item without a price counted, including items that only ship from a warehouse. In a live page of 24 items from Milford, 4 would have been flagged, one of them a $669 item with no store stock. A flag now needs units at the store or a markdown that an earlier scan saw there. The same rule was wrong in `website/lib/observations.mjs`.
2. Markdowns were measured against the already reduced price, so $199 to $99 read as 0% off.
3. $22.74 of $45.47 is 49.99% and was filed as 25% off. The same happened at 75% and 90%.
4. Only a fixed list of SKUs was checked. The scanner now reads each Home Depot store's whole In-Store Clearance list.
5. One refusal stopped every scheduled scan until a manual click. Now the scanner waits 6 hours or more and tries once.
6. A $0.01 find on a store's first scan never raised an alert.
7. Sign-in was required although prices load without it.

## Added

* Lowe's scanning, including single checks of items reported at 2 cents.
* Penny lists that are checked first and kept apart from prices seen at your stores.
* A desktop program with the scanner inside, a tray icon, alerts and a schedule.
* A schedule you set yourself: any scan, on any days, every few hours or at exact times. Standard is both stores every 6 hours and a deep scan on Sunday at 10 PM.
* A deep Lowe's scan: every chosen store, 48 clearance searches instead of 16 and up to 80 pages a store. It keeps its place when it is interrupted. One button runs it after the Home Depot deep scan.
* A public web page with deals, penny list, item check, trip list and store finder. Deals reach it by QR code, link or file.

## Older site

* Next.js, zod, sharp and others updated. `npm audit --omit=dev` went from 8 advisories, one critical, to none. Development tools still have 15, mostly through the Cloudflare packages, which need a breaking upgrade.
* The Penny Pinchin' Mom collector is removed. That site's terms forbid automated collection.
* The Penny Recon feed the site reads now answers 404. The code reports it as unavailable and carries on.
* `npm run lint` reports 58 errors. Some are in bundled third-party files and the rest in existing components. Left alone.

## Open

* **This repository is public**, while its README says the scanner history inside must stay private.
* Lowe's page fields come from public write-ups and have not been checked against a live page. Lowe's refused the machine this was built on.
* Selecting a Lowe's store automatically is also unproven. If it fails, pick the store in the Lowe's window.
* Home Depot answered the build machine at first and later refused it. The full sweep was tested on a saved live response, not end to end.
* The Windows build was made on Linux and has not been started on Windows. The Linux build of the same code passed every test.
* Both retailers' terms restrict automated access. The scanner reads at a modest pace, stops when refused and does nothing to get around a block.
