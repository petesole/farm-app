import {useState} from 'react';
import {Text,View} from 'react-native';
import {StockButton as Button,StockDateField,StockField as Field,StockSelect as Select,stockStyles as S} from './StockWorkflowControls';
import type {Action} from './BuyingOrderEditor';
import {FundingFields} from './BuyingFunding';
import {orderCompanyOptions,orderCompany,ordinaryFunding} from '@/utils/buying-desk';
import type {Desk} from '@/utils/buying-desk';
import {dieselCosts} from '@/utils/diesel-buying';
import type {DieselLoad,DieselOrder,DieselPO} from '@/utils/diesel-buying';
import {displayJsplDate,parseJsplDateInput} from '@/utils/jspl-input';
import {stockUUID} from '@/utils/stock-workflow';
const today=()=>new Date().toLocaleDateString('en-GB');
const options=(names:string[])=>names.map(id=>({id,label:id}));
const number=(s:string)=>s.trim()===''?null:Number(s);
const positive=(s:string)=>Number.isFinite(number(s))&&Number(s)>0;
export const dollars=(v:number|null,decimals=2)=>v==null?'Awaiting price':'$'+v.toLocaleString('en-GB',{minimumFractionDigits:decimals,maximumFractionDigits:decimals});
export const litres=(v:number)=>v.toLocaleString('en-GB',{maximumFractionDigits:3})+' L';
type Props={desk:Desk;save:Action;busy:boolean};
export function DieselOrderEditor({desk,save,busy,order}:{order?:DieselOrder}&Props){
 const [id]=useState(()=>order?.id??stockUUID()),[version]=useState(order?.version);
 const [owner,setOwner]=useState(order?.owner??''),[supplier,setSupplier]=useState(order?String(order.supplier_id):'');
 const [day,setDay]=useState(order?displayJsplDate(order.day):today),[qty,setQty]=useState(String(order?.litres??'')),[rate,setRate]=useState(String(order?.rate??''));
 const [funding,setFunding]=useState({finance_aid:!!order?.funded,requisition_no:order?.paper??null});
 const suppliers=desk.diesel!.suppliers;
 const valid=!!owner&&!!supplier&&!!parseJsplDateInput(day)&&positive(qty)&&(funding.finance_aid||!rate||positive(rate));
 function submit(send:boolean){void save('diesel_order',{id,version,owner,supplier:Number(supplier),date:parseJsplDateInput(day),litres:Number(qty),
  rate:funding.finance_aid?null:number(rate),funded:funding.finance_aid,paper:funding.requisition_no,submit:send},send?'Diesel BO sent for authorisation.':'Diesel direct order saved.');}
 return <><View style={S.row}><Select label="Order for" options={orderCompanyOptions(desk.owners)} value={owner} onChange={v=>{setOwner(String(v??''));if(v!=='JS')setFunding(ordinaryFunding);}}/>
 <StockDateField label="Request date" value={day} onChange={setDay}/></View>
 {owner==='JS'&&<FundingFields value={funding} onChange={v=>{setFunding(v);if(v.finance_aid&&!supplier){const aid=suppliers.find(s=>/^fina[n]?ceaid$/i.test(s.label.replace(/\s/g,'')));if(aid)setSupplier(aid.id);}}}/>}
 <View style={S.row}><Select label="Diesel invoice supplier" options={suppliers} value={supplier} onChange={v=>setSupplier(String(v??''))}/>
 <Field label="Diesel requested (L)" numeric value={qty} onChange={setQty}/>{!funding.finance_aid&&<Field label="Quoted price per litre ($, optional)" numeric value={rate} onChange={setRate}/>}</View>
 {funding.finance_aid&&<Text style={S.muted}>Diesel price is confirmed when the Finance Aid invoice arrives.</Text>}
 <View style={S.row}><Button title="Save draft" disabled={busy||!valid} onPress={()=>submit(false)}/><Button title="Send to Admin" disabled={busy||!valid} onPress={()=>submit(true)}/></View></>;
}
export function DieselIssue({order,save,busy}:{order:DieselOrder;save:Action;busy:boolean}){
 const [version]=useState(order.version),[qty,setQty]=useState(String(order.available)),[day,setDay]=useState(today);
 const [pay,setPay]=useState(order.funded?'Finance Aid':'Cash'),[paper,setPaper]=useState(order.paper??''),[transport,setTransport]=useState('');
 return <><Text style={S.title}>BO-{order.number} · {orderCompany(order.owner)} · {order.supplier}</Text><Text>Available to order {litres(order.available)}</Text>
 <View style={S.row}><StockDateField label="PO date" value={day} onChange={setDay}/><Field label="PO quantity (L)" numeric value={qty} onChange={setQty}/>
 <Select label="Payment on PO" options={options(order.owner==='JS'?['Cash','Finance Aid']:['Cash'])} value={pay} disabled={order.issued} onChange={v=>setPay(String(v??''))}/>
 <Select label="Transport" options={options(['Separate transport invoice','Included in diesel price'])} value={transport} onChange={v=>setTransport(String(v??''))}/></View>
 {pay==='Finance Aid'&&(order.paper?<Text>Finance Aid requisition {order.paper}</Text>:<Field label="Finance Aid requisition number" value={paper} onChange={setPaper}/>)}
 <Button title="Issue supplier PO" disabled={busy||!pay||!transport||!positive(qty)||Number(qty)>order.available||!parseJsplDateInput(day)||pay==='Finance Aid'&&!paper.trim()}
 onPress={()=>void save('diesel_issue',{bo:order.id,version,litres:Number(qty),date:parseJsplDateInput(day),payment:pay,paper:paper.trim(),separate:transport==='Separate transport invoice'},'Diesel PO issued.')}/></>;
}
export function DieselAccept({desk,po,order,save,busy}:{po:DieselPO;order:DieselOrder}&Props){
 const [day,setDay]=useState(today),[note,setNote]=useState(''),[qty,setQty]=useState(''),[dip,setDip]=useState(''),[carrier,setCarrier]=useState(''),[charge,setCharge]=useState('');
 const due=po.litres-po.received-po.released,over=Number(qty)>due,valid=positive(qty)&&positive(dip)&&Number(dip)<=Number(qty);
 const [reason,setReason]=useState('');
 const pending=desk.diesel_differences?.find(d=>d.po===po.id);
 if(pending)return <><Text style={S.title}>PO-{po.id} · Diesel delivery discrepancy</Text><Text>Note {pending.delivery.ref} · {pending.delivery.date} · {litres(pending.outstanding)} L outstanding · {litres(pending.delivery.litres)} L on tanker note · {litres(pending.delivery.dip)} L measured.</Text>
 <Text style={S.error}>{litres(pending.delivery.litres-pending.outstanding)} L above the order. Fuel posting awaits a decision.</Text>
 <Field label="Additional order authorisation reference or decline reason" value={reason} onChange={setReason}/>
 <View style={S.row}>{[['approve_diesel_difference','Approve additional litres and post delivery'],['decline_diesel_difference','Decline excess delivery']].map(([cmd,title])=><Button key={cmd} title={title} disabled={busy||reason.trim().length<3} onPress={()=>void save(cmd,{po:po.id,discrepancy:pending.id,reason},cmd==='approve_diesel_difference'?'Approved delivery posted to Diesel Received.':'Discrepancy declined. Record the quantity actually accepted.')}/>)}</View></>;
 return <><Text style={S.title}>PO-{po.id} · {order.supplier}</Text><Text>{litres(due)} outstanding · {order.funded?'Finance Aid · '+order.paper:'Cash'}</Text>
 <View style={S.row}><StockDateField label="Delivery date" value={day} onChange={setDay}/><Field label="Delivery note number" value={note} onChange={setNote}/>
 <Field numeric label="Tanker note (L)" value={qty} onChange={setQty}/><Field numeric label="Dip received (L)" value={dip} onChange={setDip}/></View>
 {po.separate&&<View style={S.row}><Select label="Transport invoice supplier" options={desk.diesel!.suppliers} value={carrier} onChange={v=>setCarrier(String(v??''))}/><Field numeric label="Agreed transport for this load ($)" value={charge} onChange={setCharge}/></View>}
 {over&&<Text style={S.error}>{litres(Number(qty)-due)} L above the order. Record the discrepancy for approval.</Text>}
 {!over&&valid&&<Text>{litres(Number(qty)-Number(dip))} delivery loss · {litres(due-Number(qty))} still due on PO · {litres(Number(dip))} to Diesel Received</Text>}
 <Button title={over?'Record delivery discrepancy':'Accept delivery'} disabled={busy||!valid||!parseJsplDateInput(day)||!note.trim()||po.separate&&(!carrier||number(charge)==null||!Number.isFinite(Number(charge))||Number(charge)<0)}
 onPress={()=>void save(over?'record_diesel_difference':'diesel_accept',{po:po.id,date:parseJsplDateInput(day),ref:note.trim(),litres:Number(qty),dip:Number(dip),haulier:po.separate?Number(carrier):null,freight:po.separate?Number(charge):0},over?'Discrepancy recorded. Reopen the diesel PO under Receiving to resolve it.':'Delivery accepted and added to Diesel Received.')}/></>;
}
export function DieselInvoice({load,kind,save,busy}:{load:DieselLoad;kind:'diesel'|'transport';save:Action;busy:boolean}){
 const costs=dieselCosts(load),transport=kind==='transport';
 const [ref,setRef]=useState(''),[day,setDay]=useState(today),[type,setType]=useState(''),[total,setTotal]=useState(()=>String((transport?costs.freight:costs.diesel)?.toFixed(2)??''));
 return <><Text style={S.title}>{transport?load.carrier:load.supplier} · {transport?'Transport':'Diesel'} invoice</Text>
 <Text>Fuel GRV-{load.receipt} · {load.note} · PO-{load.po} · {litres(load.tanker)} billed · {litres(load.dip)} received</Text>
 <View style={S.row}><Field label="Invoice number" value={ref} onChange={setRef}/><StockDateField label="Invoice date" value={day} onChange={setDay}/>
 <Select label="Invoice type" options={options(['Tax Invoice with VAT','Tax Invoice without VAT','Basic Invoice'])} value={type} onChange={v=>setType(String(v??''))}/><Field numeric label="Invoice total ($)" value={total} onChange={setTotal}/></View>
 {!transport&&positive(total)&&<Text>{dollars(Number(total)/load.tanker,4)} per tanker litre</Text>}
 <Button title="Match invoice" disabled={busy||!ref.trim()||!parseJsplDateInput(day)||!type||!positive(total)} onPress={()=>void save('diesel_invoice',{receipt:load.receipt,kind,ref:ref.trim(),date:parseJsplDateInput(day),type,amount:Number(total)},'Invoice matched to fuel GRV-'+load.receipt+'.')}/></>;
}
