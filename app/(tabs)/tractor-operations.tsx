import {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {ActivityIndicator, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View} from "react-native";
import {router, useFocusEffect, useLocalSearchParams} from "expo-router";
import {JsplModuleHeader} from "@/components/jspl/JsplModuleHeader";
import {JsplSearchCombo} from "@/components/jspl/JsplSearchCombo";
import {jsplColors as C, jsplRadii as R, jsplSpacing as S} from "@/constants/jspl-design";
import {displayJsplDate, parseJsplDateInput} from "@/utils/jspl-input";
import {labourExportXLSX} from "@/lib/labour-xlsx-export";
import {
  managementClassifications, reconcileTractorFuel, remainingTractorDraw,
  tractorReportRows, weeklyTractorRows, tractorRequestId, tractorToday, tractorWeekStart,
  type TractorActual, type TractorClose, type TractorDay, type TractorDayLine, type TractorPoolJob, type TractorWeek, type TractorWeeklyTarget,
} from "@/lib/tractor-programme";
import {
  cachedTractorWeek, discardTractorClose, pendingTractorCloses, queueTractorClose,
  refreshTractorWeek, tractorOnline, tractorUserId,
} from "@/lib/tractor-programme-store";
import {supabase} from "@/supabase";

const fmt = (value:number) => Number(value).toLocaleString("en-GB",{maximumFractionDigits:2});
const message = (error:unknown) => error instanceof Error ? error.message : String(error);
const num = (value:string) => value.trim() === "" ? NaN : Number(value);
const litres = (value:number) => fmt(value) + " L";

function Button({label, onPress, disabled=false}:{label:string;onPress:()=>void;disabled?:boolean}) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress}
    style={[styles.button, disabled && styles.disabled]}><Text style={styles.buttonText}>{label}</Text></Pressable>;
}
function Input({label,value,onChange,decimal=false}:{label:string;value:string;onChange:(value:string)=>void;decimal?:boolean}) {
  return <View style={styles.field}><Text style={styles.label}>{label}</Text>
    <TextInput accessibilityLabel={label} style={styles.input} value={value} onChangeText={onChange}
      inputMode={decimal ? "decimal" : "text"}/></View>;
}
function Combo({label,value,onChange,options}:{label:string;value:string;onChange:(value:string)=>void;options:{id:string;label:string}[]}) {
  return <View style={styles.field}><JsplSearchCombo label={label} value={value || null}
    selector="product" options={options} onChange={id=>onChange(String(id??""))}/></View>;
}

