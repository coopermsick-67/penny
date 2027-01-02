# PennyScope

Finds clearance and penny items at Home Depot and 2 cent items at Lowe's. The scanner is built into a desktop program. The same interface runs as a web page for your phone.

| Folder | What it is |
| --- | --- |
| `desktop/` | The Windows program. It runs the scanner in the background and shows the interface |
| `scanner/` | The scanner engine, used by the desktop program |
| `app/` | The interface, also published as the public web page. It contains no private data |
| `website/` | The earlier private owner site, described further down |

```bash
cd desktop && npm ci && node node_modules/electron/install.js
npm start                       # run from source
node package.mjs win32 x64      # build the Windows folder in desktop/dist
```

Tests, none of which contact a retailer: `npm test` in `scanner`, `npm test` in `desktop` (needs Playwright and a display) and `node tools/test-app.mjs`. Run `node tools/build-app.mjs` after changing store, ZIP or list files in `scanner`.

`vercel.json` publishes only `app/`. Import the repository in Vercel, or drop the `app` folder on [vercel.com/drop](https://vercel.com/drop). [AUDIT.md](AUDIT.md) lists what was found and changed.

# Earlier owner site

The website folder contains the hosted source. Keep it private, which means the repository has to be private too. It includes historical scanner records in the original seed. Credentials and the live database are excluded. Production uses the existing private Sites project. The previous URL and X-MAC internal request header preserve compatibility.

## Installation

Use Node 24 and npm in Bash or WSL. On a fresh local database run these commands from the extracted folder.

```bash
cd website
npm ci
npm run build
for f in drizzle/*.sql; do
  node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --config dist/server/wrangler.json --local --persist-to .wrangler/state --file "$f" || exit 1
done
npm run start
```

Open the loopback URL from Wrangler. Keep the private seed, photos and scanner exports internal. Hosted authentication and scheduled tasks are separate from local code.

## Current release

The owner dashboard reviews the saved ZIP and local history. Log price supports new store SKUs, on-device shelf label recognition and explicitly confirmed register readings. The inbox resumes owner-provided exports. The default setup makes no external requests for price data. Older integrations and the optional extension are retained for private compatibility and isolated testing. No automatic external price source is active. See [the full operating guide](website/docs/Owner-mode.md) for freshness, matching and licensing limits.

An HTTP 206 with no products supplies no prices. The file importer can keep valid items from individually indexed partial responses and continue after an invalid store batch. Never treat a missing price or scanner flag as a completed purchase.

## Tests

Run inside website with Node 24.

```bash
for suite in community cloud-live cloud continuous monitor v81 checks pilot; do node "tests/$suite.mjs" || exit 1; done
node --import tsx tests/scan-dashboard.mjs
node --import tsx tests/radar.mjs
# Optional private CSV replay
node tests/replay.mjs /path/to/export.csv
```

To create a separate blank starter use python3 scripts/clean-release.py /path/to/new-directory inside a tracked website checkout. The private archive contains no Git metadata. Use the supplied separate starter or run the helper in a Git clone. Keep this archive private.

## Live acceptance check

The deployed review on December 31 at 9:37 PM Eastern for ZIP 45150 returned 19 directory stores, 18 with stored history, 11,680 saved store and SKU pairs, 39 historical price disappearances and zero stores with a fresh local price. A replay of the 4,246-row earlier scanner export in an isolated database added no duplicate observations. The scanner suite uses controlled inputs to test detection of new exact amounts. It cannot establish live retailer coverage or an accuracy rate.
