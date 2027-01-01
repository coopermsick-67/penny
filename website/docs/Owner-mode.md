# PennyScope owner mode

## Evidence and operation

The default deployment reads your own dated scanner exports and field checks. No retailer session, browser extension, product API key, vendor credits, paid feeds or trial plans are needed. Hosting, file storage and task execution are provided separately and have their own limits. There is no live point-of-sale connection. A list of SKUs alone cannot supply prices.

## Screens

**Deals** opens first: one card per product, best store shown, other stores counted. Items seen in the last 7 days are listed. Older, missed and normal-priced items are set aside, never erased, and Filter can include them. **Stores** and **Trip** use the same list. **More** holds Update prices, Log a price, Barcode lookup, Saved items, Register checks, All saved prices, Recheck radar, Data and activity, and Settings. Every screen and item has its own address, so Back and links work.

Clearance needs a regular and a clearance price from the same store record, at 50% off or more, rounded down. The penny score ranks leads from 0 to 90. A clearance item with no price is a lead whether or not it could be ordered. Your own register checks move the score for similar items: a little after a few checks, more as you add them. Large appliances, and items that rang normal at two other stores, are set aside. Only a register check at that store gives 100. A normal ring gives 5. Profit is an estimate after a 13% fee. Sales you record are stored in the account, are part of the backup, and adjust estimates for similar items.

**No signal.** The site keeps the last prices on the device and opens without a connection. A register result saved then is held on the device and sent once when the connection returns. Receipt photos need a connection. Settings can remove the copy.

**Backup.** Settings saves one file with every table. Restore adds missing records and never replaces or deletes any. Receipt and product photos are not in the file.

**Update prices** has the scan steps, the file import, and held prices. A price is held when the scanned listing number differs from the saved one. Compare both listings, then use or discard it. The Chrome scanner in `pennyscope/scan-connector` can send results straight to this site from a signed-in tab.

**Lowe's** stores and item numbers start with L in files and the database, such as `L1664` and `L1234567`. Screens hide the L. The penny price is $0.02 there. Lowe's prices come from lowes.com for one store, so cards say Online price.

On its first start, this version applies `data/patch.mjs` once: 19 Lowe's stores, register prices recovered from the owner's files and new photo locations. It fills gaps only and needs no database migration.

Use **Log a price** for a newly checked label or register amount, even for a new SKU. For a shelf label, optional on-device OCR suggests an explicitly labeled SKU and a unique dollar amount. Review them before saving. A shelf price does not certify a register reading. Enter an exact store and the price per item. Use a new check to correct an earlier one. A previous purchase does not imply remaining stock.

**Import a scan file** accepts a CSV or JSON array of owner-provided observations. Required store result fields are store, sku, observedAt with a zone and source. Keep leading zeros. Provide clearance or localPrice in dollars for a store amount. The price field normally describes the comparison amount. A recognized PennyTool row with a matching identifier can also contain a literal one-cent amount in its price field. Use the authorization checkbox only for real store price observations. Missing prices, percentages and estimated values never count as one cent.

**Review saved prices** ranks existing evidence for the saved ZIP. Location searches do not change the scheduled ZIP. The private hosted installation has an independent hourly task. Its revision 3 instructions are in data/refresh-guide.mjs, served after sign-in at GET /api/refresh-guide with the X-MAC header. A source copy includes no schedule or credentials. The inbox accepts 60 rows per request, with resume by file hash and page number. The owner can review as many batches as hosting supports. Only data from new input can establish a new price. In-app alerts carry the time at which the change was processed. Check the observation time before travel.

## What the radar evaluates

* Confirmed register observations and uncontested store prices expire from the current count after 24 hours. The price history and store details remain available. A new conflicting price, failed identity check or withdrawn price prevents an unverified penny from remaining current.
* Price disappearance requires a saved lower-than-regular local amount within 30 days, followed by a clearance observation with no amount. A failed request alone never creates one. The latest observation must be no more than seven days old. A missing amount is a reason to recheck.
* The default list prioritizes disappearances, other nearby one-cent records and recent signals with location or pickup support. The secondary filters include flags and markdowns of at least 50% or 75%. Cross-store signals require an identical SKU inside the search area. A neighboring price never becomes a price at your store. A recent unsuccessful visit suppresses recommendations. Stock ages out after 12 hours. An empty stock field stays unknown.
* Ranking is heuristic. No calibrated win rate or superiority over a competitor is claimed. Some flags can reflect delivery eligibility alone. The latest scan stores one summary. Older prices and verifications remain in the normal history. New SKU records are shown with their catalog addition time.
* Price observations from an external service are disabled by default. A legacy client cannot turn these on. Industry pricing access and redistribution terms require independent review.

## Saved response files

A local JSON envelope with format set to pennyscope-responses-v1 and a batches array can preserve valid results from an authorized export that also contains errors. Each batch needs a store, original observedAt, numeric httpStatus, requested array containing sku and internet string pairs, and a body with data.products. Only 200 and 206 are eligible. An ambiguous partial batch is skipped. Indexed product errors exclude only the affected index. Missing or mismatched mappings, wrong pickup locations, duplicate identities and unknown timestamps cannot create price credit. This file parser has no network access. Avoid sending credentials and headers. A partial or rejected batch never implies zero local deals.

## Reuse and distribution

The private source archive includes historical owner data, a fixed Site identity, product photos, earlier optional integrations and the original add-on. Do not distribute it to customers. The separate starter removes the owner's seed history, product photos, integration endpoints, account identity, scheduled instructions, extension and live configuration. It still has only one database per installation. Use isolated, authenticated installations for private pilots. Do not open one database to multiple customers. Before a commercial launch, verify data rights, attribution, privacy, authentication, retention, security, product naming, deployment quotas and costs. Do not market the product as a live retailer or checkout feed.

The signal logic was independently implemented. No code or datasets were taken from Penny Lane. References for review include [Penny Lane](https://github.com/BaesTheorem/penny-lane), [GitHub licensing](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/licensing-a-repository), [Home Depot terms](https://www.homedepot.com/c/Terms_of_Use) and [Penny Pinchin’ Mom terms](https://pennypinchinmom.com/terms-of-use/). Keep geographic and bundled library notices. See docs/Directory.md, docs/hd-license.txt, docs/*-OFL.txt, public/vendor and vendor.
