import {useEffect,useState} from 'react';
import {Pressable,Text,View} from 'react-native';
import {StockButton as Button,StockField as Field,StockDateField,StockSelect as Select,stockStyles as S} from './StockWorkflowControls';
import {StockLineTable} from './StockLineTable';
import {Desk,TownTrip} from '@/utils/buying-desk';
import {Action,today} from './BuyingOrderEditor';
import {parseJsplDateInput,displayJsplDate} from '@/utils/jspl-input';
import {supabase} from '@/supabase';
import {CashPayment,money,todayCash} from '@/utils/cash-reconciliation';
type TripFunds={accounts:{id:string;label:string}[];advances:{id:string;label:string;amount:number;currency:string}[];payments:CashPayment[]};
export function NewTownTrip({desk,save,busy}:{desk:Desk;save:Action;busy:boolean}){
 const [date,setDate]=useState(today),[driver,setDriver]=useState(''),[selected,setSelected]=useState<number[]>([]);
 const [repairIds,setRepairIds]=useState<number[]>([]);
 const repairs=desk.repairs.filter(r=>!r.closed&&!r.trip&&r.supplier&&(!r.sent||r.ready||r.declined));
 const [extras,setExtras]=useState<{key:number;description:string;amount:string}[]>([]);
 const available=desk.pos.filter(p=>p.status==='approved'&&p.bo_id&&p.kind!=='diesel'&&p.kind!=='repair'&&!p.trip_id&&p.to_collect>0);
 const orders=[...new Set(available.map(p=>p.po))].map(po=>{
  const lines=available.filter(p=>p.po===po),all=desk.pos.filter(p=>p.po===po),first=lines[0];
  const unpaid=Math.max(0,all.reduce((v,r)=>v+(r.quantity-r.released)*Number(r.price),0)-Number(first.paid||0));
  const planned=lines.reduce((v,r)=>v+r.to_collect*Number(r.price),0);
  return {po,first,lines,cash:/^cash\b/i.test(first.terms??'')&&!first.finance_aid?Math.min(unpaid,planned):0};
 });
 const picked=orders.filter(o=>selected.includes(o.po));
 const update=(key:number,patch:Partial<typeof extras[number]>)=>setExtras(old=>old.map(x=>x.key===key?{...x,...patch}:x));
 const repairPOs=desk.pos.filter(p=>p.kind==='repair'&&p.status==='approved'&&repairs.some(r=>repairIds.includes(r.id)&&r.sent&&r.ref===p.ref));
 const combined=new Map<number,number>();
 picked.forEach(o=>combined.set(o.po,o.cash));
 for(const p of repairPOs){
  if(!/^cash\b/i.test(p.terms??'')||p.finance_aid)continue;
  const due=Math.max(0,desk.pos.filter(l=>l.po===p.po).reduce((v,l)=>v+(l.quantity-l.released)*Number(l.price),0)-Number(p.paid));
  combined.set(p.po,Math.min(due,(combined.get(p.po)??0)+(p.quantity-p.released)*Number(p.price)));
 }
 const cash=[...combined.values()].reduce((v,c)=>v+c,0),extra=extras.reduce((v,e)=>v+(Number(e.amount)||0),0);
 return <><View style={S.row}><StockDateField label="Trip date" value={date} onChange={setDate}/><Select label="Driver" options={desk.drivers} value={driver} onChange={v=>setDriver(String(v??''))}/></View>
 <Text style={S.title}>Issued orders available for this trip</Text>{!orders.length&&<Text>No open collection or service POs.</Text>}
 <StockLineTable fit columns={[{label:'Select',width:75},{label:'PO',width:100},{label:'Supplier',width:150},{label:'Items',width:240},{label:'Payment',width:115},{label:'Cash due ($)',width:95}]} rows={orders.map(o=>({key:o.po,cells:[
 <Pressable accessibilityRole="checkbox" accessibilityState={{checked:selected.includes(o.po)}} accessibilityLabel={'Select '+o.first.reference} onPress={()=>setSelected(old=>old.includes(o.po)?old.filter(id=>id!==o.po):[...old,o.po])}><Text style={S.title}>{selected.includes(o.po)?'☑':'☐'}</Text></Pressable>,<Text>{o.first.reference}</Text>,<Text>{o.first.supplier}</Text>,<Text>{o.lines.map(l=>l.item+' × '+l.to_collect).join(', ')}</Text>,<Text>{o.first.terms}</Text>,<Text>{money(o.cash)}</Text>]}))}/>
 {repairs.length>0&&<><Text style={S.title}>Repair handovers</Text>
 <StockLineTable fit columns={[{label:'Select',width:70},{label:'Job Card',width:90},{label:'Repair',width:180},{label:'Supplier',width:130},{label:'Action',width:100}]} rows={repairs.map(r=>({key:r.id,cells:[<Pressable accessibilityRole="checkbox" accessibilityState={{checked:repairIds.includes(r.id)}} accessibilityLabel={'Select repair '+r.ref} onPress={()=>setRepairIds(old=>old.includes(r.id)?old.filter(id=>id!==r.id):[...old,r.id])}><Text>{repairIds.includes(r.id)?'Selected':'Select'}</Text></Pressable>,<Text>{r.job_number}</Text>,<Text>{r.item}</Text>,<Text>{r.supplier}</Text>,<Text>{r.sent?'Collect':'Drop off'}</Text>]}))}/></>}
 <Text style={S.title}>Trip expenses</Text>{extras.map((e,i)=><View style={S.row} key={e.key}><Field label={'Expense '+(i+1)} value={e.description} onChange={description=>update(e.key,{description})}/><Field numeric label={'Allowance '+(i+1)+' ($)'} value={e.amount} onChange={amount=>update(e.key,{amount})}/><Button title="Remove" onPress={()=>setExtras(old=>old.filter(x=>x.key!==e.key))}/></View>)}
 <Button title="Add trip expense" onPress={()=>setExtras(old=>[...old,{key:Math.max(0,...old.map(e=>e.key))+1,description:'',amount:''}])}/>
 <Text>Cash orders USD {money(cash)} · Extras USD {money(extra)} · Cash required USD {money(cash+extra)}</Text>
 <Button title="Save trip plan" disabled={busy||!driver||!parseJsplDateInput(date)||(!picked.length&&!repairIds.length)||extras.some(e=>!e.description.trim()||!/^\d+(\.\d{1,2})?$/.test(e.amount)||Number(e.amount)<=0)} onPress={()=>void save('plan_trip',{driver,date:parseJsplDateInput(date),repairs:repairIds,orders:picked.flatMap(o=>o.lines.map(l=>l.kind==='service'?{service:l.po}:{line:l.id})),expenses:extras.map(({description,amount})=>({description,amount}))},'Trip planned. Open the trip to issue cash.')}/></>;
}
export function TripDetails({trip,desk,save,busy}:{trip:TownTrip;desk:Desk;save:Action;busy:boolean}){
 const [units,setUnits]=useState<Record<number,string>>({}),[outcomes,setOutcomes]=useState<Record<number,string>>({}),[amounts,setAmounts]=useState<Record<number,string>>({}),[refs,setRefs]=useState<Record<number,string>>({});
 const [returning,setReturning]=useState(false),[shortfall,setShortfall]=useState<Record<number,string>>({}),[reasons,setReasons]=useState<Record<number,string>>({});
 const [funds,setFunds]=useState<TripFunds>(),[cashError,setCashError]=useState(''),[cashDate,setCashDate]=useState(todayCash);
 const [cashParts,setCashParts]=useState<Record<number,string>>({}),[funding,setFunding]=useState<Record<number,string>>({}),[returned,setReturned]=useState<Record<string,string>>({});
 const expenses=(desk.expenses??[]).filter(e=>e.trip===trip.id);
 const services=(desk.service_visits??[]).filter(s=>s.trip===trip.id);
 const plan=desk.cash_plans?.find(p=>p.trip===trip.id);
 const required=plan?Math.max(0,Number(plan.orders)+Number(plan.extras)-Number(plan.advanced)):0;
 const [account,setAccount]=useState('');
 const [actual,setActual]=useState<Record<string,string>>({}),[proof,setProof]=useState<Record<string,string>>({}),[source,setSource]=useState<Record<string,string>>({});
 const extras=[...expenses.map(e=>({key:'e'+e.id,id:e.id,label:e.description,allowed:Number(e.planned),service:false})),...services.map(s=>({key:'s'+s.po,id:s.po,label:'PO-'+s.po+' · '+s.supplier+' · '+s.reference+' · '+s.period,allowed:Number(s.amount),service:true}))];
 const usdAdvances=funds?.advances?.filter(a=>a.currency==='USD')??[];
 const extraSource=(k:string)=>source[k]??(usdAdvances.length===1?usdAdvances[0].id:'');
 const extraValid=extras.every(e=>/^\d+(\.\d{1,2})?$/.test(actual[e.key]??'')&&(!e.service||Number(actual[e.key])===0||Number(actual[e.key])===e.allowed)&&(Number(actual[e.key])===0||!!extraSource(e.key)&&!!proof[e.key]?.trim()));
 const outcome=(service:boolean)=>extras.filter(e=>e.service===service).map(e=>({id:e.id,actual:actual[e.key],proof:proof[e.key],advance:extraSource(e.key)}));
 const paymentSource=(po:number)=>funding[po]??(usdAdvances.length===1?'advance/'+usdAdvances[0].id:'');
 useEffect(()=>{if(!desk.access.is_admin||trip.closed)return;let active=true;setFunds(undefined);setCashError('');
   void supabase.rpc('cash_book_trip',{p_command:'funds',p_payload:{trip:trip.id}}).then(({data,error})=>{
     if(active){if(error)setCashError(error.message);else setFunds(data);}
   });return()=>{active=false;};},[returning,trip.id,trip.closed,desk.access.is_admin]);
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
 const spentFrom=(key:string)=>[...orders.keys()].reduce((sum,po)=>sum+(paymentSource(po)===key?Number(cashFor(po)||0):0),0)+extras.reduce((sum,e)=>sum+(key==='advance/'+extraSource(e.key)?Number(actual[e.key]||0):0),0);
 const validFunds=!!funds&&[...orders.keys()].every(po=>{
   const amount=Number(amounts[po]||0),cash=Number(cashFor(po)||0);
   if(!Number.isFinite(cash)||cash<0||cash>amount)return false;
   if(!cash)return true;
   const key=paymentSource(po), [type,id]=key.split('/');
   return !!parseJsplDateInput(cashDate)&&(type==='account'?funds.accounts.some(a=>a.id===id):type==='advance'?funds.advances.some(a=>a.id===id&&spentFrom(key)<=a.amount):type==='payment'&&funds.payments.some(p=>p.id===id&&spentFrom(key)<=p.remaining));
 })&&funds.advances.every(a=>returned[a.id]?.trim()&&!!parseJsplDateInput(cashDate)&&Math.round(Number(returned[a.id])*100)===Math.round((a.amount-spentFrom('advance/'+a.id))*100));
 const valid=short.every(l=>shortfall[l.line]!=='release'||(reasons[l.line]??'').trim().length>=3)&&trip.lines.every(l=>units[l.line]?.trim()!==''&&Number.isFinite(Number(units[l.line]))&&Number(units[l.line])>=0&&Number(units[l.line])<=l.quantity)&&trip.repairs.every(r=>!!outcomes[r.repair])&&[...orders.keys()].every(k=>!amounts[k]||(Number.isFinite(Number(amounts[k]))&&Number(amounts[k])>=0));
 return <><Text style={S.title}>TL-{trip.number} · {trip.driver} · {displayJsplDate(trip.date)}</Text>
 <Text>{['Cash','Transfer','Account'].map(b=>b+' '+totals(b).toFixed(2)).join('     ·     ')}</Text>
 {plan&&<Text>Cash orders USD {money(plan.orders)} · Planned extras USD {money(plan.extras)} · Cash advanced USD {money(plan.advanced)}</Text>}
 {!returning&&!trip.closed&&plan&&required>0&&desk.access.is_admin&&<View style={S.card}><Text style={S.title}>Issue USD {money(required)} to {trip.driver}</Text>
 <Select label="Cash account" value={account} options={(funds?.accounts??[]).filter(a=>/USD$/i.test(a.label))} onChange={v=>setAccount(String(v??''))}/><StockDateField label="Cash issue date" value={cashDate} onChange={setCashDate}/>
 <Button title="Confirm cash advance" disabled={busy||!account||!parseJsplDateInput(cashDate)} onPress={()=>void save('fund_planned_trip',{trip:trip.id,date:parseJsplDateInput(cashDate),account,amount:required},'Cash advance posted to Cashbook.')}/></View>}
 {!!cashError&&<Text style={S.error}>{cashError}</Text>}
 {extras.length>0&&<><Text style={S.title}>Service payments and trip expenses</Text>
 <StockLineTable fit columns={[{label:'Purpose',width:170},{label:'Planned ($)',width:95},{label:'Actual ($)',width:90},{label:'Receipt or explanation',width:200},...(returning?[{label:'Trip advance',width:150}]:[])]}
 rows={extras.map(e=>{const posted=expenses.find(x=>'e'+x.id===e.key),service=services.find(s=>'s'+s.po===e.key);
 return {key:e.key,cells:[<Text>{e.label}</Text>,<Text>{money(e.allowed)}</Text>,returning?<Field hideLabel numeric label={'Actual '+e.label} value={actual[e.key]??''} onChange={v=>setActual(old=>({...old,[e.key]:v}))}/>:<Text>{posted?.actual!=null?money(posted.actual):service?.settled===true?money(e.allowed):service?.settled===false?'Unpaid':'—'}</Text>,
 returning?<Field hideLabel label={'Proof '+e.label} value={proof[e.key]??''} onChange={v=>setProof(old=>({...old,[e.key]:v}))}/>:<Text>{posted?.evidence??(service?trip.payments.find(p=>p.po===service.po)?.reference:'')??'—'}</Text>,
 ...(returning?[<Select hideLabel label={'Advance '+e.label} value={extraSource(e.key)} options={usdAdvances} onChange={v=>setSource(old=>({...old,[e.key]:String(v??'')}))}/>]:[])]};})}/></>}
 {trip.lines.length>0&&<StockLineTable fit columns={[{label:'Supplier',width:170},{label:'PO',width:110},{label:'Item',width:220,grow:1},{label:'Planned',width:92},{label:'Payment basis',width:120},{label:'Collected',width:145}]} rows={trip.lines.map(l=>({key:l.line,cells:[<Text>{l.supplier}</Text>,<Text>{l.reference}</Text>,<Text>{l.item}</Text>,<Text>{l.quantity}</Text>,<Text>{l.basis}</Text>,returning?<Field hideLabel numeric label={'Collected '+l.item} value={units[l.line]??''} onChange={v=>setUnits(old=>({...old,[l.line]:v}))}/>:<Text>{l.collected??'—'}</Text>]}))}/>}
 {returning&&short.map(l=><View style={S.row} key={l.line}><Text>{l.item} · {l.quantity-Number(units[l.line])} uncollected</Text><Select label="Uncollected balance" options={[{id:'keep',label:'Keep on PO for collection'},{id:'release',label:'Return unpaid balance to BO'}]} value={shortfall[l.line]??'keep'} onChange={v=>setShortfall(old=>({...old,[l.line]:String(v??'keep')}))}/>{shortfall[l.line]==='release'&&<Field label="Reason" value={reasons[l.line]??''} onChange={v=>setReasons(old=>({...old,[l.line]:v}))}/>}</View>)}
 {trip.repairs.map(r=><View style={S.row} key={r.repair}><Text>{r.supplier} · {r.item} · {r.movement==='drop'?'Drop off':'Collect'}</Text>{returning?<Select label="Repair outcome" value={outcomes[r.repair]??''} options={(r.movement==='drop'?['delivered','not delivered']:['collected','still with supplier']).map(id=>({id,label:id}))} onChange={v=>setOutcomes(old=>({...old,[r.repair]:String(v??'')}))}/>:<Text>{r.outcome??'Planned'}</Text>}</View>)}
 {returning&&<><StockDateField label="Trip cash date" value={cashDate} onChange={setCashDate}/>

 {[...orders].map(([po,label])=>{
   const supplier=trip.lines.find(l=>l.po===po)?.supplier??trip.repairs.find(r=>r.po===po)?.supplier;
   const sources=funds?[...funds.advances.map(a=>({id:'advance/'+a.id,label:'Trip advance · '+a.label})),
     ...funds.payments.filter(p=>p.quick||p.counterparty.toLowerCase()===supplier?.toLowerCase()).map(p=>({id:'payment/'+p.id,label:p.reference+' · '+p.currency+' '+money(p.remaining)+' available'})),
     ...funds.accounts.map(a=>({id:'account/'+a.id,label:'New cash out · '+a.label}))]:[];
   return <View style={S.card} key={po}><Text style={S.title}>{label} · {supplier}</Text><View style={S.row}>
     <Field numeric label="Total paid this trip" value={amounts[po]??''} onChange={v=>setAmounts(old=>({...old,[po]:v}))}/>
     {financed.has(po)?<Text>Finance Aid growing account</Text>:<Field numeric label="Of which cash" value={cashFor(po)} onChange={v=>setCashParts(old=>({...old,[po]:v}))}/>}
     <Field label="Payment reference" value={refs[po]??''} onChange={v=>setRefs(old=>({...old,[po]:v}))}/>
     {Number(cashFor(po))>0&&<Select label="Cash paid from" value={paymentSource(po)||null} options={sources} onChange={v=>setFunding(old=>({...old,[po]:String(v??'')}))}/>}
   </View></View>;})}
 {funds?.advances.map(a=><View style={S.row} key={a.id}><Text>{a.label} · Spent {money(spentFrom('advance/'+a.id))} · Expected return {money(a.amount-spentFrom('advance/'+a.id))}</Text>
   <Field numeric label={'Actual cash returned · '+a.label} value={returned[a.id]??''} onChange={v=>setReturned(old=>({...old,[a.id]:v}))}/></View>)}</>}
 {trip.payments.map(p=><Text key={p.po}>{orders.get(p.po)??'PO-'+p.po} · Paid {Number(p.amount).toFixed(2)} {p.reference}</Text>)}
 {!trip.lines.length&&!trip.repairs.length&&!services.length&&<Text>No collections or repair handovers have been added.</Text>}
 {desk.access.is_admin&&!trip.closed&&(returning?<Button title="Confirm return and close trip" disabled={!valid||!validFunds||!extraValid||busy} onPress={()=>void save('cash_trip_return',{trip:trip.id,cash_date:parseJsplDateInput(cashDate),expenses:outcome(false),services:outcome(true),returns:funds?.advances.map(a=>({advance:a.id,amount:returned[a.id]})),version:trip.version,lines:trip.lines.map(l=>({line:l.line,quantity:Number(units[l.line]),shortfall:Number(units[l.line])<l.quantity?(shortfall[l.line]??'keep'):'keep',reason:reasons[l.line]??''})),repairs:trip.repairs.map(r=>({repair:r.repair,outcome:outcomes[r.repair]})),payments:[...orders.keys()].filter(k=>Number(amounts[k])>0).map(po=>({po,amount:Number(amounts[po]),cash:Number(cashFor(po)||0),funding:paymentSource(po).split('/')[0],fund_id:paymentSource(po).split('/')[1],reference:refs[po]??''}))},'Trip return recorded.')}/>:<Button title="Record trip return" onPress={()=>setReturning(true)}/>)}</>;
}
export function PickTrip({desk,save,busy,line,repair}:{desk:Desk;save:Action;busy:boolean;line?:number;repair?:number}){
 const [id,setId]=useState('');
 const trip=desk.trips.find(t=>t.id===id&&!t.closed);
 return <><Select label="Open town trip" value={id} options={desk.trips.filter(t=>!t.closed).map(t=>({id:t.id,label:'TL-'+t.number+' · '+t.driver+' · '+displayJsplDate(t.date)}))} onChange={v=>setId(String(v??''))}/><Button title="Add to town trip" disabled={busy||!trip} onPress={()=>{if(trip)void save(repair?'plan_repair':'plan_collection',{trip:id,version:trip.version,...(repair?{repair}:{line})},'Added to town trip.')}}/></>;
}