export default function TractorOperations() {
  const params = useLocalSearchParams<{entry?:string;vehicle?:string;week?:string;jobId?:string}>();
  const fuelEntry = params.entry === "fuel";
  const fuelManagement = params.entry === "management";
  const today = tractorToday();
  const [week,setWeek] = useState(()=>{
    const initial=params.week;
    if (!initial || !/^\d{4}-\d{2}-\d{2}$/.test(initial) || !Number.isFinite(Date.parse(initial))) return tractorWeekStart(today);
    return tractorWeekStart(initial);
  });
  const [weekInput,setWeekInput] = useState(()=>displayJsplDate(week));
  const [data,setData] = useState<TractorWeek|null>(null);
  const [pending,setPending] = useState<number[]>([]);
  const [online,setOnline] = useState(false);
  const [screen,setScreen] = useState<"list"|"plan"|"issue"|"report"|"cancel"|"weekly">((params.entry==="assign" || params.entry==="planning") ? "plan" : "list");
  const [selected,setSelected] = useState<TractorDay|null>(null);
  const [error,setError] = useState("");
  const [notice,setNotice] = useState("");
  const [busy,setBusy] = useState(false);
  const saving = useRef(false);
  const loadVersion = useRef(0);
  const [queuedDay,setQueuedDay] = useState<number|null>(null);
  const request = useRef(tractorRequestId());
  const transaction = useRef<{fingerprint:string}|null>(null);

  const load = useCallback(async () => {
    const version = ++loadVersion.current;
    try {
      const user = await tractorUserId();
      const cached = await cachedTractorWeek(user,week);
      const queued = await pendingTractorCloses(user);
      const connected = await tractorOnline();
      if (version !== loadVersion.current) return;
      setData(cached); setPending(queued.map(row=>row.p_day)); setOnline(connected);
      if (connected) {
        const result = await refreshTractorWeek(user,week);
        const remaining = await pendingTractorCloses(user);
        if (version !== loadVersion.current) return;
        setData(result.data); setPending(remaining.map(row=>row.p_day));
        if (result.errors.length) setNotice(result.errors.join("\n"));
      }
    } catch (problem) {
      if (version !== loadVersion.current) return;
      setOnline(false);
      setNotice(message(problem));
    }
  },[week]);

  useFocusEffect(useCallback(()=>{void load(); return ()=>{loadVersion.current++;};},[load]));
  useEffect(()=>{
    let stop = false;
    let listener:{remove:()=>void}|undefined;
    void import("expo-network").then(Network=>{
      if (!stop) listener = Network.addNetworkStateListener(()=>{void load();});
    }).catch(()=>{});
    return ()=>{stop=true;listener?.remove();};
  },[load]);

  function open(next:typeof screen,day:TractorDay|null=null) {
    request.current = tractorRequestId();
    transaction.current = null;
    setError(""); setNotice(""); setQueuedDay(null); setSelected(day); setScreen(next);
  }
  async function save(rpc:string,payload:Record<string,unknown>) {
    if (saving.current) return;
    const fingerprint = JSON.stringify({rpc,payload});
    if (transaction.current && transaction.current.fingerprint !== fingerprint) {
      setError("Verify the earlier save with the original entries before changing them.");
      return;
    }
    saving.current=true; setBusy(true); setError("");
    try {
      const connected = await tractorOnline();
      if (!connected) {
        if (rpc !== "tractor_programme_close") throw new Error("Connect to Wi-Fi to save this transaction.");
        const user = await tractorUserId();
        await queueTractorClose(user, {...payload,p_request:request.current} as TractorClose);
        setQueuedDay(Number(payload.p_day));
        setPending(current=>[...new Set([...current,Number(payload.p_day)])]);
        setNotice("Report saved on this phone. It will sync on Wi-Fi.");
        setScreen("list");
        return;
      }
      transaction.current = {fingerprint};
      const {error:failure,status} = await supabase.rpc(rpc, rpc === "tractor_programme_cancel" ? payload : {p_request:request.current,...payload});
      if (failure) {
        if (status>=400 && status<500 && status!==408) transaction.current=null;
        throw new Error(failure.message);
      }
      if (rpc === "tractor_programme_close") {
        await discardTractorClose(await tractorUserId(),Number(payload.p_day));
      }
      transaction.current=null; setScreen("list"); setNotice("Saved.");
      await load();
    } catch (problem) {
      setError(message(problem) + (transaction.current ? " Retry with the same entries to verify the save." : ""));
    } finally { saving.current=false; setBusy(false); }
  }

  const days = (data?.days??[]).filter(day=>params.entry!=="assigned" || (!day.cancelled_at && !day.report && day.lines.some(line=>line.id===params.jobId))).filter(day => !fuelEntry || (
    (!params.vehicle || day.vehicle_id===Number(params.vehicle)) && day.work_date===today && !day.cancelled_at && !day.report
  ));
  function chooseWeek() {
    const date = parseJsplDateInput(weekInput);
    if (!date) {setError("Enter a valid date.");return;}
    const next = tractorWeekStart(date);
    setWeek(next); setWeekInput(displayJsplDate(next)); setError("");setNotice("");
  }
  const title = {list:"Tractor Operations", plan:"Tractor Job Planning", issue:"Tractor Fuel Issue",
    report:"End-of-Day Report", cancel:"Cancel Programme", weekly:"Weekly Tractor Efficiency"}[screen];

  return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.page}>
    <JsplModuleHeader title={title} backLabel={screen==="list" ? fuelEntry ? "Fuel Issue" : fuelManagement ? "Fuel" : "Operations" : "Tractor Operations"}
      backHref={screen==="list" ? fuelEntry ? "/(tabs)/home/fuel_issue" : fuelManagement ? "/(tabs)/fuel" : "/(tabs)/jobs-app" : undefined}
      onBack={screen==="list" ? undefined : ()=>{if(!saving.current && !transaction.current){open("list");void load();}}}/>
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
    {!!notice && <Text accessibilityRole="alert">{notice}</Text>}
    {!data && (online ? <ActivityIndicator/> : <Button label="Refresh tractor programmes" onPress={()=>void load()}/>)}
    {data && screen==="list" && <>
      <View style={styles.row}>
        {!fuelEntry && <>
          <Input label="Week of" value={weekInput} onChange={setWeekInput}/>
          <Button label="Show week" onPress={chooseWeek}/>
          {data.canWork && <Button label="Plan tractor jobs" disabled={!online} onPress={()=>open("plan")}/>}
          <Button label="Weekly efficiency" onPress={()=>open("weekly")}/>
        </>}
        <Button label="Refresh" onPress={()=>void load()}/>
      </View>
      {!online && <Text>Showing downloaded programmes. Reports can be saved on this phone for Wi-Fi sync.</Text>}
      {pending.length>0 && <Text>{pending.length} report(s) waiting to sync.</Text>}
      {days.length===0 && <Text>{fuelEntry ? "No open tractor programme for today." : "No tractor programmes for this week."}</Text>}
      {days.map(day=><View style={styles.card} key={day.id}>
        <Text style={styles.heading}>{day.vehicle_name} · {displayJsplDate(day.work_date)} · #{day.id}</Text>
        {day.lines.map(line=><Text key={line.id}>{line.crop} · {line.trace} · {line.job} · {fmt(line.plannedHa)} ha · {fmt(line.hours*line.plannedHa/line.hectares)} productive h · {litres(line.workingLitres*line.plannedHa/line.hectares)} working · {litres(line.tripLitres*line.trips)} travel</Text>)}
        <Text>Opening {litres(day.opening)} · Issued {litres(day.issued)} · {day.report
          ? "Carry-forward "+litres(day.report.closing) : "Fuel still requested "+litres(remainingTractorDraw(day))}</Text>
        {!day.cancelled_at && <Text>{fmt(day.lines.reduce((sum,line)=>sum+line.hours*line.plannedHa/line.hectares,0))} budget hours · Requested {litres(day.working_requested+day.travel_requested)}</Text>}
        {day.report && <DailyEfficiency rows={tractorReportRows(day)}/>}
        {day.report && <Text>{fmt(day.report.actual_hours)} actual hours · Estimated fuel saving {litres(tractorReportRows(day).reduce((total,row)=>total + (row.totalSaving??0),0))}</Text>}
        {day.cancelled_at ? <Text>Cancelled · {day.cancellation_reason}</Text> : <View style={styles.row}>
          {data.canIssue && online && day.work_date===today && !day.report && remainingTractorDraw(day)>0 &&
            <Button label="Issue fuel" onPress={()=>open("issue",day)}/>}
          {!fuelEntry && data.canWork && day.work_date<=today && (!day.report || data.canManage) &&
            <Button label={pending.includes(day.id) ? "Review queued report" : day.report ? "Correct report / classify" : "End-of-day report"}
              onPress={async()=>{const report = (await pendingTractorCloses(await tractorUserId())).find(row=>row.p_day===day.id);
                open("report",day); if(report)setQueuedDay(day.id);}}/>}
          {!fuelEntry && data.canWork && online && !day.report && !day.issued && !pending.includes(day.id) &&
            <Button label="Cancel programme" onPress={()=>open("cancel",day)}/>}
        </View>}
      </View>)}
    </>}
    {data && screen==="plan" && <DailyPlanning initialJob={params.entry==="assign"?params.jobId:undefined} today={today}/>}
    {selected && screen==="issue" && <IssueForm day={selected}
      meter={Boolean(data?.vehicles.find(v=>v.vehicle_id===selected.vehicle_id)?.has_meter)} busy={busy} save={save}/>}
    {selected && screen==="report" && <ReportForm day={selected} manage={Boolean(data?.canManage)}
      queued={queuedDay===selected.id} pool={data?.jobs.filter(job=>job.tractor_class_id===selected.lines[0]?.tractorClassId)??[]}
      busy={busy} save={save} error={setError}/>}
    {selected && screen==="cancel" && <CancelForm day={selected} busy={busy} save={save}/>}
    {data && screen==="weekly" && <Weekly days={data.days} targets={data.targets} week={week}/>}
  </ScrollView>;
}

