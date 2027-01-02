This folder is the scanner engine inside the PennyScope desktop program.
You do not need to install it in a browser. See README.md in the main folder.
It can still be loaded in Chrome as an unpacked extension, described below,
if the desktop program is ever refused by a retailer and your Chrome is not.

PennyScope Scanner 7.0

INSTALL
1. Open chrome://extensions, turn on Developer mode, click Load unpacked and pick this folder.
   Updating from 6.3: replace the files in the same folder, then click Reload. Your history stays.
   Chrome asks you to accept lowes.com access once.
2. Open the dashboard, then Settings. Choose your ZIP or stores.
3. On lowes.com choose your store once.
4. Click Scan Home Depot clearance, then Scan Lowe's. The first scan of a store is a quiet baseline.
   Scheduled scans then run by themselves while Chrome is open and the computer is awake.

WHAT RUNS BY ITSELF
- Home Depot clearance: the complete In-Store Clearance list of every store you chose, every 4 hours in the daytime.
  New SKUs are learned automatically. Items at 50 percent off or more get a direct price and aisle check.
- Left the list: an item that was 50 percent off or more and disappears from a store's list is checked directly and reported.
- Lowe's: reported 2 cent items and your own deep markdowns are checked one by one, then clearance pages in rotation.
- Morning, deep and watchlist scans from 6.3 still run. They now include the clearance list.
- A scan that Chrome interrupts continues by itself. After a refusal (HTTP 401, 403 or 429) it stops, waits 6, 12 or 24 hours and tries once.

PENNY LISTS
Add items pastes a list. The toolbar popup adds the item numbers on the page you have open. Listed items are always checked first.
Use lists for yourself and follow the terms of the site they come from.

WHAT THE SIGNALS MEAN
- $0.01 or $0.02 listed: the retailer's own page shows that amount for that store.
- Price gone: this store showed a clearance price before and no longer does.
- Penny lead: on clearance, units on the shelf, no price shown.
None of these is a register price. The store decides whether it sells the item.

LIMITS
- Lowe's publishes no data format. If its pages change, scans stop with a clear message instead of guessing.
- Choosing a Lowe's store by number presses the page's own button. If that fails, results are saved under the store the page reports.
- Retailer terms restrict automated access. This runs in your own browser at a slow pace for personal use. You decide whether to use it.

TESTS
npm test              all logic and service worker tests
npm run test:browser  loads the extension in Chromium against stand-in pages. Needs Playwright.

Directory sources and licences are in DIRECTORY.md.
