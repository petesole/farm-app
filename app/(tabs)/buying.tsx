import {useCallback,useEffect,useRef,useState} from 'react';
import {router,useFocusEffect,useLocalSearchParams} from 'expo-router';
import {Pressable,ScrollView,Text,View,useWindowDimensions} from 'react-native';
import {StockV2Header} from '@/components/jspl/StockV2Header';
import {StockButton as Button,StockField as Field,StockSelect as Select,stockStyles as S} from '@/components/jspl/StockWorkflowControls';
import {StockReport} from '@/components/jspl/StockReport';
import {ServiceEditor,IssueService,DirectEditor,IssueEditor,MatchJobNotes,Action} from '@/components/jspl/BuyingOrderEditor';
import {DieselAccept,DieselInvoice,DieselIssue,DieselOrderEditor,litres} from '@/components/jspl/DieselBuying';
import {BoFundingEditor} from '@/components/jspl/BuyingFunding';
import {NewTownTrip,PickTrip,TripDetails} from '@/components/jspl/BuyingTripEditor';
import JobRequirements from '../job-requirements';
import {buyingChange,getBuyingDesk,BuyingLine,Desk,orderCompany,StockMove,PurchaseLine,Repair,TownTrip} from '@/utils/buying-desk';
import {displayJsplDate} from '@/utils/jspl-input';
import {stockLocation} from '@/utils/stock-navigation';
import {stockRequest} from '@/utils/stock-workflow';
import {ReportColumn,reportHTML} from '@/utils/stock-report';
import {printStockSheet} from '@/utils/stock-sheet';
import {jsplColors as C} from '@/constants/jspl-design';