type Save = (rpc:string,payload:Record<string,unknown>)=>Promise<void>;
type JobField="crop"|"trace"|"job";
const filterLabels={crop:"Crop",trace:"Field",job:"Job"};
const emptySelection=():Record<JobField,string[]>=>({crop:[],trace:[],job:[]});

function AllocatedJobs({day,remove,busy}:{day?:TractorDay;remove?:(line:TractorDayLine)=>void;busy:boolean}){
  const rows=(day?.lines??[]).map(line=>{
    const fraction=line.plannedHa/line.hectares;
    const working=line.workingLitres*fraction;
    const expected=working+line.tripLitres*line.trips;
    const requested=line.workRequest!=null && line.travelRequest!=null ? line.workRequest+line.travelRequest :
      day?.lines.length===1 ? day.working_requested+day.travel_requested : null;
    return {line,hours:line.hours*fraction,working,expected,saving:requested===null?null:expected-requested};
  });
  const hours=rows.reduce((n,r)=>n+r.hours,0);
  const totalSaving=rows.reduce((n,r)=>n+r.expected,0)-(day?.working_requested??0)-(day?.travel_requested??0);
  const cells=(items:string[])=>items.map((v,i)=><Text key={i} style={styles.programCell}>{v}</Text>);
  return <View style={styles.card}><Text style={styles.section}>Allocated jobs</Text>
    {!rows.length && <Text>No jobs allocated yet.</Text>}
    <ScrollView horizontal><View>
      <View style={[styles.tableRow,styles.greyHead]}>{cells(["Field","Job","Planned ha","Productive hours","Expected working fuel","Planned fuel saving"])}</View>
      {rows.map(({line,hours,working,saving})=><View key={line.id} style={styles.tableRow}>
        {cells([line.trace,line.job,fmt(line.plannedHa)+" ha",fmt(hours)+" h",litres(working),saving===null?"—":litres(saving)])}
        {remove && <Button label="Remove job" disabled={busy} onPress={()=>remove(line)}/>}
      </View>)}
      <View style={[styles.tableRow,{backgroundColor:C.successTint}]}>{cells(["Total","",fmt(rows.reduce((n,r)=>n+r.line.plannedHa,0))+" ha",fmt(hours)+" h",litres(rows.reduce((n,r)=>n+r.working,0)),litres(totalSaving)])}</View>
    </View></ScrollView>
    {rows.some(r=>r.saving===null) && <Text>Older jobs have a combined fuel commitment. Their saving is included in the total.</Text>}
    <Text>Daily target 8 h · Allocated {fmt(hours)} h · {hours>8?"Over target":"Available"} {fmt(Math.abs(8-hours))} h</Text>
  </View>;
}

function shiftPlanningDate(date:string,days:number){
  const value=new Date(date+"T12:00:00Z");
  value.setUTCDate(value.getUTCDate()+days);
  return value.toISOString().slice(0,10);
}

