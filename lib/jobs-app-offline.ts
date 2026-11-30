import AsyncStorage from "@react-native-async-storage/async-storage";
import {supabase} from "@/supabase";
import {wifiSyncAllowed,type PlannedJob,type ProgressEntry} from "@/lib/jobs-progress";

export type QueuedProgress=ProgressEntry&{week:string;traceId:number;jobIdNumber:number;targetDap:number;sequence:number};
export type JobsWeekData={jobs:PlannedJob[];progress:ProgressEntry[]};
export type JobsStore={weeks:Record<string,JobsWeekData>;weekIndex:Array<{week:string;jobs:number;reports:number}>;pending:QueuedProgress[];lastSync:string|null};
const KEY="jspl.jobs-app.v1";
const ACCESS_KEY="jspl.jobs-app.access.v1";
const emptyStore=():JobsStore=>({weeks:{},weekIndex:[],pending:[],lastSync:null});
const syncInFlight=new Map<string,Promise<{store:JobsStore;online:boolean}>>();
async function getStoreKey(){const {data}=await supabase.auth.getSession();return KEY+"."+(data?.session?.user?.id??"anonymous");}
export async function resolveJobsAppAccess():Promise<{allowed:boolean;admin:boolean;serverVerified:boolean}>{
 const {data,error}=await supabase.auth.getSession(),userId=data?.session?.user?.id;
 if(error||!userId)return {allowed:false,admin:false,serverVerified:false};
 const Network=await import("expo-network");
 const network=await Network.getNetworkStateAsync();
 if(network.isConnected!==false){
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
 }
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
export async function refreshJobsWeek(week:string):Promise<{store:JobsStore;online:boolean}>{
 const syncKey=(await getStoreKey())+"|"+week;
 const existing=syncInFlight.get(syncKey);if(existing)return existing;
 const task=(async()=>{
  let store=await readJobsStore();
  const Network=await import("expo-network");
  const network=await Network.getNetworkStateAsync();
  if(!wifiSyncAllowed(network))return {store,online:false};
  const sentIds=new Set<string>();
  if(store.pending.length){
   const payload=store.pending.map(({id,week,date,hectares,complete,note,traceId,jobIdNumber,targetDap,sequence})=>({
    id,week,date,hectares,complete,note,traceId,jobId:jobIdNumber,targetDap,sequence
   }));
   const {error}=await supabase.rpc("jobs_app_sync_progress",{p_rows:payload});
   if(error)throw new Error(error.message);
   store.pending.forEach(p=>sentIds.add(p.id));
  }
  const [data,index]=await Promise.all([
   supabase.rpc("jobs_app_week_data",{p_week_start:week}),
   supabase.rpc("jobs_app_week_index"),
  ]);
  if(data.error)throw new Error(data.error.message);
  if(index.error)throw new Error(index.error.message);
  const remote=(data.data??{}) as JobsWeekData;
  const latest=await readJobsStore();
  latest.pending=latest.pending.filter(p=>!sentIds.has(p.id));
  const pendingForWeek=latest.pending.filter(p=>p.week===week);
  const serverProgress=Array.isArray(remote.progress)?remote.progress:[];
  latest.weeks[week]={jobs:Array.isArray(remote.jobs)?remote.jobs:[],progress:[...serverProgress,...pendingForWeek]};
  latest.weekIndex=Array.isArray(index.data)?index.data:[];
  latest.lastSync=new Date().toISOString();
  await writeJobsStore(latest);
  return {store:latest,online:true};
 })();
 syncInFlight.set(syncKey,task);
 try{return await task;}finally{if(syncInFlight.get(syncKey)===task)syncInFlight.delete(syncKey);}
}
export async function syncJobsQueue():Promise<{store:JobsStore;online:boolean}>{
 const store=await readJobsStore();
 const week=Object.keys(store.weeks).sort().slice(-1)[0];
 if(!week){const Network=await import("expo-network");const network=await Network.getNetworkStateAsync();return {store,online:wifiSyncAllowed(network)};}
 return refreshJobsWeek(week);
}
