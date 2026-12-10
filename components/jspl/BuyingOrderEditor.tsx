import {useState} from 'react';
import {Pressable,Text,View} from 'react-native';
import {StockButton as Button,StockDateField,StockField as Field,StockSelect as Select,stockStyles as S} from './StockWorkflowControls';
import {StockLineTable} from './StockLineTable';
import {FundingFields} from './BuyingFunding';
import {BuyingLine,Desk,JobNote,stockHint,ServiceOrder,orderCompany,orderCompanyOptions,ordinaryFunding} from '@/utils/buying-desk';
import {stockUUID} from '@/utils/stock-workflow';
import {displayJsplDate,parseJsplDateInput} from '@/utils/jspl-input';

export type Action=(command:string,payload:Record<string,unknown>,success:string)=>Promise<boolean>;
export const today=()=>new Date().toLocaleDateString('en-GB');
const blank=()=>({key:stockUUID(),code:'',qty:'',price:''});
export function DirectEditor({desk,rows,save,busy,source='buying'}:{source?:'stock'|'buying';desk:Desk;rows:BuyingLine[];save:Action;busy:boolean}){
  const first=rows[0];
  const [version]=useState(first?.version??null);
  const [id]=useState(()=>first?.id??stockUUID());
  const [owner,setOwner]=useState(first?.owner??'');
  const [funding,setFunding]=useState({finance_aid:!!first?.finance_aid,requisition_no:first?.requisition_no??null});
  const [supplier,setSupplier]=useState(first?.supplier??'');
  const [date,setDate]=useState(first?displayJsplDate(first.date):today());
  const [lines,setLines]=useState(()=>rows.length?rows.map(r=>({key:String(r.position),code:r.line.item_code,qty:String(r.authorised),price:r.price==null?'':String(r.price)})):[blank()]);
  function change(key:string,patch:Partial<ReturnType<typeof blank>>){setLines(old=>old.map(l=>l.key===key?{...l,...patch}:l));}
  const stockCodes=new Set(desk.stock_order_codes??[]);
  const originalCodes=new Set(rows.map(r=>r.line.item_code));
  const options=desk.items.filter(i=>source==='stock'?stockCodes.has(i.id):!stockCodes.has(i.id)||originalCodes.has(i.id));
  const valid=!!owner&&!!parseJsplDateInput(date)&&lines.length>0&&lines.every(l=>options.some(i=>i.id===l.code)&&Number(l.qty)>0&&(!l.price||((supplier||funding.finance_aid)&&Number.isFinite(Number(l.price))&&Number(l.price)>=0)));
  function submit(send:boolean){void save(source==='stock'?'stock_direct':'buying_direct',{id,version,owner,funding,supplier:supplier||null,date:parseJsplDateInput(date),submit:send,lines:lines.map(l=>({item_code:l.code,quantity:Number(l.qty),unit_price:l.price.trim()?Number(l.price):null}))},send?'Direct Order sent for BO authorisation.':'Direct Order saved.');}
  return <><View style={S.row}><Select label="Order for" options={orderCompanyOptions(desk.owners)} value={owner} onChange={v=>{setOwner(String(v??''));if(v!=='JS')setFunding(ordinaryFunding);}}/><Select label={funding.finance_aid?'Supplying merchant (if known)':'Supplier'} options={desk.suppliers} value={supplier} onChange={v=>setSupplier(String(v??''))}/><StockDateField label="Request date" value={date} onChange={setDate}/></View>
  {owner==='JS'&&<FundingFields value={funding} onChange={setFunding}/>}
  <StockLineTable fit columns={[{label:'Stock input',width:290,grow:1},{label:'Quantity',width:130},{label:'Unit price',width:150},{label:'',width:115}]} rows={lines.map(l=>({key:l.key,cells:[
    <Select hideLabel label="Stock input" options={options.filter(o=>o.id===l.code||!lines.some(x=>x.code===o.id))} value={l.code} onChange={v=>change(l.key,{code:String(v??'')})}/>,
    <Field hideLabel label="Quantity" numeric value={l.qty} onChange={qty=>change(l.key,{qty})}/>,
    <Field hideLabel label="Unit price" numeric value={l.price} onChange={price=>change(l.key,{price})}/>,
    <Button title="Remove" disabled={busy} onPress={()=>setLines(old=>old.filter(x=>x.key!==l.key))}/>]}))}/>
  <View style={S.row}><Button title="+ Add line" disabled={busy||lines.length>=30} onPress={()=>setLines(old=>[...old,blank()])}/><Button title="Save draft" disabled={busy||!valid} onPress={()=>submit(false)}/><Button title="Send to Admin" disabled={busy||!valid||(!supplier&&!funding.finance_aid)||lines.some(l=>!l.price.trim())} onPress={()=>submit(true)}/></View></>;
}

