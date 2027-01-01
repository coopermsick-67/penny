# PennyScope

**Start with [pennyscope/](pennyscope/README.md).** It is the current app: one local program with its scanner inside. See its [audit](pennyscope/AUDIT.md). The `website` folder below is the hosted version, redesigned around deals in January 2027. The `optional-extension` folder is the older add-on.

## Older hosted version

The website folder contains the hosted source. Keep it private. It includes historical scanner records in the original seed. Credentials and the live database are excluded. The optional-extension folder contains the standalone PennyTool 6.3 Chrome add-on. Production uses the existing private Sites project. The previous URL and X-MAC internal request header preserve compatibility.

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
for suite in deals community cloud-live cloud continuous monitor v81 checks pilot; do node "tests/$suite.mjs" || exit 1; done
node --import tsx tests/scan-dashboard.mjs
node --import tsx tests/radar.mjs
# Optional private CSV replay
node tests/replay.mjs /path/to/export.csv
```

Run npm test in optional-extension for the archived add-on tests. To create a separate blank starter use python3 scripts/clean-release.py /path/to/new-directory inside a tracked website checkout. The private archive contains no Git metadata. Use the supplied separate starter or run the helper in a Git clone. Keep this archive private.

`npm run test:browser` in `pennyscope` also loads the real scanner in Chromium and posts its results to the real website server code.

## Publishing the website

Export a recovery file from Settings first. Then load this `website` folder into the existing private Sites project and publish it. The first open applies a one-time data update. Product photos moved to unguessable names and the schedule guide moved behind sign-in, so an hourly task that read `/refresh-guide.txt` must now read `/api/refresh-guide`.

## Live acceptance check

The deployed review on December 31 at 9:37 PM Eastern for ZIP 45150 returned 19 directory stores, 18 with stored history, 11,680 saved store and SKU pairs, 39 historical price disappearances and zero stores with a fresh local price. A replay of the 4,246-row earlier scanner export in an isolated database added no duplicate observations. The scanner suite uses controlled inputs to test detection of new exact amounts. It cannot establish live retailer coverage or an accuracy rate.
