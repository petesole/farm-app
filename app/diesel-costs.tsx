import {useCallback,useEffect,useState} from 'react';
import {router,useFocusEffect,useLocalSearchParams} from 'expo-router';
import {ScrollView,Text,View} from 'react-native';
import {StockV2Header} from '@/components/jspl/StockV2Header';
import {StockButton as Button,StockDateField,StockField as Field,StockSelect as Select,stockStyles as S} from '@/components/jspl/StockWorkflowControls';
import {StockReport} from '@/components/jspl/StockReport';
import {dollars,litres} from '@/components/jspl/DieselBuying';
import {getBuyingDesk,getDieselLedger,buyingChange,Desk,orderCompany} from '@/utils/buying-desk';
import {dieselCosts,DieselLedger,DieselLoad,DieselMovement} from '@/utils/diesel-buying';
import {displayJsplDate,parseJsplDateInput} from '@/utils/jspl-input';
import type {ReportColumn} from '@/utils/stock-report';
const movementColumns:ReportColumn<DieselMovement>[]=[
 {key:'date',title:'Date',value:r=>r.day},{key:'kind',title:'Movement'},
 {key:'details',title:'Equipment / document',value:r=>r.details,width:210},{key:'quantity',title:'Litres ±',kind:'number'},
 {key:'movement_value',title:'Value ± ($)',value:r=>r.movement_value==null?'Awaiting valuation':dollars(r.movement_value)},
 {key:'balance',title:'Tank litres',kind:'number'},{key:'tank_value',title:'Tank value',value:r=>r.tank_value==null?'Awaiting valuation':dollars(r.tank_value)},
 {key:'average',title:'Weighted $/L',value:r=>r.average==null?'—':dollars(r.average,4)},{key:'valuation',title:'Cost status'}];
export default function DieselCosts(){
 const {from}=useLocalSearchParams<{from?:string}>();
 const [desk,setDesk]=useState<Desk>(),[ledger,setLedger]=useState<DieselLedger>(),[view,setView]=useState('Tanker receipts');
 const [error,setError]=useState(''),[busy,setBusy]=useState(false),[opening,setOpening]=useState(false),[manual,setManual]=useState('');
 const [day,setDay]=useState(()=>new Date().toLocaleDateString('en-GB')),[qty,setQty]=useState(''),[value,setValue]=useState('');
 const refresh=useCallback(async()=>{const [d,l]=await Promise.all([getBuyingDesk(),getDieselLedger()]);setDesk(d);setLedger(l);},[]);
 useFocusEffect(useCallback(()=>{void refresh().catch(e=>setError(e.message));},[refresh]));
 useEffect(()=>{if(!opening)setValue('');},[manual,opening]);
 const last=ledger?.rows.at(-1);
 async function save(){if(busy)return;setBusy(true);setError('');
  try{if(opening)await buyingChange('diesel_opening',{date:parseJsplDateInput(day),litres:Number(qty),value:Number(value)});
   else await buyingChange('diesel_legacy_value',{receipt:Number(manual),amount:Number(value)});
   setOpening(false);setManual('');await refresh();
  }catch(e){setError((e as Error).message);}finally{setBusy(false);}
 }
 const columns:ReportColumn<DieselLoad>[]=[
  {key:'reference',title:'Fuel GRV',value:r=>'GRV-'+r.receipt},{key:'date',title:'Delivery date',value:r=>r.day},{key:'owner',title:'Company',value:r=>orderCompany(r.owner)},
  {key:'note',title:'Delivery note'},{key:'supplier',title:'Diesel supplier'},{key:'po',title:'PO',value:r=>'PO-'+r.po},
  {key:'requisition',title:'Book requisition',value:r=>r.paper},{key:'tanker',title:'Tanker litres',kind:'number'},{key:'dip',title:'Litres received',kind:'number'},
  {key:'loss',title:'Litres written off',kind:'number',value:r=>r.tanker-r.dip},{key:'rate',title:'Diesel $/L',value:r=>dollars(r.diesel_actual==null?r.estimate:r.diesel_actual/r.tanker,4)},
  {key:'diesel',title:'Diesel invoice',value:r=>r.diesel_invoice??'Outstanding'},{key:'carrier',title:'Haulier'},
  {key:'transport',title:'Transport invoice',value:r=>r.carrier?r.freight_invoice??'Outstanding':'Included'},
  {key:'freight',title:'Transport cost',value:r=>dollars(dieselCosts(r).freight)},
  {key:'cost',title:'Delivery cost',value:r=>dollars(dieselCosts(r).total)},{key:'status',title:'Cost status',value:r=>dieselCosts(r).status}];
 const exit=()=>from==='fuel'?router.replace('/(tabs)/home/fuel_admin_home' as never):router.replace({pathname:'/buying' as never,params:{view:'Receiving'}});
 return <ScrollView contentContainerStyle={S.page}><StockV2Header title="Diesel Received and fuel costing" backLabel={from==='fuel'?'← Fuel Admin':'← Receiving'} onStock={exit}/>
 {!!error&&<Text style={S.error}>{error}</Text>}
 {!desk||!ledger?<Text>Loading fuel costing…</Text>:<>
 {last&&<Text style={S.title}>{litres(last.balance)} · {last.average==null?'Awaiting valuation':dollars(last.average,4)+'/L'} · {last.valuation}</Text>}
 {!desk.diesel?.opening&&<Text style={S.muted}>Weighted costing starts from the tank’s opening litres and value.</Text>}
 {desk.access.is_admin&&!desk.diesel?.opening&&!opening&&<Button title="Enter opening fuel balance" onPress={()=>{setManual('');setOpening(true);}}/>}
 {opening&&<View style={S.row}><StockDateField label="Opening date (start of day)" value={day} onChange={setDay}/><Field numeric label="Opening litres" value={qty} onChange={setQty}/><Field numeric label="Opening total value ($)" value={value} onChange={setValue}/>
 <Button title="Save opening balance" disabled={busy||!parseJsplDateInput(day)||!qty.trim()||!value.trim()||Number(qty)<0||Number(value)<0} onPress={()=>void save()}/><Button title="Cancel" onPress={()=>setOpening(false)}/></View>}
 {desk.access.is_admin&&ledger.unpriced.length>0&&<View style={S.row}><Select label="Unpriced manual fuel receipt" options={ledger.unpriced.map(r=>({id:String(r.id),label:displayJsplDate(r.date)+' · '+r.supplier+' · '+litres(r.litres)+' (#'+r.id+')'}))} value={manual} onChange={v=>setManual(String(v??''))}/>
 {!!manual&&<><Field numeric label="Confirmed delivered cost ($)" value={value} onChange={setValue}/><Button title="Save receipt cost" disabled={busy||!(Number(value)>0)} onPress={()=>void save()}/></>}</View>}
 <Select label="Show" options={['Tanker receipts','Fuel movements'].map(id=>({id,label:id}))} value={view} onChange={v=>setView(String(v??'Tanker receipts'))}/>
 {view==='Fuel movements'?<StockReport dashboard="list" title="Fuel movements and weighted costs" primaryFilter="kind" rows={ledger.rows.slice().reverse()} columns={movementColumns} measures={['quantity']}/>:<StockReport dashboard="diesel" title="Diesel Received" primaryFilter="supplier" rows={desk.diesel?.loads??[]} columns={columns} measures={['tanker','dip','loss']}/>}</>}
 </ScrollView>;
}
