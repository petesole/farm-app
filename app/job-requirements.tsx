import {jsplColors as C} from '@/constants/jspl-design';
import {StockLineTable} from '@/components/jspl/StockLineTable';
import {useCallback,useEffect,useMemo,useState} from 'react';
import {useFocusEffect,useLocalSearchParams,router} from 'expo-router';
import {Pressable,ScrollView,Text,View} from 'react-native';
import {StockV2Header} from '@/components/jspl/StockV2Header';
import {JobOrderSummary} from '@/components/jspl/JobDestinationRequirements';
import {StockReport} from '@/components/jspl/StockReport';
import {StockButton as Button,StockField as Field,StockDateField,StockSelect as Select,StockRecovery,stockStyles as S} from '@/components/jspl/StockWorkflowControls';
import {stockMutation,stockRequest} from '@/utils/stock-workflow';
import {displayJsplDate,parseJsplDateInput} from '@/utils/jspl-input';
import type {ReportColumn} from '@/utils/stock-report';
import {FundingFields} from '@/components/jspl/BuyingFunding';
import {buyingChange,StockHint,stockHint,BoFunding,ordinaryFunding,orderCompany,orderCompanyOptions} from '@/utils/buying-desk';
import {stockParent,stockLocation} from '@/utils/stock-navigation';

type Row={key:string;item_code?:string;job_id:string;job_number:number;card_type:string;destination:string;kind:'part'|'sample'|'repair';description:string;ref:string|null;category_name:string;part_number:string|null;
 quantity:string;remaining:string;unit_price:string|null;supplier_id:string|null;supplier_name:string|null;owner_code:string|null;sent_on:string|null;declined_on:string|null;returned_on:string|null;verified_quantity:string;quote_ref:string|null;quote_work:string|null};
