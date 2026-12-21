import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { supabase } from "@/supabase";
import { JsplSearchCombo } from "@/components/jspl/JsplSearchCombo";
import { jsplColors as C } from "@/constants/jspl-design";
import { displayJsplDate, parseJsplDateInput } from "@/utils/jspl-input";
import { zimTodayISO } from "@/lib/zimDate";
import { labourExportXLSX } from "@/lib/labour-xlsx-export";
import { labourPrintReport } from "@/lib/labour-report-export";

const SIZES: [string,string][]=[["LARGE","Large"],["MEDIUM","Medium"],["SMEDIUM","S/Medium"],["SMALL","Small"],["CHATS","Chats"],["CUTS","Cuts"],["BULLETS","Bullets"],["GREENS","Greens"]];
const NOTE="Harvest = completed own weighbridge receipts by Harare date; grading = posted grading batches by grading date. The two operations may occur on different days.";
type DailyRow={field_key:string;tracecode_name:string;harvested_kg:number;graded_pockets:number;graded_kg:number;size_counts:Record<string,number>};
type DailyPayload={report_date:string;rows:DailyRow[];unbalanced_receipts:number};
type Column={field:string;label:string;width:number;numeric?:boolean};
type DisplayRow=Record<string,string|number>;
const fmt=(v:number)=>v.toLocaleString("en-US",{maximumFractionDigits:2});
const n=(v:unknown)=>{const num=Number(v??0);if(!Number.isFinite(num))throw Error("Invalid numeric value in daily report.");return num;};
export function dailyReportModel(payload:DailyPayload,field:string|null){
  const extra=[...new Set(payload.rows.flatMap(r=>Object.keys(r.size_counts||{})))].filter(k=>!SIZES.some(([code])=>code===k)).sort();
  const sizes=[...SIZES,...extra.map(k=>[k,k] as [string,string])];
  const columns:Column[]=[
    {field:"field",label:"Field",width:156},
    {field:"harvested_kg",label:"Harvest kg",width:94,numeric:true},
    ...sizes.map(([code,label])=>({field:"size_"+code,label,width:62,numeric:true})),
    {field:"graded_pockets",label:"Total pockets",width:96,numeric:true},
    {field:"graded_kg",label:"Graded kg",width:90,numeric:true}
  ];
  const selected=payload.rows.filter(r=>field===null||r.field_key===field);
  const rows=selected.map((r):DisplayRow=>{
    const result:DisplayRow={field:r.tracecode_name,harvested_kg:n(r.harvested_kg),graded_pockets:n(r.graded_pockets),graded_kg:n(r.graded_kg)};
    for(const [code] of sizes)result["size_"+code]=n(r.size_counts?.[code]);
    const pocketSum=sizes.reduce((v,[code])=>v+Number(result["size_"+code]),0);
    if(pocketSum!==result.graded_pockets)throw Error("Grading size totals differ from recorded total pockets. Report not exported.");
    return result;
  });
  const total:DisplayRow={field:"TOTAL"};
  for(const col of columns.filter(c=>c.numeric))total[col.field]=rows.reduce((v,r)=>v+Number(r[col.field]),0);
  const selectedName=field===null?"All fields":selected[0]?.tracecode_name||"Selected field";
  const date=displayJsplDate(payload.report_date);
  const title="Daily Potato Harvest & Grading — "+date+" — "+selectedName;
  const summary="Harvested: "+fmt(Number(total.harvested_kg))+" kg   ·   Graded: "+fmt(Number(total.graded_pockets))+" pockets / "+fmt(Number(total.graded_kg))+" kg";
  const warning=n(payload.unbalanced_receipts)>0?payload.unbalanced_receipts+" receipt(s) have a field allocation variance; see the unallocated field row.":"";
  return {title,date,columns,rows,total,summary,warning,selectedName};
}

