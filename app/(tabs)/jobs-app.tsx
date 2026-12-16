import MaterialIcons from "@expo/vector-icons/MaterialIcons";
import {useCallback,useEffect,useMemo,useState} from "react";
import {ActivityIndicator,Alert,Platform,Pressable,ScrollView,StyleSheet,Text,View} from "react-native";
import {Redirect,router,useFocusEffect} from "expo-router";
import {JsplModuleHeader} from "@/components/jspl/JsplModuleHeader";
import {WeeklyOperationsWeb} from "@/components/jobs/WeeklyOperationsWeb";
import {JsplSearchCombo} from "@/components/jspl/JsplSearchCombo";
import {jsplColors as C,jsplRadii as R,jsplSpacing as S} from "@/constants/jspl-design";
import {displayJsplDate} from "@/utils/jspl-input";
import {labourExportXLSX} from "@/lib/labour-xlsx-export";
import {summarizeJobs,type PlannedJob,type ProgressEntry,jobsConnectionAllowed} from "@/lib/jobs-progress";
import {readJobsStore,refreshJobsWeek,resolveJobsAppAccess,type JobsStore} from "@/lib/jobs-app-offline";
import {supabase} from "@/supabase";

const isoToday=()=>{const d=new Date();return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");};
const monday=(value:string)=>{const d=new Date(value+"T00:00:00");d.setDate(d.getDate()-((d.getDay()+6)%7));return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");};
const shiftWeek=(value:string,days:number)=>{const d=new Date(value+"T12:00:00");d.setDate(d.getDate()+days);return d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");};
const fmt=(value:number,dp=1)=>Number(value||0).toLocaleString(undefined,{minimumFractionDigits:dp,maximumFractionDigits:dp});
const labelButton={borderWidth:1,borderColor:C.border,borderRadius:R.md,paddingHorizontal:S.md,paddingVertical:S.sm,backgroundColor:C.surface};
type Filters={assignment:string;crop:string;trace:string;job:string;hectares:string};
const emptyFilters=():Filters=>({assignment:"all",crop:"all",trace:"all",job:"all",hectares:"all"});

export default function JobsAppScreen(){
 const [allowed,setAllowed]=useState<boolean|null>(null);
 const [isAdmin,setIsAdmin]=useState(false);
 const [week,setWeek]=useState(()=>monday(isoToday()));
 const [store,setStore]=useState<JobsStore>({weeks:{},weekIndex:[],pending:[],lastSync:null});
 const [filters,setFilters]=useState<Filters>(emptyFilters());
 const [loading,setLoading]=useState(true);
 const [message,setMessage]=useState("");
 const [history,setHistory]=useState(false);
 const [connected,setConnected]=useState(false);


 useEffect(()=>{let live=true;(async()=>{
   const access = await resolveJobsAppAccess();
   if(!live)return;
   setIsAdmin(access.admin);setAllowed(access.allowed);
  })().catch(()=>{if(live)setAllowed(false);});return()=>{live=false;};},[]);

 const load=useCallback(async()=>{
  setLoading(true);setMessage("");
  try{
   const cached=await readJobsStore();setStore(cached);
   const result=await refreshJobsWeek(week);
   setStore(result.store);setConnected(result.online);setMessage(result.online ? result.notice ?? "" : result.store.pending.length ? "Saved reports are waiting to sync." : "Showing the last downloaded jobs.");
  }catch(error){const cached=await readJobsStore();setStore(cached);setMessage("Could not sync. Your reports remain saved on this phone. "+(error instanceof Error?error.message:String(error)));}
  finally{setLoading(false);}
 },[week]);
 useFocusEffect(useCallback(()=>{if(allowed)void load();},[allowed,load]));
 useEffect(()=>{
  let active=true;
  let subscription:{remove:()=>void}|undefined;
  void import("expo-network").then(Network=>{
   const sub=Network.addNetworkStateListener(state=>{const online=jobsConnectionAllowed(state, Platform.OS);setConnected(online);if(online&&allowed)void load();});
   if(active)subscription=sub;else sub.remove();
  }).catch(()=>{/* Manual refresh reports network errors; keep cached jobs visible. */});
  return()=>{active=false;subscription?.remove();};
 },[allowed,load]);

 const data=store.weeks[week]??{jobs:[],progress:[]};
 const jobs=data.jobs as PlannedJob[],entries=data.progress as ProgressEntry[];
 const assignmentMatches=(j:PlannedJob)=>filters.assignment==="all" ||
   (filters.assignment==="assigned" ? Boolean(j.assignments?.length) : (j.unassignedHa??0)>0);
 const matching=(skip:keyof Filters|null=null)=>jobs.filter(j=>assignmentMatches(j) &&
  (skip==="crop"||filters.crop==="all"||j.crop===filters.crop)&&
  (skip==="trace"||filters.trace==="all"||j.trace===filters.trace)&&
  (skip==="job"||filters.job==="all"||j.job===filters.job)&&
  (skip==="hectares"||filters.hectares==="all"||String(j.hectares)===filters.hectares));
 const unique=(arr:string[])=>[...new Set(arr.filter(Boolean))].sort((a,b)=>a.localeCompare(b));
 const cropOptions=unique(matching("crop").map(j=>j.crop)).map(x=>({id:x,label:x}));
 const traceOptions=unique(matching("trace").map(j=>j.trace)).map(x=>({id:x,label:x}));
 const jobOptions=unique(matching("job").map(j=>j.job)).map(x=>({id:x,label:x}));
 const hectareOptions=[...new Map(matching("hectares").map(j=>[String(j.hectares),{id:String(j.hectares),label:fmt(j.hectares,2)+" ha"}])).values()];
 useEffect(()=>{
  const allowedValues={
   crop:new Set(matching("crop").map(j=>j.crop)),trace:new Set(matching("trace").map(j=>j.trace)),
   job:new Set(matching("job").map(j=>j.job)),hectares:new Set(matching("hectares").map(j=>String(j.hectares)))
  };
  setFilters(current=>{
   let changed=false;const next={...current};
   (Object.keys(allowedValues) as (keyof typeof allowedValues)[]).forEach(key=>{
    if(next[key]!=="all"&&!allowedValues[key].has(next[key])){next[key]="all";changed=true;}
   });
   return changed?next:current;
  });
 },[jobs,filters]);
 const report=useMemo(()=>summarizeJobs(jobs.filter(assignmentMatches),entries,week,{
  crop:filters.crop==="all"?undefined:filters.crop,trace:filters.trace==="all"?undefined:filters.trace,
  job:filters.job==="all"?undefined:filters.job,hectares:filters.hectares==="all"?undefined:filters.hectares
 }),[jobs,entries,week,filters]);
 const visibleIds=new Set(report.rows.map(row=>row.id));
 const measured=(data.tractorFuel??[]).filter(row=>visibleIds.has(row.jobKey) && row.totalSaving!==null);
 const budget=measured.reduce((sum,row)=>sum+row.earnedWork+row.earnedTravel,0);
 const used=measured.reduce((sum,row)=>sum+(row.workingUsed??0)+(row.travelUsed??0),0);
 const fuelMetrics=[
  ["Budget for work done",budget],["Estimated used",used],
  ["Working fuel saving",measured.reduce((sum,row)=>sum+(row.workingSaving??0),0)],
  ["Travel fuel saving",measured.reduce((sum,row)=>sum+(row.travelSaving??0),0)],
  ["Estimated tractor fuel saving",budget-used]
 ] as const;
 const fuelPanel=<View style={s.metrics}>{fuelMetrics.map(([label,value],index)=>
   <View key={label} style={s.metric}><Text style={s.metricLabel}>{label}</Text>
    <Text style={[s.metricValue,index>=2 && measured.length>0 ? {color:value<0?C.danger:C.primary}:{}]}>
     {measured.length ? fmt(value)+" L" : "—"}</Text>
    {index===4 && budget>0 && <Text style={s.metricDetail}>{fmt(100*(budget-used)/budget)}% of budget</Text>}
   </View>)}</View>;
 const weekLabel=displayJsplDate(week)+" – "+displayJsplDate(shiftWeek(week,6));
 function updateJob(jobId:string,assign=false) {
  if(jobs.find(job=>job.id===jobId)?.tractorProgramme) {
    router.push({pathname:"/(tabs)/tractor-operations" as never,params:{week,jobId,entry:assign?"assign":"assigned"}});
  } else router.push({pathname:"/(tabs)/jobs-app-update",params:{job:jobId,week}});
 }
 function setFilter(key:keyof Filters,value:string){setFilters(old=>({...old,[key]:value}));}
 function exportExcel(){
  if(Platform.OS!=="web"){Alert.alert("Excel export","Open the Jobs App on the web app to download the filtered .xlsx report.");return;}
  const columns=[{label:"Crop",field:"crop"},{label:"Trace / field",field:"trace"},{label:"Job",field:"job"},{label:"Week start",field:"week"},
   {label:"Planned ha",field:"plan"},{label:"Done ha",field:"done"},{label:"Remaining ha",field:"balance"},
   {label:"Planned machine hours",field:"plannedHours"},{label:"Completed machine hours",field:"doneHours"},{label:"Fuel planned (L)",field:"fuelPlanned"}];
  const rows=report.rows.map(r=>({crop:r.crop,trace:r.trace,job:r.job,week:r.week,plan:r.plan,done:r.done,balance:r.balance,plannedHours:r.plannedHours,doneHours:r.doneHours,fuelPlanned:r.fuelPlanned??0}));
  rows.push({crop:"TOTAL",trace:"",job:"",week,plan:report.plan,done:report.done,balance:report.balance,plannedHours:report.hours,doneHours:report.doneHours,fuelPlanned:report.rows.reduce((sum,r)=>sum+(r.fuelPlanned??0),0)});
  labourExportXLSX("Weekly_Job_Progress_"+week.replaceAll("-","_"),columns,rows);
 }
 function printReport(){Alert.alert("Print report","Open the report in the web app to print it.");}
 if(allowed===null)return <View style={{flex:1,justifyContent:"center"}}><ActivityIndicator/></View>;
 if(!allowed)return <Redirect href="/login"/>;
 const historicalWeeks=store.weekIndex.filter(w=>w.week!==week).sort((a,b)=>b.week.localeCompare(a.week));
 const pendingForWeek=store.pending.filter(p=>p.week===week).length;
 const options=(values:{id:string;label:string}[],allLabel:string)=>[{id:"all",label:allLabel},...values];

 const web = Platform.OS === "web";
 const commonFilters = <>
      <JsplSearchCombo label="Assignment" hideLabel={web} compactWeb={web} placeholder="All assignments" selector="product" value={web && filters.assignment==="all" ? null : filters.assignment} onChange={v=>setFilter("assignment",String(v??"all"))}
       options={[{id:"all",label:"All jobs"},{id:"assigned",label:"Assigned"},{id:"unassigned",label:"Not assigned"}]}/>
      <JsplSearchCombo label="Crop" hideLabel={web} compactWeb={web} selector="crop" includeInactive value={web && filters.crop==="all" ? null : filters.crop} onChange={v=>setFilter("crop",String(v??"all"))} options={options(cropOptions,"All crops")} placeholder={web ? "All crops" : "Choose crop"}/>
      <JsplSearchCombo label="Trace code" hideLabel={web} compactWeb={web} selector="trace" includeInactive value={web && filters.trace==="all" ? null : filters.trace} onChange={v=>setFilter("trace",String(v??"all"))} options={options(traceOptions,"All trace codes")} placeholder={web ? "All trace codes" : "Choose trace code"}/>
      <JsplSearchCombo label="Job" hideLabel={web} compactWeb={web} selector="product" value={web && filters.job==="all" ? null : filters.job} onChange={v=>setFilter("job",String(v??"all"))} options={options(jobOptions,"All jobs")} placeholder={web ? "All jobs" : "Choose job"}/>
 </>;
 const emptyMessage = jobs.length ? "No jobs match these filters." : store.weeks[week] ? "No operations planned for this week." : web ? "This week has not been downloaded. Connect and select Refresh." : "Connect to Wi-Fi and select Refresh to download this week.";
 if (web && !history) {
   return <ScrollView contentContainerStyle={s.page}>
     <JsplModuleHeader title="Operations" showMain={isAdmin}/>
     <WeeklyOperationsWeb openTractors={()=>router.push({pathname:"/(tabs)/tractor-operations" as never,params:{week,entry:"planning"}})} report={report} entries={entries} fuelPanel={fuelPanel} weekLabel={weekLabel} currentWeek={week===monday(isoToday())}
       changeWeek={offset=>{setWeek(value=>offset ? shiftWeek(value,offset) : monday(isoToday()));setFilters(emptyFilters());}}
       openHistory={()=>setHistory(true)} updateJob={updateJob}
       exportExcel={exportExcel} manageUsers={isAdmin ? ()=>router.push("/(tabs)/jobs-app-staff") : undefined}
       filters={commonFilters} clearFilters={Object.values(filters).some(value=>value!=="all") ? ()=>setFilters(emptyFilters()) : undefined}
       connected={connected} loading={loading} message={message} emptyMessage={emptyMessage} refresh={()=>void load()}/>
   </ScrollView>;
 }

 return <ScrollView contentContainerStyle={s.page}>
  <JsplModuleHeader title={web ? "Operations" : "Jobs App"} showMain={isAdmin}/>
  <Pressable onPress={()=>router.push({pathname:"/(tabs)/tractor-operations" as never,params:{entry:"planning"}})} style={s.action}><Text style={s.actionText}>Tractor operations</Text></Pressable>
  <View style={s.titleRow}><View><Text style={s.title}>Weekly jobs</Text><Text style={s.sub}>Weekly operations and machine hours</Text></View>
   <Pressable onPress={()=>setHistory(v=>!v)} style={s.action}><Text style={s.actionText}>{history?"Back to jobs":"Week history"}</Text></Pressable>
  </View>
  <View style={s.status}><MaterialIcons name={connected?(Platform.OS === "web" ? "cloud-done" : "wifi"):"cloud-off"} size={20} color={connected?C.primary:C.warning}/><Text style={s.statusText}>{connected?(Platform.OS==="web"?"Online":"Wi-Fi connected"):"Offline"+(pendingForWeek?" · "+pendingForWeek+" waiting to sync":" · cached data")}</Text>
   <Pressable onPress={()=>void load()} style={s.refresh}><Text style={s.refreshText}>Refresh</Text></Pressable>
  </View>
  {!!message&&<Text style={s.notice}>{message}</Text>}
  {isAdmin&&<Pressable onPress={()=>router.push("/(tabs)/jobs-app-staff")} style={s.staff}><Text style={s.staffText}>Manage Jobs App users</Text></Pressable>}
  {history?<View style={s.card}>
    <Text style={s.section}>Weekly history</Text><Text style={s.hint}>Previous weekly plans and saved progress reports. Downloaded weeks remain available offline.</Text>
    {historicalWeeks.length===0&&<Text style={s.hint}>No previous weeks have been downloaded yet.</Text>}
    {historicalWeeks.map(item=><Pressable key={item.week} onPress={()=>{setWeek(item.week);setHistory(false);setFilters(emptyFilters());}} style={s.historyRow}>
      <View style={{flex:1}}><Text style={s.rowTitle}>{displayJsplDate(item.week)}</Text><Text style={s.hint}>{item.jobs} planned jobs · {item.reports} saved reports</Text></View>
      <MaterialIcons name="chevron-right" size={24} color={C.primary}/>
    </Pressable>)}
   </View>:<>
    <View style={s.card}>
     <Text style={s.section}>Planning week</Text>
     <View style={s.weekRow}><Pressable onPress={()=>{setWeek(v=>shiftWeek(v,-7));setFilters(emptyFilters());}} style={s.weekButton}><Text style={s.weekButtonText}>← Previous</Text></Pressable>
      <View style={{alignItems:"center",flex:1}}><Text style={s.weekText}>{weekLabel}</Text><Pressable onPress={()=>{setWeek(monday(isoToday()));setFilters(emptyFilters());}}><Text style={s.currentWeek}>Current week</Text></Pressable></View>
      <Pressable onPress={()=>{setWeek(v=>shiftWeek(v,7));setFilters(emptyFilters());}} style={s.weekButton}><Text style={s.weekButtonText}>Next →</Text></Pressable>
     </View>
    </View>
    <View style={s.card}>
      <View style={s.filterHeader}><Text style={s.section}>Filter jobs</Text><Pressable onPress={()=>setFilters(emptyFilters())} style={s.clearFilters}><Text style={s.clearFiltersText}>Clear filters</Text></Pressable></View>
      {commonFilters}
      <JsplSearchCombo label="Hectares" selector="product" value={filters.hectares} onChange={v=>setFilter("hectares",String(v??"all"))} options={options(hectareOptions,"All areas")} placeholder="Choose area"/>
    </View>
    <View style={s.metrics}>
      <Metric label="Plan" value={fmt(report.plan)+" ha"} detail={fmt(report.hours)+" machine hours"}/>
      <Metric label="Completed" value={fmt(report.done)+" ha"} detail={fmt(report.doneHours)+" machine hours"}/>
      <Metric label="Balance" value={fmt(report.balance)+" ha"} detail={fmt(report.remainingHours)+" machine hours"}/>

    </View>
    {fuelPanel}
    <View style={s.reportActions}>
      <Pressable onPress={printReport} style={s.action}><Text style={s.actionText}>Print</Text></Pressable>
      <Pressable onPress={exportExcel} style={s.primaryAction}><Text style={s.primaryActionText}>Export to Excel</Text></Pressable>
    </View>
    <Text style={s.count}>{report.rows.length} jobs · Fuel plan {fmt(report.rows.reduce((sum,r)=>sum+(r.fuelPlanned??0),0))} L · {report.unknownHours?report.unknownHours+" without a machine rate · ":""}{fmt(report.progress??0,0)}% of hectares reported</Text>
    {loading&&<ActivityIndicator color={C.primary}/>}
    {report.rows.map(row=><View key={row.id} style={s.jobCard}>
      <View style={s.jobHead}><View style={{flex:1}}><Text style={s.jobTitle}>{row.job}</Text><Text style={s.jobMeta}>{row.crop} · Trace {row.trace}</Text></View>
       <Text style={[s.badge,row.completed&&s.badgeDone]}>{row.completed?"Completed":"In progress"}</Text></View>
      <View style={s.jobStats}><Text style={s.statText}>Plan {fmt(row.plan)} ha</Text><Text style={s.statText}>Done {fmt(row.done)} ha</Text><Text style={s.statText}>Left {fmt(row.balance)} ha</Text></View>
      <View style={s.jobStats}><Text style={s.statText}>Machine hours {row.plannedHours===null?"Not set":fmt(row.plannedHours)+" plan · "+fmt(row.doneHours??0)+" done · "+fmt(Math.max(0,(row.plannedHours??0)-(row.doneHours??0)))+" left"}</Text><Text style={s.statText}>Fuel plan {fmt(row.fuelPlanned??0)} L</Text></View>
      <ProgressHistory jobId={row.id} entries={entries}/>
      {row.plan<=0?<Text style={s.hint}>No hectares remaining to report for this selected operation.</Text>:row.completed?<Text style={s.hint}>Latest report {displayJsplDate(entries.filter(e=>e.jobId===row.id).map(e=>e.date).sort().slice(-1)[0]??week)}</Text>:
       row.tractorProgramme ? <View><Text>{row.assignments?.join(", ") || "Not assigned"}</Text>
       {!!row.assignments?.length && <Pressable onPress={()=>updateJob(row.id)} style={s.update}><Text style={s.updateText}>Update progress</Text></Pressable>}
       {(row.unassignedHa??0)>0 && <Pressable onPress={()=>updateJob(row.id,true)} style={s.update}><Text style={s.updateText}>Assign tractor · {fmt(row.unassignedHa??0)} ha</Text></Pressable>}</View> :
       <Pressable onPress={()=>updateJob(row.id)} style={s.update}><Text style={s.updateText}>Update job</Text></Pressable>}
    </View>)}
    {!loading&&!report.rows.length&&<View style={s.card}><Text style={s.hint}>{emptyMessage}</Text></View>}
   </>}
 </ScrollView>;
}
function Metric({label,value,detail}:{label:string;value:string;detail:string}){return <View style={s.metric}><Text style={s.metricLabel}>{label}</Text><Text style={s.metricValue}>{value}</Text><Text style={s.metricDetail}>{detail}</Text></View>;}
function ProgressHistory({jobId,entries}:{jobId:string;entries:ProgressEntry[]}){
 const [expanded,setExpanded]=useState(false);
 const rows=entries.filter(e=>e.jobId===jobId).slice().sort((a,b)=>b.date.localeCompare(a.date));
 if(!rows.length)return null;
 return <View style={s.historyBox}>
  <Pressable onPress={()=>setExpanded(v=>!v)}><Text style={s.historyToggle}>{expanded?"Hide":"View"} progress reports ({rows.length})</Text></Pressable>
  {expanded&&rows.map(item=><View key={item.id} style={s.historyItem}>
   <Text style={s.historyDate}>{displayJsplDate(item.date)} · {fmt(item.hectares,2)} ha{item.complete?" · completed":""}</Text>
   {!!item.note&&<Text style={s.historyNote}>{item.note}</Text>}
  </View>)}
 </View>;
}
const s=StyleSheet.create({
 page:{padding:S.lg,backgroundColor:C.background,flexGrow:1,gap:S.md} as const,
 titleRow:{flexDirection:"row",justifyContent:"space-between",alignItems:"center",gap:S.md} as const,
 title:{fontSize:24,fontWeight:"800",color:C.text} as const,sub:{color:C.textSecondary,marginTop:3} as const,
 card:{backgroundColor:C.surface,borderWidth:1,borderColor:C.border,borderRadius:R.md,padding:S.md,gap:S.sm} as const,
 section:{fontWeight:"800",fontSize:16,color:C.text} as const,hint:{color:C.textSecondary,fontSize:13,marginTop:4} as const,
 filterHeader:{flexDirection:"row",alignItems:"center",justifyContent:"space-between",gap:S.sm} as const,clearFilters:{paddingVertical:S.xs,paddingHorizontal:S.sm} as const,clearFiltersText:{color:C.primary,fontWeight:"700",fontSize:12} as const,
 status:{flexDirection:"row",alignItems:"center",gap:S.sm,backgroundColor:C.surface,borderWidth:1,borderColor:C.border,borderRadius:R.md,padding:S.md} as const,
 statusText:{color:C.text,fontWeight:"700",flex:1} as const,refresh:{padding:S.sm} as const,refreshText:{color:C.primary,fontWeight:"700"} as const,
 notice:{color:C.textSecondary,fontSize:13} as const,staff:{alignSelf:"flex-end",padding:S.sm} as const,staffText:{color:C.primary,fontWeight:"700"} as const,
 weekRow:{flexDirection:"row",alignItems:"center",justifyContent:"space-between",gap:S.sm} as const,
 weekButton:{...labelButton} as const,weekButtonText:{color:C.primary,fontWeight:"700"} as const,weekText:{fontWeight:"700",color:C.text} as const,currentWeek:{color:C.primary,fontSize:12,marginTop:4} as const,
 metrics:{flexDirection:"row",flexWrap:"wrap",gap:S.sm} as const,metric:{flex:1,minWidth:102,backgroundColor:C.surface,borderRadius:R.md,borderWidth:1,borderColor:C.border,padding:S.md} as const,
 metricLabel:{color:C.textSecondary,fontSize:12},metricValue:{color:C.text,fontWeight:"800",fontSize:17,marginTop:3},metricDetail:{color:C.textSecondary,fontSize:11,marginTop:3},
 reportActions:{flexDirection:"row",justifyContent:"flex-end",gap:S.sm} as const,action:{...labelButton,alignItems:"center"} as const,actionText:{color:C.primary,fontWeight:"700"} as const,
 primaryAction:{backgroundColor:C.primary,paddingHorizontal:S.md,paddingVertical:S.sm,borderRadius:R.md} as const,primaryActionText:{color:"#fff",fontWeight:"800"} as const,
 count:{color:C.textSecondary,fontSize:12} as const,
 jobCard:{backgroundColor:C.surface,borderWidth:1,borderColor:C.border,borderRadius:R.md,padding:S.md,marginBottom:S.xs,gap:S.sm} as const,
 jobHead:{flexDirection:"row",alignItems:"center",gap:S.sm} as const,jobTitle:{fontWeight:"800",fontSize:16,color:C.text},jobMeta:{color:C.textSecondary,fontSize:12,marginTop:2},
 badge:{fontSize:11,color:C.warning,fontWeight:"700",backgroundColor:C.background,paddingHorizontal:S.sm,paddingVertical:4,borderRadius:R.sm} as const,badgeDone:{color:C.primary},
 jobStats:{flexDirection:"row",justifyContent:"space-between",flexWrap:"wrap",gap:S.sm} as const,statText:{color:C.textSecondary,fontSize:12},
 update:{backgroundColor:C.primary,borderRadius:R.md,padding:S.md,alignItems:"center"} as const,updateText:{color:"#fff",fontWeight:"800"},
historyRow:{paddingVertical:S.md,borderTopWidth:1,borderTopColor:C.border,flexDirection:"row",alignItems:"center"} as const,rowTitle:{fontWeight:"700",color:C.text},
 historyBox:{borderTopWidth:1,borderColor:C.border,paddingTop:S.sm} as const,historyToggle:{color:C.primary,fontWeight:"700"},historyItem:{paddingVertical:S.xs},historyDate:{color:C.text,fontSize:12,fontWeight:"700"},historyNote:{color:C.textSecondary,fontSize:12,marginTop:2}
});