export function DailyPlanning({initialJob,today,task}:{initialJob?:string;today:string;task?:{date:string;vehicle:number;id:string;area:string}}) {
  const [date,setDate]=useState(task?.date??today);
  const yesterday=shiftPlanningDate(today,-1);
  const [data,setData]=useState<(TractorWeek & {stock:number})|null>(null);
  const [vehicle,setVehicle]=useState<number|null>(task?.vehicle??null);
  const activeJob=task?.id;
  const [adding,setAdding]=useState(false);
  const [removing,setRemoving]=useState("");
  const [ha,setHa]=useState(task?.area??"");
  const [trips,setTrips]=useState("0");
  const [work,setWork]=useState<string|null>(null);
  const [travel,setTravel]=useState<string|null>(null);
  const [opening,setOpening]=useState("");
  const [notice,setNotice]=useState("");
  const [busy,setBusy]=useState(false);
  const lock=useRef(false);
  const intent=useRef<{key:string;id:string}|null>(null);
  const version=useRef(0);
  const refresh=useCallback(async()=>{
    const sequence=++version.current;
    const result=await supabase.rpc("tractor_daily_planning",{p_date:date});
    if(sequence!==version.current)return;
    if(result.error)throw new Error(result.error.message);
    setData(result.data);
  },[date]);
  useFocusEffect(useCallback(()=>{void refresh().catch(e=>setNotice(message(e)));return ()=>{version.current++;};},[refresh]));
  const days=(data?.days??[]).filter(d=>d.work_date===date && !d.cancelled_at);
  const required=Math.round(days.reduce((sum,d)=>sum+(d.report?0:remainingTractorDraw(d)),0)*1000)/1000;
  const tractor=data?.vehicles.find(v=>v.vehicle_id===vehicle);
  const day=days.find(d=>d.vehicle_id===vehicle);
  const jobs=(data?.jobs??[]).filter(j=>j.tractor_class_id===tractor?.tractor_class_id && j.available>0 && !day?.lines.some(l=>l.id===j.id));
  const job=jobs.find(j=>j.id===activeJob);
  const [selection,setSelection]=useState(emptySelection);
  const [openFilter,setOpenFilter]=useState<JobField|null>(null);
  const fields=Object.keys(filterLabels) as JobField[];
  const matches=(j:Pick<TractorPoolJob,JobField>,skip?:JobField)=>fields.every(k=>k===skip||!selection[k].length||selection[k].includes(j[k]));
  const candidates=tractor?jobs:[...(data?.jobs??[]).filter(j=>j.available>0),...days.flatMap(d=>d.lines)];
  const filters=<View style={styles.row}>{fields.map(k=>{
    const options=[...new Set([...selection[k],...candidates.filter(j=>matches(j,k)).map(j=>j[k])])].sort();
    return <View key={k} style={styles.field}><Button label={filterLabels[k]+" · "+(selection[k].join(", ")||"All")+" ▾"} onPress={()=>setOpenFilter(openFilter===k?null:k)}/>
      {openFilter===k && <ScrollView nestedScrollEnabled style={{maxHeight:200}}>{options.map(v=><Pressable key={v} accessibilityRole="checkbox" accessibilityLabel={v} accessibilityState={{checked:selection[k].includes(v)}} style={{padding:8}} onPress={()=>setSelection(old=>({...old,[k]:old[k].includes(v)?old[k].filter(x=>x!==v):[...old[k],v]}))}><Text>{selection[k].includes(v)?"☑":"☐"} {v}</Text></Pressable>)}</ScrollView>}
    </View>;
  })}{fields.some(k=>selection[k].length>0) && <Button label="Clear filters" onPress={()=>{setSelection(emptySelection());setOpenFilter(null);}}/>}</View>;
  function moveDate(days:number){
    const next=shiftPlanningDate(date,days);
    if(busy || next<yesterday)return;
    version.current++;
    setData(null);
    setNotice("");
    setOpening("");
    setOpenFilter(null);
    reset();
    intent.current=null;
    setDate(next);
  }
  function backToTractors(){setVehicle(null);reset();setNotice("");setOpenFilter(null);}
  const workingBudget=job?num(ha)*job.working_litres/job.hectares:NaN;
  const travelBudget=job?num(trips)*job.trip_litres:NaN;
  const suggested=(amount:number)=>Number.isFinite(amount)&&amount>=0?String(Math.round(amount*1000)/1000):"";
  const workText=work??suggested(workingBudget),travelText=travel??suggested(travelBudget);
  const saving=(budget:number,requested:string)=>Number.isFinite(budget-num(requested))?litres(budget-num(requested)):"—";
  function choose(id:string,area:number,tractorId=vehicle){
    setAdding(false);
    router.push({pathname:"/tractor-task",params:{date,vehicle:String(tractorId),id,area:String(area)}} as never);
  }
  function reset(){setAdding(false);setRemoving("");setWork(null);setTravel(null);}
  async function change(action:"add"|"remove",id:string){
    if(lock.current)return;
    const payload={p_vehicle:vehicle,p_date:date,p_action:action,p_job:id,p_ha:action==="add"?num(ha):null,p_trips:action==="add"?num(trips):null,
      p_work:action==="add"?num(workText):work===null?null:num(work),p_travel:action==="add"?num(travelText):travel===null?null:num(travel),
      p_opening:tractor?.opening??(opening.trim()?num(opening):null),p_expected_lines:day?.lines??[]};
    const key=JSON.stringify(payload);
    if(intent.current && intent.current.key!==key){setNotice("Refresh the assignments to verify the earlier save first.");return;}
    intent.current??={key,id:tractorRequestId()};
    lock.current=true;setBusy(true);setNotice("");
    try{
      const {error,status}=await supabase.rpc("tractor_change_assignment",{...payload,p_request:intent.current.id});
      if(error){if(status>=400&&status<500&&status!==408)intent.current=null;throw new Error(error.message);}
      intent.current=null;
      if(task && router.canGoBack()){router.back();return;}
      await refresh();reset();
    }catch(e){setNotice(message(e));}finally{lock.current=false;setBusy(false);}
  }
  if(task){
    if(!data || !tractor || !job || day?.report || date<today)return <Text>{notice || (data?"This task is no longer available for assignment.":"Loading tractor programme…")}</Text>;
    const onboard=day?day.opening+day.issued:tractor.opening??num(opening);
    const requested=num(workText)+num(travelText);
    const expected=workingBudget+travelBudget;
    const difference=expected-requested;
    const quantity=(n:number)=>Number.isFinite(n)?litres(n):"—";
    const committed=(day?.working_requested??0)+(day?.travel_requested??0);
    const valid=num(ha)>0 && num(ha)<=job.available && Number.isInteger(num(trips)) && num(trips)>=0 && num(trips)<=100 && num(workText)>=0 && num(travelText)>=0 && Number.isFinite(onboard) && onboard>=0;
    return <View style={{gap:16}}>
      <View style={styles.banner}><Text style={styles.pageTitle}>{tractor.vehicle_name}</Text><Text style={styles.heading}>{displayJsplDate(date)}</Text></View>
      <AllocatedJobs day={day} busy={busy}/>
      <View style={styles.card}><Text style={styles.section}>{job.trace} · {job.job}</Text>
        <Text>{job.crop} · {fmt(job.available)} ha available · {fmt(job.hours*num(ha||"0")/job.hectares)} productive h planned</Text>
        <View style={styles.row}><Input label="Planned hectares" value={ha} onChange={setHa} decimal/><Input label="Return trips" value={trips} onChange={setTrips} decimal/></View>
      </View>
      <View style={styles.card}><Text style={styles.section}>Fuel saving</Text>
        <Text>Working rate {fmt(job.working_litres/job.hectares)} L/ha · Return trips {trips || "0"} × {litres(job.trip_litres)}</Text>
        <View style={[styles.fuelRow,styles.greyHead]}>{["Fuel","Expected","Requested","Proposed saving"].map(v=><Text key={v} style={styles.fuelCell}>{v}</Text>)}</View>
        {([{name:"Working",budget:workingBudget,value:workText,set:setWork},{name:"Travel",budget:travelBudget,value:travelText,set:setTravel}]).map(r=><View key={r.name} style={styles.fuelRow}>
          <Text style={styles.fuelCell}>{r.name}</Text><Text style={styles.fuelCell}>{quantity(r.budget)}</Text>
          <View style={styles.fuelCell}><TextInput style={styles.input} accessibilityLabel={r.name+" fuel requested (L)"} inputMode="decimal" value={r.value} onChangeText={r.set}/></View>
          <Text style={[styles.fuelCell,r.budget<num(r.value)?styles.error:styles.gain]}>{saving(r.budget,r.value)}</Text>
        </View>)}
        <View style={[styles.fuelRow,{backgroundColor:C.successTint}]}>{["Total",quantity(expected),quantity(requested),quantity(difference)+(expected>0 && Number.isFinite(difference)?" ("+fmt(difference*100/expected)+"%)":"")].map((v,i)=><Text key={i} style={[styles.fuelCell,i===3 && (difference<0?styles.error:styles.gain)]}>{v}</Text>)}</View>
      </View>
      {!day && tractor.opening===null && <Input label="Measured opening fuel (L)" value={opening} onChange={setOpening} decimal/>}
      <View style={styles.banner}><Text style={styles.summary}>Fuel on tractor  {quantity(onboard)}</Text><Text style={styles.summary}>Recommended new issue  {quantity(Math.max(0,committed+requested-onboard))}</Text>
        <Button label="Confirm tractor programme" disabled={busy||!valid} onPress={()=>void change("add",job.id)}/></View>
      {!!notice && <Text accessibilityRole="alert" style={styles.error}>{notice}</Text>}
      <Button label="Cancel" disabled={busy} onPress={()=>router.replace("/(tabs)/tractor-operations?entry=planning" as never)}/>
    </View>;
  }
  return <View style={styles.card}>
    {!!notice && <Text accessibilityRole="alert" style={styles.error}>{notice}</Text>}
    <View style={[styles.row,{alignItems:"center"}]}>
      <Pressable accessibilityRole="button" accessibilityLabel="Previous day" disabled={date<=yesterday||busy} style={[styles.button,(date<=yesterday||busy)&&styles.disabled]} onPress={()=>moveDate(-1)}><Text style={styles.buttonText}>‹</Text></Pressable>
      <Text accessibilityLiveRegion="polite" style={styles.heading}>{displayJsplDate(date)}{date===today?" · Today":date===yesterday?" · Yesterday":date===shiftPlanningDate(today,1)?" · Tomorrow":""}</Text>
      <Pressable accessibilityRole="button" accessibilityLabel="Next day" disabled={busy} style={[styles.button,busy&&styles.disabled]} onPress={()=>moveDate(1)}><Text style={styles.buttonText}>›</Text></Pressable>
    </View>
    {!data && !notice && <ActivityIndicator accessibilityLabel="Loading assignments"/>}
    <Button label="Refresh assignments" disabled={busy} onPress={()=>void refresh().then(()=>{intent.current=null;setNotice("");}).catch(e=>setNotice(message(e)))}/>
    {data && !tractor && <>
      <Text style={[styles.heading,required>data.stock && styles.error]}>Farm tank available {litres(data.stock)}</Text>
      <Text>Still to issue {litres(required)} · {required>data.stock?"Shortfall "+litres(required-data.stock):"Remaining after issues "+litres(data.stock-required)}</Text>
      {filters}
      {data.vehicles.map(v=>{
        const d=days.find(item=>item.vehicle_id===v.vehicle_id);
        const lines=d?.lines??[];
        if(fields.some(k=>selection[k].length) && !lines.some(l=>matches(l)) && !data.jobs.some(j=>j.available>0 && j.tractor_class_id===v.tractor_class_id && matches(j)))return null;
        return <Pressable accessibilityRole="button" key={v.vehicle_id} style={styles.card} onPress={()=>{
          setVehicle(v.vehicle_id);setOpening("");reset();setNotice("");
          const initial=data.jobs.find(j=>j.id===initialJob && j.tractor_class_id===v.tractor_class_id && j.available>0 && !lines.some(l=>l.id===j.id));
          if(initial)choose(initial.id,initial.available,v.vehicle_id);
        }}>
          <Text style={styles.heading}>{v.vehicle_name}</Text>
          <Text>{lines.length} jobs · {fmt(lines.reduce((n,l)=>n+l.plannedHa,0))} ha · {fmt(lines.reduce((n,l)=>n+l.hours*l.plannedHa/l.hectares,0))} productive h · {litres((d?.working_requested??0)+(d?.travel_requested??0))} assigned</Text>
        </Pressable>;
      })}
    </>}
    {data && tractor && <>
      <Button label="All tractors" disabled={busy} onPress={backToTractors}/>
      <Text style={styles.heading}>{tractor.vehicle_name}</Text>
      <AllocatedJobs day={day} busy={busy} remove={day && !day.report && date>=today ? l=>{
        if(l.workRequest==null && day.lines.length>1){reset();setRemoving(l.id);}else void change("remove",l.id);
      }:undefined}/>
      {!!removing && <View><Text>This older programme recorded combined commitments. Enter this job’s share to release.</Text>
        <Input label="Working litres to release" value={work??""} onChange={setWork} decimal/>
        <Input label="Travel litres to release" value={travel??""} onChange={setTravel} decimal/>
        <Button label="Confirm removal" disabled={busy||work===null||travel===null} onPress={()=>void change("remove",removing)}/></View>}
      {!day?.report && date>=today && !adding && <Button label="Add job" disabled={busy} onPress={()=>{reset();setAdding(true);}}/>}
      {adding && <>
        {filters}
        {jobs.filter(j=>matches(j)).map(j=><Button key={j.id} label={j.crop+" · "+j.trace+" · "+j.job+" · "+fmt(j.available)+" ha available"} onPress={()=>choose(j.id,j.available)}/>)}
        {!jobs.some(j=>matches(j)) && <Text>No available jobs match these filters.</Text>}

      </>}
      <Button label="Cancel" disabled={busy} onPress={backToTractors}/>
    </>}
  </View>;
}