export async function makeDailyReportPdf(model:ReturnType<typeof dailyReportModel>){
  const {PDFDocument,StandardFonts,rgb}=require("pdf-lib/dist/pdf-lib.js") as typeof import("pdf-lib");
  const pdf=await PDFDocument.create(),regular=await pdf.embedFont(StandardFonts.Helvetica),bold=await pdf.embedFont(StandardFonts.HelveticaBold);
  const W=841.89,H=595.28,M=26,body=W-2*M;
  const green=rgb(.10,.26,.17),ink=rgb(.13,.19,.16),white=rgb(1,1,1),tint=rgb(.93,.96,.93),line=rgb(.82,.86,.83),red=rgb(.62,.13,.12);
  const ratio=body/model.columns.reduce((v,c)=>v+c.width,0);
  // One page for normal field counts. If an exceptional day contains many fields, repeat headers without dropping rows.
  const capacity=17,allRows=[...model.rows,model.total];
  for(let i=0;i<allRows.length;i+=capacity){
    const page=pdf.addPage([W,H]);let y=26;
    const draw=(text:string,x:number,top:number,width:number,fs=10,strong=false,right=false,color=ink)=>{
      const font=strong?bold:regular,value=text.replace(/[^\x20-\x7e\u00b7\u2013\u2014]/g,"-");
      if(!value)return;
      const size=Math.min(fs,width*fs/Math.max(1,font.widthOfTextAtSize(value,fs)));
      if(size<7)throw Error("A value is too long for a legible daily PDF.");
      page.drawText(value,{x:right?x+width-font.widthOfTextAtSize(value,size):x,y:H-top-size,font,size,color});
    };
    const box=(x:number,top:number,w:number,h:number,color:ReturnType<typeof rgb>)=>page.drawRectangle({x,y:H-top-h,width:w,height:h,color});
    box(M,y,body,45,green);
    draw("JOHN SOLE (PRIVATE) LIMITED",M+10,y+6,body-20,10,true,false,white);
    draw("Daily Potato Harvest & Grading",M+10,y+20,body-140,16,true,false,white);
    draw(model.date,W-M-108,y+22,98,11,true,true,white);y+=56;
    draw(model.selectedName,M,y,body,13,true);y+=19;
    draw(model.summary,M,y,body,12,true);y+=19;
    draw("Grading may include potatoes harvested on earlier days. Weights are kg; size columns are pockets.",M,y,body,9);y+=16;
    if(model.warning){draw(model.warning,M,y,body,9,true,false,red);y+=16;}
    let x=M;
    for(const c of model.columns){const w=c.width*ratio;box(x,y,w,26,green);draw(c.label,x+4,y+8,w-8,9,true,!!c.numeric,white);x+=w;}
    y+=26;
    for(const row of allRows.slice(i,i+capacity)){
      x=M;const total=row===model.total;
      for(const c of model.columns){const w=c.width*ratio;if(total)box(x,y,w,23,tint);draw(c.numeric?fmt(Number(row[c.field])):String(row[c.field]),x+4,y+6,w-8,10,total,!!c.numeric);x+=w;}
      y+=23;page.drawLine({start:{x:M,y:H-y},end:{x:W-M,y:H-y},color:line,thickness:.5});
    }
    draw("Source: posted grading batches and completed own harvest weighbridge receipts.",M,H-23,body-90,8);
    draw("Page "+(i/capacity+1)+" of "+Math.ceil(allRows.length/capacity),W-M-85,H-23,85,8,false,true);
  }
  return pdf.save();
}