type Option={id:string;label:string};
type Portion={key:string;kind?:Row['kind'];owner_code?:string|null;stage:string;qty:number;po:string|null;trip:number|null;invoice:string|null;receipt_date:string|null;price:number|null;supplier:string|null;source:boolean;job_id:string;job_number:number;card_type:string;destination:string;category_name:string;description:string;ref:string|null};
type ReportRow=Portion&{requirement?:Row};
type Data={rows:Row[];progress?:Portion[];suppliers:Option[];owners:Option[];access:{is_admin:boolean;is_buyer:boolean;is_stock:boolean}};
const itemLink={fontSize:14,fontWeight:'700',color:C.primary,textDecorationLine:'underline',paddingVertical:4} as const;
const itemType=(kind?:string)=>kind==='repair'?'Repair':kind==='sample'?'Sample':'Part';
const today=()=>new Date().toLocaleDateString('en-GB');
function status(r:Row){
 if(r.declined_on)return r.sent_on&&!r.returned_on?'Awaiting return':'Declined';
 if(Number(r.verified_quantity)>=Number(r.quantity))return 'Received';
 if(Number(r.remaining)<=0)return 'Covered';
 if(r.kind!=='part'&&!r.sent_on)return 'Awaiting dispatch';
 if(r.kind==='repair'&&!r.quote_ref)return 'At supplier — awaiting quote';
 if(r.kind==='sample'&&!r.part_number)return 'At supplier — match from sample';
 return r.supplier_id?'Ready to order':'Choose supplier';
}
function canOrder(r:Row){return Number(r.remaining)>0&&!r.declined_on&&!!r.supplier_id&&(r.kind==='part'||!!r.sent_on)&&(r.kind!=='repair'||(!!r.quote_ref&&r.unit_price!=null));}
export default function JobRequirements({home=false,embedded=false,availability=[],companiesByOrder,initialLine:requestedLine,onDone,outstandingCount}:{home?:boolean;embedded?:boolean;availability?:StockHint[];companiesByOrder?:Record<string,string>;outstandingCount?:number;initialLine?:string;onDone?:()=>void}={}){
 const params=useLocalSearchParams<{job?:string;line?:string;from?:string;returnTo?:string}>();
 const initialLine=requestedLine??params.line;
 const [data,setData]=useState<Data>();const [scope,setScope]=useState('outstanding');
 const [po,setPO]=useState('');
 const [openQty,setOpenQty]=useState('');
 const homeParams=embedded?{returnTo:stockLocation('/buying',{view:'Job Cards'})}:{};
 const openCard=(id:string)=>router.push({pathname:'/job-cards',params:{...homeParams,from:'job-requirements',view:'outstanding',card:id}});
 const [selected,setSelected]=useState<Record<string,{qty:string;owner:string}>>({});
 const [funding,setFunding]=useState<Record<string,BoFunding>>({});
 const [edit,setEdit]=useState<Row|null>(null),[review,setReview]=useState(false);
 const [supplier,setSupplier]=useState(''),[price,setPrice]=useState(''),[date,setDate]=useState(today);
 const [reference,setReference]=useState(''),[work,setWork]=useState(''),[number,setNumber]=useState('');
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const linkedJob=params.job?(data?.rows.find(r=>r.job_id===params.job)??data?.progress?.find(r=>r.job_id===params.job)):undefined;
 const load=useCallback(async()=>{setData(await stockRequest('?job_requirements=1'));},[]);
 useFocusEffect(useCallback(()=>{
  let active=true;
  const refresh=()=>{if(active)void load().catch(e=>{if(active)setError(e.message);});};
  refresh();
  if(!embedded||edit||review)return ()=>{active=false;};
  const timer=setInterval(refresh,30000);
  if(typeof window!=='undefined')window.addEventListener('focus',refresh);
  return ()=>{active=false;clearInterval(timer);if(typeof window!=='undefined')window.removeEventListener('focus',refresh);};
 },[load,embedded,!!edit,review]));
 const buy=data?.access.is_buyer||data?.access.is_admin;
 const portions=useMemo<ReportRow[]>(()=>{
  const requirements=new Map((data?.rows??[]).map(r=>[r.key,r]));
  const progress=data?.progress??(data?.rows??[]).map(r=>({...r,stage:status(r),qty:Number(r.remaining),po:null,trip:null,invoice:null,receipt_date:null,price:r.unit_price==null?null:Number(r.unit_price),supplier:r.supplier_name,source:Number(r.remaining)>0}));
  return progress.filter(p=>(scope==='received')===(p.stage==='Received')).map(p=>({...p,requirement:requirements.get(p.key)}));
 },[data,scope]);
 const openAmounts=new Map((data?.progress??[]).filter(p=>p.source).map(p=>[p.key,Number(p.qty)]));
 const orderableQuantity=(r:Row)=>data?.progress?(openAmounts.get(r.key)??0):Number(r.remaining);
 const chosen=(data?.rows??[]).filter(r=>selected[r.key]);
 const groups=new Map<string,Row[]>();
 chosen.forEach(r=>{
  const groupKey=JSON.stringify([r.supplier_id,selected[r.key].owner]);
  const group=groups.get(groupKey);
  if(group)group.push(r);else groups.set(groupKey,[r]);
 });
 const open=useCallback((r:Row)=>{setEdit(r);setSupplier(String(r.supplier_id??''));setPrice(String(r.unit_price??''));setReference(r.quote_ref??'');setWork(r.quote_work??'');setNumber(r.part_number??'');setDate(today());setError('');setNotice('');},[]);
 useEffect(()=>{if(initialLine&&data){const row=data.rows.find(r=>r.key===initialLine);if(row)open(row);else setError('This requirement has changed. Close and reopen it.');}},[initialLine,data,open]);
 const editableQty=edit?(data?.progress?.find(p=>p.key===edit.key&&p.source)?.qty??(data?.progress?0:Number(edit.remaining))):0;
 useEffect(()=>{setOpenQty(String(Number(editableQty)));},[edit?.key,editableQty]);
 const columns=useMemo<ReportColumn<ReportRow>[]>(()=>[
  {key:'card',title:'Job Card',exportValue:true,value:r=>'JC-'+r.job_number,onPress:r=>openCard(r.job_id)},
  {key:'po',title:'BO / PO',filterWith:'card',exportValue:true,value:r=>r.po??'',onPress:r=>{if(r.po?.startsWith('BO-'))router.push({pathname:'/buying',params:{view:'BOs',bo:r.po.slice(3)}});else if(r.po)setPO(r.po)}},
  {key:'trip',title:'Town Order',value:r=>r.trip?'TL-'+r.trip:''},
  {key:'company',title:'Company',value:r=>orderCompany((r.po&&companiesByOrder?.[r.po])||r.requirement?.owner_code||r.owner_code)},
  {key:'type',title:'Job type',value:r=>r.card_type},
  {key:'destination',title:'Asset / trace',value:r=>r.destination},
  {key:'category',title:'Category',value:r=>r.category_name},
  {key:'supplier',title:'Supplier',value:r=>r.supplier??''},
  {key:'quantity',title:'Qty',kind:'number',value:r=>Number(r.qty)},
  {key:'item',title:'Item',value:r=>r.description},
  {key:'price',title:'Unit price',value:r=>r.price==null?'':Number(r.price).toFixed(2)},
  {key:'total_cost',title:'Total cost',kind:'number',decimals:2,totalTitle:'Priced total',filterable:false,value:r=>{
   if(r.price==null)return '';
   const cents=Number((Number(r.qty)*Number(r.price)*100).toPrecision(15));
   return Math.round(cents)/100;
  }},
  {key:'stage',title:'Status',value:r=>r.stage},
  {key:'kind',title:'Item type',value:r=>itemType(r.requirement?.kind??r.kind)},
  {key:'ref',title:'Sample / repair reference',value:r=>r.ref??''},
  ...(scope==='received'?[{key:'date',title:'Receipt date',value:(r:ReportRow)=>r.receipt_date?displayJsplDate(r.receipt_date):''},{key:'invoice',title:'Invoice',value:(r:ReportRow)=>r.invoice??''}]:[])
 ],[scope,params.from,companiesByOrder,embedded]);
 const toggle=(r:Row)=>setSelected(old=>{const next={...old};if(next[r.key])delete next[r.key];else next[r.key]={qty:String(orderableQuantity(r)),owner:r.owner_code??(data?.owners.length===1?data.owners[0].id:'')};return next;});
 async function save(command:string){
  if(busy)return;setBusy(true);setError('');setNotice('');
  try{
   const payload=command==='amend_open_quantity'?{key:edit?.key,open_quantity:Number(openQty),previous_open:Number(editableQty),previous_total:Number(edit?.quantity)}:command==='submit'?{date:parseJsplDateInput(date),funding_groups:[...groups].map(([key,rows])=>({owner:selected[rows[0].key].owner,supplier_id:rows[0].supplier_id,funding:funding[key]??ordinaryFunding})),lines:chosen.map(r=>({key:r.key,quantity:Number(selected[r.key].qty),owner:selected[r.key].owner,unit_price:r.unit_price,supplier_id:r.supplier_id}))}:
     {key:edit?.key,supplier_id:supplier||null,unit_price:price.trim()?Number(price):null,reference,work,part_number:number,date:parseJsplDateInput(date)};
   const res=command==='submit'?{result:await buyingChange('submit_jobs',payload)}:await stockMutation('job-requirements',{action:'job_requirement',command,payload});
   if(command==='submit'){setReview(false);setSelected({});setFunding({});setNotice('Sent to Admin · '+res.result.requests.map((n:number)=>'BO-'+n).join(', '));}
   else{setEdit(null);setNotice('Job Card requirement updated.');}
   await load();if(initialLine){if(onDone)onDone();else if(params.returnTo)router.replace(stockParent(params).href);}
  }catch(e){setError((e as Error).message)}finally{setBusy(false)}
 }
 const validDate=!!parseJsplDateInput(date);
 const back=()=>{if(busy)return;if(onDone)onDone();else if(params.line&&params.returnTo)router.replace(stockParent(params).href);else if(edit)setEdit(null);else if(review)setReview(false);else router.replace(params.returnTo||home?stockParent(params,home).href:'/buying');};
 const Container=embedded?View:ScrollView;
 return <Container {...(embedded?{style:{gap:12}}:{contentContainerStyle:S.page})}>{(!embedded||edit||review)&&<StockV2Header title={edit?(edit.ref||'Job Card '+edit.job_number):review?'Review Buying Orders':'Job Card Requirements'} backLabel={onDone?'← New Job Card':edit||review?'← Requirements':params.returnTo||home?stockParent(params,home).label:'← Buying'} onStock={back}/>}
 {po?<JobOrderSummary reference={po} onClose={()=>setPO('')}/>:null}
 {error?<><Text style={S.error}>{error}</Text><StockRecovery scope="job-requirements" onRecovered={load}/></>:null}{notice?<Text style={S.success}>{notice}</Text>:null}
 {edit?<><Text style={S.title}>Job Card {edit.job_number} · {edit.destination}</Text><Text>{edit.description} · {status(edit)}</Text>
 {buy&&editableQty>0&&!edit.declined_on?<View style={S.row}><Field label="Open quantity" numeric value={openQty} onChange={setOpenQty}/><Button title="Save open quantity" disabled={busy||!Number.isFinite(Number(openQty))||Number(openQty)<=0||Number(openQty)===Number(editableQty)||Number(openQty)>100000} onPress={()=>void save('amend_open_quantity')}/></View>:null}
 {edit.sent_on?<Text>Sent {displayJsplDate(edit.sent_on)} · {edit.supplier_name}</Text>:null}
 {buy&&!edit.declined_on&&Number(editableQty)>0?<><Select label="Supplier" options={data?.suppliers??[]} value={supplier||null} disabled={!!edit.sent_on||busy} onChange={v=>setSupplier(String(v??''))}/>
 {edit.kind!=='part'&&!edit.sent_on?<><StockDateField label="Dispatch date" value={date} onChange={setDate}/><Button title="Record dispatch to supplier" disabled={busy||!supplier||!validDate} onPress={()=>void save('dispatch')}/></>:null}
 {edit.kind==='part'||edit.sent_on?<><Field label="Unit price" numeric value={price} onChange={setPrice}/>
 {edit.kind==='repair'?<><Field label="Supplier quote reference" value={reference} onChange={setReference}/><Field label="Quoted repair work" value={work} onChange={setWork}/></>:null}
 {edit.kind==='sample'?<Field label="Part number (if known)" value={number} onChange={setNumber}/>:null}
 <Button title={edit.kind==='repair'?'Save repair quote':'Save supplier / price'} disabled={busy||!supplier||!!price&&(!Number.isFinite(Number(price))||Number(price)<0)||edit.kind==='repair'&&(!price||!reference.trim()||!work.trim())} onPress={()=>void save(edit.kind==='part'?'source':'quote')}/></>:null}
 {edit.kind!=='part'?<Button title={edit.sent_on?'Decline quote / request return':'Cancel unsent requirement'} disabled={busy} onPress={()=>void save('decline')}/>:null}</>:null}
 {edit.declined_on&&edit.sent_on&&!edit.returned_on&&data?.access.is_stock?<><StockDateField label="Returned on" value={date} onChange={setDate}/><Button title="Record item returned" disabled={!validDate||busy} onPress={()=>void save('return_item')}/></>:null}
 </>:initialLine?<Text style={S.muted}>{error?'':'Loading requirement…'}</Text>:review?<><StockDateField label="Order date" value={date} onChange={setDate}/>
 {[...groups].map(([groupKey,rows])=><View style={S.card} key={groupKey}><Text style={S.title}>{rows[0].supplier_name} · {orderCompany(selected[rows[0].key].owner)||'Choose company'}</Text>
 {selected[rows[0].key].owner==='JS'&&<FundingFields value={funding[groupKey]??ordinaryFunding} onChange={v=>setFunding(old=>({...old,[groupKey]:v}))}/>}{rows.length>0&&<StockLineTable fit columns={[
   {label:'Job Card',width:100},{label:'Asset / trace',width:135},{label:'Category',width:120},
   ...(rows.some(r=>!r.owner_code)?[{label:'Company',width:135}]:[]),
   {label:'Order quantity',width:125},{label:'Item',width:225,grow:1},{label:'Unit price',width:105},
  ]} rows={rows.map(r=>{
   const hint=stockHint(availability,r.item_code,selected[r.key].owner);
   return {key:r.key,cells:[
    <Text>JC-{r.job_number}</Text>,<Text>{r.destination}</Text>,<Text>{r.category_name}</Text>,
    ...(rows.some(line=>!line.owner_code)?[r.owner_code?<Text>{orderCompany(r.owner_code)}</Text>:<Select hideLabel label="Order for" value={selected[r.key].owner||null} options={orderCompanyOptions(data?.owners??[])} onChange={v=>setSelected(old=>({...old,[r.key]:{...old[r.key],owner:String(v??'')}}))}/>]:[]),
    <Field hideLabel label="Order quantity" numeric value={selected[r.key].qty} onChange={qty=>setSelected(old=>({...old,[r.key]:{...old[r.key],qty}}))}/>,
    <View><Text>{r.description}</Text>{r.kind!=='part'&&<Text style={{color:C.danger,fontWeight:'700'}}>({itemType(r.kind)})</Text>}{r.ref&&<Text style={S.muted}>{r.ref}</Text>}{!!hint&&<Text style={S.muted}>{hint}</Text>}{r.quote_work?<Text>{r.quote_ref} - {r.quote_work}</Text>:null}</View>,
    <Text>{r.unit_price==null?'Price pending':Number(r.unit_price).toFixed(2)}</Text>
   ]};
  })}/>}
 <Text>{rows.some(r=>r.unit_price==null)?'Priced subtotal':'Total'} · {rows.reduce((v,r)=>v+Number(r.unit_price??0)*Number(selected[r.key].qty),0).toFixed(2)}</Text></View>)}
 <Button title="Send to Admin for authorisation" disabled={busy||!validDate||!chosen.length||chosen.some(r=>!canOrder(r)||!selected[r.key].owner||!(Number(selected[r.key].qty)>0&&Number(selected[r.key].qty)<=orderableQuantity(r)))} onPress={()=>void save('submit')}/></>:data?<>
 <View style={[S.row,{alignItems:'flex-end',gap:8}]}>
 {buy?<Button dense title="New Job Card" onPress={()=>router.push({pathname:'/job-cards',params:{view:'new',from:'job-requirements',...homeParams}})}/>:null}
 <Button dense title={outstandingCount==null?'Outstanding Job Cards':'Outstanding Job Cards ('+outstandingCount+')'} onPress={()=>router.push({pathname:'/job-cards',params:{view:'outstanding',from:'job-requirements',...homeParams}})}/>
 <Button dense title="Historical Job Cards" onPress={()=>router.push({pathname:'/job-cards',params:{view:'history',from:'job-requirements',...homeParams}})}/>
  <View style={{width:185,maxWidth:'100%'}}><Select dense label="Show requirements" value={scope} options={[{id:'outstanding',label:'Outstanding'},{id:'received',label:'Received'}]} onChange={v=>setScope(String(v??'outstanding'))}/></View>
  {params.job&&!linkedJob?<Button dense title="Show all Job Cards" onPress={()=>router.setParams({job:''})}/>:null}
  {buy&&scope==='outstanding'?<Button dense title={'Review selected lines ('+chosen.length+')'} disabled={!chosen.length} onPress={()=>{setDate(today());setReview(true)}}/>:null}
 </View>
 {buy&&scope==='outstanding'&&<Text style={S.muted}>Tick lines for a BO. Select an underlined item to edit its supplier or price.</Text>}
 <StockReport dashboard="jobs" primaryFilter="destination" key={params.job||'all'} initialFilters={linkedJob?{card:'JC-'+linkedJob.job_number}:undefined} title={scope==='received'?'Received Job Card items':'Outstanding Job Card items'} columns={columns} measures={['quantity','total_cost']} rows={params.job&&!linkedJob?[]:portions} renderCell={(p,c)=>{
  const r=p.requirement;
  if(c.key==='card'&&buy&&scope==='outstanding'&&p.source&&r&&canOrder(r))return <View style={{flexDirection:'row',alignItems:'center',flexWrap:'wrap',gap:4}}>
   <Pressable accessibilityRole="checkbox" accessibilityLabel={'Select '+(r.ref??r.description)+' for BO'} accessibilityState={{checked:!!selected[r.key]}} onPress={()=>toggle(r)} hitSlop={3}><Text style={S.title}>{selected[r.key]?'\u2611':'\u2610'}</Text></Pressable>
   <Pressable accessibilityRole="button" accessibilityLabel={'Job Card JC-'+p.job_number} onPress={()=>openCard(p.job_id)}><Text style={itemLink}>JC-{p.job_number}</Text></Pressable>
  </View>;
  if(c.key==='item'&&p.source&&r&&scope==='outstanding')return <Pressable accessibilityRole="button" accessibilityLabel={'Open item '+p.description+' on JC-'+p.job_number} onPress={()=>open(r)}><Text style={itemLink}>{p.description}</Text></Pressable>;
  return undefined;
 }}/>
 </>:null}</Container>;
}
