import {useEffect,useState} from 'react';
import {Text,View} from 'react-native';
import {StockReport} from './StockReport';
import {StockButton as Button,StockDateField,StockField as Field,StockSelect as Select,stockStyles as S} from './StockWorkflowControls';
import {CashAccount,CashCommand,CashDesk,CashTarget,CashPayment,money,targetKey,todayCash,validCash} from '@/utils/cash-reconciliation';
import {displayJsplDate,parseJsplDateInput} from '@/utils/jspl-input';
import {supabase} from '@/supabase';
import {ReportColumn} from '@/utils/stock-report';

export type CashSave=(cmd:CashCommand,payload:Record<string,unknown>)=>Promise<boolean>;
type Props={desk:CashDesk;accounts:CashAccount[];busy:boolean;save:CashSave};
const label=(t:CashTarget)=>t.kind==='labour'?'Labour request':t.kind==='invoice'?'Invoice':'Delivery note';
function fits(p:CashPayment,t:CashTarget){
  return p.remaining>0&&(!t.currency||p.currency===t.currency)&&(t.kind==='labour'||p.quick||p.counterparty.toLowerCase()===t.party.toLowerCase());
}
function LabourLines({id}:{id:string}){
  const [rows,setRows]=useState<{tracecode_name:string;activity_name:string;labour_date:string;total_cost:number}[]>([]);
  const [error,setError]=useState('');
  useEffect(()=>{let live=true;setRows([]);setError('');
    void supabase.rpc('labour_payment_read',{p_mode:'admin'}).then(({data,error})=>{
      if(!live)return;if(error)setError(error.message);else setRows(data?.requests?.find((r:{id:string})=>r.id===id)?.lines??[]);
    });return()=>{live=false;};},[id]);
  return <>{error?<Text style={S.error}>{error}</Text>:null}{rows.map((r,i)=><Text key={i}>{displayJsplDate(r.labour_date)} · {r.tracecode_name} · {r.activity_name} · USD {money(r.total_cost)}</Text>)}</>;
}
export function CashMatch({desk,accounts,busy,save,payment:fixedPayment,target:fixedTarget,close}:Props&{payment?:CashPayment;target?:CashTarget;close:()=>void}){
  const [selection,setSelection]=useState(''),[entry,setEntry]=useState(''),[action,setAction]=useState<'link'|'pay'>('link');
  const [amount,setAmount]=useState(''),[date,setDate]=useState(todayCash),[account,setAccount]=useState(''),[payee,setPayee]=useState(''),[description,setDescription]=useState(''),[ref,setRef]=useState('');
  const target=fixedTarget??desk.targets.find(t=>targetKey(t)===selection);
  const expense=selection==='expense',payment=fixedPayment??desk.payments.find(p=>p.id===entry);
  const payments=target?desk.payments.filter(p=>fits(p,target)):[];
  const choices=accounts.filter(a=>a.active&&(!target?.currency||a.currency===target.currency));
  const cashAccount=account||(choices.length===1?choices[0].id:'');
  const limit=Math.min(target?.remaining??Infinity,action==='link'?(payment?.remaining??0):Infinity);
  const valid=!busy&&validCash(amount)&&Number(amount)<=limit&&(target||expense)&&
    (action==='link'?!!payment:!!cashAccount&&!!parseJsplDateInput(date)&&(target?.kind!=='labour'||!!payee.trim()))&&(!expense||!!payee.trim()&&!!description.trim());
  const changeTarget=(key:string)=>{setSelection(key);const next=desk.targets.find(t=>targetKey(t)===key);setAmount(fixedPayment?String(Math.min(fixedPayment.remaining,next?.remaining??Infinity)):'');};
  const changeMode=(mode:'link'|'pay')=>{setAction(mode);setAmount(mode==='pay'&&target?String(target.remaining):'');setEntry('');};
  const submit=async()=>{
    if(!valid)return;
    const ok=await save(action,{target_kind:target?.kind??'expense',source:target?.source,amount:amount.trim(),
      ...(action==='link'?{entry:payment!.id}:{account:cashAccount,date:parseJsplDateInput(date)}),
      ...(payee.trim()?{payee:payee.trim()}:{}),...(description.trim()?{description:description.trim()}:{}),...(ref.trim()?{reference:ref.trim()}:{})});
    if(ok)close();
  };
  return <View style={S.card}>
    <Text style={S.title}>{fixedTarget?fixedTarget.reference:fixedPayment?.reference}</Text>
    {fixedPayment&&<><Text>{displayJsplDate(fixedPayment.entry_date)} · {fixedPayment.narrative} · {fixedPayment.currency} {money(fixedPayment.remaining)} available to link</Text>
      <Select label="Apply payment to" value={selection||null} options={[...desk.targets.filter(t=>t.remaining>0&&fits(fixedPayment,t)).map(t=>({id:targetKey(t),label:label(t)+' · '+t.reference+' · '+t.party+' · '+money(t.remaining)})),{id:'expense',label:'Expense without an invoice'}]} onChange={v=>changeTarget(String(v??''))}/></>}
    {target&&<><Text>{target.party} · {displayJsplDate(target.date)} · Total {money(target.total)} · Outstanding {money(target.remaining)} {target.currency??''}</Text>
      {target.kind==='labour'&&target.remaining>0&&<LabourLines id={target.source}/>}
      {target.history.map((h,i)=><Text key={i}>{displayJsplDate(h.date)} · {h.reference} · {money(h.amount)} applied</Text>)}</>}
    {(expense||!!target&&target.remaining>0)&&<>
      {!fixedPayment&&<View style={S.row}><Button title="Link existing payment" disabled={busy||action==='link'} onPress={()=>changeMode('link')}/><Button title="Make payment" disabled={busy||action==='pay'} onPress={()=>changeMode('pay')}/></View>}
      {action==='link'&&!fixedPayment&&<><Select label="Existing cash payment" value={entry||null} options={payments.map(p=>({id:p.id,label:p.reference+' · '+displayJsplDate(p.entry_date)+' · '+p.narrative+' · '+p.currency+' '+money(p.remaining)}))}
        onChange={v=>{setEntry(String(v??''));const p=payments.find(p=>p.id===v);setAmount(p&&target?String(Math.min(p.remaining,target.remaining)):'');}}/>
        {!payments.length&&<Text style={S.muted}>No cash payment is available to link.</Text>}</>}
      {action==='pay'&&<View style={S.row}><Select label="Cash account" value={cashAccount||null} options={choices.map(a=>({id:a.id,label:a.name+' · '+a.currency}))} onChange={v=>setAccount(String(v??''))}/>
        <StockDateField label="Actual payment date" value={date} onChange={setDate}/></View>}
      <View style={S.row}><Field label={action==='link'?'Amount to apply':'Amount to pay'} value={amount} numeric onChange={setAmount}/>
        {(expense||action==='pay'&&target?.kind==='labour')&&<Field label="Payee" value={payee} onChange={setPayee}/>}
        {(expense||action==='pay')&&<Field label="Receipt or payment reference (optional)" value={ref} onChange={setRef}/>}</View>
      {expense&&<Field label="Expense description" value={description} onChange={setDescription}/>}
      <Button title={action==='link'?'Confirm payment link':'Confirm cash out'} disabled={!valid} onPress={()=>void submit()}/>
    </>}
    <Button title="Close details" disabled={busy} onPress={close}/>
  </View>;
}
export function CashTargetList({kind,...props}:Props&{kind:'labour'|'supplier'}){
  const [opened,setOpened]=useState(''),[scope,setScope]=useState('outstanding');
  const rows=props.desk.targets.filter(t=>(kind==='labour'?t.kind==='labour':t.kind!=='labour')&&(scope==='all'||(scope==='outstanding'?t.remaining>0:t.remaining<=0)));
  const selected=props.desk.targets.find(t=>targetKey(t)===opened);
  const cols:ReportColumn<CashTarget>[]=[
    {key:'reference',title:'Reference',value:t=>t.reference,onPress:t=>setOpened(targetKey(t)),exportValue:true,width:170},
    ...(kind==='supplier'?[{key:'supplier',title:'Supplier',value:(t:CashTarget)=>t.party,width:220},{key:'type',title:'Document',value:label},{key:'requisitions',title:'Finance Aid requisition',value:(t:CashTarget)=>t.requisitions?.join(', ')??'',width:190}]:[]),
    {key:'date',title:kind==='labour'?'Work date':'Document date',value:t=>t.date},{key:'currency',title:'Currency',value:t=>t.currency??'Unassigned',width:110},
    {key:'total',title:'Amount',value:t=>money(t.total)},{key:'remaining',title:'Outstanding',value:t=>money(t.remaining)},
    {key:'refs',title:'Payment references',value:t=>t.history.map(h=>h.reference).join(', '),width:220}];
  return <>{selected&&<CashMatch key={opened} {...props} target={selected} close={()=>setOpened('')}/>}
    <View style={{width:250}}><Select label="Show" value={scope} options={[{id:'outstanding',label:'Outstanding'},{id:'paid',label:'Paid'},{id:'all',label:'All'}]} onChange={v=>{setScope(String(v??'outstanding'));setOpened('');}}/></View>
    <StockReport compact title={kind==='labour'?'Labour Payments':'Supplier Invoices and Delivery Notes'} primaryFilter={kind==='supplier'?'supplier':undefined} rows={rows} columns={cols}/>
  </>;
}
