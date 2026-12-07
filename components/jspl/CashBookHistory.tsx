import {useState, type ReactNode} from 'react';
import {Text,View} from 'react-native';
import {displayJsplDate,parseJsplDateInput} from '@/utils/jspl-input';
import {StockButton,StockDateField,StockSelect,stockStyles as styles} from './StockWorkflowControls';

import {StockReport} from './StockReport';
import {CreditSettlement} from './CreditSettlement';
import {StockField} from './StockWorkflowControls';
import {RefundLink,CashAllocation,CashPayment,TripCash,money} from '@/utils/cash-reconciliation';

export type CashEntry={id:string;entry_number:number;kind:string;currency:string;amount:string;account_id:string;destination_id?:string;entry_date:string;created_at:string;
  reference:string;narrative:string;counterparty?:string;status:'draft'|'confirmed'|'voided';reversal_of?:string;reversed:boolean;trip_cash:boolean};
export type QuickNote={id:string;note_number:number;note_date:string;description:string;created_at:string;entry_id:string|null;matched_reference:string|null;reconciled:boolean};
export type CashBalance={currency:string;balance:string};
type Props={entries:CashEntry[];notes:QuickNote[];balances:CashBalance[];busy:boolean;accountName:(id:string)=>string;
  refunds:RefundLink[];unlinkRefund:(id:string,reason:string)=>Promise<boolean>;
  tripCash:TripCash[];payments:CashPayment[];links:CashAllocation[];reconcile:(id:string)=>void;
  actions:(entry:CashEntry)=>ReactNode;match:(note:QuickNote,entryId:string)=>void};

