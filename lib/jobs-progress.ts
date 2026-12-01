// Pure calculations for the Jobs App. Persistence and network work live in jobs-app-offline.ts.
export type PlannedJob = {
 id:string; week:string; crop:string; trace:string; job:string; hectares:number; hours:number|null; fuelPlanned?:number;
 traceId:number; jobId:number; targetDap:number; sequence:number; tractorProgramme?:boolean; assignments?:string[]; tractorClass?:string; tractorNames?:string[]; unassignedHa?:number;
};
export type ProgressEntry = { id:string; jobId:string; date:string; hectares:number; complete?:boolean; note?:string };
export type JobFilters = {crop?:string;trace?:string;job?:string;hectares?:string};
export function summarizeJobs(jobs:PlannedJob[], entries:ProgressEntry[], week:string, filters:JobFilters={}) {
 const end=new Date(week+"T00:00:00Z"); end.setUTCDate(end.getUTCDate()+7);
 const until=end.toISOString().slice(0,10);
 const rows=jobs.filter(j=>j.week<=week &&
   (!filters.crop||j.crop===filters.crop)&&(!filters.trace||j.trace===filters.trace)&&
   (!filters.job||j.job===filters.job)&&(!filters.hectares||String(j.hectares)===filters.hectares)
 ).map(j=>{
   const unique=[...new Map(entries.filter(e=>e.jobId===j.id).map(e=>[e.id,e])).values()];
   const before=unique.filter(e=>e.date<week).reduce((s,e)=>s+Number(e.hectares||0),0);
   const plan=Math.max(0,Number(j.hectares||0)-before);
   const weekEntries=unique.filter(e=>e.date>=week&&e.date<until);
   const done=Math.min(plan,weekEntries.reduce((s,e)=>s+Number(e.hectares||0),0));
   const plannedHours=j.hours===null||j.hectares<=0?null:j.hours*plan/j.hectares;
   const doneHours=plannedHours===null?null:(plan?plannedHours*done/plan:0);
   return {...j,plan,done,balance:plan-done,plannedHours,doneHours,completed:weekEntries.some(e=>e.complete===true)||(plan>0&&done>=plan)};
 }).sort((a,b)=>a.crop.localeCompare(b.crop)||a.trace.localeCompare(b.trace)||a.job.localeCompare(b.job));
 const plan=rows.reduce((s,r)=>s+r.plan,0),done=rows.reduce((s,r)=>s+r.done,0);
 const hours=rows.reduce((s,r)=>s+(r.plannedHours??0),0),doneHours=rows.reduce((s,r)=>s+(r.doneHours??0),0);
 return {rows,plan,done,balance:plan-done,progress:plan?100*done/plan:null,hours,doneHours,remainingHours:hours-doneHours,
  hoursProgress:hours?100*doneHours/hours:null,unknownHours:rows.filter(r=>r.plannedHours===null).length};
}
export function wifiSyncAllowed(network:{type?:string;isConnected?:boolean;isInternetReachable?:boolean}) {
 return network.type==="WIFI"&&network.isConnected===true&&network.isInternetReachable!==false;
}

/** Expo reports UNKNOWN on connected desktop browsers. Native phones require Wi-Fi. */
export function jobsConnectionAllowed(network: Parameters<typeof wifiSyncAllowed>[0], platform: string) {
  if (platform === "web") {
    return network.isConnected === true && network.isInternetReachable !== false;
  }
  return wifiSyncAllowed(network);
}
