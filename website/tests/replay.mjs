// Read one owner-supplied CSV locally. Does not touch the hosting environment.
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {runInNewContext} from "node:vm";
import {strict as assert} from "node:assert";
import {connect} from "./sqlite.mjs";
import {bootstrap,one} from "../worker/store.mjs";
import {inbox} from "../worker/intake.mjs";
import {radar} from "../worker/radar.mjs";
const db=connect();
while(!(await bootstrap(db,true)).ready){}
const ctx={};
runInNewContext(readFileSync("public/vendor/csv.js","utf8"),ctx);
const bytes=readFileSync(process.argv[2]);
const file=createHash("sha256").update(bytes).digest("hex");
const {data,errors}=ctx.Papa.parse(bytes.toString("utf8"),{header:true,skipEmptyLines:"greedy",dynamicTyping:false});
assert.deepEqual([...errors],[]);
assert(data.length);
const clock=Date.now;
const when=data.reduce((n,r)=>Math.max(n,Date.parse(r.observedAt)),0);
assert(when<=clock());
Date.now=()=>when+1000;
const original=await radar(db);
const replay=async()=>{
  let added=0,observed=0,rejected=0,pages=0;
  for(let i=0;i<data.length;i+=60){
    const r=await inbox(db,{file,part:i/60,rows:data.slice(i,i+60)});
    if(r.duplicate)continue;
    added+=r.added;observed+=r.observed;rejected+=r.issues.length;pages++;
    if(r.issues.length)console.log("Rejected:",i,r.issues.slice(0,2));
  }
  return {added,observed,rejected,pages};
};
const first=await replay();
const after=await radar(db,{},true);
const count=await one(db,"SELECT count(*) n FROM price_observations");
assert.equal((await replay()).pages,0);
assert.equal(count.n,(await one(db,"SELECT count(*) n FROM price_observations")).n);
Date.now=clock;
const live=await radar(db);
console.log(JSON.stringify({rows:data.length,first,initialPrices:original.coverage.priced,
 replayPrices:after.coverage.priced,replayCents:after.coverage.exact.length,
 replayLeads:after.totals,currentPrices:live.coverage.priced},null,2));
if(!data.some(r=>Number(r.price)===.01||Number(r.clearance)===.01))assert.equal(after.coverage.exact.length,original.coverage.exact.length);
db.sqlite.close();
