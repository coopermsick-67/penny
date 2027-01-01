# PennyScope

Read [Owner mode](docs/Owner-mode.md) first. The default site and hourly review process only the owner’s supplied scans and price checks. Archived integrations are inactive.

Private single-owner research workspace. Keep the hosting policy owner-only. This repository contains the owner's compressed scan evidence and historical field outcomes. Never publish the source, recovery exports or receipts publicly.

## Operation

Use the ZIP control to choose a search area. Select stores in Store Explorer, then choose Review data. A review checks recorded coverage and reconciles existing evidence. Only a configured, authorized feed can make new local price requests. Import Scanner Data accepts PennyTool CSV, arrays of JSON records and lists of identifier strings. See the format help in that screen. Search by exact identifier, review provenance, record the exact shelf or register outcome, and save a redacted receipt if appropriate. Record only amounts you saw yourself.

The directory, geocodes and attribution appear in docs/Directory.md. The map uses simplified 2025 US Census TIGER/Line primary roads nationwide, 2025 primary and secondary roads around the pilot region and 2024 cartographic state boundaries. The data is illustrative at street scale. Confirm travel in Google Maps. For phone use, open the private URL in Safari and use More, then Barcode lookup. Camera and GPS need browser permission. A photo or manual lookup is available. Offline field guides are standalone HTML downloads. Device-local copies persist until removed. CSV contains full text identifiers, import these columns as text in spreadsheet software. Print the trip and select Save as PDF to create a field guide.

## Project

Node 24, Vinext, React, server-side Worker, D1 binding DB and R2 binding BUCKET. Use npm ci and npm run build. For standalone local use apply each drizzle/*.sql once to the local D1 database using Wrangler with --local --config dist/server/wrangler.json --persist-to .wrangler/state, then npm run start. The private hosting boundary is absent in local development. Bind local development only to a trusted machine. Production requires Sites authentication and private access for all content, including static files and service writers. No database password or stock credentials are embedded. Run node --import tsx tests/radar.mjs to verify the current review mode. To replay a local export in isolation run node tests/replay.mjs /path/to/your.csv. Never change this project to public access.

The app automatically loads data/seed.mjs in idempotent chunks on first opening. It is a complete runnable snapshot, so the original archives are unnecessary. To rebuild that input from a separate private workspace, scripts/prepare.py expects archive/, original/, oldcatalog.json and geodata/ as described in its source. Then use node scripts/pack.mjs. Preserve assigned identities on future releases. Add new data through the import API. Schema changes use db/schema.ts then npm run db:generate and a new migration. Never edit already applied migrations.

Run npm test for every suite at once, or one file with node tests/NAME.mjs. tests/pilot.mjs is a dated integration pilot. Its initial expected counts cover the first 24 hours after the December 30 export. Use the pinned test time in that script. The benchmark uses in-memory synthetic data only. Save a backup in Settings. Restore a backup in Settings adds missing records to the current site and never replaces newer ones. For a new local database use node scripts/restore.mjs recovery.json new.db. Download receipt files separately through Register checks. The exporter reads successive pages and should be used during a quiet period.

The optional MAC_FEED_URL is a server-only fixed HTTPS endpoint approved to return a JSON object containing rows. Optional MAC_FEED_TOKEN is a bearer credential for that one endpoint. No redirects. The adapter expects at most 2,000 records and 4 MB per response. The source must supply its own delta or bounded snapshot. Each row provides store, sku, source, observedAt with an offset, localPrice in dollars if known, regularPrice, availability, stockSource of store and matching stockLocationId for local quantity. Do not connect unauthorized or estimate-only services. Full feed authentication and quotas must be verified separately before activation.

data/refresh-guide.mjs defines the service workflow. Read the audit report delivered with this project for assumptions, pilot limits, evaluation and known gaps. scripts/holdout.mjs compares eligible frozen rankings by version with a preselected test start. It cannot infer improvement from small samples. Static libraries, fonts and directory notices are in public/vendor and docs.

## Legacy scanner reference for isolated tests

The following sections document the previous mode. External lookups, feed polling, desktop scheduling and community retrieval are inactive on the current site. No response from a remote store can be guaranteed.

The owner-only hourly action and Scan now both POST to /api/cloud-scan. The saved ZIP determines the stores. The scanner tries the store query with pickup details and falls back to the basic query on a schema error. Errors for a specific product exclude that product. An unscoped partial response ends the direct lookup. Access restrictions pause retailer queries for 24 hours. Empty results do not count as store coverage. After a successful price query, the service can resolve one unmapped SKU per hour by exact match. National reports and inferred flags cannot establish a local penny price.

The hourly scan also reads the optional fixed server-side MAC_FEED_URL described above, including when the direct source fails or is paused. Only in-area, timestamped prices from the past day qualify. Set MAC_FEED_TOKEN only on the server. Without that feed the dashboard shows its disconnected state. The exact penny count is a snapshot of uncontested one-cent store/SKU records for the last 24 hours at scan time. It is not a count of register checks or confirmed stock. Run node tests/cloud-live.mjs for the isolated failover suite.

### Legacy shopper reports

The scheduled cloud scan now refreshes the public Penny Recon index and reads dated reports from individual product pages. No browser extension or account is needed. POST /api/community-scan checks just this source when due. The shared lock allows a check every 50 minutes. Permission and rate errors pause this source for 24 hours. At most six eligible item pages are read per run. Changes in the index or saved ZIP take priority. Reports are filtered against the saved ZIP and radius, not transient device coordinates.

A SKU and an Internet number must agree with any existing mapping. State totals identify pages worth checking. A local report requires the correct SKU on the page, a matching state and store number, and a valid day within 30 days. A same-day penny report can send one in-app notification per store and SKU, using Eastern calendar days. A conflicting report suppresses the alert. Shopper reports never create store price observations, stock counts, register confirmations or price-coverage credit. A failed direct scan leaves local prices unknown. A previous shopper find may already be gone.

For verification run node tests/community.mjs and node --import tsx tests/scan-dashboard.mjs in addition to the cloud suite. Both use isolated test databases. The dashboard test renders the React component against the real API handlers with controlled sources. No test writes to the hosted site.
