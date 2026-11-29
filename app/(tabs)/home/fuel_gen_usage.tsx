import { JsplModuleHeader } from "@/components/jspl/JsplModuleHeader";
import { ThemedText } from "@/components/themed-text";
import { ThemedView } from "@/components/themed-view";
import { Picker } from "@react-native-picker/picker";
import { router, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Pressable, ScrollView, StyleSheet, TextInput, useWindowDimensions, View } from "react-native";
import { supabase } from "../../../supabase";

function toISODate(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
}
function isoToDMY(iso: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || "")) return iso || "";
  const [y,m,d] = iso.split("-");
  return `${d}/${m}/${y}`;
}
function dmyToISO(value: string) {
  const parts = value.trim().split("/");
  if (parts.length !== 3) return null;
  const [dd,mm,yyyy] = parts;
  if (!/^\d{1,2}$/.test(dd) || !/^\d{1,2}$/.test(mm) || !/^\d{4}$/.test(yyyy)) return null;
  const iso = `${yyyy}-${mm.padStart(2,"0")}-${dd.padStart(2,"0")}`;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0,10) !== iso ? null : iso;
}
function validTime(value: string) { return /^([01]\d|2[0-3]):[0-5]\d$/.test(value.trim()); }
function timestampMs(iso: string, time: string) {
  const [y,m,d] = iso.split("-").map(Number);
  const [h,min] = time.split(":").map(Number);
  return Date.UTC(y,m-1,d,h,min);
}
function fmt(value: unknown, places = 2) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toLocaleString("en-US",{minimumFractionDigits:places,maximumFractionDigits:places}) : "0.00";
}
type Balance = { vehicle_id:number; vehicle_name:string|null; consumption:number|null; fuel_remaining:number; hours_remaining:number|null };
type Trace = { tracecode_id:number; tracecode_name:string; crop_id:number|null; crop_name:string };
type LedgerRow = {
  key:string; kind:"issue"|"usage"; date:string; startTime:string|null; endDate:string|null; endTime:string|null;
  hours:number|null; issued:number; used:number; balance:number; traces:string[]; usageId?:number;
};