function IssueForm({day,meter,busy,save}:{day:TractorDay;meter:boolean;busy:boolean;save:Save}) {
  const maximum=remainingTractorDraw(day);
  const [quantity,setQuantity]=useState(String(maximum));
  const [reading,setReading]=useState("");
  const [notes,setNotes]=useState("");
  return <View style={styles.card}>
    <Text style={styles.heading}>{day.vehicle_name} · #{day.id}</Text>
    <Text>Opening {litres(day.opening)} · Already issued {litres(day.issued)} · Remaining request {litres(maximum)}</Text>
    <Input label="Litres issued" value={quantity} onChange={setQuantity} decimal/>
    {meter && <Input label="Tractor hour meter" value={reading} onChange={setReading} decimal/>}
    <Input label="Notes" value={notes} onChange={setNotes}/>
    <Button label="Save fuel issue" disabled={busy || !(num(quantity)>0 && num(quantity)<=maximum)
      || (meter && (!Number.isInteger(num(reading)) || num(reading)<0))}
      onPress={()=>void save("tractor_programme_issue",{p_day:day.id,p_litres:num(quantity),
        p_meter:meter ? num(reading) : null,p_notes:notes})}/>
  </View>;
}

function CancelForm({day,busy,save}:{day:TractorDay;busy:boolean;save:Save}) {
  const [reason,setReason]=useState("");
  return <View style={styles.card}>
    <Text>{day.vehicle_name} · #{day.id}</Text>
    <Input label="Cancellation reason" value={reason} onChange={setReason}/>
    <Button label="Confirm cancellation" disabled={busy || !reason.trim()}
      onPress={()=>void save("tractor_programme_cancel",{p_day:day.id,p_reason:reason})}/>
  </View>;
}

