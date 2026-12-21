import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { supabase } from "@/supabase";
import { JsplSearchCombo } from "@/components/jspl/JsplSearchCombo";
import { jsplColors as C } from "@/constants/jspl-design";
import { displayJsplDate, parseJsplDateInput } from "@/utils/jspl-input";
import { zimTodayISO } from "@/lib/zimDate";
import { labourExportXLSX } from "@/lib/labour-xlsx-export";

const SIZES:[string,string][]=[["LARGE","Large"],["MEDIUM","Medium"],["SMEDIUM","Small-Medium"],["SMALL","Small"],["CHATS","Chats"],["CUTS","Cuts"],["BULLETS","Bullets"],["GREENS","Greens"]];
const NOTE="Harvested and graded quantities are for the selected trace and date. Grading can include stock harvested earlier.";
type DailyRow={field_key:string;tracecode_id:number|null;tracecode_name:string;harvested_kg:number;graded_pockets:number;graded_kg:number;size_counts:Record<string,number>;size_kg:Record<string,number>};
type DailyPayload={report_date:string;rows:DailyRow[];unbalanced_receipts:number};
type SizeRow={size:string;pockets:number;kg:number};
const fmt=(v:number)=>v.toLocaleString("en-US",{maximumFractionDigits:2});
const n=(v:unknown)=>{const num=Number(v??0);if(!Number.isFinite(num))throw Error("Invalid numeric value in daily report.");return num;};
const sameKg=(a:number,b:number)=>Math.abs(a-b)<0.00051;
export function availableDailyTraces(payload:DailyPayload){
  return payload.rows.filter(r=>r.tracecode_id!=null&&Number(r.tracecode_id)>0)
    .map(r=>({id:String(r.tracecode_id),label:r.tracecode_name,active:true}));
}
export function dailyTraceModel(payload:DailyPayload,trace:string){
  const selected=payload.rows.find(r=>r.tracecode_id!=null&&String(r.tracecode_id)===trace);
  if(!selected)throw Error("Choose a trace with harvest or grading records for this date.");
  if(!selected.size_counts||!selected.size_kg)throw Error("The daily report requires the updated reporting function with weights by grade size.");
  const extra=[...new Set([...Object.keys(selected.size_counts),...Object.keys(selected.size_kg)])].filter(k=>!SIZES.some(([code])=>code===k)).sort();
  const sizes=[...SIZES,...extra.map(code=>[code,code] as [string,string])];
  const rows:SizeRow[]=sizes.map(([code,size])=>({size,pockets:n(selected.size_counts[code]),kg:n(selected.size_kg[code])}));
  const total:SizeRow={size:"Total",pockets:rows.reduce((v,r)=>v+r.pockets,0),kg:rows.reduce((v,r)=>v+r.kg,0)};
  if(total.pockets!==n(selected.graded_pockets)||!sameKg(total.kg,n(selected.graded_kg)))throw Error("Grading size totals differ from the recorded grading total.");
  const rawKg=n(selected.harvested_kg);
  const date=displayJsplDate(payload.report_date),name=selected.tracecode_name;
  const warnings:string[]=[];
  if(n(payload.unbalanced_receipts)>0)warnings.push(payload.unbalanced_receipts+" receipt(s) on this date have a field allocation variance. Only recorded allocations are attributed to this trace.");
  if(payload.rows.some(r=>r.tracecode_id==null&&n(r.graded_pockets)>0))warnings.push("Some grading on this date is not assigned to a trace.");
  return { date,name,rawKg,rows,total,warning:warnings.join(" "),title:"Daily Potato Harvest & Grading — "+date+" — "+name };
}
type DailyTraceReport=ReturnType<typeof dailyTraceModel>;

