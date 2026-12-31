import {one,q,config,locate,notEmpty,uuid} from "./store.mjs";
const H=3600000;
export async function scheduleInfo(db,now){
  const prefs=await config(db);
  const schedule=prefs.continuous||{hours:0,since:0};
  const last=await one(db,"SELECT updated,state FROM monitor_runs WHERE state IN ('running','partial','complete','failed','blocked') ORDER BY updated DESC LIMIT 1");
  const sync=await one(db,"SELECT lastOk,status FROM data_sources WHERE id='scanner'");
  const held=last?.state==="blocked"||last?.state==="failed";
  const due=schedule.hours ? Math.max(schedule.since, (last?.updated||0)+schedule.hours*H):null;
  return {...schedule,zip:prefs.zip,radius:prefs.radius,held,due,sync};
}
export async function configure(db,hours,now){
  notEmpty([0,1,2,4,6,12].includes(hours),"Choose a supported interval");
  await q(db,"INSERT INTO preferences(key,value) VALUES('continuous',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",JSON.stringify({hours,since:now})).run();
  return scheduleInfo(db,now);
}
export async function claimDue(db,now){
  const s=await scheduleInfo(db,now);
  if(!s.hours||s.held||s.due>now) return null;
  const {stores}=await locate(db,s.zip,s.radius);
  if(!stores.length||stores.length>500) return null;
  // Claim once, even if two desktop profiles poll at the same time.
  return one(db,`INSERT INTO monitor_runs(id,created,updated,state,mode,zip,radius,scope,detail)
    SELECT ?,?,?,'running','discovery',?,?,?,'Scheduled discovery accepted'
    WHERE EXISTS(SELECT 1 FROM preferences WHERE key='continuous' AND value=?)
    AND NOT EXISTS (SELECT 1 FROM monitor_runs WHERE
      (state='waiting' AND created>?) OR
      (state IN ('running','complete','partial','blocked','failed') AND updated>?))
    RETURNING *`,"auto-"+uuid(),now,now,s.zip,s.radius,JSON.stringify(stores.map(x=>x.store)),
    JSON.stringify({hours:s.hours,since:s.since}),now-1800000,now-s.hours*H);
}