export function CashBookHistory({entries,notes,balances,busy,accountName,actions,match,payments,tripCash,links,reconcile,refunds,unlinkRefund}:Props){
  const [creditId,setCreditId]=useState(''),[correction,setCorrection]=useState(''),[reason,setReason]=useState('');
  const [from,setFrom]=useState(''),[to,setTo]=useState('');
  const [selected,setSelected]=useState<string|null>(null),[matchId,setMatchId]=useState('');
  const start=from.trim()?parseJsplDateInput(from):null,end=to.trim()?parseJsplDateInput(to):null;
  const invalid=(!!from.trim()&&!start)||(!!to.trim()&&!end)||!!(start&&end&&start>end);
  const rows=[
    ...entries.map(entry=>({key:'entry-'+entry.id,number:Number(entry.entry_number),date:entry.entry_date,time:entry.created_at,entry,note:null})),
    ...notes.map(note=>({key:'note-'+note.id,number:Number(note.note_number),date:note.note_date,time:note.created_at,entry:null,note})),
  ].filter(row=>(!start||row.date>=start)&&(!end||row.date<=end))
    .sort((a,b)=>b.date.localeCompare(a.date)||(b.time??'').localeCompare(a.time??'')||b.number-a.number);
  const eligible=entries.filter(e=>e.status==='confirmed'&&!e.reversal_of&&!e.reversed&&['payment','receipt'].includes(e.kind));
  const current=rows.find(r=>r.key===selected),entry=current?.entry,note=current?.note;
  const payment=payments.find(p=>p.id===entry?.id);
  const payById=new Map(payments.map(p=>[p.id,p]));
  type Row=typeof rows[number];
  const status=(r:Row)=>{
    if(!r.entry)return r.note?.reconciled?'Reconciled':'Legacy note';
    const e=r.entry,p=payById.get(e.id);
    if(e.reversed)return 'Reversed';if(e.reversal_of)return 'Reversal';
    if(p&&(p.quick||p.remaining<p.amount))return p.remaining<=0?'Reconciled':p.remaining<p.amount?'Partly reconciled':'To reconcile';
    return e.status;
  };
  const movement=(r:Row,kind:'payment'|'receipt')=>{
    const e=r.entry;if(!e||e.kind==='transfer'||e.status!=='confirmed')return '';
    return (e.reversal_of?(e.kind==='payment'?'receipt':'payment'):e.kind)===kind?Number(e.amount).toFixed(2):'';
  };
  return <>
    <View style={styles.card}><Text style={styles.title}>Current balance</Text>
      {balances.length?balances.map(b=><Text key={b.currency} style={styles.text}>{b.currency} {b.balance}</Text>):<Text style={styles.muted}>No cash account balance recorded.</Text>}
    </View>
    <View style={[styles.row,{alignItems:'flex-start',flexWrap:'nowrap'}]}>
      <View style={{flex:1,minWidth:0}}><StockDateField label="Date from" value={from} onChange={v=>{setFrom(v);setSelected(null);}}/></View>
      <View style={{flex:1,minWidth:0}}><StockDateField label="Date to" value={to} onChange={v=>{setTo(v);setSelected(null);}}/></View>
    </View>
    {invalid?<Text style={styles.error}>{start&&end&&start>end?'Date from must be on or before Date to.':'Enter a valid date or leave the filter blank.'}</Text>:null}
    {!invalid&&<StockReport compact decimals={2} measures={['in','out']} groupKey="currency" title="Cash Book transactions" rows={rows} columns={[
      {key:'date',title:'Date',value:r=>r.date,width:115},
      {key:'reference',title:'Reference',value:r=>r.entry?.reference??('Quick Cash note '+r.note!.note_number),onPress:r=>{setSelected(r.key);setMatchId('');setCorrection('');setReason('');setCreditId('');},exportValue:true,width:155},
      {key:'account',title:'Cash account',value:r=>r.entry?accountName(r.entry.account_id):'',width:155},
      {key:'party',title:'Payer / payee',value:r=>r.entry?.counterparty??'',width:150},
      {key:'description',title:'Description',value:r=>r.entry?.narrative??r.note?.description,width:245},
      {key:'currency',title:'Currency',value:r=>r.entry?.currency??'',width:100},
      {key:'in',title:'Cash in',value:r=>movement(r,'receipt'),width:105},
      {key:'out',title:'Cash out',value:r=>movement(r,'payment'),width:105},
      {key:'status',title:'Status',value:status,width:150}]}/>}
    {!invalid&&current&&<View style={styles.card}><Text style={styles.title}>{entry?.reference??('Quick Cash note '+note!.note_number)}</Text>
      <Text>{displayJsplDate(current.date)} · {entry?.narrative??note?.description} · {status(current)}</Text>
      {entry&&<><Text>{entry.currency} {money(entry.amount)}</Text>
        {entry.destination_id&&<Text>Destination · {accountName(entry.destination_id)}</Text>}
        {tripCash.filter(t=>t.entry===entry.id).map(t=><Text key={t.trip+'/'+t.po}>TL-{t.trip_number} · {t.po} · {t.supplier} · {t.currency} {money(t.amount)} paid</Text>)}
        {links.filter(a=>a.entry_id===entry.id).map(a=><Text key={a.id}>{a.description}{a.expense_payee?' · '+a.expense_payee:''} · {entry.currency} {money(a.amount)}{a.reversed?' · Reversed':''}</Text>)}
        {refunds.filter(r=>r.entry_id===(entry.reversal_of??entry.id)).map(r=><View key={r.id} style={styles.card}>
          <StockButton title={'Credit note '+r.credit_note_number} onPress={()=>setCreditId(creditId===r.credit_id?'':r.credit_id)}/>
          <Text>{r.supplier_name} · {entry.currency} {money(r.amount)} · {r.status}{r.removal_reason?' · '+r.removal_reason:''}</Text>
          {creditId===r.credit_id&&<CreditSettlement key={r.id+'/'+r.status} creditId={creditId}/>}
          {r.status==='Linked'&&(correction===r.id?<><Text>The Cash In receipt stays recorded. Removing this link restores the amount to the credit note.</Text><StockField label="Reason for removing link" value={reason} onChange={setReason}/>
            <View style={styles.row}><StockButton title="Confirm removal" disabled={busy||!reason.trim()} onPress={()=>void unlinkRefund(r.id,reason.trim()).then(ok=>{if(ok){setCorrection('');setCreditId('');}})}/>
            <StockButton title="Cancel" disabled={busy} onPress={()=>setCorrection('')}/></View></>:
            <StockButton title="Remove credit link" disabled={busy} onPress={()=>{setCorrection(r.id);setReason('');}}/>)}
        </View>)}
        {payment&&payment.remaining>0&&<StockButton title={'Apply existing payment · '+entry.currency+' '+money(payment.remaining)} disabled={busy} onPress={()=>reconcile(entry.id)}/>}
        {!tripCash.some(t=>t.entry===entry.id)&&actions(entry)}</>}
      {note&&(note.reconciled?<Text>Matched to {note.matched_reference}</Text>:<>
        <StockSelect label="Confirmed transaction" value={matchId||null} options={eligible.map(e=>({id:e.id,label:displayJsplDate(e.entry_date)+' · '+e.reference+' · '+e.currency+' '+e.amount+' · '+e.narrative}))} onChange={v=>setMatchId(String(v??''))}/>
        <StockButton title="Reconcile note" disabled={busy||!matchId} onPress={()=>match(note,matchId)}/></>)}
      <StockButton title="Close transaction" onPress={()=>setSelected(null)}/>
    </View>}
  </>;
}
