import {useEffect,useState} from 'react';
import {Switch,Text,View} from 'react-native';
import {StockButton as Button,StockField as Field,StockDateField,StockSelect as Select,stockStyles as S} from './StockWorkflowControls';
import {StockLineTable} from './StockLineTable';
import {Desk,TownTrip} from '@/utils/buying-desk';
import {Action,today} from './BuyingOrderEditor';
import {parseJsplDateInput,displayJsplDate} from '@/utils/jspl-input';
import {supabase} from '@/supabase';
import {CashPayment,money,todayCash,validCash} from '@/utils/cash-reconciliation';
import {stockRequest} from '@/utils/stock-workflow';
type TripFunds={accounts:{id:string;label:string}[];advances:{id:string;label:string;amount:number;currency:string}[];payments:CashPayment[]};
export function NewTownTrip({desk,save,busy}:{desk:Desk;save:Action;busy:boolean}){
 const [date,setDate]=useState(today),[driver,setDriver]=useState('');
 const [issueCash,setIssueCash]=useState(false),[account,setAccount]=useState(''),[amount,setAmount]=useState('');
 const [issueDate,setIssueDate]=useState(todayCash);
 const [accounts,setAccounts]=useState<{id:string;label:string;opening_date:string}[]>([]);
 const [loadError,setLoadError]=useState(''),[loading,setLoading]=useState(false),[attempt,setAttempt]=useState(0);
 useEffect(()=>{
   if(!issueCash)return;
   let active=true;
   setLoading(true);setLoadError('');
   stockRequest('?trip_advance_accounts=1').then(data=>{
     if(active)setAccounts(data.accounts);
   }).catch((error:Error)=>{if(active)setLoadError(error.message);})
     .finally(()=>{if(active)setLoading(false);});
   return ()=>{active=false;};
 },[issueCash,attempt]);
 const tripDate=parseJsplDateInput(date),cashDate=parseJsplDateInput(issueDate);
 const source=accounts.find(option=>option.id===account);
 const beforeOpening=!!(source&&cashDate&&cashDate<source.opening_date);
 const ready=driver&&tripDate&&(!issueCash||(!loading&&!loadError&&source&&validCash(amount)&&cashDate&&!beforeOpening));
 function create(){
   if(!ready||busy)return;
   const advance=issueCash?{account_id:account,amount:amount.trim(),entry_date:cashDate}:undefined;
   void save('new_trip',{driver,date:tripDate,...(advance?{advance}:{})},
     issueCash?'Town trip created and cash advance recorded.':'Town trip created.');
 }
 return <>
   <View style={S.row}><StockDateField label="Trip date" value={date} onChange={setDate}/>
     <Select label="Driver" options={desk.drivers} value={driver} onChange={v=>setDriver(String(v??''))}/></View>
   <View style={S.row}><Switch accessibilityLabel="Issue cash to driver" disabled={busy} value={issueCash} onValueChange={setIssueCash}/>
     <Text style={S.text}>Issue cash to driver</Text></View>
   {issueCash&&<>
     {loading?<Text>Loading cash accounts…</Text>:loadError?<View><Text style={S.error}>{loadError}</Text>
       <Button title="Retry cash accounts" onPress={()=>setAttempt(n=>n+1)}/></View>:
       accounts.length===0?<Text>No active cash accounts. Add an account in Cashbook to issue an advance.</Text>:
       <Select label="Cash account" options={accounts} value={account} onChange={v=>setAccount(String(v??''))}/>}
     <View style={S.row}><Field label="Advance amount" value={amount} onChange={setAmount} numeric/>
       <StockDateField label="Date issued" value={issueDate} onChange={setIssueDate}/></View>
     {beforeOpening&&<Text style={S.error}>Date issued must be on or after the account opening date.</Text>}
   </>}
   <Button title={issueCash?'Create trip and issue cash':'Create town trip'} disabled={busy||!ready} onPress={create}/>
 </>;
}
export function TripDetails({trip,desk,save,busy}:{trip:TownTrip;desk:Desk;save:Action;busy:boolean}){
 const [units,setUnits]=useState<Record<number,string>>({}),[outcomes,setOutcomes]=useState<Record<number,string>>({}),[amounts,setAmounts]=useState<Record<number,string>>({}),[refs,setRefs]=useState<Record<number,string>>({});
 const [returning,setReturning]=useState(false),[shortfall,setShortfall]=useState<Record<number,string>>({}),[reasons,setReasons]=useState<Record<number,string>>({});
 const [funds,setFunds]=useState<TripFunds>(),[cashError,setCashError]=useState(''),[cashDate,setCashDate]=useState(todayCash);
 const [cashParts,setCashParts]=useState<Record<number,string>>({}),[funding,setFunding]=useState<Record<number,string>>({}),[returned,setReturned]=useState<Record<string,string>>({});
 useEffect(()=>{if(!returning)return;let active=true;setFunds(undefined);setCashError('');
   void supabase.rpc('cash_book_trip',{p_command:'funds',p_payload:{trip:trip.id}}).then(({data,error})=>{
     if(active){if(error)setCashError(error.message);else setFunds(data);}
   });return()=>{active=false;};},[returning,trip.id]);
 const orders=new Map<number,string>();
 trip.lines.forEach(l=>orders.set(l.po,l.reference));trip.repairs.forEach(r=>{if(r.movement==='collect'&&r.po)orders.set(r.po,r.reference??String(r.po))});
 const totals=(basis:string)=>trip.lines.filter(l=>l.basis===basis).reduce((sum,l)=>sum+l.quantity*l.price,0);
 const short=trip.lines.filter(l=>units[l.line]?.trim()&&Number(units[l.line])<l.quantity);
 const financed=new Set(desk.pos.filter(p=>p.finance_aid).map(p=>p.po));
 const cashFor=(po:number)=>{
   if(financed.has(po))return '0';
   if(cashParts[po]!==undefined)return cashParts[po];
   const planned=trip.lines.filter(l=>l.po===po);
   return planned.length&&planned.every(l=>l.basis==='Cash')?(amounts[po]??''):'0';
 };
 const spentFrom=(key:string)=>[...orders.keys()].reduce((sum,po)=>sum+(funding[po]===key?Number(cashFor(po)||0):0),0);
 const validFunds=!!funds&&[...orders.keys()].every(po=>{
   const amount=Number(amounts[po]||0),cash=Number(cashFor(po)||0);
   if(!Number.isFinite(cash)||cash<0||cash>amount)return false;
   if(!cash)return true;
   const key=funding[po]??'', [type,id]=key.split('/');
   return !!parseJsplDateInput(cashDate)&&(type==='account'?funds.accounts.some(a=>a.id===id):type==='advance'?funds.advances.some(a=>a.id===id&&spentFrom(key)<=a.amount):type==='payment'&&funds.payments.some(p=>p.id===id&&spentFrom(key)<=p.remaining));
 })&&funds.advances.every(a=>returned[a.id]?.trim()&&!!parseJsplDateInput(cashDate)&&Math.round(Number(returned[a.id])*100)===Math.round((a.amount-spentFrom('advance/'+a.id))*100));
 const valid=short.every(l=>shortfall[l.line]!=='release'||(reasons[l.line]??'').trim().length>=3)&&trip.lines.every(l=>units[l.line]?.trim()!==''&&Number.isFinite(Number(units[l.line]))&&Number(units[l.line])>=0&&Number(units[l.line])<=l.quantity)&&trip.repairs.every(r=>!!outcomes[r.repair])&&[...orders.keys()].every(k=>!amounts[k]||(Number.isFinite(Number(amounts[k]))&&Number(amounts[k])>=0));
 return <><Text style={S.title}>TL-{trip.number} · {trip.driver} · {displayJsplDate(trip.date)}</Text>
 <Text>{['Cash','Transfer','Account'].map(b=>b+' '+totals(b).toFixed(2)).join('     ·     ')}</Text>
 {trip.lines.length>0&&<StockLineTable columns={[{label:'Supplier',width:170},{label:'PO',width:110},{label:'Item',width:220,grow:1},{label:'Planned',width:92},{label:'Payment basis',width:120},{label:'Collected',width:145}]} rows={trip.lines.map(l=>({key:l.line,cells:[<Text>{l.supplier}</Text>,<Text>{l.reference}</Text>,<Text>{l.item}</Text>,<Text>{l.quantity}</Text>,<Text>{l.basis}</Text>,returning?<Field hideLabel numeric label={'Collected '+l.item} value={units[l.line]??''} onChange={v=>setUnits(old=>({...old,[l.line]:v}))}/>:<Text>{l.collected??'—'}</Text>]}))}/>}
 {returning&&short.map(l=><View style={S.row} key={l.line}><Text>{l.item} · {l.quantity-Number(units[l.line])} uncollected</Text><Select label="Uncollected balance" options={[{id:'keep',label:'Keep on PO for collection'},{id:'release',label:'Return unpaid balance to BO'}]} value={shortfall[l.line]??'keep'} onChange={v=>setShortfall(old=>({...old,[l.line]:String(v??'keep')}))}/>{shortfall[l.line]==='release'&&<Field label="Reason" value={reasons[l.line]??''} onChange={v=>setReasons(old=>({...old,[l.line]:v}))}/>}</View>)}
 {trip.repairs.map(r=><View style={S.row} key={r.repair}><Text>{r.supplier} · {r.item} · {r.movement==='drop'?'Drop off':'Collect'}</Text>{returning?<Select label="Repair outcome" value={outcomes[r.repair]??''} options={(r.movement==='drop'?['delivered','not delivered']:['collected','still with supplier']).map(id=>({id,label:id}))} onChange={v=>setOutcomes(old=>({...old,[r.repair]:String(v??'')}))}/>:<Text>{r.outcome??'Planned'}</Text>}</View>)}
 {returning&&<><StockDateField label="Trip cash date" value={cashDate} onChange={setCashDate}/>
 {cashError&&<Text style={S.error}>{cashError}</Text>}
 {[...orders].map(([po,label])=>{
   const supplier=trip.lines.find(l=>l.po===po)?.supplier??trip.repairs.find(r=>r.po===po)?.supplier;
   const sources=funds?[...funds.advances.map(a=>({id:'advance/'+a.id,label:'Trip advance · '+a.label})),
     ...funds.payments.filter(p=>p.quick||p.counterparty.toLowerCase()===supplier?.toLowerCase()).map(p=>({id:'payment/'+p.id,label:p.reference+' · '+p.currency+' '+money(p.remaining)+' available'})),
     ...funds.accounts.map(a=>({id:'account/'+a.id,label:'New cash out · '+a.label}))]:[];
   return <View style={S.card} key={po}><Text style={S.title}>{label} · {supplier}</Text><View style={S.row}>
     <Field numeric label="Total paid this trip" value={amounts[po]??''} onChange={v=>setAmounts(old=>({...old,[po]:v}))}/>
     {financed.has(po)?<Text>Finance Aid growing account</Text>:<Field numeric label="Of which cash" value={cashFor(po)} onChange={v=>setCashParts(old=>({...old,[po]:v}))}/>}
     <Field label="Payment reference" value={refs[po]??''} onChange={v=>setRefs(old=>({...old,[po]:v}))}/>
     {Number(cashFor(po))>0&&<Select label="Cash paid from" value={funding[po]||null} options={sources} onChange={v=>setFunding(old=>({...old,[po]:String(v??'')}))}/>}
   </View></View>;})}
 {funds?.advances.map(a=><View style={S.row} key={a.id}><Text>{a.label} · Spent {money(spentFrom('advance/'+a.id))} · Expected return {money(a.amount-spentFrom('advance/'+a.id))}</Text>
   <Field numeric label={'Actual cash returned · '+a.label} value={returned[a.id]??''} onChange={v=>setReturned(old=>({...old,[a.id]:v}))}/></View>)}</>}
 {trip.payments.map(p=><Text key={p.po}>{orders.get(p.po)??'PO '+p.po} · Paid {Number(p.amount).toFixed(2)} {p.reference}</Text>)}
 {!trip.lines.length&&!trip.repairs.length&&<Text>No collections or repair handovers have been added.</Text>}
 {desk.access.is_admin&&!trip.closed&&(returning?<Button title="Confirm return and close trip" disabled={!valid||!validFunds||busy} onPress={()=>void save('cash_trip_return',{trip:trip.id,cash_date:parseJsplDateInput(cashDate),returns:funds?.advances.map(a=>({advance:a.id,amount:returned[a.id]})),version:trip.version,lines:trip.lines.map(l=>({line:l.line,quantity:Number(units[l.line]),shortfall:Number(units[l.line])<l.quantity?(shortfall[l.line]??'keep'):'keep',reason:reasons[l.line]??''})),repairs:trip.repairs.map(r=>({repair:r.repair,outcome:outcomes[r.repair]})),payments:[...orders.keys()].filter(k=>Number(amounts[k])>0).map(po=>({po,amount:Number(amounts[po]),cash:Number(cashFor(po)||0),funding:funding[po]?.split('/')[0],fund_id:funding[po]?.split('/')[1],reference:refs[po]??''}))},'Trip return recorded.')}/>:<Button title="Record trip return" onPress={()=>setReturning(true)}/>)}</>;
}
export function PickTrip({desk,save,busy,line,repair}:{desk:Desk;save:Action;busy:boolean;line?:number;repair?:number}){
 const [id,setId]=useState('');
 const trip=desk.trips.find(t=>t.id===id&&!t.closed);
 return <><Select label="Open town trip" value={id} options={desk.trips.filter(t=>!t.closed).map(t=>({id:t.id,label:'TL-'+t.number+' · '+t.driver+' · '+displayJsplDate(t.date)}))} onChange={v=>setId(String(v??''))}/><Button title="Add to town trip" disabled={busy||!trip} onPress={()=>{if(trip)void save(repair?'plan_repair':'plan_collection',{trip:id,version:trip.version,...(repair?{repair}:{line})},'Added to town trip.')}}/></>;
}
