import AsyncStorage from "@react-native-async-storage/async-storage";
import {supabase} from "@/supabase";
import { Platform } from "react-native";
import {jobsConnectionAllowed,type PlannedJob,type ProgressEntry} from "@/lib/jobs-progress";
import {weeklyTractorRows,type TractorWeek} from "@/lib/tractor-programme";

export type QueuedProgress=ProgressEntry&{week:string;traceId:number;jobIdNumber:number;targetDap:number;sequence:number};
export type JobsWeekData={jobs:PlannedJob[];progress:ProgressEntry[];tractorFuel?:ReturnType<typeof weeklyTractorRows>};
export type JobsStore={weeks:Record<string,JobsWeekData>;weekIndex:Array<{week:string;jobs:number;reports:number}>;pending:QueuedProgress[];lastSync:string|null};
const KEY="jspl.jobs-app.v1";
const ACCESS_KEY="jspl.jobs-app.access.v1";
const emptyStore=():JobsStore=>({weeks:{},weekIndex:[],pending:[],lastSync:null});
type RefreshResult = {store:JobsStore; online:boolean; notice?:string};
const syncInFlight=new Map<string,Promise<RefreshResult>>();
async function getStoreKey(){const {data}=await supabase.auth.getSession();return KEY+"."+(data?.session?.user?.id??"anonymous");}
export async function resolveJobsAppAccess():Promise<{allowed:boolean;admin:boolean;serverVerified:boolean}>{
 const {data,error}=await supabase.auth.getSession(),userId=data?.session?.user?.id;
 if(error||!userId)return {allowed:false,admin:false,serverVerified:false};
 try{
   const [{data:access,error:accessError},{data:roles,error:roleError}]=await Promise.all([
    supabase.rpc("jobs_app_can_access"),supabase.rpc("my_farm_app_roles")
   ]);
   if(!accessError&&!roleError){
    const admin=Array.isArray(roles)&&roles.some((r:string)=>String(r).toLowerCase()==="admin");
    const allowed=access===true;
    await AsyncStorage.setItem(ACCESS_KEY,JSON.stringify({userId,allowed,admin}));
    return {allowed,admin,serverVerified:true};
   }
 }catch{/* Use the last server-verified access only for local offline entry. */}
 try{
  const raw=await AsyncStorage.getItem(ACCESS_KEY),cached=raw?JSON.parse(raw) as {userId?:string;allowed?:boolean}:null;
  if(cached?.userId===userId&&cached.allowed===true)return {allowed:true,admin:false,serverVerified:false};
 }catch{/* Corrupt or missing cache denies offline entry. */}
 return {allowed:false,admin:false,serverVerified:false};
}
export async function readJobsStore():Promise<JobsStore>{
 try{const raw=await AsyncStorage.getItem(await getStoreKey());if(!raw)return emptyStore();const value=JSON.parse(raw) as Partial<JobsStore>;
  return {weeks:value.weeks??{},weekIndex:value.weekIndex??[],pending:value.pending??[],lastSync:value.lastSync??null};
 }catch{return emptyStore();}
}
async function writeJobsStore(store:JobsStore){await AsyncStorage.setItem(await getStoreKey(),JSON.stringify(store));}
export function todayLocalISO(){
 const d=new Date(),pad=(n:number)=>String(n).padStart(2,"0");
 return d.getFullYear()+"-"+pad(d.getMonth()+1)+"-"+pad(d.getDate());
}
function newProgressId(){return "jobprogress-"+Date.now().toString(36)+"-"+Math.random().toString(36).slice(2,12);}
export async function queueJobsProgress(job:PlannedJob,week:string,hectares:number,complete:boolean,note:string){
 const store=await readJobsStore(),date=todayLocalISO();
 const entry:QueuedProgress={id:newProgressId(),jobId:job.id,date,hectares,complete,note:note.trim(),week,traceId:job.traceId,jobIdNumber:job.jobId,targetDap:job.targetDap,sequence:job.sequence};
 store.pending=[...store.pending,entry];
 const current=store.weeks[week]??{jobs:[],progress:[]};
 current.progress=[...current.progress,entry];
 store.weeks[week]=current;
 await writeJobsStore(store);
 return entry;
}
export async function subscribeToJobsNetwork(callback:(state:{type?:string;isConnected?:boolean;isInternetReachable?:boolean})=>void){
 const Network=await import("expo-network");
 return Network.addNetworkStateListener(callback);
}
export async function refreshJobsWeek(week:string):Promise<RefreshResult>{
 const syncKey=(await getStoreKey())+"|"+week;
 const existing=syncInFlight.get(syncKey);if(existing)return existing;
 const task=(async()=>{
  const store=await readJobsStore();
  const notices:string[] = [];
  const Network=await import("expo-network");
  const network=await Network.getNetworkStateAsync();
  if(!jobsConnectionAllowed(network, Platform.OS))return {store,online:false};
  const sentIds=new Set<string>();
  if(store.pending.length){
   const payload=store.pending.map(({id,week,date,hectares,complete,note,traceId,jobIdNumber,targetDap,sequence})=>({
    id,week,date,hectares,complete,note,traceId,jobId:jobIdNumber,targetDap,sequence
   }));
   try {
     const {error} = await supabase.rpc("jobs_app_sync_progress", {p_rows:payload});
     if (error) throw new Error(error.message);
     store.pending.forEach(p => sentIds.add(p.id));
   } catch (error) {
     notices.push("Progress is still queued. " + (error instanceof Error ? error.message : String(error)));
   }
  }
  const [weekResult, indexResult,tractorResult,classResult] = await Promise.allSettled([
    supabase.rpc("jobs_app_week_data", {p_week_start:week}),
    supabase.rpc("jobs_app_week_index"),
    supabase.rpc("tractor_programme_week",{p_week:week}),
    supabase.from("tractor_class").select("tractor_class_id,class_name"),
  ]);
  if (weekResult.status === "rejected") throw weekResult.reason;
  if (weekResult.value.error) throw new Error(weekResult.value.error.message);
  const remote = weekResult.value.data as JobsWeekData | null;
  if (!Array.isArray(remote?.jobs) || !Array.isArray(remote.progress)) {
    throw new Error("The weekly plan could not be read. Please refresh.");
  }
  if (tractorResult.status==="fulfilled" && !tractorResult.value.error) {
    const tractor = tractorResult.value.data as TractorWeek|null;
    const targets = new Map((tractor?.targets??[]).map(target=>[target.id,target]));
    remote.tractorFuel=weeklyTractorRows(tractor?.targets??[],tractor?.days??[]);
    remote.jobs = remote.jobs.map(job=>{
      const target=targets.get(job.id);
      const assignments=(tractor?.days??[]).filter(day=>!day.cancelled_at && !day.report)
        .flatMap(day=>day.lines.filter(line=>line.id===job.id).map(line=>day.vehicle_name+" · "+line.plannedHa+" ha"));
      const pool=tractor?.jobs.find(row=>row.id===job.id);
      const assignedDays=(tractor?.days??[]).filter(day=>!day.cancelled_at && day.lines.some(line=>line.id===job.id));
      const classId=pool?.tractor_class_id??assignedDays[0]?.lines.find(line=>line.id===job.id)?.tractorClassId;
      const tractorClass=classResult.status==="fulfilled" ? classResult.value.data?.find(row=>row.tractor_class_id===classId)?.class_name : undefined;
      return target ? {...job,tractorProgramme:true,assignments,tractorClass:tractorClass??(classId?"Class "+classId:undefined),tractorNames:[...new Set(assignedDays.map(day=>day.vehicle_name))],
        unassignedHa:tractor?.jobs.find(row=>row.id===job.id)?.available??0,hectares:target.hectares,hours:target.hours,
        fuelPlanned:target.workingLitres+target.travelLitres} : job;
    });
    const visible = new Set(remote.jobs.map(job=>job.id));
    for (const day of tractor?.days??[]) {
      if(!day.report || day.cancelled_at) continue;
      for (const entry of day.report.lines) {
        if(entry.actualHa<=0 || !visible.has(entry.id)) continue;
        remote.progress.push({id:`tractor-${day.id}-${entry.id}`,jobId:entry.id,date:day.work_date,
          hectares:entry.actualHa,note:day.report.note});
      }
    }
  }
  const latest=await readJobsStore();
  latest.pending=latest.pending.filter(p=>!sentIds.has(p.id));
  const pendingForWeek=latest.pending.filter(p=>p.week===week);
  const confirmed = new Set(remote.progress.map(entry => entry.id));
  latest.weeks[week] = {...remote, progress:[...remote.progress, ...pendingForWeek.filter(entry => !confirmed.has(entry.id))]};
  if (indexResult.status === "fulfilled" && !indexResult.value.error && Array.isArray(indexResult.value.data)) {
    latest.weekIndex = indexResult.value.data;
  } else {
    notices.push("Weekly history could not be refreshed.");
  }
  latest.lastSync=new Date().toISOString();
  await writeJobsStore(latest);
  return {store:latest, online:true, notice:notices.join(" ")};
 })();
 syncInFlight.set(syncKey,task);
 try{return await task;}finally{if(syncInFlight.get(syncKey)===task)syncInFlight.delete(syncKey);}
}
export async function syncJobsQueue():Promise<{store:JobsStore;online:boolean}>{
 const store=await readJobsStore();
 const week=Object.keys(store.weeks).sort().slice(-1)[0];
 if(!week){const Network=await import("expo-network");const network=await Network.getNetworkStateAsync();return {store,online:jobsConnectionAllowed(network, Platform.OS)};}
 return refreshJobsWeek(week);
}