export async function makeDailyTracePdf(model:DailyTraceReport){
  const {PDFDocument,StandardFonts,rgb}=require("pdf-lib/dist/pdf-lib.js") as typeof import("pdf-lib");
  const pdf=await PDFDocument.create();
  const W=841.89,H=595.28,M=30,body=W-2*M,page=pdf.addPage([W,H]);
  const regular=await pdf.embedFont(StandardFonts.Helvetica),bold=await pdf.embedFont(StandardFonts.HelveticaBold);
  const green=rgb(.10,.26,.17),ink=rgb(.13,.19,.16),white=rgb(1,1,1),tint=rgb(.93,.96,.93),line=rgb(.82,.86,.83),muted=rgb(.30,.36,.32),red=rgb(.62,.13,.12);
  const draw=(text:string,x:number,top:number,width:number,fs=10,strong=false,right=false,color=ink)=>{
    const font=strong?bold:regular,value=text.replace(/[^\x20-\x7e\u00b7\u2013\u2014]/g,"-");
    if(!value)return;
    const size=Math.min(fs,width*fs/Math.max(1,font.widthOfTextAtSize(value,fs)));
    if(size<7)throw Error("A daily report value is too long to print legibly.");
    page.drawText(value,{x:right?x+width-font.widthOfTextAtSize(value,size):x,y:H-top-size,font,size,color});
  };
  const box=(x:number,top:number,w:number,h:number,color:ReturnType<typeof rgb>)=>page.drawRectangle({x,y:H-top-h,width:w,height:h,color});
  box(M,26,body,45,green);
  draw("JOHN SOLE (PRIVATE) LIMITED",M+12,33,body-24,10,true,false,white);
  draw("Daily Potato Harvest & Grading",M+12,49,body-24,16,true,false,white);
  draw(model.name,M,86,body-275,19,true,false,green);
  draw(model.date,M,111,body-275,12,false,false,muted);
  const rawX=W-M-247;
  box(rawX,82,247,57,tint);
  draw("Raw Product Harvested (kg)",rawX+12,91,223,11,true,true,green);
  draw(fmt(model.rawKg),rawX+12,109,223,19,true,true);
  let y=152;
  draw(NOTE,M,y,body,10,false,false,muted);y+=17;
  if(model.warning){
    const words=model.warning.split(/\s+/),lines:string[]=[];let part="";
    for(const word of words){const next=part?part+" "+word:word;if(part&&bold.widthOfTextAtSize(next,9)>body){lines.push(part);part=word;}else part=next;}
    if(part)lines.push(part);
    for(const text of lines){draw(text,M,y,body,9,true,false,red);y+=12;}
    y+=4;
  }
  box(M,y,body,24,green);draw("Processed / Graded",M+9,y+6,body-18,12,true,false,white);y+=24;
  const widths=[body*.46,body*.25,body*.29],headers=["Grading","Pockets","Kgs"];
  let x=M;
  for(let i=0;i<widths.length;i++){box(x,y,widths[i],24,tint);draw(headers[i],x+8,y+6,widths[i]-16,11,true,i>0);x+=widths[i];}
  y+=24;
  const entries=[...model.rows,model.total],rowHeight=Math.min(29,(H-36-y)/entries.length);
  if(rowHeight<19)throw Error("There are too many grade sizes to fit this report legibly on one page.");
  for(const row of entries){
    x=M;const values=[row.size,fmt(row.pockets),fmt(row.kg)],total=row===model.total;
    for(let i=0;i<widths.length;i++){
      const w=widths[i];if(total)box(x,y,w,rowHeight,tint);
      draw(values[i],x+8,y+(rowHeight-12)/2,w-16,12,total,i>0);x+=w;
    }
    y+=rowHeight;page.drawLine({start:{x:M,y:H-y},end:{x:W-M,y:H-y},color:line,thickness:.5});
  }
  draw("Source: recorded field harvest receipts and posted grading batches.",M,H-24,body,8,false,false,muted);
  if(pdf.getPageCount()!==1)throw Error("Daily report must contain exactly one page.");
  return pdf.save();
}
const esc=(s:string)=>s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
export function dailyTracePrintHTML(model:DailyTraceReport){
  const rows=[...model.rows,model.total].map((r,i)=>'<tr'+(i===model.rows.length?' class="total"':'')+'><td>'+esc(r.size)+'</td><td>'+esc(fmt(r.pockets))+'</td><td>'+esc(fmt(r.kg))+'</td></tr>').join("");
  return '<!doctype html><html><head><meta charset="utf-8"><title>'+esc(model.title)+'</title><style>'+
    'body{font:13px Arial,sans-serif;color:#183526;margin:25px}header{background:#173f2a;color:#fff;padding:12px}h1{font-size:19px;margin:4px 0}.controls{margin:12px 0}button{background:#173f2a;color:white;border:0;border-radius:4px;padding:8px 12px;margin-right:8px;cursor:pointer}.details{display:flex;justify-content:space-between;align-items:flex-start;margin:12px 0}.trace{font-size:19px;font-weight:bold}.date{font-size:13px;margin-top:5px}.raw{text-align:right;padding:10px 14px;background:#edf3ed;min-width:220px}.raw strong{display:block;font-size:20px;margin-top:5px}.note{font-size:11px;color:#52645a}.warning{font-size:11px;color:#9b2420}table{border-collapse:collapse;width:100%;margin-top:8px}caption{text-align:left;background:#173f2a;color:white;font-weight:bold;padding:7px}th,td{border-bottom:1px solid #cdd8d0;padding:5px 8px;text-align:right}th:first-child,td:first-child{text-align:left;width:46%}th,tr.total{background:#e8f0e8;font-weight:bold}tr{break-inside:avoid}@media print{body{margin:0}button,.controls{display:none}@page{size:A4 landscape;margin:10mm}}'+
    '</style></head><body><header><strong>JOHN SOLE (PRIVATE) LIMITED</strong><h1>Daily Potato Harvest &amp; Grading</h1></header><div class="controls"><button onclick="window.print()">Print Report</button><button onclick="window.close()">Close</button></div>'+
    '<div class="details"><div><div class="trace">'+esc(model.name)+'</div><div class="date">'+esc(model.date)+'</div></div><div class="raw">Raw Product Harvested (kg)<strong>'+esc(fmt(model.rawKg))+'</strong></div></div><div class="note">'+esc(NOTE)+'</div>'+
    (model.warning?'<p class="warning">'+esc(model.warning)+'</p>':'')+'<table><caption>Processed / Graded</caption><thead><tr><th>Grading</th><th>Pockets</th><th>Kgs</th></tr></thead><tbody>'+rows+'</tbody></table></body></html>';
}
export function dailyTraceExcelRows(model:DailyTraceReport){
  return [{size:"Raw Product Harvested (kg)",pockets:"",kg:model.rawKg},...model.rows,{...model.total,_kind:"subtotal"}];
}
function Action({label,onPress,disabled=false}:{label:string;onPress:()=>void;disabled?:boolean}){
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={{paddingHorizontal:12,paddingVertical:8,borderRadius:5,backgroundColor:disabled?"#9aa8a0":C.primaryDark}}>
    <Text style={{fontSize:12,fontWeight:"700",color:"white"}}>{label}</Text>
  </Pressable>;
}
export default function PotatoDailyReport(){
  const [dateText,setDateText]=useState(()=>displayJsplDate(zimTodayISO()));
  const [payload,setPayload]=useState<DailyPayload|null>(null);
  const [trace,setTrace]=useState<string|null>(null);
  const [busy,setBusy]=useState(false),[pdfBusy,setPdfBusy]=useState(false);
  const [error,setError]=useState("");
  const request=useRef(0);
  async function load(date:string){
    const seq=++request.current;
    setError("");setPayload(null);setTrace(null);
    const dateISO=parseJsplDateInput(date,Number(zimTodayISO().slice(0,4)));
    if(!dateISO){setBusy(false);setError("Enter a valid date (dd/mm/yyyy).");return;}
    setBusy(true);
    try{
      const {data,error:rpcError}=await supabase.rpc("potato_daily_harvest_grading",{p_date:dateISO});
      if(rpcError)throw Error(rpcError.code==="PGRST202"?"Daily report backend has not been installed yet. Please complete the read-only reporting function deployment.":rpcError.message);
      if(!data||data.report_date!==dateISO||!Array.isArray(data.rows))throw Error("Invalid daily report response.");
      if(data.rows.some((r:DailyRow)=>r.tracecode_id===undefined||!r.size_kg))throw Error("Daily reporting backend needs the updated trace and graded weight data.");
      const options=availableDailyTraces(data);
      // Verify each available trace before enabling reports; never combine different fields.
      for(const item of options)dailyTraceModel(data,item.id);
      if(seq===request.current){setDateText(displayJsplDate(dateISO));setPayload(data);setTrace(options.length===1?options[0].id:null);}
    }catch(e){if(seq===request.current)setError(e instanceof Error?e.message:"Unable to load daily report.");}
    finally{if(seq===request.current)setBusy(false);}
  }
  useEffect(()=>{void load(dateText);return()=>{request.current++;};},[]);
  const options=payload?availableDailyTraces(payload):[];
  const model=payload&&trace!==null?dailyTraceModel(payload,trace):null;
  const desktop=Platform.OS==="web",ready=!!model&&!busy&&desktop;
  function print(){
    if(!model||!ready)return;
    try{
      setError("");const popup=window.open("","_blank");
      if(!popup)throw Error("Enable pop-ups to open the print preview.");
      popup.document.open();popup.document.write(dailyTracePrintHTML(model));popup.document.close();popup.focus();
    }catch(e){setError(e instanceof Error?e.message:"Unable to print report.");}
  }
  function excel(){
    if(!model||!ready)return;
    try{setError("");labourExportXLSX(model.title,[{label:"Grading",field:"size"},{label:"Pockets",field:"pockets"},{label:"Kgs",field:"kg"}],dailyTraceExcelRows(model));}
    catch(e){setError(e instanceof Error?e.message:"Unable to export Excel.");}
  }
  async function pdf(){
    if(!model||!ready||pdfBusy)return;
    setPdfBusy(true);setError("");
    try{
      const bytes=await makeDailyTracePdf(model);
      const url=URL.createObjectURL(new Blob([new Uint8Array(bytes)],{type:"application/pdf"}));
      const a=document.createElement("a");a.href=url;a.download="Daily_Potato_"+model.name.replace(/[^a-zA-Z0-9_-]+/g,"_")+"_"+model.date.replace(/\//g,"-")+".pdf";
      document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),15000);
    }catch(e){setError(e instanceof Error?e.message:"Unable to generate PDF.");}
    finally{setPdfBusy(false);}
  }
  const updateDate=(date:string)=>{request.current++;setDateText(date);setPayload(null);setTrace(null);setBusy(false);setError("");};
  const noTraceWarning=payload&&(n(payload.unbalanced_receipts)>0||payload.rows.some(r=>r.tracecode_id==null))?"There are unallocated receipts or grading on this date. Unallocated records are not selectable as a trace.":"";
  return <View style={{backgroundColor:"white",padding:10,borderRadius:8,gap:5}}>
    <Text style={{fontWeight:"700",fontSize:17}}>Daily Potato Harvest & Grading</Text>
    <View style={{flexDirection:"row",flexWrap:"wrap",alignItems:"center",gap:7}}>
      <Text style={{fontSize:12,fontWeight:"700"}}>Date</Text>
      <TextInput accessibilityLabel="Report date" value={dateText} onChangeText={updateDate} placeholder="dd/mm/yyyy"
        onSubmitEditing={()=>void load(dateText)} style={{padding:7,borderWidth:1,borderColor:C.border,borderRadius:6,width:116,fontSize:13}}/>
      <Action label={busy?"Loading…":"Load / Refresh"} onPress={()=>void load(dateText)} disabled={busy}/>
      <View style={{flex:1,minWidth:190,maxWidth:300,zIndex:4}}>
        <JsplSearchCombo label="Trace" selector="trace" hideLabel compactWeb={desktop} placeholder="Choose trace for this date"
          options={options} value={trace} onChange={v=>setTrace(v!=null&&options.some(o=>o.id===String(v))?String(v):null)} disabled={!options.length||busy}/>
      </View>
      <Action label="Print" onPress={print} disabled={!ready}/>
      <Action label={pdfBusy?"Generating PDF…":"PDF Report"} onPress={()=>void pdf()} disabled={!ready||pdfBusy}/>
      <Action label="Export to Excel (.xlsx)" onPress={excel} disabled={!ready}/>
    </View>
    {!desktop&&<Text style={{fontSize:11,color:C.textSecondary}}>Print and export are available on desktop web.</Text>}
    {!!error&&<Text style={{fontWeight:"700",color:C.danger}}>{error}</Text>}
    {busy&&<ActivityIndicator/>}
    {!!payload&&!options.length&&<Text>No traces with harvest or grading records for this date.</Text>}
    {!model&&!!noTraceWarning&&<Text style={{fontSize:12,color:C.danger}}>{noTraceWarning}</Text>}
    {!!model&&<View style={{maxWidth:928,width:"100%",gap:5}}>
      <View style={{flexDirection:"row",justifyContent:"space-between",flexWrap:"wrap",alignItems:"flex-start",gap:8}}>
        <View style={{flex:1,minWidth:160}}>
          <Text style={{fontSize:17,fontWeight:"700"}}>{model.name}</Text>
          <Text style={{fontSize:12,color:C.textSecondary}}>{model.date}</Text>
        </View>
        <View style={{paddingHorizontal:10,paddingVertical:5,backgroundColor:"#f3f6f3",borderRadius:5,minWidth:195}}>
          <Text style={{fontSize:12,fontWeight:"700",textAlign:"right"}}>Raw Product Harvested (kg)</Text>
          <Text style={{fontSize:19,fontWeight:"800",textAlign:"right"}}>{fmt(model.rawKg)}</Text>
        </View>
      </View>
      <Text style={{fontSize:11,color:C.textSecondary}}>{NOTE}</Text>
      {!!model.warning&&<Text style={{fontSize:12,color:C.danger,fontWeight:"700"}}>{model.warning}</Text>}
      <Text style={{fontSize:14,fontWeight:"800",color:C.primaryDark}}>Processed / Graded</Text>
      <View style={{flexDirection:"row",backgroundColor:"#e8f0e8"}}>
        <Text style={{flex:2,padding:4,fontWeight:"700",fontSize:12}}>Grading</Text>
        <Text style={{flex:1,padding:4,textAlign:"right",fontWeight:"700",fontSize:12}}>Pockets</Text>
        <Text style={{flex:1,padding:4,textAlign:"right",fontWeight:"700",fontSize:12}}>Kgs</Text>
      </View>
      {[...model.rows,model.total].map((r,i)=><View key={i} style={{flexDirection:"row",backgroundColor:r===model.total?"#e8f0e8":undefined,borderBottomWidth:1,borderColor:C.border}}>
        <Text style={{flex:2,paddingVertical:3,paddingHorizontal:4,fontSize:12,fontWeight:r===model.total?"700":"400"}}>{r.size}</Text>
        <Text style={{flex:1,paddingVertical:3,paddingHorizontal:4,fontSize:12,textAlign:"right",fontWeight:r===model.total?"700":"400"}}>{fmt(r.pockets)}</Text>
        <Text style={{flex:1,paddingVertical:3,paddingHorizontal:4,fontSize:12,textAlign:"right",fontWeight:r===model.total?"700":"400"}}>{fmt(r.kg)}</Text>
      </View>)}
    </View>}
  </View>;
}