function ReportForm({day,manage,queued,pool,busy,save,error}:{
  day:TractorDay;manage:boolean;queued:boolean;pool:TractorPoolJob[];busy:boolean;save:Save;error:(text:string)=>void
}) {
  const [extra,setExtra]=useState("");
  const [additional,setAdditional]=useState<TractorDayLine[]>(()=>day.report?.lines.flatMap(line=>line.additionalJob ? [line.additionalJob] : [])??[]);
  const allLines=[...day.lines,...additional];
  const [lines,setLines]=useState(()=>allLines.map(line=>{
    const actual=day.report?.lines.find(row=>row.id===line.id);
    return {id:line.id,actualHa:String(actual?.actualHa??""),actualTrips:String(actual?.actualTrips??0),location:actual?.location??""};
  }));
  const [closing,setClosing]=useState(String(day.report?.closing??""));
  const [travel,setTravel]=useState(String(day.report?.travel??"0"));
  const [hours,setHours]=useState(String(day.report?.actual_hours??""));
  const [note,setNote]=useState("");
  const [classification,setClassification]=useState(day.report?.classification??"");
  const [loaded,setLoaded]=useState(!queued);
  useEffect(()=>{
    if (!queued) return;
    void tractorUserId().then(pendingTractorCloses).then(reports=>{
      const report=reports.find(row=>row.p_day===day.id);
      if (report) {
        setAdditional(report.p_lines.flatMap(line=>line.additionalJob ? [line.additionalJob] : []));
        setLines(report.p_lines.map(line=>({id:line.id,location:line.location,actualHa:String(line.actualHa),actualTrips:String(line.actualTrips)})));
        setClosing(String(report.p_closing));setTravel(String(report.p_travel));setHours(String(report.p_hours));
        setNote(report.p_note);setClassification(report.p_classification??"");
      }
      setLoaded(true);
    }).catch(problem=>error(message(problem)));
  },[day.id,error,queued]);
  const actuals:TractorActual[]=lines.map(line=>({...line,actualHa:num(line.actualHa),actualTrips:num(line.actualTrips),
    additionalJob:additional.find(job=>job.id===line.id)}));
  const valid=actuals.every((line,index)=>line.actualHa>=0 && line.actualHa<=allLines[index]?.hectares
    && Number.isInteger(line.actualTrips) && line.actualTrips>=0 && line.actualTrips<=100)
    && num(hours)>=0 && num(hours)<=24;
  let fuel:ReturnType<typeof reconcileTractorFuel>|null=null;
  try {fuel=reconcileTractorFuel(day.opening,day.issued,num(closing),num(travel));} catch {}
  function update(index:number,key:"actualHa"|"actualTrips"|"location",value:string) {
    setLines(current=>current.map((line,i)=>i===index?{...line,[key]:value}:line));
  }
  const savings=valid && fuel ? tractorReportRows({...day,report:{id:0,lines:actuals,closing:num(closing),
    travel:num(travel),actual_hours:num(hours),note,classification}}) : [];

  return <View style={styles.card}>
    <Text style={styles.heading}>{day.vehicle_name} · {displayJsplDate(day.work_date)} · #{day.id}</Text>
    <Text>Opening {litres(day.opening)} · Issued {litres(day.issued)}</Text>
    {allLines.map((line,i)=><View key={line.id} style={styles.line}>
      <Text style={styles.label}>{line.crop} · {line.trace} · {line.job} · {line.plannedHa ? fmt(line.plannedHa)+" ha planned" : "Additional work"}</Text>
      <View style={styles.row}>
        <Input label="Actual hectares (0 if none)" value={lines[i].actualHa} onChange={value=>update(i,"actualHa",value)} decimal/>
        <Input label="Actual return trips" value={lines[i].actualTrips} onChange={value=>update(i,"actualTrips",value)} decimal/>
        <Input label="Actual location / route" value={lines[i].location} onChange={value=>update(i,"location",value)}/>
        {!line.plannedHa && <Button label="Remove additional job" onPress={()=>{
          setAdditional(current=>current.filter(job=>job.id!==line.id));
          setLines(current=>current.filter(job=>job.id!==line.id));
        }}/>}
      </View>
    </View>)}
    <View style={styles.row}>
      <Combo label="Additional or substituted job" value={extra} onChange={setExtra}
        options={pool.filter(job=>job.available>0 && !allLines.some(line=>line.id===job.id))
          .map(job=>({id:job.id,label:job.job+" · "+job.trace+" · "+fmt(job.available)+" ha available"}))}/>
      <Button label="Add actual job" disabled={!extra} onPress={()=>{
        const job=pool.find(entry=>entry.id===extra);
        if (!job) return;
        setAdditional(current=>[...current,{id:job.id,crop:job.crop,trace:job.trace,job:job.job,
          hectares:job.hectares,hours:job.hours,tractorClassId:job.tractor_class_id,workingLitres:job.working_litres,
          tripLitres:job.trip_litres,plannedHa:0,trips:0}]);
        setLines(current=>[...current,{id:job.id,actualHa:"",actualTrips:"0",location:""}]);
        setExtra("");
      }}/>
    </View>
    <View style={styles.row}>
      <Input label="Actual hours" value={hours} onChange={setHours} decimal/>
      <Input label="Closing tank fuel (L)" value={closing} onChange={setClosing} decimal/>
      <Input label="Estimated travel fuel (L)" value={travel} onChange={setTravel} decimal/>
      {manage && <Combo label="Management classification" value={classification} onChange={setClassification}
        options={managementClassifications.map(label=>({id:label,label}))}/>}
    </View>
    <Input label={day.report ? "Correction reason" : "Changes / exceptions"} value={note} onChange={setNote}/>
    {fuel && <Text>Consumed {litres(fuel.consumed)} · Working estimate {litres(fuel.workingEstimated)} · Carry-forward {litres(fuel.closing)}</Text>}
    {!!savings.length && <DailyEfficiency rows={savings}/>}
    <Button label={day.report ? "Save correction" : "Save end-of-day report"}
      disabled={!loaded || busy || !valid || !fuel || ((Boolean(day.report) || actuals.some((line,index)=>line.actualHa>(allLines[index]?.plannedHa??0))) && !note.trim())}
      onPress={()=>void save("tractor_programme_close",{p_day:day.id,p_lines:actuals,p_closing:num(closing),p_travel:num(travel),
        p_hours:num(hours),p_note:note,p_classification:classification||null,p_previous_report:day.report?.id??null})}/>
  </View>;
}