export default function FuelGenUsageScreen() {
  const params = useLocalSearchParams();
  const vehicleId = useMemo(() => Number(params.vehicle_id),[params.vehicle_id]);
  const todayISO = useMemo(() => toISODate(new Date()),[]);
  const { width } = useWindowDimensions();
  const wide = width >= 900;
  const historyRef = useRef<ScrollView>(null);

  const [loading,setLoading] = useState(true);
  const [saving,setSaving] = useState(false);
  const [isAdmin,setIsAdmin] = useState(false);
  const [error,setError] = useState<string|null>(null);
  const [balance,setBalance] = useState<Balance|null>(null);
  const [traceOptions,setTraceOptions] = useState<Trace[]>([]);
  const [selectedTraceIds,setSelectedTraceIds] = useState<number[]>([]);
  const [ledger,setLedger] = useState<LedgerRow[]>([]);
  const [highlightedId,setHighlightedId] = useState<number|null>(null);
  const [saveMessage,setSaveMessage] = useState("");

  const [startDate,setStartDate] = useState(isoToDMY(todayISO));
  const [startTime,setStartTime] = useState("");
  const [endDate,setEndDate] = useState(isoToDMY(todayISO));
  const [endTime,setEndTime] = useState("");

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    const { data: identity } = await supabase.auth.getUser();
    if (!identity?.user) { setError("Please sign in again."); setLoading(false); return; }
    const { data: roles, error: roleError } = await supabase.rpc("my_farm_app_roles");
    if (roleError || !Array.isArray(roles)) { setError("Unable to verify Admin permissions."); setLoading(false); return; }
    const admin = roles.map((role:string)=>String(role).toLowerCase()).includes("admin");
    setIsAdmin(admin);
    if (!admin) { setError("Generator usage and allocation are restricted to Admin."); setLoading(false); return; }
    if (!Number.isFinite(vehicleId) || vehicleId <= 0) { setError("Missing or invalid vehicle_id."); setLoading(false); return; }

    const { data: gen, error: genError } = await supabase
      .from("fuel_gen_balance_v")
      .select("vehicle_id,vehicle_name,consumption,fuel_remaining,hours_remaining")
      .eq("vehicle_id",vehicleId).single();
    if (genError) { setError(genError.message); setLoading(false); return; }
    const currentBalance = gen as Balance;
    setBalance(currentBalance);

    const [issueRes,usageRes] = await Promise.all([
      supabase.from("fuel_issue").select("fuel_issue_id,fuel_issue_date,fuel_issued")
        .eq("vehicle_id",vehicleId).order("fuel_issue_date",{ascending:true}).order("fuel_issue_id",{ascending:true}).limit(5000),
      supabase.from("fuel_gen_usage")
        .select("fuel_gen_usage_id,generator_date,hours_used,start_date,start_time,end_date,end_time,fuel_used")
        .eq("vehicle_id",vehicleId).order("generator_date",{ascending:true}).order("fuel_gen_usage_id",{ascending:true}).limit(5000)
    ]);
    if (issueRes.error || usageRes.error) { setError(issueRes.error?.message || usageRes.error?.message || "Could not load generator history."); setLoading(false); return; }

    const usageRows:any[] = usageRes.data || [];
    const usageIds = usageRows.map(row=>Number(row.fuel_gen_usage_id));
    let allocationRows:any[] = [];
    if (usageIds.length) {
      const { data, error: allocationError } = await supabase.from("fuel_gen_allocation")
        .select("fuel_gen_usage_id,tracecode:tracecode_id(tracecode_name)")
        .in("fuel_gen_usage_id",usageIds);
      if (allocationError) { setError(allocationError.message); setLoading(false); return; }
      allocationRows = data || [];
    }
    const tracesByUsage = new Map<number,string[]>();
    for (const row of allocationRows) {
      const id = Number(row.fuel_gen_usage_id);
      const trace = Array.isArray(row.tracecode) ? row.tracecode[0] : row.tracecode;
      const names = tracesByUsage.get(id) || [];
      if (trace?.tracecode_name) names.push(trace.tracecode_name);
      tracesByUsage.set(id,names);
    }

    const events:LedgerRow[] = [];
    for (const issue of issueRes.data || []) events.push({
      key:`issue-${issue.fuel_issue_id}`,kind:"issue",date:issue.fuel_issue_date,startTime:null,endDate:null,endTime:null,
      hours:null,issued:Number(issue.fuel_issued)||0,used:0,balance:0,traces:[]
    });
    for (const usage of usageRows) {
      const date = usage.start_date || usage.generator_date;
      const hours = Number(usage.hours_used)||0;
      const used = usage.fuel_used == null ? hours*(Number(currentBalance.consumption)||0) : Number(usage.fuel_used);
      events.push({
        key:`usage-${usage.fuel_gen_usage_id}`,usageId:Number(usage.fuel_gen_usage_id),kind:"usage",date,
        startTime:usage.start_time || null,endDate:usage.end_date || null,endTime:usage.end_time || null,
        hours,issued:0,used,traces:tracesByUsage.get(Number(usage.fuel_gen_usage_id))||[],balance:0
      });
    }
    events.sort((a,b)=>{
      if (a.date!==b.date) return a.date.localeCompare(b.date);
      if (a.kind!==b.kind) return a.kind==="issue" ? -1 : 1;
      if (a.kind==="issue") return a.key.localeCompare(b.key,undefined,{numeric:true});
      const at=a.startTime||"00:00",bt=b.startTime||"00:00";
      if (at!==bt) return at.localeCompare(bt);
      return a.key.localeCompare(b.key,undefined,{numeric:true});
    });
    let running=0;
    for (const event of events) { running += event.issued-event.used; event.balance=running; }
    setLedger(events);
    const lastUsage = usageRows.length ? usageRows[usageRows.length-1] : null;
    if (!lastUsage) { setStartDate(isoToDMY(todayISO)); setEndDate(isoToDMY(todayISO)); }
    else if (lastUsage.generator_date > todayISO) { setStartDate(isoToDMY(lastUsage.generator_date)); setEndDate(isoToDMY(lastUsage.generator_date)); }
    setLoading(false);
  },[vehicleId,todayISO]);

  useEffect(()=>{ load(); },[load]);
  useEffect(()=>{
    const startISO=dmyToISO(startDate),endISO=dmyToISO(endDate);
    if (!startISO||!endISO||endISO<startISO) { setTraceOptions([]); setSelectedTraceIds([]); return; }
    let cancelled=false;
    (async()=>{
      const {data,error:traceError}=await supabase.from("tracecode")
        .select("tracecode_id,tracecode_name,crop_id,start_date,end_date,crop:crop_id(crop_name)")
        .not("crop_id","is",null).lte("start_date",startISO)
        .or("end_date.is.null,end_date.gte."+endISO)
        .order("tracecode_name",{ascending:true}).limit(3000);
      if (cancelled) return;
      if (traceError) { setError(traceError.message); setTraceOptions([]); return; }
      const options:Trace[]=(data||[]).map((row:any)=>{
        const crop=Array.isArray(row.crop)?row.crop[0]:row.crop;
        return {tracecode_id:Number(row.tracecode_id),tracecode_name:row.tracecode_name,crop_id:row.crop_id==null?null:Number(row.crop_id),crop_name:crop?.crop_name||"Crop"};
      });
      setTraceOptions(options);
      const allowed=new Set(options.map(option=>option.tracecode_id));
      setSelectedTraceIds(previous=>previous.filter(id=>allowed.has(id)));
    })();
    return ()=>{ cancelled=true; };
  },[startDate,endDate]);
  useEffect(()=>{ if (!loading && ledger.length) historyRef.current?.scrollToEnd({animated:false}); },[loading,ledger]);

  const totalMinutes = useMemo(()=>{
    const startISO=dmyToISO(startDate),endISO=dmyToISO(endDate);
    if (!startISO||!endISO||!validTime(startTime)||!validTime(endTime)) return null;
    return (timestampMs(endISO,endTime)-timestampMs(startISO,startTime))/60000;
  },[startDate,startTime,endDate,endTime]);
  const hoursUsed = totalMinutes != null && totalMinutes>0 ? totalMinutes/60 : null;
  const fuelUsed = hoursUsed!=null ? hoursUsed*(Number(balance?.consumption)||0) : null;

  const toggleTrace = (id:number) => setSelectedTraceIds(prev=>prev.includes(id)?prev.filter(x=>x!==id):[...prev,id]);
  const setStartDateValue = (value:string) => {
    const old=startDate; setStartDate(value);
    if (endDate===old) setEndDate(value);
  };

  const save = async () => {
    if (!isAdmin || saving || !balance) return;
    const startISO=dmyToISO(startDate),endISO=dmyToISO(endDate);
    if (!startISO||!endISO) { Alert.alert("Check dates","Enter both dates as DD/MM/YYYY."); return; }
    if (!validTime(startTime)||!validTime(endTime)) { Alert.alert("Check times","Enter both times as HH:MM (24-hour)."); return; }
    if (totalMinutes==null||totalMinutes<=0) { Alert.alert("Invalid time range","End date and time must be after start date and time."); return; }
    const now=new Date();
    const nowTime=`${String(now.getHours()).padStart(2,"0")}:${String(now.getMinutes()).padStart(2,"0")}`;
    if (startISO>todayISO || endISO>todayISO || (endISO===todayISO && endTime>nowTime)) {
      Alert.alert("Future date or time","Generator usage cannot end in the future."); return;
    }
    const latestDate=ledger.filter(x=>x.kind==="usage").reduce((v,row)=>row.date>v?row.date:v,"");
    if (latestDate && startISO<latestDate) { Alert.alert("Date blocked",`Start date must be on or after the last usage date (${isoToDMY(latestDate)}).`); return; }
    const legacyDates=new Set(ledger.filter(x=>x.kind==="usage"&&!x.startTime).map(x=>x.date));
    if ([...legacyDates].some(date=>date>=startISO&&date<=endISO)) {
      Alert.alert("Historical date blocked","An older date-only generator entry exists on this date range. Historical times were not recorded, so a timed entry cannot overlap it."); return;
    }
    if (!hoursUsed||!fuelUsed||fuelUsed<=0) { Alert.alert("Invalid usage","Enter a valid time range and confirm generator consumption is set."); return; }
    if (fuelUsed>Number(balance.fuel_remaining)+1e-8) {
      Alert.alert("Fuel exceeds balance",`Fuel remaining: ${fmt(balance.fuel_remaining)} L. This run calculates to ${fmt(fuelUsed)} L.`); return;
    }
    if (!selectedTraceIds.length) { Alert.alert("Trace codes required","Select at least one trace code for this generator run."); return; }

    setSaving(true); setSaveMessage("");
    const { data, error: saveError } = await supabase.rpc("admin_create_fuel_gen_usage_with_tracecodes",{
      p_vehicle_id:vehicleId,p_start_date:startISO,p_start_time:startTime,
      p_end_date:endISO,p_end_time:endTime,p_tracecode_ids:selectedTraceIds
    });
    setSaving(false);
    if (saveError) { Alert.alert("Save failed",saveError.message); return; }
    const id=Number(data);
    setHighlightedId(Number.isFinite(id)?id:null);
    setSaveMessage("Usage saved. History and balance refreshed.");
    setSelectedTraceIds([]);
    setStartDate(endDate); setStartTime(endTime); setEndDate(endDate); setEndTime("");
    await load();
    setSaveMessage("Usage saved. History and balance refreshed.");
  };

  if (loading) return <ThemedView style={styles.center}><ActivityIndicator/><ThemedText>Loading generator history…</ThemedText></ThemedView>;
  if (error) return (
    <ScrollView contentContainerStyle={styles.page}>
      <JsplModuleHeader title="Generator Fuel Allocation"/>
      <ThemedText type="title">Generator Fuel Allocation</ThemedText>
      <ThemedText style={styles.error}>{error}</ThemedText>
      <Pressable style={styles.button} onPress={()=>router.replace("/(tabs)/home/fuel_unallocated")}><ThemedText style={styles.buttonText}>Back to Fuel Unallocated</ThemedText></Pressable>
      {!isAdmin&&<ThemedText style={styles.muted}>Fuel staff can view generator balances on Fuel Unallocated. Only Admin can enter usage.</ThemedText>}
    </ScrollView>
  );

  const metric=(label:string,value:string)=><View style={styles.metric}><ThemedText style={styles.metricLabel}>{label}</ThemedText><ThemedText style={styles.metricValue}>{value}</ThemedText></View>;
  const paneWidth=wide?"48%":"100%";

  return (
    <ScrollView contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled">
      <JsplModuleHeader title="Generator Fuel Allocation"/>
      <View style={styles.headingRow}>
        <View><ThemedText type="title">Generator Fuel Allocation</ThemedText><ThemedText style={styles.muted}>{balance?.vehicle_name||"Generator"}</ThemedText></View>
        <Pressable style={styles.backButton} onPress={()=>router.replace("/(tabs)/home/fuel_unallocated")}><ThemedText style={styles.backText}>Fuel Unallocated</ThemedText></Pressable>
      </View>
      <View style={[styles.layout,wide&&styles.layoutWide]}>
        <ThemedView style={[styles.panel,{width:paneWidth}]}>
          <ThemedText type="subtitle">Current balance</ThemedText>
          <View style={styles.metrics}>
            {metric("Consumption",`${fmt(balance?.consumption)} L/hr`)}
            {metric("Fuel remaining",`${fmt(balance?.fuel_remaining)} L`)}
            {metric("Hours remaining",balance?.hours_remaining==null?"N/A":`${fmt(balance.hours_remaining)} h`)}
          </View>
          <ThemedText type="subtitle">New generator usage</ThemedText>
          <ThemedText style={styles.muted}>Enter date and time separately. A run crossing midnight is recorded in the month of its start date.</ThemedText>
          <View style={styles.fieldRow}>
            <View style={styles.field}><ThemedText style={styles.label}>Start date</ThemedText><TextInput style={styles.input} value={startDate} onChangeText={setStartDateValue} placeholder="DD/MM/YYYY"/></View>
            <View style={styles.field}><ThemedText style={styles.label}>Start time</ThemedText><TextInput style={styles.input} value={startTime} onChangeText={setStartTime} placeholder="HH:MM" keyboardType="numbers-and-punctuation"/></View>
          </View>
          <View style={styles.fieldRow}>
            <View style={styles.field}><ThemedText style={styles.label}>End date</ThemedText><TextInput style={styles.input} value={endDate} onChangeText={setEndDate} placeholder="DD/MM/YYYY"/></View>
            <View style={styles.field}><ThemedText style={styles.label}>End time</ThemedText><TextInput style={styles.input} value={endTime} onChangeText={setEndTime} placeholder="HH:MM" keyboardType="numbers-and-punctuation"/></View>
          </View>
          <View style={styles.fieldRow}>
            <View style={styles.calcBox}><ThemedText style={styles.metricLabel}>Total hours</ThemedText><ThemedText style={styles.metricValue}>{hoursUsed==null?"—":`${fmt(hoursUsed)} h`}</ThemedText></View>
            <View style={styles.calcBox}><ThemedText style={styles.metricLabel}>Actual fuel used</ThemedText><ThemedText style={styles.metricValue}>{fuelUsed==null?"—":`${fmt(fuelUsed)} L`}</ThemedText></View>
          </View>
          <ThemedText type="subtitle">Trace codes</ThemedText>
          <ThemedText style={styles.muted}>Choose all traces active for the entire run.</ThemedText>
          {traceOptions.length===0?<ThemedText style={styles.muted}>No trace codes are active for this date range.</ThemedText>:traceOptions.map(trace=>
            <Pressable key={trace.tracecode_id} onPress={()=>toggleTrace(trace.tracecode_id)} style={[styles.traceOption,selectedTraceIds.includes(trace.tracecode_id)&&styles.traceSelected]}>
              <View style={[styles.checkbox,selectedTraceIds.includes(trace.tracecode_id)&&styles.checked]} />
              <ThemedText style={styles.traceText}>{trace.crop_name} · {trace.tracecode_name}</ThemedText>
            </Pressable>
          )}
          {saveMessage?<ThemedText style={styles.success}>{saveMessage}</ThemedText>:null}
          <Pressable style={[styles.button,saving&&styles.disabled]} onPress={save} disabled={saving}><ThemedText style={styles.buttonText}>{saving?"Saving…":"Save Usage + Trace Allocation"}</ThemedText></Pressable>
        </ThemedView>

        <ThemedView style={[styles.panel,styles.historyPanel,{width:paneWidth}]}>
          <ThemedText type="subtitle">Generator history</ThemedText>
          <ThemedText style={styles.muted}>Fuel issued is listed first on each date. Usage follows and updates the running balance. Fuel issues have no time stamp.</ThemedText>
          <ScrollView ref={historyRef} style={styles.historyScroll} nestedScrollEnabled>
            <ScrollView horizontal showsHorizontalScrollIndicator>
              <View>
                <View style={[styles.tableRow,styles.tableHeader]}>
                  {["Date","Entry","Start","End","Hours","Issued","Used","Balance","Trace codes"].map(label=><ThemedText key={label} style={[styles.cell,styles.headerCell]}>{label}</ThemedText>)}
                </View>
                {ledger.map(row=>
                  <View key={row.key} style={[styles.tableRow,row.usageId===highlightedId&&styles.highlightRow]}>
                    <ThemedText style={[styles.cell,styles.dateCell]}>{isoToDMY(row.date)}</ThemedText>
                    <ThemedText style={[styles.cell,styles.kindCell]}>{row.kind==="issue"?"Fuel issued":"Usage"}</ThemedText>
                    <ThemedText style={styles.cell}>{row.startTime||"—"}</ThemedText>
                    <ThemedText style={styles.cell}>{row.endTime?(`${row.endDate?isoToDMY(row.endDate):""} ${row.endTime}`):"—"}</ThemedText>
                    <ThemedText style={styles.cell}>{row.hours==null?"—":fmt(row.hours)}</ThemedText>
                    <ThemedText style={styles.cell}>{row.kind==="issue"?fmt(row.issued):"—"}</ThemedText>
                    <ThemedText style={styles.cell}>{row.kind==="usage"?fmt(row.used):"—"}</ThemedText>
                    <ThemedText style={[styles.cell,styles.balanceCell]}>{fmt(row.balance)} L</ThemedText>
                    <ThemedText style={[styles.cell,styles.tracesCell]}>{row.traces.length?row.traces.join(", "):"—"}</ThemedText>
                  </View>
                )}
                {!ledger.length&&<ThemedText style={styles.muted}>No issues or usage recorded yet.</ThemedText>}
              </View>
            </ScrollView>
          </ScrollView>
          <Pressable style={styles.secondaryButton} onPress={load}><ThemedText style={styles.secondaryText}>Refresh history</ThemedText></Pressable>
        </ThemedView>
      </View>
    </ScrollView>
  );
}