function Action({label,onPress,disabled=false}:{label:string;onPress:()=>void;disabled?:boolean}){
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={{paddingHorizontal:12,paddingVertical:8,borderRadius:5,backgroundColor:disabled?"#9aa8a0":C.primaryDark}}>
    <Text style={{fontSize:12,fontWeight:"700",color:"white"}}>{label}</Text>
  </Pressable>;
}
export default function PotatoDailyReport(){
  const [dateText,setDateText]=useState(()=>displayJsplDate(zimTodayISO()));
  const [payload,setPayload]=useState<DailyPayload|null>(null);
  const [field,setField]=useState<string|null>(null);
  const [busy,setBusy]=useState(false),[pdfBusy,setPdfBusy]=useState(false);
  const [error,setError]=useState("");
  const request=useRef(0);
  async function load(date:string){
    const seq=++request.current;
    setError("");setPayload(null);setField(null);
    const dateISO=parseJsplDateInput(date,Number(zimTodayISO().slice(0,4)));
    if(!dateISO){setBusy(false);setError("Enter a valid date (dd/mm/yyyy).");return;}
    setBusy(true);
    try{
      const {data,error:rpcError}=await supabase.rpc("potato_daily_harvest_grading",{p_date:dateISO});
      if(rpcError)throw Error(rpcError.code==="PGRST202"?"Daily report backend has not been installed yet. Please complete the read-only reporting function deployment.":rpcError.message);
      if(!data||data.report_date!==dateISO||!Array.isArray(data.rows))throw Error("Invalid daily report response.");
      dailyReportModel(data,null); // Reject partial/inconsistent grading totals.
      if(seq===request.current){setDateText(displayJsplDate(dateISO));setPayload(data);}
    }catch(e){if(seq===request.current)setError(e instanceof Error?e.message:"Unable to load the daily report.");}
    finally{if(seq===request.current)setBusy(false);}
  }
  useEffect(()=>{void load(dateText);return()=>{request.current++;};},[]);
  const model=payload?dailyReportModel(payload,field):null;
  const desktop=Platform.OS==="web",ready=!!model&&!busy&&desktop;
  const exportColumns=model?.columns.map(c=>({label:c.label,field:c.field}))||[];
  const exportRows=model?[...model.rows,{...model.total,_kind:"subtotal"}]:[];
  function print(){
    if(!model||!ready)return;
    try{setError("");labourPrintReport(model.title,exportColumns,exportRows,0,undefined,{summary:model.summary+" · "+NOTE+(model.warning?" · "+model.warning:""),landscape:true});}
    catch(e){setError(e instanceof Error?e.message:"Unable to print report.");}
  }
  function excel(){
    if(!model||!ready)return;
    try{setError("");labourExportXLSX(model.title,exportColumns,exportRows);}
    catch(e){setError(e instanceof Error?e.message:"Unable to export Excel.");}
  }
  async function pdf(){
    if(!model||!ready||pdfBusy)return;
    setPdfBusy(true);setError("");
    try{
      const bytes=await makeDailyReportPdf(model);
      const url=URL.createObjectURL(new Blob([new Uint8Array(bytes)],{type:"application/pdf"}));
      const a=document.createElement("a");a.href=url;a.download="Daily_Potato_Harvest_Grading_"+model.date.replace(/\//g,"-")+".pdf";
      document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),15000);
    }catch(e){setError(e instanceof Error?e.message:"Unable to generate PDF.");}
    finally{setPdfBusy(false);}
  }
  const updateDate=(date:string)=>{request.current++;setDateText(date);setPayload(null);setField(null);setBusy(false);setError("");};
  return <View style={{backgroundColor:"white",padding:10,borderRadius:8,gap:5}}>
    <Text style={{fontWeight:"700",fontSize:17}}>Daily Potato Harvest & Grading</Text>
    <View style={{flexDirection:"row",flexWrap:"wrap",alignItems:"center",gap:7}}>
      <Text style={{fontSize:12,fontWeight:"700"}}>Date</Text>
      <TextInput accessibilityLabel="Report date" value={dateText} onChangeText={updateDate} placeholder="dd/mm/yyyy"
        onSubmitEditing={()=>void load(dateText)} style={{padding:7,borderWidth:1,borderColor:C.border,borderRadius:6,width:116,fontSize:13}}/>
      <Action label={busy?"Loading…":"Load / Refresh"} onPress={()=>void load(dateText)} disabled={busy}/>
      <View style={{flex:1,minWidth:185,maxWidth:280,zIndex:4}}>
        <JsplSearchCombo label="Field" selector="trace" hideLabel compactWeb={desktop} placeholder="All fields"
          options={(payload?.rows||[]).map(r=>({id:r.field_key,label:r.tracecode_name,active:true}))}
          value={field} onChange={v=>setField(v==null?null:String(v))} disabled={!payload||busy}/>
      </View>
      <Action label="Print" onPress={print} disabled={!ready}/>
      <Action label={pdfBusy?"Generating PDF…":"PDF Report"} onPress={()=>void pdf()} disabled={!ready||pdfBusy}/>
      <Action label="Export to Excel (.xlsx)" onPress={excel} disabled={!ready}/>
    </View>
    <Text style={{fontSize:11,color:C.textSecondary}}>{NOTE}</Text>
    {!desktop&&<Text style={{fontSize:11,color:C.textSecondary}}>Print and export are available on desktop web.</Text>}
    {!!error&&<Text style={{fontWeight:"700",color:C.danger}}>{error}</Text>}
    {busy&&<ActivityIndicator/>}
    {!!model&&<>
      <Text style={{fontWeight:"700",fontSize:14}}>{model.date} · {model.selectedName} · {model.summary}</Text>
      {!!model.warning&&<Text style={{fontWeight:"700",color:C.danger,fontSize:12}}>{model.warning}</Text>}
      {!model.rows.length&&<Text>No harvest receipts or posted grading recorded for this date.</Text>}
      <ScrollView horizontal contentContainerStyle={{paddingVertical:2}}>
        <View>
          <View style={{flexDirection:"row"}}>
            <Text style={{width:model.columns[0].width+model.columns[1].width,fontWeight:"700",fontSize:12,color:C.primaryDark}}>Harvest</Text>
            <Text style={{width:model.columns.slice(2).reduce((v,c)=>v+c.width,0),fontWeight:"700",fontSize:12,color:C.primaryDark}}>Grading (pockets by size)</Text>
          </View>
          <View style={{flexDirection:"row",backgroundColor:"#e8f0e8"}}>
            {model.columns.map(c=><Text key={c.field} style={{width:c.width,padding:4,fontWeight:"700",fontSize:12,textAlign:c.numeric?"right":"left"}}>{c.label}</Text>)}
          </View>
          {[...model.rows,model.total].map((row,i)=><View key={i} style={{flexDirection:"row",backgroundColor:row===model.total?"#e8f0e8":undefined,borderBottomWidth:1,borderColor:C.border}}>
            {model.columns.map(c=><Text key={c.field} style={{width:c.width,padding:4,fontSize:12,fontWeight:row===model.total?"700":"400",textAlign:c.numeric?"right":"left"}}>{c.numeric?fmt(Number(row[c.field])):String(row[c.field])}</Text>)}
          </View>)}
        </View>
      </ScrollView>
    </>}
  </View>;
}