const lists=['Job Cards','Direct Orders','BOs','Authorisations','POs','Town Trips','Out for Repair','Receiving','Outstanding GRVs','Allocations'] as const;
type List=typeof lists[number];
type Panel={kind:'dieselAccept'|'dieselInvoice'|'direct'|'funding'|'approve'|'issue'|'print'|'trip'|'newTrip'|'matchNote'|'move'|'reviewMove'|'cancelBO'|'cancelPO'|'planCollection'|'repair'|'planRepair';id?:string};
type Note={document_id:number;delivery_note:string;supplier_name:string;item_name:string;quantity:number;owner_code:string;document_date:string};
type Card={id:string;job_number:number;vehicle_name:string;closed_at:string|null;parts:{part_id:number;item_code:string;direct_expense:boolean;item_name:string;owner_code:string;reserved:number;issued:number;quantity:number;available?:number;cancelled_quantity?:number}[]};
const col=<T,>(key:string,title:string,value:(r:T)=>unknown,width=145):ReportColumn<T>=>({key,title,value,width});
const link=<T,>(key:string,title:string,value:(r:T)=>string,onPress:(r:T)=>void,width=150):ReportColumn<T>=>({key,title,value,onPress,width,exportValue:true});
const state=(r:BuyingLine)=>({pending:'Awaiting authorisation',approved:r.available>0?'Approved':r.cancelled>0?'Balance cancelled':'Fully ordered',draft:'Draft',rejected:'Returned'}[r.status]??r.status);
const ref=(n:number|null)=>n?'JC-'+n:'';
export default function Buying(){
 const params=useLocalSearchParams<{view?:string;bo?:string;trip?:string}>();
 const view:List=lists.includes(params.view as List)?params.view as List:'Job Cards';
 const {width}=useWindowDimensions();
 const narrowDesk=width>=701&&width<1000;
 const [desk,setDesk]=useState<Desk>(),[panel,setPanel]=useState<Panel|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const [directType,setDirectType]=useState('Stock inputs');
 const [authorisationSupplier,setAuthorisationSupplier]=useState('');
 const [sourcePart,setSourcePart]=useState(''),[moveQty,setMoveQty]=useState('');
 const [notes,setNotes]=useState<Note[]>([]),[cards,setCards]=useState<Card[]>([]),[reason,setReason]=useState(''),[busy,setBusy]=useState(false);
 const saving=useRef(false);
 const load=useCallback(async()=>{
  const value=await getBuyingDesk();setDesk(value);
  if(view==='Outstanding GRVs')setNotes((await stockRequest('?outstanding_dnotes=1')).rows??[]);
  if(view==='Allocations')setCards((await stockRequest('?job_cards=1')).cards??[]);
 },[view]);
 useFocusEffect(useCallback(()=>{
  let active=true;
  const check=()=>{if(active&&!saving.current)void load().catch(e=>{if(active)setError(e.message)});};
  check();const timer=setInterval(check,30000);
  if(typeof window!=='undefined')window.addEventListener('focus',check);
  return ()=>{active=false;clearInterval(timer);if(typeof window!=='undefined')window.removeEventListener('focus',check);};
 },[load]));
 const open=(kind:Panel['kind'],id?:string|number)=>{setDirectType('Stock inputs');setPanel({kind,id:id==null?undefined:String(id)});setReason('');setSourcePart('');setMoveQty('');setError('');setNotice('');};
 const goto=(path:string,extra:Record<string,string>={})=>router.push({pathname:path as never,params:{from:'buying',returnTo:stockLocation('/buying',{view}),...extra}});
 const save:Action=async(cmd,payload,message)=>{
  if(saving.current)return false;saving.current=true;setBusy(true);setError('');setNotice('');
  try{const result=await buyingChange(cmd,payload);setPanel(null);setNotice(message+(result?.po?' PO-'+result.po:''));
   await load();return true;
  }catch(e){setError((e as Error).message);return false;}finally{saving.current=false;setBusy(false);}
 };
 useEffect(()=>{if(params.bo&&desk){const b=desk.bos.find(r=>String(r.number)===params.bo);if(b)setPanel({kind:'approve',id:b.id});}},[params.bo,!!desk]);
 const admin=!!desk?.access.is_admin;
 useEffect(()=>{if(params.trip&&desk?.trips.some(t=>t.id===params.trip))setPanel({kind:'trip',id:params.trip});},[params.trip,!!desk]);
 const tabs=lists.filter(tso=>tso!=='Authorisations'||admin);
 const counts:Partial<Record<List,number>>=desk?{'Authorisations':new Set(desk.bos.filter(b=>b.status==='pending').map(b=>b.id)).size+desk.moves.filter(m=>m.status==='pending').length,'Out for Repair':desk.repairs.filter(r=>!r.closed).length}:{};
 const boRows=desk?.bos.filter(b=>b.id===panel?.id)??[],bo=boRows[0];
 const cancellingBO=desk?.bos.find(r=>r.id+'/'+r.position===panel?.id),cancellingPO=desk?.pos.find(r=>(r.kind==='diesel'?'diesel/'+r.id:String(r.id))===panel?.id);
 const poRows=desk?.pos.filter(p=>String(p.po)===panel?.id)??[],po=poRows[0];
 const fuel=desk?.diesel,orderDiesel=fuel?.orders.find(o=>o.id===panel?.id),poDiesel=fuel?.pos.find(p=>String(p.id)===panel?.id);
 const fuelBill=panel?.kind==='dieselInvoice'?fuel?.loads.find(l=>String(l.receipt)===panel.id?.split('/')[0]):undefined;
 const jobNote=desk?.job_notes.find(r=>r.receipt+'/'+r.line===panel?.id);
 const repair=desk?.repairs.find(r=>String(r.id)===panel?.id),trip=desk?.trips.find(t=>t.id===panel?.id);
 const boCols:ReportColumn<BuyingLine>[]=[
  link('number','BO',r=>'BO-'+r.number,r=>open('approve',r.id),100),col('owner','Company',r=>orderCompany(r.owner),105),col('requisition','Finance Aid requisition',r=>r.finance_aid?r.requisition_no??'Awaiting book number':'',185),col('supplier','Supplier',r=>r.supplier,190),col('job','Job Card',r=>ref(r.job_number),120),
  col('destination','Asset / trace',r=>r.destination,170),col('item','Item',r=>r.item,220),col('qty','Requested',r=>r.authorised,115),col('price','Unit price',r=>r.price??(r.line?.kind==='diesel'?'Awaiting price':null),130),
  col('balance','Still to order',r=>r.available,135),col('awaiting','On PO, awaiting receipt',r=>r.awaiting_receipt??0,155),col('funding','Funding',r=>r.finance_aid?'Finance Aid':'Ordinary purchase',155),col('state','Status',state,175),col('kind','Item type',r=>r.line?.kind==='repair'?'Repair':r.line?.kind==='sample'?'Sample':'')];
 const poCols:ReportColumn<PurchaseLine>[]=[link('reference','PO',r=>r.reference,r=>open('print',r.po),125),col('owner','Company',r=>orderCompany(r.owner),105),col('requisition','Finance Aid requisition',r=>r.requisition_no??'',185),col('supplier','Supplier',r=>r.supplier,180),col('bo','BO',r=>r.bo_number?'BO-'+r.bo_number:'',105),
 col('job','Job Card',r=>ref(r.job_number),105),col('item','Item',r=>r.item,210),col('qty','Ordered',r=>r.quantity,100),col('price','Unit price',r=>r.price??(r.kind==='diesel'?'Awaiting price':null),140),col('received','Received',r=>r.received,100),col('collection','Collection',r=>r.kind==='service'?(r.paid?'Paid':r.trip_number?'On town trip':'Awaiting payment'):r.received>=r.quantity-r.released?(r.released?'Balance returned to BO':'Received'):r.kind==='diesel'?'Awaiting tanker':r.collected>=r.quantity?'Awaiting receipt':r.paid>0&&r.to_collect>0?'Paid · awaiting collection':r.trip_number?'On town list':'Awaiting collection',195),col('paid','Paid on PO',r=>r.paid,130),col('released','Back on BO',r=>r.released,115),col('terms','Payment terms',r=>r.terms,180),col('trip','Town order',r=>r.trip_number?'TL-'+r.trip_number:'',110),col('destination','Asset / trace',r=>r.destination??'Stores'),col('kind','Item type',r=>r.kind==='repair'?'Repair':r.kind==='sample'?'Sample':'')];
 const selected=(list:List)=>{setPanel(null);setError('');setNotice('');router.setParams({view:list,bo:''});};
 function content(){
  if(!desk)return <Text style={S.muted}>{error?'':'Loading Buying…'}</Text>;
  const parts=cards.filter(c=>!c.closed_at).flatMap(c=>c.parts.filter(p=>!p.direct_expense).map(p=>({...p,card:c.id,number:c.job_number,asset:c.vehicle_name})));
  if(panel){
   if(panel.kind==='cancelBO'&&cancellingBO||panel.kind==='cancelPO'&&cancellingPO){
    const isBO=panel.kind==='cancelBO',row=isBO?cancellingBO!:cancellingPO!;
    const qty=isBO?cancellingBO!.available:cancellingPO!.to_collect;
    return <><Text style={S.title}>{isBO?'BO-'+cancellingBO!.number:cancellingPO!.reference} · {row.item}</Text><Text>{qty} {isBO?'still to order':'uncollected units will return to the BO'}</Text><Field label="Reason for cancellation" value={reason} onChange={setReason}/><Button title="Confirm cancellation" disabled={busy||reason.trim().length<3} onPress={()=>void save(isBO&&cancellingBO!.line?.kind==='diesel'?'diesel_cancel_bo':!isBO&&cancellingPO!.kind==='diesel'?'diesel_release':isBO?'cancel_bo_balance':'cancel_po_balance',{...(isBO?{version:cancellingBO!.version}:{po:cancellingPO!.po}),...(isBO?{bo:cancellingBO!.id,position:cancellingBO!.position}:{line:cancellingPO!.id}),reason:reason.trim(),expected:qty},'Outstanding balance cancelled.')}/></>;
   }
   if(panel.kind==='move'){
    const target=parts.find(p=>String(p.part_id)===panel.id);
    if(!target)return <Text>The target Job Card has changed.</Text>;
    const sources=parts.filter(p=>p.card!==target.card&&p.item_code===target.item_code&&p.owner_code===target.owner_code&&p.reserved>0);
    const source=sources.find(p=>String(p.part_id)===sourcePart);
    return <><Text style={S.title}>{target.item_name} · Issue to {target.asset} · JC-{target.number}</Text><View style={S.row}><Select label="Stock currently held for" options={sources.map(p=>({id:String(p.part_id),label:p.asset+' · JC-'+p.number+' · '+p.reserved+' reserved'}))} value={sourcePart} onChange={v=>setSourcePart(String(v??''))}/><Field label="Quantity to reallocate" numeric value={moveQty} onChange={setMoveQty}/></View><Button title="Request Admin authorisation" disabled={busy||!source||Number(moveQty)<=0||Number(moveQty)>Math.min(source.reserved,target.quantity-target.issued-target.reserved-(target.cancelled_quantity??0))} onPress={()=>void save('request_move',{source:Number(sourcePart),target:target.part_id,quantity:Number(moveQty)},'Stock reallocation sent to Admin.')}/></>;
   }
   if(panel.kind==='reviewMove'){
    const m=desk.moves.find(x=>x.id===panel.id);if(!m)return <Text>Reallocation unavailable.</Text>;
    return <><Text style={S.title}>{m.item} · {m.quantity}</Text><Text>From {m.source} (JC-{m.from_job}) to {m.target} (JC-{m.to_job})</Text>{admin&&m.status==='pending'&&<><Button title="Authorise reallocation" disabled={busy} onPress={()=>void save('approve_move',{id:m.id},'Stock reservation transferred.')}/><Field label="Reason to return" value={reason} onChange={setReason}/><Button title="Return request" disabled={busy||reason.trim().length<3} onPress={()=>void save('return_move',{id:m.id,reason},'Reallocation returned.')}/></>}</>;
   }
   if(panel.kind==='direct')return <>{!panel.id&&<Select label="Direct Order type" options={['Stock inputs',...(fuel?['Diesel']:[]),'Service payment'].map(id=>({id,label:id==='Stock inputs'?'Petrol or lubricants':id}))} value={directType} onChange={v=>setDirectType(String(v??'Stock inputs'))}/>}
    {directType==='Service payment'||bo?.line?.kind==='service'?<ServiceEditor desk={desk} bo={bo} save={save} busy={busy}/>:fuel&&(directType==='Diesel'||orderDiesel)?<DieselOrderEditor key={panel.id??'diesel'} desk={desk} order={orderDiesel} save={save} busy={busy}/>:<DirectEditor key={panel.id??'new'} desk={desk} rows={boRows} save={save} busy={busy}/>}</>;
   if(panel.kind==='dieselAccept'&&poDiesel&&fuel&&admin)return <DieselAccept desk={desk} po={poDiesel} order={fuel.orders.find(o=>o.id===poDiesel.bo)!} save={save} busy={busy}/>;
   if(panel.kind==='dieselInvoice'&&fuelBill&&(admin||desk.access.is_buyer))return <DieselInvoice load={fuelBill} kind={panel.id?.endsWith('/transport')?'transport':'diesel'} save={save} busy={busy}/>;
   if(panel.kind==='issue'&&orderDiesel&&admin)return <DieselIssue order={orderDiesel} save={save} busy={busy}/>;
   if(panel.kind==='funding'&&bo)return <BoFundingEditor key={bo.id} bo={bo} admin={admin} busy={busy} save={save}/>;
   const service=desk.services?.find(s=>s.bo===bo?.id);
   if(panel.kind==='issue'&&service)return <IssueService service={service} save={save} busy={busy}/>;
   if(panel.kind==='issue'&&bo)return <IssueEditor desk={desk} first={bo} save={save} busy={busy}/>;
   if(panel.kind==='matchNote'&&jobNote)return <MatchJobNotes desk={desk} first={jobNote} save={save} busy={busy}/>;
   if(panel.kind==='newTrip')return <NewTownTrip desk={desk} save={save} busy={busy}/>;
   if(panel.kind==='trip'&&trip)return <TripDetails key={trip.id} trip={trip} desk={desk} save={save} busy={busy}/>;
   if(panel.kind==='planRepair'||panel.kind==='planCollection')return <PickTrip desk={desk} save={save} busy={busy} {...(panel.kind==='planRepair'?{repair:Number(panel.id)}:{line:Number(panel.id)})}/>;
   if(panel.kind==='approve'&&bo)return <><Text style={S.title}>BO-{bo.number} · {orderCompany(bo.owner)} · {bo.supplier} · {state(bo)}</Text>
    {bo.finance_aid&&<Text>Finance Aid growing account · {bo.requisition_no?'Requisition '+bo.requisition_no:'Awaiting book number'}</Text>}
    {!service&&!orderDiesel&&bo.owner==='JS'&&!bo.issued&&(admin||desk.access.is_buyer||bo.origin==='direct'&&desk.access.is_stock)&&(bo.status!=='approved'||admin||bo.finance_aid)&&<Button title="Edit BO funding" onPress={()=>open('funding',bo.id)}/>}
    {service&&<Text>{service.reference} · {service.period} · Cash USD {Number(service.amount).toFixed(2)}</Text>}
    {bo.reason&&<Text style={S.error}>{bo.reason}</Text>}
    <StockReport dashboard="orders" title={'BO-'+bo.number} rows={boRows} columns={boCols.slice(2)}/>
    {bo.status==='pending'&&admin&&<><Button title="Authorise BO" disabled={busy} onPress={()=>void save(orderDiesel?'diesel_approve':'approve_bo',{id:bo.id,bo:bo.id,version:bo.version},'BO authorised.')}/><View style={S.row}><Field label="Reason for returning" value={reason} onChange={setReason}/><Button title="Return to Buyer" disabled={busy||reason.trim().length<3} onPress={()=>void save(orderDiesel?'diesel_return':'return_bo',{id:bo.id,bo:bo.id,version:bo.version,reason:reason.trim()},'BO returned.')}/></View></>}
    {bo.origin==='direct'&&['draft','rejected'].includes(bo.status)&&<Button title="Edit Direct Order" onPress={()=>{
      if(boRows.every(r=>desk.stock_order_codes?.includes(r.line.item_code)))goto('/stock-direct-order',{order:bo.id});
      else open('direct',bo.id);
    }}/>}
    {bo.status==='approved'&&admin&&boRows.some(r=>r.available>0)&&<Button title={orderDiesel?'Create diesel PO':service?'Issue cash PO':'Create supplier PO'} disabled={!orderDiesel&&!!bo.finance_aid&&!bo.requisition_no} onPress={()=>open('issue',bo.id)}/>}
    {admin&&!service&&bo.status==='approved'&&boRows.filter(r=>r.available>0).map(r=><Button key={r.position} title={'Cancel unused balance · '+r.item} onPress={()=>open('cancelBO',r.id+'/'+r.position)}/>)}</>;
   if(panel.kind==='print'&&po){
    const rows=poRows.map(r=>({bo:r.bo_number?'BO-'+r.bo_number:'',requisition:r.requisition_no??'',item:r.item,quantity:r.quantity,price:r.price==null?'Awaiting price':Number(r.price).toFixed(2),value:r.price==null?'Awaiting price':(r.quantity*r.price).toFixed(2)}));
    const cols=[{key:'bo',title:'Buying Order'},...(poRows.some(r=>r.finance_aid)?[{key:'requisition',title:'Finance Aid requisition'}]:[]),{key:'item',title:'Item'},{key:'quantity',title:'Quantity'},{key:'price',title:'Unit price'},{key:'value',title:'Amount'}];
    const issuer=po.owner==='JS'?undefined:desk.owners.find(o=>o.id===po.owner)?.label??orderCompany(po.owner);
    const payment=desk.services?.find(s=>s.po===po.po);
    const details=[payment?.reference,payment?.period,po.supplier,'Order for '+orderCompany(po.owner),displayJsplDate(po.date),po.terms,poDiesel?(poDiesel.separate?'Separate transport invoice':'Transport included in diesel price'):null,poRows.some(r=>r.price==null)?'Price awaiting invoice':'Total '+poRows.reduce((a,r)=>a+Number(r.price)*r.quantity,0).toFixed(2)].filter(Boolean).join(' · ');
    return <><Text style={S.title}>{po.reference} · {po.supplier}</Text><Text>{details}</Text><Button title="Print supplier PO" onPress={()=>printStockSheet(reportHTML('Purchase Order '+po.reference,cols,rows,details,issuer),setError)}/>
    <StockReport dashboard="purchases" title={po.reference} rows={poRows} columns={poCols.filter(c=>c.key!=='reference'&&c.key!=='supplier')}/>
    {poDiesel&&admin&&poDiesel.litres-poDiesel.received-poDiesel.released>0&&<Button title="Accept diesel delivery" onPress={()=>open('dieselAccept',poDiesel.id)}/>}
    {poDiesel&&fuel&&fuel.loads.filter(l=>l.po===poDiesel.id).map(l=><Text key={l.receipt}>Fuel GRV-{l.receipt} · {l.note} · tanker {litres(l.tanker)} · dip {litres(l.dip)} · loss {litres(l.tanker-l.dip)} · diesel {l.diesel_invoice??'invoice outstanding'} · transport {l.carrier?(l.freight_invoice??'invoice outstanding'):'included'}</Text>)}
    {admin&&poRows.filter(r=>r.bo_id&&r.kind!=='service'&&r.kind!=='diesel'&&r.kind!=='repair'&&!r.trip_id&&r.to_collect>0&&r.status==='approved').map(r=><Button key={r.id} title={'Arrange collection · '+r.item+' × '+r.to_collect} onPress={()=>open('planCollection',r.id)}/>)}
    {admin&&poRows.filter(r=>r.bo_id&&r.kind!=='service'&&r.status==='approved'&&!r.paid&&!r.trip_id&&r.to_collect>0).map(r=><Button key={r.id} title={'Cancel uncollected balance · '+r.item} onPress={()=>open('cancelPO',r.kind==='diesel'?'diesel/'+r.id:r.id)}/>)}</>;
   }
   if(panel.kind==='repair'&&repair)return <><Text style={S.title}>{repair.ref} · {repair.item}</Text><Text>{ref(repair.job_number)} · {repair.destination} · {repair.supplier} · {repair.stage}</Text>
    {!repair.closed&&<View style={S.row}><Button title="Job Card / supplier quote" onPress={()=>goto('/job-requirements',{line:repair.key})}/>
     {admin&&!repair.trip&&repair.supplier&&(!repair.sent||repair.ready||repair.declined)&&<Button title={repair.sent?'Plan return collection':'Plan drop-off'} onPress={()=>open('planRepair',repair.id)}/>}
     {(admin||desk.access.is_buyer)&&repair.sent&&!repair.ready&&!repair.declined&&<Button title="Mark ready for collection" disabled={busy} onPress={()=>void save('ready_repair',{repair:repair.id},'Repair ready for collection.')}/>}</View>}</>;
   return <Text>This record has changed. Reopen it from the list.</Text>;
  }
  if(view==='Job Cards')return <JobRequirements embedded home availability={desk.availability} companiesByOrder={Object.fromEntries([...desk.bos.map(b=>['BO-'+b.number,b.owner]),...desk.pos.map(p=>[p.reference,p.owner])])}/>;
  if(view==='Direct Orders')return <><View style={S.row}><Button title="New Direct Order" onPress={()=>open('direct')}/><Button title="Manage suppliers" onPress={()=>goto('/stock-v2-suppliers')}/></View><StockReport dashboard="orders" key={view} primaryFilter="item" title="Direct Orders" rows={desk.bos.filter(b=>b.origin==='direct')} columns={boCols}/></>;
  if(view==='BOs'||view==='Authorisations')return <>{view==='Authorisations'&&<View style={S.row}><Button title="Verify receipts" onPress={()=>goto('/stock-v2-approvals',{view:'receipt'})}/><Button title="Outstanding issues" onPress={()=>goto('/outstanding-issues')}/><Button title="Earlier PO requests" onPress={()=>goto('/stock-v2-approvals',{view:'po'})}/></View>}
   <StockReport dashboard="orders" key={view} primaryFilter="supplier" onPrimaryFilterChange={view==='Authorisations'?setAuthorisationSupplier:undefined} title={view} rows={desk.bos.filter(b=>view==='Authorisations'?b.status==='pending':b.status!=='draft')} columns={boCols}/>
   {view==='Authorisations'&&!authorisationSupplier&&desk.moves.some(m=>m.status==='pending')&&<><Text style={S.title}>Stock reallocations</Text><StockReport<StockMove> dashboard="list" title="Stock reallocations" rows={desk.moves.filter(m=>m.status==='pending')} columns={[link('item','Review reallocation',r=>r.item,r=>open('reviewMove',r.id),195),col('from','From asset',r=>r.source),col('to','To asset',r=>r.target),col('quantity','Quantity',r=>r.quantity)]}/></>}</>;
  if(view==='POs')return <StockReport dashboard="purchases" key={view} primaryFilter="supplier" title="Purchase Orders" rows={desk.pos} columns={poCols}/>;
  if(view==='Town Trips')return <>{admin&&<View style={S.row}><Button title="New town trip" onPress={()=>open('newTrip')}/></View>}<StockReport<TownTrip> dashboard="list" title="Town Trips" rows={desk.trips} columns={[
   link<TownTrip>('number','Town trip',r=>'TL-'+r.number,r=>open('trip',r.id)),col('date','Trip date',r=>r.date),col('driver','Driver',r=>r.driver),col('supplier','Suppliers',r=>[...new Set([...r.lines,...r.repairs].map(l=>l.supplier))].join(', '),235),col('status','Status',r=>r.closed?'Completed':'Open')]}/></>;
  if(view==='Out for Repair')return <StockReport<Repair> dashboard="repairs" key={view} primaryFilter="supplier" title={view} rows={desk.repairs} columns={[link<Repair>('ref','Repair',r=>r.ref,r=>open('repair',r.id)),col('job','Job Card',r=>ref(r.job_number)),col('asset','Asset / trace',r=>r.destination,180),col('item','Item',r=>r.item,210),col('supplier','Supplier',r=>r.supplier,180),col('status','Status',r=>r.stage,180)]}/>;
  if(view==='Receiving')return <><View style={S.row}>{fuel&&<Button title="Diesel Received and fuel costing" onPress={()=>goto('/diesel-costs')}/>} <Button title="Supplier returns" onPress={()=>goto('/stock-v2-supplier-returns')}/><Button title="Delivery note corrections" onPress={()=>goto('/stock-v2-corrections')}/>{admin&&<Button title="GRV corrections" onPress={()=>goto('/stock-v2-grv-corrections')}/>}<Button title="Receive stock PO" onPress={()=>goto('/stock-v2-po-receiving')}/><Button title="Receive Job Card PO" onPress={()=>goto('/job-order-receiving')}/>{admin&&<Button title="Verify receipt" onPress={()=>goto('/stock-v2-approvals',{view:'receipt'})}/>}</View><StockReport dashboard="purchases" key={view} primaryFilter="supplier" title="Outstanding receipts" rows={desk.pos.filter(p=>p.kind!=='service'&&p.status==='approved'&&p.received<p.quantity-p.released)} columns={poCols.map(c=>c.key==='reference'?link<PurchaseLine>('reference','PO',r=>r.reference,r=>open(r.kind==='diesel'&&admin?'dieselAccept':'print',r.po),125):c)}/></>;
  if(view==='Outstanding GRVs'){
   const rows=[
    ...(fuel?.loads??[]).flatMap(l=>(['diesel','transport'] as const).filter(k=>k==='diesel'?!l.diesel_invoice:!!l.carrier&&!l.freight_invoice).map(k=>({
     note:l.note,supplier:k==='diesel'?l.supplier:l.carrier!,item:k==='diesel'?'Diesel':'Diesel transport',quantity:l.tanker,req:l.paper??'',owner:l.owner,date:l.day,destination:'Fuel tank',job:'',
     matchId:'diesel/'+l.receipt+'/'+k,grv:'Fuel GRV-'+l.receipt}))),
    ...notes.map(n=>({note:n.delivery_note,supplier:n.supplier_name,item:n.item_name,quantity:n.quantity,
     req:(desk.stock_note_requisitions?.[String(n.document_id)]??[]).join(', '),owner:n.owner_code,date:n.document_date,destination:'',job:'',matchId:''})),
    ...desk.job_notes.map(n=>({note:n.note,supplier:n.supplier,item:n.item,quantity:n.available,
     req:desk.pos.find(p=>p.id===n.line)?.requisition_no??'',owner:n.owner,date:n.received,destination:n.destination,job:ref(n.job_number),matchId:n.receipt+'/'+n.line})),
   ];
   type NoteRow=typeof rows[number];
   const columns:ReportColumn<NoteRow>[]=[
    {...col<NoteRow>('note','Delivery note',r=>r.note),...(admin||desk.access.is_buyer?{onPress:(r:NoteRow)=>{if(r.matchId.startsWith('diesel/'))open('dieselInvoice',r.matchId.slice('diesel/'.length));else if(admin){if(r.matchId)open('matchNote',r.matchId);else goto('/stock-v2-grv-outstanding');}},exportValue:true}:{})},
    ...(rows.some(r=>'grv' in r)?[col<NoteRow>('grv','Fuel GRV',r=>'grv' in r?r.grv:'',135)]:[]),
    col('owner','Company',r=>orderCompany(r.owner),105),col('requisition','Finance Aid requisition',r=>r.req,185),col('supplier','Supplier',r=>r.supplier,200),col('item','Item',r=>r.item,220),col('qty','Qty to invoice',r=>r.quantity),
    col('date','Received',r=>r.date),col('asset','Asset / trace',r=>r.destination),col('job','Job Card',r=>r.job),
   ];
   return <><View style={S.row}><Button title="Supplier credit notes" onPress={()=>goto('/(tabs)/home/stock-v2-credits')}/><Button title="Match supplier invoice" onPress={()=>goto('/stock-v2-grv-outstanding')}/></View>
    <StockReport dashboard="receipts" key={view} primaryFilter="supplier" title={view} rows={rows} columns={columns}/></>;
  }
  const allocations=parts.filter(p=>p.reserved>0||p.quantity-p.issued-(p.cancelled_quantity??0)>0);
  return <StockReport<typeof allocations[number]> dashboard="allocations" key={view} primaryFilter="item" title="Outstanding allocations" rows={allocations} columns={[link<typeof allocations[number]>('job','Job Card',r=>ref(r.number),r=>goto('/job-cards',{card:r.card,view:'outstanding'})),col('item','Item',r=>r.item_name,210),col('dest','Issue to asset / trace',r=>r.asset,190),col('owner','Stock owner',r=>r.owner_code),col('request','Required',r=>r.quantity),col('reserved','Reserved',r=>r.reserved),col('stock','Available',r=>r.available),col('issued','Issued',r=>r.issued),link('reassign','Reallocation',r=>parts.some(s=>s.card!==r.card&&s.owner_code===r.owner_code&&s.item_code===r.item_code&&s.reserved>0)&&r.quantity-r.issued-r.reserved-(r.cancelled_quantity??0)>0?'Request stock':'',r=>open('move',r.part_id))]}/>;
 }
 const panelTitles={dieselAccept:'Accept diesel delivery',dieselInvoice:'Match delivery invoice',funding:'BO funding',direct:panel?.id?'Edit Direct Order':'New Direct Order',approve:'Buying Order',issue:'Issue purchase order',print:'Purchase Order',trip:'Town trip',matchNote:'Match Job Card delivery notes',move:'Request stock reallocation',reviewMove:'Review stock reallocation',cancelBO:'Cancel unused BO balance',cancelPO:'Cancel uncollected PO balance',newTrip:'New town trip',repair:'Repair',planRepair:'Repair handover',planCollection:'Arrange collection'};
 return <ScrollView contentContainerStyle={[S.page,{paddingBottom:76,gap:10}]}><StockV2Header title={panel?panelTitles[panel.kind]:'Buying'} {...(panel?{backLabel:'← '+view,onStock:()=>{if(!busy){setPanel(null);if(params.bo||params.trip)router.setParams({bo:'',trip:''})}}}:{dashboard:true,stockRoot:true,allowMain:desk?.access.can_main,peer:desk?.access.is_stock?'Stock':undefined})}/>
 {!panel&&desk&&<View accessibilityRole="tablist" style={{flexDirection:'row',flexWrap:width>=701?'nowrap':'wrap',alignItems:'stretch',gap:5}}>{tabs.map(t=><Pressable accessibilityRole="tab" accessibilityLabel={t} accessibilityState={{selected:t===view}} key={t} disabled={busy} onPress={()=>selected(t)} style={{flexGrow:1,flexBasis:width>=701?0:125,minWidth:0,paddingHorizontal:3,paddingVertical:12,minHeight:48,alignItems:'center',justifyContent:'center',borderWidth:1,borderColor:C.primaryDark,borderRadius:7,backgroundColor:t===view?C.primaryDark:C.surface}}><Text style={{textAlign:'center',fontSize:narrowDesk?11:14,fontWeight:'700',color:t===view?'white':C.primaryDark}}>{narrowDesk&&t==='Authorisations'?'Authori\u00adsations':t}{counts[t]!=null?' ('+counts[t]+')':''}</Text></Pressable>)}</View>}
 {!!error&&<View style={S.row}><Text style={S.error}>{error}</Text><Button title="Refresh" onPress={()=>{setError('');void load().catch(e=>setError(e.message));}}/></View>}{!!notice&&<Text style={S.success}>{notice}</Text>}{content()}</ScrollView>;
}
