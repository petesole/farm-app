import {useState} from 'react';
import {Text,View} from 'react-native';
import {displayJsplDate,parseJsplDateInput} from '@/utils/jspl-input';
import {money,todayCash,validCash,type CashAccount,type CashDesk} from '@/utils/cash-reconciliation';
import {StockButton,StockDateField,StockField,StockSelect,stockStyles as S} from './StockWorkflowControls';
import type {CashEntry} from './CashBookHistory';
import type {CashSave} from './CashReconciliation';

type Props={desk:CashDesk;accounts:CashAccount[];entries:CashEntry[];busy:boolean;save:CashSave;done:()=>void};
export function SupplierRefund({desk,accounts,entries,busy,save,done}:Props){
  const [creditId,setCredit]=useState(''),[method,setMethod]=useState(''),[entryId,setEntry]=useState('');
  const [accountId,setAccount]=useState(''),[day,setDay]=useState(todayCash),[amount,setAmount]=useState(''),[reference,setReference]=useState('');
  const credit=desk.credits?.find(c=>c.credit_id===creditId);
  const refunds=(desk.refunds??[]).filter(r=>r.status==='Linked');
  const receipts=credit?entries.filter(e=>e.kind==='receipt'&&e.status==='confirmed'&&!e.reversed&&!e.reversal_of&&!e.trip_cash
    &&e.counterparty?.trim().toLowerCase()===credit.supplier_name.trim().toLowerCase()&&(!credit.currency||e.currency===credit.currency))
    .map(e=>{const used=refunds.filter(r=>r.entry_id===e.id);return {entry:e,
      remaining:used.some(r=>r.owner_code!==credit.owner_code)?0:Math.round((Number(e.amount)-used.reduce((n,r)=>n+Number(r.amount),0))*100)/100};})
    .filter(r=>r.remaining>0):[];
  const existing=receipts.length>0&&method!=='new';
  const receipt=receipts.find(r=>r.entry.id===entryId);
  const choices=accounts.filter(a=>a.active&&(!credit?.currency||a.currency===credit.currency));
  const account=choices.find(a=>a.id===accountId)??(choices.length===1?choices[0]:undefined);
  const date=parseJsplDateInput(day);
  const maximum=Math.min(Number(credit?.remaining??0),existing?(receipt?.remaining??0):Infinity);
  const valid=!!credit&&validCash(amount)&&Number(amount)<=maximum&&(existing?!!receipt:!!account&&!!date);
  async function submit(){
    if(!valid||!credit)return;
    const payload={credit:credit.credit_id,amount,...(existing?{entry:entryId}:{account:account!.id,date,reference:reference.trim()})};
    if(await save(existing?'link_refund':'refund',payload))done();
  }
  return <View style={S.card}>
    <StockSelect label="Supplier credit note" value={creditId||null} options={(desk.credits??[]).map(c=>({id:c.credit_id,
      label:c.credit_note_number+' · '+c.supplier_name+' · '+(c.owner_code==='JS'?'HS':c.owner_code)+' · '+displayJsplDate(c.credit_note_date)}))}
      onChange={v=>{setCredit(String(v??''));setMethod('');setEntry('');setAccount('');setAmount('');setReference('');}}/>
    {credit&&<><Text style={S.text}>Unused credit · {credit.currency??''} {money(credit.remaining)}</Text>
      {receipts.length>0&&<StockSelect label="Cash receipt" value={existing?'existing':'new'} options={[
        {id:'existing',label:'Link existing Cash In'},{id:'new',label:'Record new Cash In'}]}
        onChange={v=>{setMethod(String(v??''));setAmount('');}}/>}
      {existing?<StockSelect label="Existing Cash In" value={entryId||null} options={receipts.map(({entry:e,remaining})=>({id:e.id,
        label:'CB-'+e.entry_number+' · '+e.reference+' · '+displayJsplDate(e.entry_date)+' · '+e.currency+' '+money(remaining)+' available'}))}
        onChange={v=>{setEntry(String(v??''));setAmount('');}}/>:
        <View style={S.row}><StockSelect label="Cash received into" options={choices.map(a=>({id:a.id,label:a.name+' · '+a.currency}))} value={account?.id??null} onChange={v=>setAccount(String(v??''))}/>
          <StockDateField label="Refund date" value={day} onChange={setDay}/></View>}
      <StockField label="Refund amount" value={amount} numeric onChange={setAmount}/>
      {!existing&&<StockField label="Supplier refund reference (optional)" value={reference} onChange={setReference}/>}
      <StockButton title={existing?'Link receipt to credit note':'Confirm cash refund'} disabled={busy||!valid} onPress={()=>void submit()}/></>}
  </View>;
}
