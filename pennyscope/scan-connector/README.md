# PennyScope scanner

A Chrome add-on that reads Home Depot and Lowe's prices in your own browser and sends them to PennyScope.

## Set up once

1. In Chrome open `chrome://extensions` and turn on **Developer mode**.
2. Choose **Load unpacked** and pick this `scan-connector` folder. Remove any older PennyTool scanner.
3. Pin **PennyScope Scan** from the puzzle icon.

After an update, replace the folder and press the reload arrow on the card. Chrome asks you to allow lowes.com the first time.

## Scan Home Depot

1. Sign in at homedepot.com and leave that tab open.
2. Open your PennyScope website in another tab and sign in.
3. Click the scanner, then **Scan Home Depot**. It prices every SKU whose Internet number it knows, at 18 stores. The popup shows how many that is.
4. Click **Send results to website**, or use **Files and settings** to download a CSV.

### Find products it does not know yet

Open a Home Depot clearance, category or search page and click **Pages to scan**, then **Add this page to the scan**. Every new scan first reads that list, up to 10 pages of it, adds the products it does not know, then prices them at all stores. You can add 10 lists. No list is included, because which one is useful depends on what you resell.

This part was tested on an imitation page only. If the popup says a list could not be read, the live page looks different: use **Save products on this page** instead.

## Scan Lowe's

1. At lowes.com set **My Store**. One store is scanned at a time.
2. Click **Scan Lowe's**. It opens its own tab, reads your list pages slowly, then looks up single items, and closes the tab.
3. Click **Send results to website**. For another store, change My Store and scan again.

Two clearance pages are included. To add more, open any Lowe's list, category or search page and click **Add this page to the scan**. To follow single items, use **Add items to scan** with the item numbers from the shelf tags. Each scan reads up to 15 pages a list and 60 single items.

- Prices are the ones lowes.com shows for that store. Clearance on the shelf can be lower.
- $0.02 rarely shows online. When a clearance price disappears, the item becomes a **PRICE GONE** lead. Only the register proves $0.02.
- A percent needs both prices in one Lowe's price record. Otherwise no percent is shown.
- The page layout came from public write-ups and the tests use a fake Lowe's. If Lowe's changes its pages, the scan says it cannot read them and saves nothing.
- Lowe's and Home Depot restrict automated reading in their terms. Using this is your decision, and a store may refuse it or limit your account.

## Keep scanning

Open **Keep scanning**, tick Home Depot, Lowe's or both, and pick how long to wait after each scan, from 1 to 24 hours. The first scan starts at once. New results go to the website if it is open in a tab.

- The computer must stay awake with Chrome open. Stay signed in to homedepot.com.
- HTTP 403 or a check page turns that store off until you click **Resume**.
- HTTP 429 waits at least 6 hours, then carries on where it stopped.
- The scanner does not disguise itself or work around a refusal. A longer wait is less likely to be refused.

## Other buttons

- **Save products on this page** reads the Home Depot or Lowe's page you have open. A Lowe's page is reloaded first.
- **Pause** holds a scan between requests. **Resume** continues an unfinished one.
- **Send results to website** sends deals first, then one row for each other product so the website learns its name. Sending twice is safe.
