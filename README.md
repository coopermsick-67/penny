# PennyScope

Finds clearance at 50% off or more and likely $0.01 (Lowe's $0.02) items at stores near you.

| Folder | What it is |
| --- | --- |
| [website](website/README.md) | The private website you use on your phone. |
| [pennyscope/scan-connector](pennyscope/scan-connector/README.md) | The Chrome scanner. It reads store prices and sends them to the website. |
| [pennyscope](pennyscope/README.md) | The same idea as a program that runs only on your computer. |
| optional-extension | The older scanner, kept for reference. |

The website cannot read store prices by itself. New prices come from the scanner on your computer.

## Update the website

1. In the website, open More, Settings, **Save a backup**.
2. Load this `website` folder into your existing private Sites project and publish it. Keep it private: it holds your scan history.
3. Open it once. Saved prices and results stay. If something is missing, use **Restore a backup** in Settings.

## Update the scanner

In Chrome, open `chrome://extensions`, turn on Developer mode, and click Reload on PennyScope Scan. For a first install, use Load unpacked and pick `pennyscope/scan-connector`.

## Run the website on your computer

Node 24, in Bash or WSL:

```bash
cd website
npm ci
npm run build
for f in drizzle/*.sql; do
  node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --config dist/server/wrangler.json --local --persist-to .wrangler/state --file "$f" || exit 1
done
npm run start
```

## Tests

```bash
cd website && npm test          # every server and rules test
cd pennyscope && npm test       # local app and scoring rules
```

GitHub runs both on every push. These need Playwright with Chromium, so run them by hand:

```bash
cd pennyscope && npm run test:browser   # the real extension against fake store sites
cd website && npm run test:browser      # the running website with no signal, backup and restore
```

The store sites in these tests are imitations. They prove the scanner's logic, not that the live sites still answer the same way.

`node tests/replay.mjs /path/to/export.csv` in `website` replays one of your own exports in a throwaway database. `python3 scripts/clean-release.py /path/to/new-folder`, run inside `website` in a Git checkout, makes a blank copy without your data.
