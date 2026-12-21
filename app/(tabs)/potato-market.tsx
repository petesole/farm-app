import { useEffect, useState } from "react";
import { router } from "expo-router";
import { ActivityIndicator, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { Picker } from "@react-native-picker/picker";
import { supabase } from "@/supabase";
import { parseJsplDateInput, displayJsplDate } from "@/utils/jspl-input";
import { JsplModuleHeader } from "@/components/jspl/JsplModuleHeader";
import { JsplSearchCombo } from "@/components/jspl/JsplSearchCombo";
import PotatoDailyReport from "@/components/jspl/PotatoDailyReport";
import { jsplColors as C } from "@/constants/jspl-design";

type Dispatch = { dispatch_id: string; dnote_number: string; dnote_date: string; counts: Record<string, number> };
type Trace = { id: number; name: string };
type Market = { id: number; name: string };
type Payment = { payment_id: string; market_id: number | null; customer_id?: number | null; market_name: string; payment_date: string; amount: number; note: string | null; market_reference: string | null };
type PresaleSize={size_code:string;contracted:number;price:number;allocated:number;collected:number;awaiting:number;reserved:number;sold_value:number};
type Presale={presale_id:string;reference:string;contract_date:string;customer_id:number;customer_name:string;tracecode_id:number;trace_name:string;status:string;lines:PresaleSize[]};
type FieldV2={tracecode_id:number;tracecode_name:string;season_id?:number;hectares:number;raw_kg:number;waste_kg:number;size_code:string;size_name:string;sort_order:number;processed_pockets:number;processed_kg:number;stock_pockets:number;stock_kg:number;sold_pockets:number;sold_kg:number;sold_value:number};
type TransactionRow={entry_type:string;entry_id:string;entry_date:string;reference:string;customer_id:number;market_name:string;signed_amount:number;notes?:string|null};
type DispatchWeight = {
  dispatch_id: string;
  sale_id: string | null;
  customer_id: number;
  market_name: string;
  reference: string;
  entry_date: string;
  pocket_kg: number | null;
  wb_kg: number | null;
  difference_kg: number | null;
  presale_collection: boolean;
};
type PendingMarketDNote={dispatch_id:string;customer_id:number;market_name:string;dnote_number:string;dnote_date:string;pockets:number};
type SeasonStockBalance = { season_id: number; season_name: string; size_code: string; pockets: number };
type Correctable = Dispatch & {source:"normal"|"presale"|"divert";presale_id:string|null;prices:Record<string,number>};

const sizes: [string, string][] = [["LARGE", "Large"], ["MEDIUM", "Medium"], ["SMEDIUM", "Small-Medium"], ["SMALL", "Small"], ["CHATS", "Chats"], ["CUTS", "Cuts"], ["BULLETS", "Bullets"], ["GREENS", "Greens"]];
const today = () => { const d = new Date(); return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`; };
const dateIso = (value: string) => parseJsplDateInput(value);
const showDate = (value: string) => value ? displayJsplDate(value.slice(0, 10)) : "—";
const money=(n:number)=>Number(n||0).toFixed(2);
const num=(n:number)=>Number(n||0).toLocaleString("en-US",{maximumFractionDigits:2});
const inputStyle = { borderWidth: 1, borderColor: "#aeb9b4", borderRadius: 6, padding: 9, backgroundColor: "white", minWidth: 105, marginBottom: 7 } as const;
function Button({ label, onPress, disabled = false }: { label: string; onPress: () => void; disabled?: boolean }) {
  return <Pressable onPress={onPress} disabled={disabled} style={{ padding: 11, backgroundColor: disabled ? "#9aa8a0" : C.primaryDark, borderRadius: 6, marginRight: 8, marginVertical: 5 }}><Text style={{ color: "white", fontWeight: "700" }}>{label}</Text></Pressable>;
}

function ReportCell({value,width=90,bold=false}:{value:string;width?:number;bold?:boolean}){
 return <Text style={{width,flexShrink:0,padding:6,fontWeight:bold?"700":"400"}}>{value}</Text>;
}
function FieldCell({value,width,bold=false,numeric=false}:{value:string;width:number;bold?:boolean;numeric?:boolean}){
  return <Text style={{width,flexShrink:0,paddingHorizontal:4,paddingVertical:3,fontSize:12,lineHeight:16,textAlign:numeric?"right":"left",fontWeight:bold?"700":"400"}}>{value}</Text>;
}
const FIELD_WIDTHS={size:94,pockets:62,kg:72,percent:59,value:88,returnKg:77,gap:10};
const FIELD_PROCESSED_WIDTH=FIELD_WIDTHS.size+FIELD_WIDTHS.pockets+FIELD_WIDTHS.kg+FIELD_WIDTHS.percent;
const FIELD_STOCK_WIDTH=FIELD_WIDTHS.size+FIELD_WIDTHS.pockets+FIELD_WIDTHS.kg;
const FIELD_SOLD_WIDTH=FIELD_WIDTHS.size+FIELD_WIDTHS.pockets+FIELD_WIDTHS.kg+FIELD_WIDTHS.value+FIELD_WIDTHS.returnKg;
const FIELD_REPORT_WIDTH=FIELD_PROCESSED_WIDTH+FIELD_STOCK_WIDTH+FIELD_SOLD_WIDTH+2*FIELD_WIDTHS.gap;

const FIELD_COLUMNS=[
  {width:FIELD_WIDTHS.size,numeric:false},{width:FIELD_WIDTHS.pockets,numeric:true},{width:FIELD_WIDTHS.kg,numeric:true},{width:FIELD_WIDTHS.percent,numeric:true},
  {width:FIELD_WIDTHS.size,numeric:false},{width:FIELD_WIDTHS.pockets,numeric:true},{width:FIELD_WIDTHS.kg,numeric:true},
  {width:FIELD_WIDTHS.size,numeric:false},{width:FIELD_WIDTHS.pockets,numeric:true},{width:FIELD_WIDTHS.kg,numeric:true},{width:FIELD_WIDTHS.value,numeric:true},{width:FIELD_WIDTHS.returnKg,numeric:true}
];
type FieldTableRow={kind:"header"|"detail"|"waste"|"total";cells:string[]};
const fieldSizeName=(r:FieldV2)=>sizes.find(([code])=>code===r.size_code)?.[1]||r.size_name;
function fieldReportPresentation(rows:FieldV2[]){
  const name=rows[0]?.tracecode_name||"";
  const hectares=Number(rows[0]?.hectares||0);
  const rawKg=Number(rows[0]?.raw_kg||0), wasteKg=Number(rows[0]?.waste_kg||0);
  const processKg=rows.reduce((v,r)=>v+Number(r.processed_kg||0),0);
  const soldKg=rows.reduce((v,r)=>v+Number(r.sold_kg||0),0);
  const soldPockets=rows.reduce((v,r)=>v+Number(r.sold_pockets||0),0);
  const soldValue=rows.reduce((v,r)=>v+Number(r.sold_value||0),0);
  const processedTotal=processKg+wasteKg;
  const summary=[
    ["Raw Product (kg)",num(rawKg)],["Yield/Ha Raw",money(hectares?rawKg/hectares:0)],
    ["Yield/Ha Processed",money(hectares?processKg/hectares:0)],
    ["Yield/Ha Sold",money(hectares?soldKg/hectares:0)],["Price/Ha Sold","$"+money(hectares?soldValue/hectares:0)]
  ];
  const table:FieldTableRow[]=[
    {kind:"header",cells:["Grading","Pockets","Kgs","%","","Pockets","Kgs","","Pockets","Kgs","Value","Return/Kg"]},
    ...rows.map((r):FieldTableRow=>({kind:"detail",cells:[
      fieldSizeName(r),Number(r.processed_pockets)?num(r.processed_pockets):"",Number(r.processed_kg)?num(r.processed_kg):"–",
      Number(r.processed_kg)&&processedTotal?(100*Number(r.processed_kg)/processedTotal).toFixed(2)+"%":"",
      fieldSizeName(r),num(r.stock_pockets),num(r.stock_kg),fieldSizeName(r),
      Number(r.sold_pockets)?num(r.sold_pockets):"",Number(r.sold_kg)?num(r.sold_kg):"",
      Number(r.sold_value)?"$"+money(r.sold_value):"",Number(r.sold_kg)?"$"+money(Number(r.sold_value)/Number(r.sold_kg)):""
    ]})),
    // Keep Waste aligned with Stock and Sold totals; the Sold pocket total is now explicitly required.
    {kind:"waste",cells:["Waste","",num(wasteKg),processedTotal?(100*wasteKg/processedTotal).toFixed(2)+"%":"0.00%",
      "Total",num(rows.reduce((v,r)=>v+Number(r.stock_pockets||0),0)),num(rows.reduce((v,r)=>v+Number(r.stock_kg||0),0)),
      "Total",num(soldPockets),num(soldKg),"$"+money(soldValue),soldKg?"$"+money(soldValue/soldKg):""]},
    {kind:"total",cells:["Total",num(rows.reduce((v,r)=>v+Number(r.processed_pockets||0),0)),num(processedTotal),""]}
  ];
  return {name,hectares,summary,table,soldPockets};
}
function fieldStockLines(balances:SeasonStockBalance[]){
  return [...new Map(balances.map(row=>[row.season_id,row.season_name])).entries()].map(([id,name])=>
    name+": "+balances.filter(row=>row.season_id===id).map(row=>
      (sizes.find(([code])=>code===row.size_code)?.[1]??row.size_code)+" "+num(row.pockets)).join("  ·  "));
}
async function makeFieldReportPdf(report:ReturnType<typeof fieldReportPresentation>,stockLines:string[],pendingText:string,date:string){
  // Match the existing weighbridge PDF implementation's Metro-compatible pdf-lib build.
  const {PDFDocument,StandardFonts,rgb}=require("pdf-lib/dist/pdf-lib.js") as typeof import("pdf-lib");
  const pdf=await PDFDocument.create();
  const width=841.89,height=595.28,margin=26,bodyWidth=width-2*margin;
  const page=pdf.addPage([width,height]); // Always one A4 landscape page.
  const regular=await pdf.embedFont(StandardFonts.Helvetica), bold=await pdf.embedFont(StandardFonts.HelveticaBold);
  const green=rgb(.10,.26,.17), ink=rgb(.13,.19,.16), muted=rgb(.30,.36,.32), line=rgb(.82,.86,.83);
  const tint=rgb(.93,.96,.93), white=rgb(1,1,1), peach=rgb(.98,.88,.82), danger=rgb(.65,.15,.12);
  // Every text run is measured and fitted to its own cell; coordinates use top-down points.
  const draw=(value:string,x:number,top:number,maxWidth:number,fontSize=10,heavy=false,right=false,color=ink)=>{
    if(!value)return;
    const font=heavy?bold:regular;
    const ascii=value.replace(/[^\x20-\x7e\u00b7\u2013\u2014]/g,"-");
    const size=Math.min(fontSize,maxWidth*fontSize/Math.max(1,font.widthOfTextAtSize(ascii,fontSize)));
    if(size<7)throw new Error("A report value is too long to print legibly on one page.");
    const w=font.widthOfTextAtSize(ascii,size);
    page.drawText(ascii,{x:right?x+maxWidth-w:x,y:height-top-size,font,size,color});
  };
  const rect=(x:number,top:number,w:number,h:number,color:ReturnType<typeof rgb>)=>page.drawRectangle({x,y:height-top-h,width:w,height:h,color});
  const horizontal=(y:number)=>page.drawLine({start:{x:margin,y:height-y},end:{x:width-margin,y:height-y},color:line,thickness:.5});
  const wrap=(value:string,maxWidth:number,fontSize:number)=>{
    const lines:string[]=[];let current="";
    for(const word of value.split(/\s+/)){
      const next=current?current+" "+word:word;
      if(current&&regular.widthOfTextAtSize(next,fontSize)>maxWidth){lines.push(current);current=word;}else current=next;
    }
    if(current)lines.push(current);return lines;
  };
  rect(margin,26,bodyWidth,45,green);
  draw("JOHN SOLE (PRIVATE) LIMITED",margin+12,34,bodyWidth-24,10,true,false,white);
  draw("Potato Field Report",margin+12,49,bodyWidth-24,16,true,false,white);
  draw(date,margin+bodyWidth-112,51,100,10,false,true,white);
  draw(report.name,margin,82,bodyWidth-100,17,true,false,green);
  draw(num(report.hectares)+" Ha",width-margin-95,86,95,11,true,true);
  let y=107;
  const gap=5,metricW=(bodyWidth-gap*4)/5;
  report.summary.forEach(([label,value],i)=>{
    const x=margin+i*(metricW+gap);
    rect(x,y,metricW,37,tint);
    draw(label,x+7,y+5,metricW-14,9,false,false,muted);
    draw(value,x+7,y+17,metricW-14,13,true);
  });
  y+=46;
  if(pendingText){for(const part of wrap(pendingText,bodyWidth,9)){draw(part,margin,y,bodyWidth,9,true,false,danger);y+=12;}y+=3;}
  if(stockLines.length){
    draw("Season stock after dispatches (pockets)",margin,y,bodyWidth,9,true,false,green);y+=12;
    for(const stockLine of stockLines){
      for(const part of wrap(stockLine,bodyWidth,9)){draw(part,margin,y,bodyWidth,9,false,false,/\s-\d/.test(stockLine)?danger:ink);y+=12;}
    }
    draw("All departures included; field stock uses confirmed allocations.",margin,y,bodyWidth,8,false,false,muted);y+=14;
  }
  const scale=bodyWidth/FIELD_REPORT_WIDTH;
  let groupX=margin;
  for(const [label,groupWidth] of [["Processed",FIELD_PROCESSED_WIDTH],["Stock",FIELD_STOCK_WIDTH],["Sold",FIELD_SOLD_WIDTH]] as const){
    const w=groupWidth*scale; rect(groupX,y,w,22,green);draw(label,groupX+6,y+5,w-12,11,true,false,white);
    groupX+=w+FIELD_WIDTHS.gap*scale;
  }
  y+=22;
  const rowHeight=Math.min(25,(height-35-y)/report.table.length);
  if(rowHeight<18)throw new Error("This report has too many rows to fit legibly on one page.");
  for(const row of report.table){
    let x=margin;
    row.cells.forEach((value,i)=>{
      if(i===4||i===7)x+=FIELD_WIDTHS.gap*scale;
      const col=FIELD_COLUMNS[i];const w=col.width*scale;
      const background=row.kind==="header"?tint:row.kind==="waste"?(i<4?peach:tint):row.kind==="total"?tint:null;
      if(background)rect(x,y,w,rowHeight,background);
      draw(value,x+4,y+(rowHeight-10)/2,w-8,row.kind==="header"?9.5:10,row.kind!=="detail",col.numeric);
      x+=w;
    });
    horizontal(y+rowHeight);y+=rowHeight;
  }
  draw("Field quantities and values as recorded in the Potato Field Report.",margin,height-23,bodyWidth,8,false,false,muted);
  if(pdf.getPageCount()!==1)throw new Error("PDF must contain exactly one page.");
  return pdf.save();
}
export default function PotatoMarket() {
  const [admin, setAdmin] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dispatches, setDispatches] = useState<Dispatch[]>([]);
  const [markets, setMarkets] = useState<Market[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [selectedReportField, setSelectedReportField] = useState<number | null>(null);
  const [pdfBusy,setPdfBusy]=useState(false);

  const [tab, setTab] = useState<"sale"|"payment"|"transactions"|"presale_report"|"field"|"daily">("sale");
  const [marketEntryType,setMarketEntryType]=useState<"payment"|"presale">("payment");
  const [presaleReportCustomer,setPresaleReportCustomer]=useState<number|null>(null);
  const [presaleReportContract,setPresaleReportContract]=useState("");
  const [dispatchId,setDispatchId]=useState("");
  const [source,setSource]=useState<"normal"|"presale"|"divert">("normal");
  const [prices,setPrices]=useState<Record<string,string>>({});
  const [presaleChoice,setPresaleChoice]=useState("");
  const [diversionReason,setDiversionReason]=useState("");
  const [presales,setPresales]=useState<Presale[]>([]);
  const [latestAllocated,setLatestAllocated]=useState<Correctable|null>(null);
  const [correctionMode,setCorrectionMode]=useState(false);
  const [correctionReason,setCorrectionReason]=useState("");
  const [reportV2,setReportV2]=useState<FieldV2[]>([]);
  const [dispatchWeights, setDispatchWeights] = useState<DispatchWeight[]>([]);
  const [transactionRows,setTransactionRows]=useState<TransactionRow[]>([]);
  const [selectedTransactionMarket,setSelectedTransactionMarket]=useState<number|null>(null);
  const [pendingMarketDNotes,setPendingMarketDNotes]=useState<PendingMarketDNote[]>([]);
  const [seasonStockBalances,setSeasonStockBalances]=useState<SeasonStockBalance[]>([]);
  const [pendingSizes,setPendingSizes]=useState<{size_code:string;pockets:number}[]>([]);
  const [contractFields,setContractFields]=useState<Trace[]>([]);
  const [contractReference,setContractReference]=useState("");
  const [contractDate,setContractDate]=useState(today());
  const [contractCustomer,setContractCustomer]=useState<number|null>(null);
  const [contractField,setContractField]=useState<number|null>(null);
  const [contractLines,setContractLines]=useState<Record<string,{qty:string;price:string}>>({});
  const [contractNotes,setContractNotes]=useState("");
  const [notice,setNotice]=useState("");
  const [paymentEdit, setPaymentEdit] = useState("new");
  const [marketId, setMarketId] = useState("");
  const [newMarketName, setNewMarketName] = useState("");
  const [addingMarket, setAddingMarket] = useState(false);
  const [paymentDate, setPaymentDate] = useState(today());
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [reference, setReference] = useState("");
  const [paymentReason, setPaymentReason] = useState("");

  async function load() {
    const { data, error: loadError } = await supabase.rpc("potato_market_statement_with_weights");
    if (loadError) throw loadError;
    setDispatches(data.dispatches || []);
    // Use the existing Weighbridge customer list as agreed for Market.
    setMarkets(data.customers || []);
    setPayments(data.payments || []);
    setPresales(data.presales || []);
    setLatestAllocated(data.latest_allocated || null);
    setReportV2(data.field_report_v2 || []);
    setTransactionRows(data.transaction_rows || []);
    setDispatchWeights(data.dispatch_weights || []);
    setPendingMarketDNotes(data.pending_market_dnotes || []);
    setPendingSizes(data.pending_stock_by_size || []);
    setSeasonStockBalances(data.season_stock_balances || []);
    setContractFields(data.contract_fields || []);
    return data;
  }

  useEffect(() => {
    let mounted = true;
    (async () => {
      const { data: userData, error: userError } = await supabase.auth.getUser();
      const { data: roles, error: roleError } = await supabase.rpc("my_farm_app_roles");
      const isAdmin = !userError && !!userData.user && !roleError && Array.isArray(roles) && roles.some((role: string) => String(role).trim().toLowerCase() === "admin");
      if (!mounted) return;
      setAdmin(isAdmin);
      if (isAdmin) try { await load(); } catch (e: any) { if (mounted) setError(e.message || "Could not load Potato Market"); }
    })();
    return () => { mounted = false; };
  }, []);

  const editingPayment=payments.find(p=>p.payment_id===paymentEdit);
  const dispatch=correctionMode?latestAllocated:dispatches.find(d=>d.dispatch_id===dispatchId);
  const availableDNotes=dispatches;
  const marketByDispatchId = new Map(pendingMarketDNotes.map(d => [d.dispatch_id, d.market_name] as const));
  const eligibleContracts=presales.filter(c=>c.status==="active" && !!dispatch &&
    (correctionMode||sizes.filter(([code])=>Number(dispatch?.counts[code]||0)>0).every(([code])=>
      c.lines.some(l=>l.size_code===code && l.reserved>=Number(dispatch?.counts[code]||0)))));
  // Only customers with an actual potato sale or an issued potato D-Note.
  // Payments alone never qualify a customer for this list.
  const transactionMarkets=[...new Map([
    ...transactionRows.filter(r=>Number(r.customer_id)>0 &&
       (r.entry_type==="normal_sale"||r.entry_type==="presale_reserve"))
       .map(r=>[Number(r.customer_id),{id:Number(r.customer_id),name:r.market_name}] as const),
    ...dispatchWeights.filter(d=>Number(d.customer_id)>0)
       .map(d=>[Number(d.customer_id),{id:Number(d.customer_id),name:d.market_name}] as const)
  ]) .values()].sort((a,b)=>a.name.localeCompare(b.name));
  const presaleCustomers=[...new Map(presales.map(p=>[p.customer_id,{id:p.customer_id,name:p.customer_name}])).values()].sort((a,b)=>a.name.localeCompare(b.name));
  const presaleReportContracts=presales.filter(p=>p.customer_id===presaleReportCustomer).sort((a,b)=>a.reference.localeCompare(b.reference));
  const selectedPresaleReport=presales.find(p=>p.presale_id===presaleReportContract);
  const weightsBySale = new Map(dispatchWeights.filter(d => d.sale_id).map(d => [d.sale_id, d]));
  const selectedMarketTransactions = [
    ...transactionRows.filter(r => Number(r.customer_id) === selectedTransactionMarket)
      .map(r => ({...r, weights: r.entry_type === "normal_sale" ? weightsBySale.get(r.entry_id) : undefined})),
    ...dispatchWeights.filter(d => Number(d.customer_id) === selectedTransactionMarket && !d.sale_id)
      .map(d => ({
        entry_type: d.presale_collection ? "presale_collection" : "unpriced_dispatch",
        entry_id: d.dispatch_id, entry_date: d.entry_date, reference: d.reference,
        customer_id: d.customer_id, market_name: d.market_name, signed_amount: 0, notes: null,
        weights: d,
      })),
  ].sort((a,b) => String(a.entry_date).localeCompare(String(b.entry_date)) ||
      (a.entry_type === "payment" ? 1 : 0) - (b.entry_type === "payment" ? 1 : 0) ||
      String(a.entry_id).localeCompare(String(b.entry_id)));
  let marketRunningBalance = 0;
  const marketLedgerRows = selectedMarketTransactions.map(r => {
    marketRunningBalance += Number(r.signed_amount) || 0;
    return {...r, balance: marketRunningBalance};
  });
  const marketSaleTotal = selectedMarketTransactions
    .filter(r => r.entry_type !== "payment").reduce((total,r) => total + Number(r.signed_amount || 0), 0);
  const marketPaymentTotal = selectedMarketTransactions
    .filter(r => r.entry_type === "payment").reduce((total,r) => total - Number(r.signed_amount || 0), 0);
  const weightColumns = [
    {key: "pocket_kg", label: "Pocket Weight (kg)"},
    {key: "wb_kg", label: "WB Weight (kg)"},
    {key: "difference_kg", label: "Diff (kg)"},
  ] as const;
  const reportFields=[...new Map(reportV2.filter(r=>Number(r.raw_kg)>0||Number(r.processed_pockets)>0||Number(r.sold_pockets)>0).map(r=>[r.tracecode_id,{id:r.tracecode_id,name:r.tracecode_name}])).values()].sort((a,b)=>a.name.localeCompare(b.name));
  const selectedRows=reportV2.filter(r=>r.tracecode_id===selectedReportField).sort((a,b)=>sizes.findIndex(([code])=>code===a.size_code)-sizes.findIndex(([code])=>code===b.size_code));
  const fieldReport=fieldReportPresentation(selectedRows);
  const reportSeasonId=selectedRows[0]?.season_id;
  const relevantSeasonStock=reportSeasonId==null?seasonStockBalances:seasonStockBalances.filter(row=>Number(row.season_id)===Number(reportSeasonId));
  const stockLines=fieldStockLines(relevantSeasonStock);
  const pendingText=pendingSizes.length?"Dispatch quantities awaiting field stock — "+pendingSizes.map(p=>p.size_code+" "+num(p.pockets)).join(" · "):"";
  async function downloadFieldReportPdf(){
    if(!selectedRows.length||pdfBusy||Platform.OS!=="web")return;
    setPdfBusy(true);setError("");
    try{
      const bytes=await makeFieldReportPdf(fieldReport,stockLines,pendingText,today());
      const url=URL.createObjectURL(new Blob([new Uint8Array(bytes)],{type:"application/pdf"}));
      const anchor=document.createElement("a");
      anchor.href=url;
      anchor.download="Potato_Field_Report_"+fieldReport.name.replace(/[^a-zA-Z0-9_-]+/g,"_")+"_"+today().replace(/\//g,"-")+".pdf";
      document.body.appendChild(anchor);anchor.click();anchor.remove();
      setTimeout(()=>URL.revokeObjectURL(url),15000);
    }catch(e){setError(e instanceof Error?e.message:"Unable to generate the PDF report.");}
    finally{setPdfBusy(false);}
  }
  useEffect(() => {
    if (editingPayment) {
      const paymentMarketId = editingPayment.customer_id ?? editingPayment.market_id;
      setMarketId(paymentMarketId == null ? "" : String(paymentMarketId));
      setPaymentDate(showDate(editingPayment.payment_date));
      setAmount(String(editingPayment.amount));
      setNote(editingPayment.note || "");
      setReference(editingPayment.market_reference || "");
    } else if (paymentEdit === "new") {
      setMarketId(""); setPaymentDate(today()); setAmount(""); setNote(""); setReference("");
    }
    setPaymentReason("");
  }, [paymentEdit]);

  async function saveSale(){
    setError("");setNotice("");
    if(!dispatch){setError("Choose an issued D-Note.");return;}
    if(source!=="normal"&&!presaleChoice){setError("Select the customer pre-sale.");return;}
    if(source==="divert"&&!diversionReason.trim()&&!correctionMode){setError("Enter the compulsory diversion reason.");return;}
    if(correctionMode&&!correctionReason.trim()){setError("Enter the mandatory audit reason.");return;}
    const lines:Record<string,{price:number}>={};
    if(source!=="presale")for(const [code,name] of sizes){
      if(Number(dispatch.counts?.[code]||0)<=0)continue;
      const price=Number(prices[code]),raw=(prices[code]||"").trim();
      if(!raw||!Number.isFinite(price)||price<=0){setError("Enter positive price per pocket for "+name);return;}
      lines[code]={price};
    }
    setBusy(true);
    try{
      const {error:e}=await supabase.rpc(correctionMode?"potato_market_correct_latest":"potato_market_allocate_and_price",{
        p_dispatch_id:dispatch.dispatch_id,p_source:source,p_presale_id:source==="normal"?null:presaleChoice,
        p_lines:lines,p_reason:correctionMode?correctionReason:(source==="divert"?diversionReason:null)
      });
      if(e)throw new Error(e.message);
      const updated=await load();
      if((updated?.dispatches||[]).some((x:Dispatch)=>x.dispatch_id===dispatch.dispatch_id))
        throw new Error("D-Note price has not been confirmed; refresh and verify before retrying.");
      setDispatchId("");setPrices({});setPresaleChoice("");setDiversionReason("");setCorrectionMode(false);setCorrectionReason("");
      setNotice(correctionMode?"Corrected D-Note with retained audit history.":"D-Note prices saved and verified.");
    }catch(e:any){setError(e.message||"Allocation failed.");}
    finally{setBusy(false);}
  }
  async function savePresale(){
    setError("");setNotice("");
    const date=dateIso(contractDate);
    if(!date||!contractReference.trim()||contractCustomer===null||contractField===null){
      setError("Enter contract reference, date, customer and field.");return;
    }
    const lines:Record<string,{pockets:number;price:number}>={};
    for(const [code,name] of sizes){
      const row=contractLines[code];if(!row||(!row.qty.trim()&&!row.price.trim()))continue;
      const pockets=Number(row.qty),price=Number(row.price);
      if(!Number.isInteger(pockets)||pockets<=0||!row.price.trim()||!Number.isFinite(price)||price<=0){
        setError("Enter valid pockets and price for "+name);return;
      }
      lines[code]={pockets,price};
    }
    if(!Object.keys(lines).length){setError("Enter at least one contracted size.");return;}
    setBusy(true);
    try{
      const {data:id,error:e}=await supabase.rpc("potato_presale_create",{
        p_reference:contractReference.trim(),p_contract_date:date,p_customer_id:contractCustomer,
        p_tracecode_id:contractField,p_lines:lines,p_notes:contractNotes||null
      });
      if(e)throw new Error(e.message);
      const updated=await load();
      const saved=(updated?.presales||[]).find((c:Presale)=>c.presale_id===id) as Presale|undefined;
      if(!saved || saved.reference!==contractReference.trim() ||
         saved.customer_id!==contractCustomer || saved.tracecode_id!==contractField ||
         saved.contract_date!==date ||
         Object.entries(lines).some(([code,line])=>!saved.lines.some(row=>
           row.size_code===code && Number(row.contracted)===line.pockets &&
           Number(row.price)===line.price)))
        throw new Error("Contract values could not be verified after saving. Check records before retry.");
      setContractReference("");setContractDate(today());setContractCustomer(null);
      setContractField(null);setContractLines({});setContractNotes("");
      setNotice("Pre-sale saved; graded stock reserved at contract prices.");
    }catch(e:any){setError(e.message||"Pre-sale save failed.");}
    finally{setBusy(false);}
  }
  async function savePayment(){
    setError("");setNotice("");
    const date=dateIso(paymentDate),value=Number(amount);
    if(!marketId||!date||!Number.isFinite(value)||value<=0){
      setError("Choose a market and enter a valid date and payment amount.");return;
    }
    if(editingPayment&&!paymentReason.trim()){setError("Enter a reason for editing this payment.");return;}
    setBusy(true);
    try{
      const {data:id,error:e}=await supabase.rpc("potato_market_save_payment",{
        p_payment_id:editingPayment?.payment_id||null,
        p_customer_id:Number(marketId),
        p_payment_date:date,p_amount:value,p_note:note,
        p_market_reference:reference,p_reason:paymentReason||null
      });
      if(e)throw new Error(e.message);
      const refreshed=await load();
      const saved=(refreshed?.payments||[]).find((p:Payment)=>p.payment_id===id) as Payment|undefined;
      if(!saved || Number(saved.amount)!==value ||
        Number(saved.customer_id??saved.market_id)!==Number(marketId) ||
        saved.payment_date!==date ||
        (saved.note||"")!==(note.trim()) ||
        (saved.market_reference||"")!==(reference.trim())){
        throw new Error("Payment values could not be verified after saving. Check records before retrying.");
      }
      setPaymentEdit("new");
      setMarketId("");setPaymentDate(today());setAmount("");setNote("");
      setReference("");setPaymentReason("");
      setNotice(editingPayment?"Payment correction saved and verified. New payment ready.":"Payment saved and verified. New payment ready.");
    }catch(e:any){setError(e.message||"Payment save failed; entry retained.");}
    finally{setBusy(false);}
  }
  async function addMarket() {
    setError("");
    if (!newMarketName.trim()) { setError("Enter the market name to add it to the customer list."); return; }
    setBusy(true);
    try {
      const { data, error: addError } = await supabase.rpc("potato_market_add_market", { p_market_name: newMarketName.trim() });
      if (addError) throw addError;
      const updated = await load();
      if (!updated.customers?.some((c:Market)=>c.id===data)) throw Error("Market could not be verified. Retry with the same name.");
      setMarketId(String(data));
      setNewMarketName("");
      setAddingMarket(false);
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  if (admin === null) return <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}><ActivityIndicator /></View>;
  if (!admin) return <View style={{ padding: 24 }}><Text>Admin access required.</Text></View>;

  return <ScrollView style={{ flex: 1, backgroundColor: C.background }} contentContainerStyle={{ padding: 18 }}>
    <JsplModuleHeader title="Potato Market" subtitle="Normal FIFO, pre-sales, dispatches and market payments" backLabel="Back to Weighbridge Dashboard" backHref="/weighbridge" />
    <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
      <Button label="D-Note Allocation" onPress={() => setTab("sale")} />

      <Button label="Market Payment" onPress={() => setTab("payment")} />
      <Button label="Pre-Sale Report" onPress={() => setTab("presale_report")} />
      <Button label="Transaction Report" onPress={() => setTab("transactions")} />
      <Button label="Field Report" onPress={() => setTab("field")} />
      <Button label="Daily Harvest & Grading" onPress={() => setTab("daily")} />
      <Button label="Refresh" onPress={() => load().catch((e: any) => setError(e.message))} />
    </View>
    {!!error && <Text style={{ color: "#b42318", marginVertical: 8 }}>{error}</Text>}
    {!!notice && <Text style={{color:C.primaryDark,marginVertical:8}}>{notice}</Text>}


    {tab==="sale"&&<View style={{backgroundColor:"white",padding:14,borderRadius:8}}>
      <Text style={{fontSize:20,fontWeight:"700"}}>D-Note Pricing</Text>
      <Text style={{color:C.textSecondary}}>Stock is allocated automatically from posted grading on departure. Enter market prices here.</Text>
      <Button label={correctionMode?"Cancel correction":"Correct latest allocation"} disabled={!correctionMode&&!latestAllocated}
        onPress={()=>{
          if(correctionMode){setCorrectionMode(false);setCorrectionReason("");setDispatchId("");setPrices({});setPresaleChoice("");}
          else if(latestAllocated){
            setCorrectionMode(true);setSource(latestAllocated.source);
            setPresaleChoice(latestAllocated.presale_id||"");
            setPrices(Object.fromEntries(Object.entries(latestAllocated.prices||{}).map(([k,v])=>[k,String(v)])));
            setCorrectionReason("");
          }
        }}/>
      {correctionMode&&<Text style={{color:C.danger}}>Correction is permitted only on the latest allocation, with a mandatory audit reason. Later movements may prevent older corrections.</Text>}
      {correctionMode?<Text style={{fontWeight:"700",marginVertical:6}}>Correcting {latestAllocated?.dnote_number}</Text>:
      <Picker selectedValue={dispatchId} onValueChange={v=>{setDispatchId(v);setPrices({});setPresaleChoice("");}}>
        <Picker.Item label="Choose D-Note awaiting prices" value=""/>
        {availableDNotes.map(d=><Picker.Item key={d.dispatch_id} value={d.dispatch_id} label={`${d.dnote_number} · ${marketByDispatchId.get(d.dispatch_id)?.trim() || "Unassigned market"} · ${showDate(d.dnote_date)}`}/>)}
      </Picker>}
      {dispatch&&<>
        <Text>D-Note date: {showDate(dispatch.dnote_date)}</Text>
        <Picker selectedValue={source} onValueChange={v=>{setSource(v);setPresaleChoice("");}}>
          <Picker.Item label="Normal stock — FIFO" value="normal"/>
          <Picker.Item label="Pre-sold customer collection" value="presale"/>
          <Picker.Item label="Admin diversion of reserved stock" value="divert"/>
        </Picker>
        {source!=="normal"&&<>
          <Picker selectedValue={presaleChoice} onValueChange={setPresaleChoice}>
            <Picker.Item value="" label="Choose pre-sale with sufficient reserved stock"/>
            {eligibleContracts.map(c=><Picker.Item key={c.presale_id} value={c.presale_id} label={c.reference+" · "+c.customer_name+" · "+c.trace_name}/>)}
          </Picker>
          {!eligibleContracts.length&&<Text style={{color:C.danger}}>No contract has enough reserved stock for every size on this D-Note.</Text>}
        </>}
        {source==="divert"&&!correctionMode&&<TextInput style={inputStyle} placeholder="Compulsory diversion reason" value={diversionReason} onChangeText={setDiversionReason}/>}
        {correctionMode&&<TextInput style={inputStyle} placeholder="Compulsory correction reason — retained in audit" value={correctionReason} onChangeText={setCorrectionReason}/>}
        {sizes.filter(([code])=>Number(dispatch.counts[code]||0)>0).map(([code,name])=>
          <View key={code} style={{flexDirection:"row",alignItems:"center",gap:10,flexWrap:"wrap"}}>
            <Text style={{width:115,fontWeight:"700"}}>{name}</Text>
            <Text style={{width:120}}>{num(dispatch.counts[code])} pockets</Text>
            {source!=="presale"&&<TextInput style={{...inputStyle,width:145}} placeholder="Price/pocket" keyboardType="decimal-pad" value={prices[code]||""} onChangeText={v=>setPrices(p=>({...p,[code]:v}))}/>}
          </View>)}
        <Button label={busy?"Saving…":correctionMode?"Save audited correction":"Save D-Note prices"} disabled={busy||(source!=="normal"&&!presaleChoice)} onPress={saveSale}/>
      </>}
      {!availableDNotes.length&&<Text>No D-Notes awaiting prices.</Text>}
    </View>}
    {tab === "payment" && <View style={{ backgroundColor: "white", padding: 14, borderRadius: 8 }}>
      <Text style={{fontSize:20,fontWeight:"700"}}>Market Payment / Pre-Sale</Text>
      <Text>Entry Type</Text>
      <Picker selectedValue={marketEntryType} onValueChange={v=>{setMarketEntryType(v);setError("");setNotice("");}}>
        <Picker.Item label="Market Payment" value="payment"/>
        <Picker.Item label="Pre-Sale" value="presale"/>
      </Picker>
      {marketEntryType==="payment"&&<>
      <Text style={{fontSize:18,fontWeight:"700"}}>{editingPayment?"Edit market payment":"Market payment"}</Text>
      {!editingPayment&&<Button label="Record cash receipt in Cashbook" onPress={()=>router.push({
        pathname:"/(tabs)/cashbook",params:{view:"market",...(marketId?{market:marketId}:{})}
      })}/>}
      <Text>Payment record</Text>
      <Picker selectedValue={paymentEdit} onValueChange={setPaymentEdit}>
        <Picker.Item label="New non-cash payment" value="new" />
        {payments.map(payment => <Picker.Item key={payment.payment_id} label={`${payment.market_name} · ${showDate(payment.payment_date)} · ${Number(payment.amount).toFixed(2)}`} value={payment.payment_id} />)}
      </Picker>
      <Text>Market</Text>
      <JsplSearchCombo label="Market" selector="crop" options={markets.map(market => ({ id: market.id, label: market.name, active: true }))} value={marketId ? Number(marketId) : null} onChange={value => setMarketId(value == null ? "" : String(value))} placeholder="Choose a market" />
      {!markets.length && <Text style={{ color: C.danger, marginVertical: 6 }}>The market list is empty. Add the market before recording its payment.</Text>}
      <Button label={addingMarket ? "Cancel add market" : "Add market to list"} onPress={() => { setAddingMarket(value => !value); setNewMarketName(""); }} />
      {addingMarket && <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <TextInput style={inputStyle} value={newMarketName} onChangeText={setNewMarketName} placeholder="New market name" />
        <Button label={busy ? "Adding…" : "Add to list"} onPress={addMarket} disabled={busy || !newMarketName.trim()} />
      </View>}
      <TextInput style={inputStyle} value={paymentDate} onChangeText={setPaymentDate} placeholder="Payment date DD/MM/YYYY" />
      <TextInput style={inputStyle} value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="Amount received" />
      <TextInput style={inputStyle} value={reference} onChangeText={setReference} placeholder="Market reference (optional)" />
      <TextInput style={inputStyle} value={note} onChangeText={setNote} placeholder="Payment note (optional)" />
      {editingPayment && <TextInput style={inputStyle} value={paymentReason} onChangeText={setPaymentReason} placeholder="Reason for editing this payment" />}
      <Button label={busy ? "Saving…" : editingPayment ? "Save payment edit" : "Save market payment"} onPress={savePayment} disabled={busy || !marketId} />
      </>}
      {marketEntryType==="presale"&&<View>
      <Text style={{fontSize:20,fontWeight:"700"}}>New pre-sale</Text>
      <Text style={{color:C.textSecondary}}>Record the contract before grading if necessary. Grading from its field is reserved first, up to the contracted quantities.</Text>
      <TextInput style={inputStyle} placeholder="Contract reference" value={contractReference} onChangeText={setContractReference}/>
      <TextInput style={inputStyle} placeholder="Date DD/MM/YYYY" value={contractDate} onChangeText={setContractDate}/>
      <JsplSearchCombo label="Customer" selector="crop" options={markets.map(m=>({id:m.id,label:m.name,active:true}))} value={contractCustomer} onChange={v=>setContractCustomer(v==null?null:Number(v))} placeholder="Choose customer"/>
      <JsplSearchCombo label="Source field" selector="trace" options={contractFields.map(f=>({id:f.id,label:f.name,active:true}))} value={contractField} onChange={v=>setContractField(v==null?null:Number(v))} placeholder="Choose live potato field"/>
      <Text style={{fontWeight:"700",marginTop:10}}>Pockets and price per 15 kg pocket</Text>
      {sizes.map(([code,name])=><View key={code} style={{flexDirection:"row",gap:8,alignItems:"center",flexWrap:"wrap"}}>
        <Text style={{width:115}}>{name}</Text>
        <TextInput style={{...inputStyle,width:130}} keyboardType="number-pad" placeholder="Pockets" value={contractLines[code]?.qty||""} onChangeText={v=>setContractLines(p=>({...p,[code]:{qty:v,price:p[code]?.price||""}}))}/>
        <TextInput style={{...inputStyle,width:135}} keyboardType="decimal-pad" placeholder="Price/pocket" value={contractLines[code]?.price||""} onChangeText={v=>setContractLines(p=>({...p,[code]:{qty:p[code]?.qty||"",price:v}}))}/>
        <Text style={{width:145}}>{"$"+money(Number(contractLines[code]?.qty||0)*Number(contractLines[code]?.price||0))}</Text>
      </View>)}
      <Text style={{fontWeight:"700",marginBottom:8}}>
        {"Total contract pockets: "+num(Object.values(contractLines).reduce((v,r)=>v+Number(r.qty||0),0))
        +" · Total value: $"+money(Object.values(contractLines).reduce((v,r)=>v+Number(r.qty||0)*Number(r.price||0),0))}
      </Text>
      <TextInput style={inputStyle} placeholder="Contract note (optional)" value={contractNotes} onChangeText={setContractNotes}/>
      <Button label={busy?"Saving…":"Save pre-sale"} disabled={busy} onPress={savePresale}/>
      </View>}
    </View>}


    {tab==="transactions"&&<View style={{backgroundColor:"white",padding:14,borderRadius:8}}>
      <Text style={{fontSize:20,fontWeight:"700",marginBottom:8}}>Potato Market Transaction Report</Text>
      <JsplSearchCombo label="Market" selector="crop"
        options={transactionMarkets.map(m=>({id:m.id,label:m.name,active:true}))}
        value={selectedTransactionMarket}
        onChange={v=>setSelectedTransactionMarket(v==null?null:Number(v))}
        placeholder="Choose a market with potato sales"/>
      {!transactionMarkets.length&&<Text style={{color:C.textSecondary,marginTop:8}}>No markets with recorded potato sales.</Text>}
      {selectedTransactionMarket!==null&&!transactionMarkets.some(m=>m.id===selectedTransactionMarket)&&
        <Text style={{color:C.danger}}>The selected market has no recorded potato sales. Choose another market.</Text>}
      {transactionMarkets.some(m=>m.id===selectedTransactionMarket)&&<>
        <Text style={{fontWeight:"700",fontSize:17,marginTop:12,marginBottom:6}}>
          {transactionMarkets.find(m=>m.id===selectedTransactionMarket)?.name}
        </Text>
        <ScrollView horizontal>
          <View>
            <View style={{flexDirection:"row",backgroundColor:"#e7eee9",borderBottomWidth:1,borderColor:C.border}}>
              <ReportCell bold width={115} value="Date"/>
              <ReportCell bold width={200} value="Reference / Transaction"/>
              {weightColumns.map(c => <ReportCell key={c.key} bold width={145} value={c.label}/>)}
              <ReportCell bold width={145} value="Stock Out / Sales"/>
              <ReportCell bold width={145} value="Payments In"/>
              <ReportCell bold width={145} value="Balance"/>
            </View>
            {marketLedgerRows.map(r=><View key={r.entry_type+":"+r.entry_id}
              style={{borderBottomWidth:1,borderColor:C.border}}>
              <View style={{flexDirection:"row"}}>
                <ReportCell width={115} value={showDate(r.entry_date)}/>
                <ReportCell width={200} value={
                  r.entry_type==="normal_sale"?"D-Note "+r.reference:
                  r.entry_type==="unpriced_dispatch"?"D-Note "+r.reference+" (unpriced)":
                  r.entry_type==="presale_collection"?"D-Note "+r.reference+" (pre-sale collection)":
                  r.entry_type==="presale_reserve"?"Pre-sale "+r.reference:
                  r.entry_type==="presale_divert"?"Pre-sale adjustment "+r.reference:
                  r.entry_type==="payment"?"Payment "+(r.reference==="Payment"?"":r.reference):
                  r.reference
                }/>
                {weightColumns.map(c => <ReportCell key={c.key} width={145}
                  value={r.weights?.[c.key] == null ? "" : num(r.weights[c.key]!)}/>)}
                <ReportCell width={145} value={r.entry_type==="payment" || r.entry_type==="unpriced_dispatch" ||
                  r.entry_type==="presale_collection" ? "" : "$"+money(r.signed_amount)}/>
                <ReportCell width={145} value={r.entry_type==="payment"?"$"+money(-Number(r.signed_amount)):""}/>
                <ReportCell width={145} value={"$"+money(r.balance)}/>
              </View>
              {!!r.notes&&<Text style={{paddingHorizontal:6,paddingBottom:7,color:C.textSecondary}}>
                {r.notes}
              </Text>}
            </View>)}
            <View style={{flexDirection:"row",backgroundColor:"#e7eee9",borderTopWidth:1,borderColor:C.border}}>
              <ReportCell bold width={115} value=""/>
              <ReportCell bold width={200} value="TOTAL"/>
              {weightColumns.map(c => <ReportCell key={c.key} bold width={145}
                value={num(marketLedgerRows.reduce((total, r) => total + Number(r.weights?.[c.key] ?? 0), 0))}/>)}
              <ReportCell bold width={145} value={"$"+money(marketSaleTotal)}/>
              <ReportCell bold width={145} value={"$"+money(marketPaymentTotal)}/>
              <ReportCell bold width={145} value={"$"+money(marketSaleTotal-marketPaymentTotal)}/>
            </View>
          </View>
        </ScrollView>
        <Text style={{color:C.textSecondary,marginTop:7}}>
          Balance is sales less payments. A negative balance means the market has paid in advance or has a credit.
        </Text>
      </>}
    </View>}

    {tab==="presale_report"&&<View style={{backgroundColor:"white",padding:14,borderRadius:8}}>
      <Text style={{fontSize:20,fontWeight:"700",marginBottom:8}}>Pre-Sale Report</Text>
      <JsplSearchCombo label="Customer / Market" selector="crop"
        options={presaleCustomers.map(c=>({id:c.id,label:c.name,active:true}))}
        value={presaleReportCustomer}
        onChange={v=>{setPresaleReportCustomer(v==null?null:Number(v));setPresaleReportContract("");}}
        placeholder="Choose a customer with pre-sales"/>
      {!presaleCustomers.length&&<Text>No pre-sale contracts recorded.</Text>}
      {presaleReportCustomer!==null&&<>
        <Text style={{fontWeight:"700",marginTop:10}}>Contract</Text>
        <Picker selectedValue={presaleReportContract} onValueChange={setPresaleReportContract}>
          <Picker.Item value="" label="Choose a contract"/>
          {presaleReportContracts.map(c=><Picker.Item key={c.presale_id} value={c.presale_id}
            label={c.reference+" · "+c.trace_name+" · "+showDate(c.contract_date)}/>)}
        </Picker>
      </>}
      {selectedPresaleReport&&(()=>{
        const rows=selectedPresaleReport.lines;
        const totals=rows.reduce((t,l)=>({
          contracted:t.contracted+Number(l.contracted), allocated:t.allocated+Number(l.allocated),
          collected:t.collected+Number(l.collected), reserved:t.reserved+Number(l.reserved),
          outstanding:t.outstanding+Number(l.awaiting),
          contractValue:t.contractValue+Number(l.contracted)*Number(l.price),
          soldValue:t.soldValue+Number(l.sold_value)
        }),{contracted:0,allocated:0,collected:0,reserved:0,outstanding:0,contractValue:0,soldValue:0});
        const paymentValue=transactionRows.filter(p=>p.entry_type==="payment"&&Number(p.customer_id)===selectedPresaleReport.customer_id)
          .reduce((v,p)=>v-Number(p.signed_amount||0),0);
        const sameCustomerContracts=presales.filter(p=>p.customer_id===selectedPresaleReport.customer_id).length;
        const status=selectedPresaleReport.status==="cancelled"?"Cancelled":
          totals.outstanding===0&&totals.reserved===0?"Fulfilled":
          totals.allocated>0?"Partially fulfilled":"Open";
        return <>
          <Text style={{fontWeight:"700",fontSize:18,marginTop:10}}>{selectedPresaleReport.reference}</Text>
          <Text>Customer: {selectedPresaleReport.customer_name}</Text>
          <Text>Field: {selectedPresaleReport.trace_name}</Text>
          <Text>Contract Date: {showDate(selectedPresaleReport.contract_date)} · {status}</Text>
          <Button label="Edit Contract" onPress={()=>router.push({
            pathname:"/potato-presale-edit",params:{id:selectedPresaleReport.presale_id}
          })}/>
          <ScrollView horizontal>
            <View>
              <View style={{flexDirection:"row",backgroundColor:"#e7eee9"}}>
                <ReportCell bold width={115} value="Size"/>
                <ReportCell bold width={110} value="Contracted"/>
                <ReportCell bold width={115} value="Allocated"/>
                <ReportCell bold width={110} value="Collected"/>
                <ReportCell bold width={110} value="Reserved"/>
                <ReportCell bold width={120} value="Outstanding"/>
                <ReportCell bold width={110} value="Price"/>
                <ReportCell bold width={125} value="Contract Value"/>
                <ReportCell bold width={125} value="Sold Value"/>
              </View>
              {sizes.filter(([code])=>rows.some(l=>l.size_code===code)).map(([code,name])=>{
                const l=rows.find(r=>r.size_code===code)!;
                return <View key={code} style={{flexDirection:"row",borderBottomWidth:1,borderColor:C.border}}>
                  <ReportCell width={115} value={name}/>
                  <ReportCell width={110} value={num(l.contracted)}/>
                  <ReportCell width={115} value={num(l.allocated)}/>
                  <ReportCell width={110} value={num(l.collected)}/>
                  <ReportCell width={110} value={num(l.reserved)}/>
                  <ReportCell width={120} value={num(l.awaiting)}/>
                  <ReportCell width={110} value={"$"+money(l.price)}/>
                  <ReportCell width={125} value={"$"+money(l.contracted*l.price)}/>
                  <ReportCell width={125} value={"$"+money(l.sold_value)}/>
                </View>;
              })}
              <View style={{flexDirection:"row",backgroundColor:"#e7eee9"}}>
                <ReportCell bold width={115} value="TOTAL"/>
                <ReportCell bold width={110} value={num(totals.contracted)}/>
                <ReportCell bold width={115} value={num(totals.allocated)}/>
                <ReportCell bold width={110} value={num(totals.collected)}/>
                <ReportCell bold width={110} value={num(totals.reserved)}/>
                <ReportCell bold width={120} value={num(totals.outstanding)}/>
                <ReportCell width={110} value=""/>
                <ReportCell bold width={125} value={"$"+money(totals.contractValue)}/>
                <ReportCell bold width={125} value={"$"+money(totals.soldValue)}/>
              </View>
            </View>
          </ScrollView>
          <Text style={{fontWeight:"700",fontSize:17,marginTop:14}}>Financial position</Text>
          <Text>Total contract value: {"$"+money(totals.contractValue)}</Text>
          <Text>Allocated sales value: {"$"+money(totals.soldValue)}</Text>
          <Text>Unallocated contract value: {"$"+money(totals.contractValue-totals.soldValue)}</Text>
          <Text>Customer payments received (all contracts): {"$"+money(paymentValue)}</Text>
          <Text>Customer account balance on allocated sales (all contracts): {"$"+money(
            transactionRows.filter(t=>Number(t.customer_id)===selectedPresaleReport.customer_id)
              .reduce((v,t)=>v+Number(t.signed_amount||0),0))}</Text>
          {sameCustomerContracts>1&&<Text style={{color:C.textSecondary,marginTop:7}}>
            Payments are recorded against the customer, not individual contracts; no payment is attributed twice.
          </Text>}
          <Text style={{color:C.textSecondary,marginTop:7}}>
            Allocated stock is valued as sold at its contracted price. Collection reduces reserved stock, not sales.
          </Text>
        </>;
      })()}
    </View>}

    {tab==="daily"&&<PotatoDailyReport/>}

    {tab==="field"&&<View style={{backgroundColor:"white",padding:8,borderRadius:8}}>
      <View style={{flexDirection:"row",flexWrap:"wrap",gap:8,alignItems:"center",marginBottom:4}}>
        <Text style={{fontSize:17,fontWeight:"700"}}>Potato Field Report</Text>
        <View style={{flex:1,minWidth:210,maxWidth:360,zIndex:4}}>
          <JsplSearchCombo label="Field" selector="trace" hideLabel compactWeb={Platform.OS==="web"}
            options={reportFields.map(f=>({id:f.id,label:f.name,active:true}))}
            value={selectedReportField} onChange={v=>setSelectedReportField(v==null?null:Number(v))}
            placeholder="Choose field with potato receipts"/>
        </View>
        <Pressable accessibilityRole="button" onPress={downloadFieldReportPdf}
          disabled={!selectedRows.length||pdfBusy||Platform.OS!=="web"}
          style={{paddingHorizontal:12,paddingVertical:8,borderRadius:5,backgroundColor:!selectedRows.length||pdfBusy||Platform.OS!=="web"?"#9aa8a0":C.primaryDark}}>
          <Text style={{fontSize:12,fontWeight:"700",color:"white"}}>{pdfBusy?"Generating PDF…":"PDF Report"}</Text>
        </Pressable>
        {Platform.OS!=="web"&&<Text style={{fontSize:11,color:C.textSecondary}}>PDF download available on desktop web.</Text>}
      </View>
      {!!pendingText&&<Text style={{color:C.danger,fontWeight:"700",fontSize:12}}>{pendingText}</Text>}
      {!!stockLines.length&&<View style={{marginBottom:5,gap:1}}>
        <Text style={{fontSize:12,fontWeight:"700"}}>Season stock after dispatches (pockets)</Text>
        {stockLines.map((line,i)=><Text key={i} style={{fontSize:12,...(/\s-\d/.test(line)?{color:C.danger,fontWeight:"700"}:{})}}>{line}</Text>)}
        <Text style={{fontSize:10,color:C.textSecondary}}>All departures included; field stock uses confirmed allocations.</Text>
      </View>}
      {!!selectedRows.length&&<ScrollView horizontal contentContainerStyle={{paddingVertical:2}}>
        <View style={{width:FIELD_REPORT_WIDTH}}>
          <View style={{marginBottom:5}}>
            <View style={{flexDirection:"row",alignItems:"baseline",gap:12,marginBottom:3}}>
              <Text style={{fontSize:16,fontWeight:"700"}}>{fieldReport.name}</Text>
              <Text style={{fontSize:12}}>{num(fieldReport.hectares)} Ha</Text>
            </View>
            <View style={{flexDirection:"row",flexWrap:"wrap",gap:5}}>
              {fieldReport.summary.map(([label,value])=><View key={label} style={{flex:1,minWidth:140,paddingHorizontal:6,paddingVertical:3,backgroundColor:"#f3f6f3",borderRadius:4}}>
                <Text style={{fontSize:11,color:C.textSecondary}}>{label}</Text>
                <Text style={{fontSize:13,fontWeight:"700"}}>{value}</Text>
              </View>)}
            </View>
          </View>
          <View style={{flexDirection:"row",marginBottom:2}}>
            <Text style={{width:FIELD_PROCESSED_WIDTH,fontSize:13,fontWeight:"800",color:C.primaryDark}}>Processed</Text>
            <View style={{width:FIELD_WIDTHS.gap}}/>
            <Text style={{width:FIELD_STOCK_WIDTH,fontSize:13,fontWeight:"800",color:C.primaryDark}}>Stock</Text>
            <View style={{width:FIELD_WIDTHS.gap}}/>
            <Text style={{width:FIELD_SOLD_WIDTH,fontSize:13,fontWeight:"800",color:C.primaryDark}}>Sold</Text>
          </View>
          {fieldReport.table.map((row,i)=><View key={i} style={{flexDirection:"row",borderBottomWidth:row.kind==="header"?2:1,borderColor:C.border}}>
            {row.cells.map((value,j)=><View key={j} style={{flexDirection:"row"}}>
              {(j===4||j===7)&&<View style={{width:FIELD_WIDTHS.gap}}/>}
              <View style={{backgroundColor:row.kind==="waste"?(j<4?"#fae1d3":"#f3f6f3"):row.kind==="total"?"#f3f6f3":undefined}}>
                <FieldCell width={FIELD_COLUMNS[j].width} numeric={FIELD_COLUMNS[j].numeric} bold={row.kind!=="detail"} value={value}/>
              </View>
            </View>)}
          </View>)}
        </View>
      </ScrollView>}
      {selectedReportField!==null&&!selectedRows.length&&<Text>No potato records for this field.</Text>}
    </View>}
  </ScrollView>;
}