const dimensionLabels = {date:"Date",tractor:"Tractor",crop:"Crop",trace:"Trace",job:"Job",status:"Status",classification:"Classification"};
type Dimension = keyof typeof dimensionLabels;
const dimensions=Object.keys(dimensionLabels) as Dimension[];
const measures = {
  plannedHa:"Planned ha",doneHa:"Completed ha",remainingHa:"Outstanding ha",
  plannedHours:"Planned h",earnedHours:"Budget-equivalent h",hoursUsed:"Actual h",
  plannedWork:"Planned working L",earnedWork:"Earned working L",workingUsed:"Estimated working L",
  plannedTravel:"Planned travel L",earnedTravel:"Earned travel L",travelUsed:"Estimated travel L",
  plannedTrips:"Planned trips",actualTrips:"Actual trips",
  workingSaving:"Working saving L",travelSaving:"Travel saving L",totalSaving:"Total saving L",
};
type Measure=keyof typeof measures;
const measureKeys=Object.keys(measures) as Measure[];
const columns = [
  ...dimensions.map(field=>({field,label:dimensionLabels[field]})),
  ...measureKeys.map(field=>({field,label:measures[field]})),
  {field:"location",label:"Actual location / route"},{field:"note",label:"Changes / exceptions"},
];
function DailyEfficiency({rows}:{rows:ReturnType<typeof tractorReportRows>}) {
  const sum=(key:"plannedHours"|"earnedHours"|"plannedHa"|"doneHa"|"earnedWork"|"workingUsed"|"workingSaving"|"travelSaving")=>
    rows.reduce((total,row)=>total+(row[key]??0),0);
  const planned=sum("plannedHours");
  return <View style={styles.card}>
    <Text style={styles.heading}>Daily tractor efficiency</Text>
    <Text>Planned productive hours {fmt(planned)} h · Budget-equivalent work achieved {fmt(sum("earnedHours"))} h</Text>
    <Text>Productive target {fmt(sum("plannedHa"))} ha · Actual completed {fmt(sum("doneHa"))} ha</Text>
    <Text>Productivity against plan {planned>0 ? fmt(100*sum("earnedHours")/planned)+"%" : "—"}</Text>
    <Text>Working fuel budget for completed work {litres(sum("earnedWork"))} · Working fuel used (estimated) {litres(sum("workingUsed"))}</Text>
    <Text style={{color:sum("workingSaving")<0?C.danger:C.primary}}>Working fuel saving {litres(sum("workingSaving"))}</Text>
    <Text style={{color:sum("travelSaving")<0?C.danger:C.primary}}>Travel fuel saving {litres(sum("travelSaving"))}</Text>
  </View>;
}