export function IssueEditor({desk,first,save,busy}:{desk:Desk;first:BuyingLine;save:Action;busy:boolean}){
 const lines=desk.bos.filter(r=>r.line?.kind!=='diesel'&&r.line?.kind!=='service'&&r.supplier===first.supplier&&r.owner===first.owner&&r.origin===first.origin&&!!r.finance_aid===!!first.finance_aid&&r.status==='approved'&&r.available>0);
 const financedInputs=first.finance_aid&&first.origin==='direct';
 const [merchant,setMerchant]=useState(first.supplier??'');
 const [quantities,setQuantities]=useState<Record<string,string>>(()=>Object.fromEntries(lines.filter(r=>r.id===first.id).map(r=>[r.id+'/'+r.position,String(r.available)])));
 const [basis,setBasis]=useState(first.finance_aid?'Account':''),[terms,setTerms]=useState(first.finance_aid?'Finance Aid growing account':''),[contract,setContract]=useState('');
 const [date,setDate]=useState(today);
 const key=(r:BuyingLine)=>r.id+'/'+r.position;
 const selected=lines.filter(r=>key(r) in quantities);
 const common=(xs:string[])=>xs.map(id=>({id,label:id}));
 const valid=(!financedInputs||!!merchant)&&selected.length>0&&selected.every(r=>(!r.finance_aid||!!r.requisition_no)&&Number(quantities[key(r)])>0&&Number(quantities[key(r)])<=r.available)&&parseJsplDateInput(date)&&basis&&(basis!=='Account'||terms.trim())&&(first.origin!=='direct'||!financedInputs||!!contract);
 return <><Text style={S.title}>{first.supplier} · {orderCompany(first.owner)}</Text>
 <StockLineTable fit columns={[{label:'Select',width:76},{label:'BO / Job Card',width:155},{label:'Asset / trace',width:165},{label:'Item',width:240,grow:1},{label:'Available',width:92},{label:'Unit price',width:105},{label:'Qty on PO',width:138}]} rows={lines.map(r=>{const id=key(r),checked=id in quantities;return {key:id,cells:[
  <Pressable accessibilityRole="checkbox" accessibilityLabel={'Order '+r.item} accessibilityState={{checked}} onPress={()=>setQuantities(old=>{const next={...old};if(checked)delete next[id];else next[id]=String(r.available);return next;})}><Text style={S.title}>{checked?'☑':'☐'}</Text></Pressable>,
  <Text>BO-{r.number}{r.job_number?' / JC-'+r.job_number:''}{r.finance_aid?' · Requisition '+(r.requisition_no??'needed on BO'):''}</Text>,<Text>{r.destination}</Text>,<View><Text>{r.item}</Text>{!!stockHint(desk.availability,r.line.item_code,r.owner)&&<Text style={S.muted}>{stockHint(desk.availability,r.line.item_code,r.owner)}</Text>}</View>,<Text>{r.available}</Text>,<Text>{Number(r.price).toFixed(2)}</Text>,
  checked?<Field hideLabel numeric label={'PO quantity for '+r.item} value={quantities[id]} onChange={v=>setQuantities(old=>({...old,[id]:v}))}/>:null]};})}/>
 <View style={S.row}>{financedInputs&&<Select label="Supplying merchant for this PO" options={desk.suppliers} value={merchant||null} onChange={v=>setMerchant(String(v??''))}/>}
 <StockDateField label="PO date" value={date} onChange={setDate}/></View>
 <View style={S.row}><Select label="Payment basis" disabled={!!first.finance_aid} options={common(first.finance_aid?['Account']:['Cash','Transfer','Account'])} value={basis} onChange={v=>setBasis(String(v??''))}/>{basis==='Account'&&<Field label="Payment terms" value={terms} onChange={setTerms}/>}{first.origin==='direct'&&<Select label="Contract" options={desk.contracts} value={contract} onChange={v=>setContract(String(v??''))}/>}</View>
 <Text style={S.title}>PO total {selected.reduce((n,r)=>n+Number(quantities[key(r)]||0)*Number(r.price),0).toFixed(2)}</Text>
 <Button title="Issue supplier PO" disabled={busy||!valid} onPress={()=>void save('issue_po',{date:parseJsplDateInput(date),basis,terms:terms.trim(),...(financedInputs?{collection_supplier:merchant}:{}),contract:contract||null,lines:selected.map(r=>({bo:r.id,position:r.position,quantity:Number(quantities[key(r)])}))},'Supplier PO issued and available to print.')}/></>;
}
export function MatchJobNotes({desk,first,save,busy}:{desk:Desk;first:JobNote;save:Action;busy:boolean}){
 const [invoice,setInvoice]=useState(''),[date,setDate]=useState(today);
 const [values,setValues]=useState<Record<string,{quantity:string;price:string}>>({});
 const rows=desk.job_notes.filter(n=>n.supplier===first.supplier&&n.owner===first.owner);
 const key=(r:JobNote)=>r.receipt+'/'+r.line;
 const chosen=rows.filter(r=>values[key(r)]);
 const amount=(r:JobNote)=>values[key(r)];
 const valid=chosen.length&&invoice.trim()&&parseJsplDateInput(date)&&chosen.every(r=>Number(amount(r).quantity)>0&&Number(amount(r).quantity)<=r.available&&amount(r).price.trim()!==''&&Number(amount(r).price)>=0);
 return <><Text style={S.title}>{first.supplier} · {orderCompany(first.owner)}</Text><View style={S.row}><Field label="Supplier invoice number" value={invoice} onChange={setInvoice}/><StockDateField label="Invoice date" value={date} onChange={setDate}/></View>
 <StockLineTable fit columns={[{label:'Match',width:72},{label:'Delivery note',width:145},{label:'Job Card / asset',width:190},{label:'Item',width:215,grow:1},{label:'Outstanding',width:110},{label:'Invoice qty',width:130},{label:'Unit price',width:130}]} rows={rows.map(r=>{
  const k=key(r),v=values[k];
  return {key:k,cells:[<Pressable accessibilityRole="checkbox" accessibilityLabel={'Match '+r.item} accessibilityState={{checked:!!v}} onPress={()=>setValues(old=>{const n={...old};if(v)delete n[k];else n[k]={quantity:String(r.available),price:String(r.price)};return n;})}><Text style={S.title}>{v?'☑':'☐'}</Text></Pressable>,<Text>{r.note}</Text>,<Text>JC-{r.job_number} · {r.destination}</Text>,<Text>{r.item}</Text>,<Text>{r.available}</Text>,v?<Field hideLabel label="Invoice quantity" numeric value={v.quantity} onChange={quantity=>setValues(old=>({...old,[k]:{...old[k],quantity}}))}/>:null,v?<Field hideLabel label="Invoice unit price" numeric value={v.price} onChange={price=>setValues(old=>({...old,[k]:{...old[k],price}}))}/>:null]};})}/>
 <Button title="Post supplier invoice" disabled={busy||!valid} onPress={()=>void save('job_note_invoice',{invoice:invoice.trim(),date:parseJsplDateInput(date),lines:chosen.map(r=>({receipt:r.receipt,line:r.line,quantity:Number(amount(r).quantity),price:Number(amount(r).price)}))},'Supplier invoice matched to the delivery note.')}/></>;
}

