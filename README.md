# PennyScope

The website folder contains the hosted source. Keep it private. It includes historical scanner records in the original seed. It excludes credentials, the live database. The optional-extension folder contains the standalone PennyTool 6.3 Chrome add-on. Production uses the existing private Sites project. The previous URL and X-MAC internal request header preserve compatibility.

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

Open the loopback URL from Wrangler. Keep local testing private. The hosted access gate is absent locally. On first load the historical seed is imported. Use Scan now for cloud discovery. The private hosted schedule is separate from the code. Copying the files does not copy or enable a schedule.

## Operation

The hosted task requests POST /api/cloud-scan with an empty JSON object and reads back POST /api/cloud-status. Only the hosted owner-private service should run this unattended. The site limits scans to one per 15 minutes. A scan requests a rotating product sample across up to 20 stores, subject to timeouts and data availability. The national list is checked every six hours. Customer-visible prices, clearance flags and register confirmations are separate. A national report has no store price. Upstream errors or no observations mean coverage is unknown. The dashboard shows the last attempt. Check the recorded observation dates before traveling. No browser extension is needed for this path. Earlier project notes refer to the optional desktop workflow.

Run tests inside website with Bash.

```bash
for suite in cloud-live cloud continuous monitor v81 checks pilot; do node "tests/$suite.mjs" || exit 1; done
```