function Weekly({days,targets,week}:{days:TractorDay[];targets:TractorWeeklyTarget[];week:string}) {
  const [daily,setDaily]=useState(false);
  const [filters,setFilters]=useState<Partial<Record<Dimension,string>>>({});
  const [printing,setPrinting]=useState(false);
  const dimensionsForMode = daily ? dimensions : dimensions.filter(key=>key!=="date");
  const visibleColumns = daily ? columns : columns.filter(col=>col.field!=="date");
  const rows=useMemo(()=>daily ? days.flatMap(tractorReportRows) : weeklyTractorRows(targets??[],days),[days,targets,daily]);
  const matching=(except?:Dimension)=>rows.filter(row=>dimensions.every(key=>key===except || !filters[key] || filters[key]===row[key]));
  const filtered=matching();
  const active=filtered.filter(row=>row.status!=="Cancelled");
  const totals=Object.fromEntries(measureKeys.map(key=>[key,active.reduce((sum,row)=>sum+(row[key]??0),0)])) as Record<Measure,number>;
  const excelRows=filtered.map(row=>({...row,date:row.date ? displayJsplDate(row.date) : ""}));
  const exportRows=[...excelRows,{tractor:"TOTAL",...totals}];
  const summary=`${fmt(totals.plannedHa)} ha planned · ${fmt(totals.doneHa)} ha completed · ${fmt(totals.remainingHa)} ha outstanding · ${totals.plannedHa ? fmt(100*totals.doneHa/totals.plannedHa) : "0"}% completed`;
  const hours=`${fmt(totals.plannedHours)} h planned · ${fmt(totals.earnedHours)} h achieved at budget rate · ${fmt(totals.hoursUsed)} h actual`;
  const fuel=`Estimated savings · Working ${litres(totals.workingSaving)} · Travel ${litres(totals.travelSaving)} · Total ${litres(totals.totalSaving)}`;
  if (Platform.OS==="web" && printing) {
    return <section aria-label="Tractor print preview">
      <style>{`@media print {body * {visibility:hidden} .tractor-print,.tractor-print * {visibility:visible} .tractor-print {position:absolute;inset:0} .tractor-print button {display:none}} .tractor-print table {width:100%;border-collapse:collapse;font-size:10px} .tractor-print td,.tractor-print th {border:1px solid #bbb;padding:3px;text-align:left}`}</style>
      <div className="tractor-print">
        <button onClick={()=>setPrinting(false)}>Close</button> <button onClick={()=>window.print()}>Print</button>
        <h2>Weekly Tractor Efficiency · {displayJsplDate(week)}</h2>
        <p>{summary}</p><p>{hours}</p><p>{fuel}</p>
        <table><thead><tr>{visibleColumns.map(col=><th key={col.field}>{col.label}</th>)}</tr></thead>
          <tbody>{exportRows.map((row,index)=><tr key={index}>{visibleColumns.map(col=>{
            const value=(row as Record<string,unknown>)[col.field];
            return <td key={col.field}>{typeof value==="number" ? fmt(value) : String(value??"")}</td>;
          })}</tr>)}</tbody></table>
      </div>
    </section>;
  }
  return <View style={styles.card}>
    <Text style={styles.heading}>Week of {displayJsplDate(week)} · {daily ? "Daily reports" : "Approved weekly targets"}</Text>
    <Button label={daily ? "Show approved weekly targets" : "Show daily report detail"}
      onPress={()=>{setFilters({});setDaily(value=>!value);}}/>
    <Text>{summary}</Text><Text>{hours}</Text><Text>{fuel}</Text>
    <Text>{daily ? "Daily fuel estimates are split by earned job allowances." :
      "Weekly fuel savings use the approved allowances for the share of work reported after tractor cutover."}</Text>
    {!daily && <Text>{active.filter(row=>row.status==="Completed").length} jobs completed · {active.filter(row=>row.status==="Partial").length} partially completed</Text>}
    <View style={styles.row}>
      {Platform.OS==="web" ? <>
        <Button label="Print" onPress={()=>setPrinting(true)}/>
        <Button label="Export to Excel" onPress={()=>labourExportXLSX("Weekly_Tractor_Efficiency_"+week,visibleColumns,exportRows)}/>
      </> : <Text>Print and Excel are available in the web app.</Text>}
      {Object.values(filters).some(Boolean) && <Button label="Clear filters" onPress={()=>setFilters({})}/>}
    </View>
    <View style={styles.row}>{dimensionsForMode.map(key=><Combo key={key} label={dimensionLabels[key]} value={filters[key]??""}
      options={[...new Set(matching(key).map(row=>row[key]).filter(Boolean))].sort()
        .map(value=>({id:value,label:key==="date" ? displayJsplDate(value) : value}))}
      onChange={value=>setFilters(state=>({...state,[key]:value}))}/>)}</View>
    <ScrollView horizontal accessibilityLabel="Weekly tractor efficiency table" keyboardShouldPersistTaps="handled">
      <View>
        <View style={[styles.tableRow,styles.tableHead]}>
          {visibleColumns.map(col=><Text style={[styles.cell,styles.tableLabel]} key={col.field}>{col.label}</Text>)}
        </View>
        {exportRows.map((row,i)=><View key={i} style={styles.tableRow}>
          {visibleColumns.map(col=>{
            const value=(row as Record<string,unknown>)[col.field];
            return <Text style={styles.cell} key={col.field}>{typeof value==="number" ? fmt(value) : String(value??"—")}</Text>;
          })}
        </View>)}
      </View>
    </ScrollView>
    {!filtered.length && <Text>No tractor jobs match the selected week and filters.</Text>}
  </View>;
}

const styles=StyleSheet.create({
  pageTitle:{fontSize:30,fontWeight:"800",color:C.primaryDark},
  section:{fontSize:23,fontWeight:"800",color:C.primaryDark},
  banner:{flexDirection:"row",alignItems:"center",justifyContent:"space-between",flexWrap:"wrap",gap:12},
  greyHead:{backgroundColor:"#E9ECE9"},
  programCell:{width:148,padding:10,fontWeight:"600"},
  fuelRow:{flexDirection:"row",alignItems:"center",borderBottomWidth:1,borderColor:C.border},
  fuelCell:{flex:1,minWidth:0,padding:4,fontWeight:"600"},
  gain:{color:C.primary},
  summary:{backgroundColor:C.surface,borderWidth:1,borderColor:C.border,borderRadius:8,padding:12,fontWeight:"700",fontSize:17,color:C.primaryDark},
  page:{padding:S.md,backgroundColor:C.background,gap:S.md,flexGrow:1},
  row:{flexDirection:"row",alignItems:"flex-end",flexWrap:"wrap",gap:S.sm},
  card:{backgroundColor:C.surface,borderColor:C.border,borderWidth:1,borderRadius:R.md,padding:S.md,gap:S.sm},
  line:{gap:S.sm,borderBottomColor:C.border,borderBottomWidth:1,paddingBottom:S.sm},
  heading:{fontSize:17,color:C.primaryDark,fontWeight:"700"},
  field:{minWidth:135,maxWidth:"100%",width:180,gap:S.xs},
  label:{fontWeight:"600",color:C.text},
  input:{minHeight:42,padding:S.sm,borderColor:C.border,borderWidth:1,borderRadius:R.sm,color:C.text,backgroundColor:C.surface},
  button:{minHeight:42,justifyContent:"center",paddingHorizontal:S.md,backgroundColor:C.primary,borderRadius:R.sm,alignSelf:"flex-start"},
  buttonText:{color:C.surface,fontWeight:"700"},
  disabled:{opacity:0.45},
  error:{color:"#9c2626",fontWeight:"600"},
  tableRow:{flexDirection:"row",borderBottomColor:C.border,borderBottomWidth:1},
  tableHead:{backgroundColor:C.primaryDark},
  tableLabel:{color:C.surface,fontWeight:"700"},
  cell:{width:128,padding:S.sm,color:C.text},
});