export function ServiceEditor({desk,bo,save,busy}:{desk:Desk;bo?:BuyingLine;save:Action;busy:boolean}){
 const current=desk.services?.find(s=>s.bo===bo?.id);
 const [id]=useState(()=>bo?.id??stockUUID()),[owner,setOwner]=useState(bo?.owner??''),[supplier,setSupplier]=useState(bo?.supplier??'');
 const [description,setDescription]=useState(current?.item??''),[reference,setReference]=useState(current?.reference??''),[period,setPeriod]=useState(current?.period??'');
 const [amount,setAmount]=useState(current?String(current.amount):''),[date,setDate]=useState(today);
 return <><View style={S.row}><Select label="Order for" options={orderCompanyOptions(desk.owners)} value={owner} onChange={v=>setOwner(String(v??''))}/>
 <Select label="Payee / supplier" options={desk.suppliers} value={supplier} onChange={v=>setSupplier(String(v??''))}/><StockDateField label="Request date" value={date} onChange={setDate}/></View>
 <Field label="Payment description" value={description} onChange={setDescription}/><View style={S.row}><Field label="Account or membership reference" value={reference} onChange={setReference}/>
 <Field label="Period or statement number" value={period} onChange={setPeriod}/><Field numeric label="Amount (USD)" value={amount} onChange={setAmount}/></View>
 <Button title="Send payment for authorisation" disabled={busy||!owner||!supplier||!description.trim()||!reference.trim()||!period.trim()||!parseJsplDateInput(date)||!/^\d+(\.\d{1,2})?$/.test(amount)||Number(amount)<=0}
 onPress={()=>void save('service_request',{id,version:bo?.version,owner,supplier,description,reference,period,date:parseJsplDateInput(date),amount},'Service payment sent for BO authorisation.')}/></>;
}
export function IssueService({service,save,busy}:{service:ServiceOrder;save:Action;busy:boolean}){
 const [date,setDate]=useState(today);
 return <><Text style={S.title}>{service.supplier} · {service.item}</Text><Text>{service.reference} · {service.period} · Cash USD {Number(service.amount).toFixed(2)}</Text>
 <StockDateField label="PO date" value={date} onChange={setDate}/><Button title="Issue cash PO" disabled={busy||!parseJsplDateInput(date)} onPress={()=>void save('issue_service',{bo:service.bo,date:parseJsplDateInput(date)},'Cash PO issued.')}/></>;
}