const styles=StyleSheet.create({
  page:{padding:16,gap:12,flexGrow:1},
  center:{flex:1,alignItems:"center",justifyContent:"center",gap:8},
  headingRow:{flexDirection:"row",justifyContent:"space-between",alignItems:"center",gap:10},
  layout:{gap:12,alignItems:"stretch"},
  layoutWide:{flexDirection:"row",alignItems:"flex-start"},
  panel:{padding:14,borderRadius:14,borderWidth:1,borderColor:"#D0D5DD",gap:12},
  historyPanel:{minHeight:480},
  metrics:{flexDirection:"row",flexWrap:"wrap",gap:8},
  metric:{flex:1,minWidth:95,borderWidth:1,borderColor:"#D0D5DD",borderRadius:10,padding:10,gap:5},
  metricLabel:{fontSize:12,opacity:0.7},
  metricValue:{fontSize:17,fontWeight:"800"},
  fieldRow:{flexDirection:"row",gap:8},
  field:{flex:1,gap:5},
  label:{fontWeight:"700"},
  input:{borderWidth:1,borderColor:"#D0D5DD",borderRadius:10,paddingHorizontal:10,paddingVertical:11,backgroundColor:"#FFFFFF",color:"#101828"},
  calcBox:{flex:1,borderWidth:1,borderColor:"#98A2B3",borderRadius:10,padding:11,gap:5,backgroundColor:"#F2F4F7"},
  muted:{opacity:0.72},
  traceOption:{flexDirection:"row",alignItems:"center",gap:10,padding:10,borderWidth:1,borderColor:"#D0D5DD",borderRadius:9},
  traceSelected:{borderColor:"#1B5E20",backgroundColor:"#E8F5E9"},
  checkbox:{width:18,height:18,borderWidth:1,borderColor:"#667085",borderRadius:4},
  checked:{backgroundColor:"#1B5E20",borderColor:"#1B5E20"},
  traceText:{flex:1},
  button:{borderRadius:12,padding:13,alignItems:"center",backgroundColor:"#176B36"},
  buttonText:{color:"#FFFFFF",fontWeight:"800"},
  disabled:{opacity:0.6},
  backButton:{borderWidth:1,borderColor:"#D0D5DD",borderRadius:10,padding:9},
  backText:{fontWeight:"700"},
  secondaryButton:{borderWidth:1,borderColor:"#D0D5DD",borderRadius:10,padding:10,alignItems:"center"},
  secondaryText:{fontWeight:"700"},
  error:{color:"#B42318",fontWeight:"700"},
  success:{color:"#067647",fontWeight:"700"},
  historyScroll:{maxHeight:560},
  tableRow:{flexDirection:"row",borderBottomWidth:1,borderBottomColor:"#EAECF0",minHeight:42,alignItems:"center"},
  tableHeader:{backgroundColor:"#F2F4F7"},
  cell:{width:84,paddingHorizontal:6,paddingVertical:8,fontSize:12},
  headerCell:{fontWeight:"800",color:"#344054"},
  dateCell:{width:100},
  kindCell:{width:92},
  balanceCell:{fontWeight:"800",width:100},
  tracesCell:{width:220},
  highlightRow:{backgroundColor:"#D1FADF"}
});
