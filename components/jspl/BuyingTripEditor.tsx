import {useState} from 'react';
import {Text,View} from 'react-native';
import {StockButton as Button,StockField as Field,StockDateField,StockSelect as Select,stockStyles as S} from './StockWorkflowControls';
import {StockLineTable} from './StockLineTable';
import {Desk,TownTrip} from '@/utils/buying-desk';
import {Action,today} from './BuyingOrderEditor';
import {parseJsplDateInput,displayJsplDate} from '@/utils/jspl-input';
export function NewTownTrip({desk,save,busy}:{desk:Desk;save:Action;busy:boolean}){
 const [date,setDate]=useState(today),[driver,setDriver]=useState('');
 return <><View style={S.row}><StockDateField label="Trip date" value={date} onChange={setDate}/><Select label="Driver" options={desk.drivers} value={driver} onChange={v=>setDriver(String(v??''))}/></View><Button title="Create town trip" disabled={busy||!driver||!parseJsplDateInput(date)} onPress={()=>void save('new_trip',{driver,date:parseJsplDateInput(date)},'Town trip created.')}/></>;
}
export function TripDetails({trip,desk,save,busy}:{trip:TownTrip;desk:Desk;save:Action;busy:boolean}){
 const [units,setUnits]=useState<Record<number,string>>({}),[outcomes,setOutcomes]=useState<Record<number,string>>({}),[amounts,setAmounts]=useState<Record<number,string>>({}),[refs,setRefs]=useState<Record<number,string>>({});
 const [returning,setReturning]=useState(false),[shortfall,setShortfall]=useState<Record<number,string>>({}),[reasons,setReasons]=useState<Record<number,string>>({});
 const orders=new Map<number,string>();
 trip.lines.forEach(l=>orders.set(l.po,l.reference));trip.repairs.forEach(r=>{if(r.movement==='collect'&&r.po)orders.set(r.po,r.reference??String(r.po))});
 const totals=(basis:string)=>trip.lines.filter(l=>l.basis===basis).reduce((sum,l)=>sum+l.quantity*l.price,0);
 const short=trip.lines.filter(l=>units[l.line]?.trim()&&Number(units[l.line])<l.quantity);
 const valid=short.every(l=>shortfall[l.line]!=='release'||(reasons[l.line]??'').trim().length>=3)&&trip.lines.every(l=>units[l.line]?.trim()!==''&&Number.isFinite(Number(units[l.line]))&&Number(units[l.line])>=0&&Number(units[l.line])<=l.quantity)&&trip.repairs.every(r=>!!outcomes[r.repair])&&[...orders.keys()].every(k=>!amounts[k]||(Number.isFinite(Number(amounts[k]))&&Number(amounts[k])>=0));
 return <><Text style={S.title}>TL-{trip.number} · {trip.driver} · {displayJsplDate(trip.date)}</Text>
 <Text>{['Cash','Transfer','Account'].map(b=>b+' '+totals(b).toFixed(2)).join('     ·     ')}</Text>
 {trip.lines.length>0&&<StockLineTable columns={[{label:'Supplier',width:170},{label:'PO',width:110},{label:'Item',width:220,grow:1},{label:'Planned',width:92},{label:'Payment basis',width:120},{label:'Collected',width:145}]} rows={trip.lines.map(l=>({key:l.line,cells:[<Text>{l.supplier}</Text>,<Text>{l.reference}</Text>,<Text>{l.item}</Text>,<Text>{l.quantity}</Text>,<Text>{l.basis}</Text>,returning?<Field hideLabel numeric label={'Collected '+l.item} value={units[l.line]??''} onChange={v=>setUnits(old=>({...old,[l.line]:v}))}/>:<Text>{l.collected??'—'}</Text>]}))}/>}
 {returning&&short.map(l=><View style={S.row} key={l.line}><Text>{l.item} · {l.quantity-Number(units[l.line])} uncollected</Text><Select label="Uncollected balance" options={[{id:'keep',label:'Keep on PO for collection'},{id:'release',label:'Return unpaid balance to BO'}]} value={shortfall[l.line]??'keep'} onChange={v=>setShortfall(old=>({...old,[l.line]:String(v??'keep')}))}/>{shortfall[l.line]==='release'&&<Field label="Reason" value={reasons[l.line]??''} onChange={v=>setReasons(old=>({...old,[l.line]:v}))}/>}</View>)}
 {trip.repairs.map(r=><View style={S.row} key={r.repair}><Text>{r.supplier} · {r.item} · {r.movement==='drop'?'Drop off':'Collect'}</Text>{returning?<Select label="Repair outcome" value={outcomes[r.repair]??''} options={(r.movement==='drop'?['delivered','not delivered']:['collected','still with supplier']).map(id=>({id,label:id}))} onChange={v=>setOutcomes(old=>({...old,[r.repair]:String(v??'')}))}/>:<Text>{r.outcome??'Planned'}</Text>}</View>)}
 {returning&&[...orders].map(([po,label])=><View style={S.row} key={po}><Text>{label}</Text><Field numeric label="Amount paid this trip" value={amounts[po]??''} onChange={v=>setAmounts(old=>({...old,[po]:v}))}/><Field label="Payment reference" value={refs[po]??''} onChange={v=>setRefs(old=>({...old,[po]:v}))}/></View>)}
 {trip.payments.map(p=><Text key={p.po}>{orders.get(p.po)??'PO '+p.po} · Paid {Number(p.amount).toFixed(2)} {p.reference}</Text>)}
 {!trip.lines.length&&!trip.repairs.length&&<Text>No collections or repair handovers have been added.</Text>}
 {desk.access.is_admin&&!trip.closed&&(returning?<Button title="Confirm return and close trip" disabled={!valid||busy} onPress={()=>void save('return_trip',{trip:trip.id,version:trip.version,lines:trip.lines.map(l=>({line:l.line,quantity:Number(units[l.line]),shortfall:Number(units[l.line])<l.quantity?(shortfall[l.line]??'keep'):'keep',reason:reasons[l.line]??''})),repairs:trip.repairs.map(r=>({repair:r.repair,outcome:outcomes[r.repair]})),payments:[...orders.keys()].filter(k=>Number(amounts[k])>0).map(po=>({po,amount:Number(amounts[po]),reference:refs[po]??''}))},'Trip return recorded.')}/>:<Button title="Record trip return" onPress={()=>setReturning(true)}/>)}</>;
}
export function PickTrip({desk,save,busy,line,repair}:{desk:Desk;save:Action;busy:boolean;line?:number;repair?:number}){
 const [id,setId]=useState('');
 const trip=desk.trips.find(t=>t.id===id&&!t.closed);
 return <><Select label="Open town trip" value={id} options={desk.trips.filter(t=>!t.closed).map(t=>({id:t.id,label:'TL-'+t.number+' · '+t.driver+' · '+displayJsplDate(t.date)}))} onChange={v=>setId(String(v??''))}/><Button title="Add to town trip" disabled={busy||!trip} onPress={()=>{if(trip)void save(repair?'plan_repair':'plan_collection',{trip:id,version:trip.version,...(repair?{repair}:{line})},'Added to town trip.')}}/></>;
}
