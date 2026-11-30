import {useEffect,useState} from "react";
import {ActivityIndicator,Platform,Pressable,ScrollView,StyleSheet,Text,TextInput,View} from "react-native";
import {Redirect,router,useLocalSearchParams} from "expo-router";
import {JsplModuleHeader} from "@/components/jspl/JsplModuleHeader";
import {jsplColors as C,jsplRadii as R,jsplSpacing as S} from "@/constants/jspl-design";
import {displayJsplDate} from "@/utils/jspl-input";
import {summarizeJobs,jobsConnectionAllowed,type PlannedJob} from "@/lib/jobs-progress";
import {queueJobsProgress,readJobsStore,refreshJobsWeek,resolveJobsAppAccess,subscribeToJobsNetwork} from "@/lib/jobs-app-offline";

export default function JobsAppUpdateScreen(){
 const {job,week}=useLocalSearchParams<{job?:string;week?:string}>();
 const [allowed,setAllowed]=useState<boolean|null>(null),[plan,setPlan]=useState<PlannedJob|null>(null);
 const [amount,setAmount]=useState(""),[note,setNote]=useState(""),[busy,setBusy]=useState(false),[error,setError]=useState(""),[saved,setSaved]=useState("");
 const [balance,setBalance]=useState(0);
 useEffect(()=>{let live=true;(async()=>{
  const access=await resolveJobsAppAccess();
  if(!live)return;setAllowed(access.allowed);
  if(!job||!week)return;
  const store=await readJobsStore();const current=store.weeks[week]?.jobs.find(j=>j.id===job)??null;
  if(!live)return;
  setPlan(current);
  if(current){const summary=summarizeJobs([current],store.weeks[week]?.progress??[],week).rows[0];const left=summary?.balance??current.hectares;setBalance(left);setAmount("");}
 })().catch(e=>{if(live)setError(e instanceof Error?e.message:String(e));});return()=>{live=false;};},[job,week]);
 useEffect(()=>{let active=true;let sub:{remove:()=>void}|undefined;void subscribeToJobsNetwork(state=>{if(week&&jobsConnectionAllowed(state,Platform.OS))void refreshJobsWeek(week).catch(()=>{});}).then(next=>{if(active)sub=next;else next.remove();}).catch(()=>{});return()=>{active=false;sub?.remove();};},[week]);
 async function save(complete:boolean){
  if(!plan||!week||busy)return;
  const value=complete?balance:Number(amount);
  if(!Number.isFinite(value)||value<=0||value>balance+0.001){setError("Enter hectares greater than zero and no more than the remaining area.");return;}
  if(note.trim().length>1000){setError("Keep the note under 1,000 characters.");return;}
  setBusy(true);setError("");setSaved("");
  try{
   await queueJobsProgress(plan,week,value,complete,note);
   const result=await refreshJobsWeek(week);
   if(result.online&&!result.store.pending.some(p=>p.week===week)){
    setSaved("Progress synced.");router.back();
   }else setSaved(Platform.OS === "web" ? "Saved in this browser. Reconnect to sync." : "Saved on this phone. It will sync when Wi-Fi is available.");
  }catch(e){setError("The report is saved on this phone but has not synced. "+(e instanceof Error?e.message:String(e)));}
  finally{setBusy(false);}
 }
 if(allowed===null)return <View style={s.center}><ActivityIndicator/></View>;
 if(!allowed)return <Redirect href="/login"/>;
 if(plan?.tractorProgramme)return <Redirect href={{pathname:"/(tabs)/tractor-operations" as never,params:{week}}}/>;
 if(!plan)return <ScrollView contentContainerStyle={s.page}><JsplModuleHeader title="Update Job" backLabel="Jobs App" backHref="/(tabs)/jobs-app"/><Text style={s.error}>This job is not cached on this phone. Connect to Wi-Fi and refresh the weekly job list.</Text></ScrollView>;
 return <ScrollView contentContainerStyle={s.page} keyboardShouldPersistTaps="handled">
  <JsplModuleHeader title="Update Job" backLabel="Jobs App" backHref="/(tabs)/jobs-app"/>
  <View style={s.card}><Text style={s.title}>{plan.job}</Text><Text style={s.meta}>{plan.crop} · {plan.trace}</Text><Text style={s.meta}>Week {displayJsplDate(week??"")}</Text>
   <View style={s.stats}><Text style={s.stat}>Remaining: {balance.toFixed(2)} ha</Text><Text style={s.stat}>Machine hours: {plan.hours===null?"Not set":plan.hours.toFixed(1)}</Text><Text style={s.stat}>Fuel plan: {(plan.fuelPlanned??0).toFixed(1)} L</Text></View>
  </View>
  <View style={s.card}><Text style={s.label}>Hectares completed</Text><TextInput accessibilityLabel="Hectares completed" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" style={s.input}/>
   <Text style={s.label}>Progress note (optional)</Text><TextInput accessibilityLabel="Progress note" value={note} onChangeText={setNote} multiline style={[s.input,{minHeight:90,textAlignVertical:"top"}]}/>
   {!!error&&<Text style={s.error}>{error}</Text>}{!!saved&&<Text style={s.saved}>{saved}</Text>}
   <Pressable disabled={busy} onPress={()=>void save(false)} style={[s.primary,busy&&s.disabled]}><Text style={s.primaryText}>{busy?"Saving…":"Save progress"}</Text></Pressable>
   <Pressable disabled={busy} onPress={()=>void save(true)} style={[s.complete,busy&&s.disabled]}><Text style={s.completeText}>Mark completed · {balance.toFixed(2)} ha</Text></Pressable>
   <Text style={s.hint}>{Platform.OS === "web" ? "Reports save in this browser and sync when online." : "Reports save to this phone immediately. They sync on Wi-Fi."}</Text>
  </View>
 </ScrollView>;
}
const s=StyleSheet.create({
 page:{padding:S.lg,backgroundColor:C.background,flexGrow:1,gap:S.md} as const,center:{flex:1,justifyContent:"center"} as const,
 card:{backgroundColor:C.surface,borderWidth:1,borderColor:C.border,borderRadius:R.md,padding:S.lg,gap:S.sm} as const,
 title:{fontSize:20,fontWeight:"800",color:C.text},meta:{color:C.textSecondary},stats:{borderTopWidth:1,borderColor:C.border,marginTop:S.sm,paddingTop:S.sm,gap:S.xs} as const,stat:{color:C.text,fontWeight:"700"},
 label:{fontWeight:"700",color:C.text},input:{backgroundColor:C.background,borderWidth:1,borderColor:C.border,borderRadius:R.md,padding:S.md,color:C.text},
 primary:{backgroundColor:C.primary,borderRadius:R.md,padding:S.md,alignItems:"center"} as const,primaryText:{color:"#fff",fontWeight:"800"},
 complete:{backgroundColor:C.surface,borderWidth:1,borderColor:C.primary,borderRadius:R.md,padding:S.md,alignItems:"center"} as const,completeText:{color:C.primary,fontWeight:"800"},
 disabled:{opacity:.6},hint:{color:C.textSecondary,fontSize:12},error:{color:C.danger},saved:{color:C.primary,fontWeight:"700"}
});
