"""Make a separate starter from a tracked website, never from a runtime DB.
Run in website root with a new directory as the sole argument. Check the
result and notices before any distribution. No secrets or private feed setup.
"""
from pathlib import Path
import base64, gzip, json, subprocess, sys

dst=Path(sys.argv[1]).resolve()
dst.mkdir(parents=True,exist_ok=False)
def save(name,data):
    path=dst/name
    path.parent.mkdir(exist_ok=True,parents=True)
    path.write_bytes(data if isinstance(data,bytes) else data.encode())
def cut(s,start,end,repl=""):
    a=s.index(start)
    return s[:a]+repl+s[s.index(end,a):]

names=subprocess.check_output(["git","ls-files","-z"]).decode().strip("\0").split("\0")
exclude=set("""app/cloud.jsx app/discovery.jsx data/seed.mjs scripts/prepare.py scripts/pack.mjs
scripts/clean-release.py scripts/map.py scripts/holdout.mjs worker/cloud.mjs worker/community.mjs
worker/monitor.mjs worker/continuous.mjs""".split())
keep=set(""".gitignore .npmrc cloudflare-env.d.ts components.json drizzle.config.ts eslint.config.mjs
next.config.ts package-lock.json package.json postcss.config.mjs tsconfig.json vite.config.ts
data/zips.json public/favicon.svg public/inter.woff2 public/manrope.woff2 docs/Directory.md
docs/Manrope-OFL.txt docs/Inter-OFL.txt docs/hd-license.txt tests/radar.mjs tests/sqlite.mjs
tests/replay.mjs tests/v81.mjs tests/bench.mjs""".split())
dirs=("app/","components/","db/","drizzle/","hooks/","lib/","public/roads/","public/vendor/","scripts/","vendor/","worker/")
for name in names:
    if name in exclude or not(name in keep or name.startswith(dirs)): continue
    path=Path(name)
    assert not path.is_symlink(), name
    data=path.read_bytes()
    if name=="worker/api.mjs":
        s=data.decode()
        s="\n".join(line for line in s.splitlines() if not any(x in line for x in ['from "./cloud.mjs"', 'from "./community.mjs"', 'from "./monitor.mjs"']))+"\n"
        s=cut(s,"    // Only the server","    if (route === \"snapshot\")","    const owner = true;\n")
        s=s.replace("!owner && !!env.MAC_FEED_URL","false")
        s=cut(s,'    if (route === "cloud-status")','    if (route === "scan-list")','    if (route === "monitor") return json({error:"No desktop scanner"},403);\n')
        data=s
    if name=="worker/jobs.mjs":
        data=cut(data.decode(),"  if (!env.MAC_FEED_URL)", "export async function advance", """  await q(db, "UPDATE scan_jobs SET info='No live feed connected. Saved observations only.' WHERE id=?", j.id).run();
}
""")
    if name=="app/page.jsx":
        s=data.decode().replace('import Cloud from "./cloud";','').replace('import Discovery from "./discovery";','')
        s=cut(s,"          {d.ownerSources ? <PriceRadar","          <section className=\"panel pad stack\" aria-label=\"Price coverage\"",'''          <PriceRadar key={d.settings.zip+"/"+d.settings.radius} d={d} open={open} reload={()=>load()} upload={()=>go(6)}/>
''')
        data=s.replace("            CS\n","            PS\n").replace("The private hosted task reviews saved records each morning at 7 AM Eastern. Standalone installs need their own schedule.","Standalone installs need their own schedule.")
    if name=="app/deals.jsx":
        data=cut(data.decode(),"      {product.reports.filter(x=>x.kind===",'      <div className="fields">')
    if name=="app/tools.jsx":
        data=cut(data.decode(),"      <details>\n        <summary>Using PennyTool",'      <label className="drop">')
    if name=="worker/store.mjs":
        data=data.decode().replace('zip: "45150"','zip: "10001"')
    if name=="tests/radar.mjs":
        data=data.decode().replace("const baseline=await review();","await post('settings',area);\nconst baseline=await review();")
    save(name,data)
    if path.stat().st_mode & 0o111: (dst/name).chmod(0o755)
save(".openai/hosting.json",json.dumps({"d1":"DB","r2":"BUCKET"})+"\n")
pages=json.loads(Path("data/seed.mjs").read_text().split("default ",1)[1].rstrip(";\n"))
directory=[]
count=0
for encoded in pages:
    entries=[]
    for table,keys,payload in json.loads(gzip.decompress(base64.b64decode(encoded))):
        if table!="stores":continue
        assert set(keys)<=set("store name address city state zip lat lon hours link source".split())
        count+=len(json.loads(payload))
        entries.append([table,keys,payload])
    if entries:directory.append(base64.b64encode(gzip.compress(json.dumps(entries).encode(),mtime=0)).decode())
assert count==2033
save("data/seed.mjs","export default "+json.dumps(directory)+";\n")
guide=Path("docs/Owner-mode.md").read_text()
guide=cut(guide,"The private hosted installation","Only data from new input","No scheduled task is included. ")
guide=cut(guide,"The private source archive","It still has only one database","This starter includes a geographic directory and no product data. ")
save("docs/Owner-mode.md",guide)
save("README.md","""# PennyScope • isolated starter

Use Node 24, npm and Bash or WSL. This starter contains 2,033 directory records, no product history or live price service. Set your ZIP after startup.

```bash
npm ci
npm run build
for f in drizzle/*.sql; do
  node --import ./scripts/sites-env.mjs ./node_modules/wrangler/bin/wrangler.js d1 execute DB --config dist/server/wrangler.json --local --persist-to .wrangler/state --file "$f" || exit 1
done
npm run start
```

Open the local loopback URL. To check the scanner run `node --import tsx tests/radar.mjs` and `node tests/v81.mjs` from this folder. Both use an isolated database. For a Web deployment, provision separate private storage and an authenticated access boundary per installation. No customer authentication, tenant partitioning, storefront, recurring job or billing system is included. Never expose the development server publicly.

Read [the operating guide](docs/Owner-mode.md) and audit permissions and attribution before release. Retain third-party license notices and geographic credits. This is source for private evaluation, with no representation of retailer affiliation, current price accuracy or resale clearance.
""")
for p in dst.rglob("*"):
    if p.is_file():
        content=p.read_bytes()
        for needle in [b"appgprj_",b"coopdogg67",b"coopermsick",b"apionline.homedepot.com",b"MAC_FEED_TOKEN",b"penny_new_20261230"]:
            assert needle not in content,(p,needle)
print("Created directory-only starter with",count,"stores.")
