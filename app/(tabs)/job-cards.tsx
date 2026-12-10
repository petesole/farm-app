import {orderCompany} from '@/utils/buying-desk';
import {useCallback, useEffect, useState} from 'react';
import {useFocusEffect,useLocalSearchParams,useRouter} from 'expo-router';
import {Modal,ScrollView, Text, View,useWindowDimensions} from 'react-native';
import JobRequirements from '../job-requirements';
import {JobDestinationRequirements,useJobDestination} from '@/components/jspl/JobDestinationRequirements';
import {purchaseOrderApproval,stockLocation,stockParent} from '@/utils/stock-navigation';
import {StockV2Header} from '@/components/jspl/StockV2Header';
import {StockLineTable} from '@/components/jspl/StockLineTable';
import {JobPartQuotes} from '@/components/jspl/JobPartQuotes';
import {StockButton, StockDateField, StockField, StockRecovery, StockSelect, stockStyles as styles} from '@/components/jspl/StockWorkflowControls';
import {stockMutation, stockRequest} from '@/utils/stock-workflow';
import {displayJsplDate,parseJsplDateInput} from '@/utils/jspl-input';

const partColumns = [
  {label:'Category',width:150,grow:1}, {label:'Part',width:210,grow:2},
  {label:'Qty',width:72}, {label:'Unit price',width:96}, {label:'Supplier',width:165,grow:1},
  {label:'',width:80}, {label:'',width:92},
];

type SupplierLine={key:string;ref:string;kind:'sample'|'repair';supplier_line_id:number;category_id:number;description:string;quantity:number;supplier_id:string|null;supplier_name:string|null;unit_price:number|null;part_number:string|null;sent_on:string|null;returned_on:string|null;declined_on:string|null;verified_quantity:number;verified_cost:number};
type Part = {kind?:'sample'|'repair';supplier_line_id?:number;supplier_id?:string|null;part_id?:number;category_id:number|null;item_code:string;quantity:string;unit_price:string;price_supplier_id:string|null;sample_details:string;line_purpose:string};
type CardType='general'|'asset'|'irrigation';
type Category={category_id:number;catalogue_group:string;category_name:string;stock_only:boolean};
type AssetPurchase = {id:string;part_number?:string;item_code:string;item_name:string;active:boolean;document_date:string;supplier_name:string;receipt:string;unit_price:string|null};
type JobCard = {
  supplier_lines?:SupplierLine[];clearance_reason?:string|null;
  id: string; job_number: number; vehicle_name: string; work_description: string; transaction_date:string; closed_at:string|null; revision:string;card_type:CardType;vehicle_id:number|null;tracecode_id:number|null;
  parts: {category_id:number;line_purpose?:string;part_id: number; cancelled_quantity?:number; cancellation_reason?:string; cancelled_at?:string; remaining_quantity?:number; owner_code: string; owner_name?:string; issue_enabled?:boolean; item_code: string; item_name: string; quantity: number; reserved: number; issued: number; repair_cost: number|null; pending_cost: boolean; unit_price:number|null; price_supplier_id:string|null; price_supplier_name:string|null; direct_expense:boolean; part_number?:string; available?: number;stock_sources?:{code:string;name:string;available:number}[]; unit: string; sample_details?: string}[];
  purchase_orders: {owner_code: string; status: string; order_number?: string; request_number: number}[];
};
type CardData = {
  cards: JobCard[]; can_create: boolean; can_main?: boolean; can_buy?: boolean; can_reserve?: boolean;
  items?: {item_code: string; item_name: string; base_unit: string;part_number:string|null;stock_lubricant:boolean;category_ids:number[]}[];
  categories?:Category[];
  suppliers?:{supplier_id:string;supplier_name:string}[];
  traces?:{id:number;name:string}[];
  vehicles?: {vehicle_id: number; vehicle_name: string; vehicle_type_id:number|null; vehicle_type:string;type_code:string; owner_code:string|null;owner_name:string;catalogue_group:string;farm_name:string|null}[];
};
const newPart = (): Part => ({category_id:null,item_code:'',quantity:'1',unit_price:'',price_supplier_id:null,sample_details:'',line_purpose:''});

export default function JobCards() {
  const router = useRouter();
  const {from,view,card:cardId,returnTo:parentLocation} = useLocalSearchParams<{from?:string;view?:string;card?:string;returnTo?:string}>();
  const [data, setData] = useState<CardData>();
  const [canApprove,setCanApprove]=useState(false);
  useFocusEffect(useCallback(()=>{
    let active=true;
    stockRequest('?stock_access=1').then(result=>{if(active)setCanApprove(result.access?.is_admin===true);}).catch(()=>{if(active)setCanApprove(false);});
    return ()=>{active=false;};
  },[]));
  const [editingExisting, setEditing] = useState(false);
  const editing=editingExisting||view==='new'&&!!data?.can_create;
  const [openRequirement,setOpenRequirement]=useState('');
  const wide=useWindowDimensions().width>=900;
  const [editingCard,setEditingCard]=useState<JobCard|null>(null);
  const [confirmClose,setConfirmClose]=useState(false);
  const [lineDetails,setLineDetails]=useState<number|null>(null);
  const [mounted,setMounted]=useState(false);
  useEffect(()=>setMounted(true),[]);
  const list=mounted&&(view==='outstanding'||view==='history')?view:null;
  const card=mounted&&cardId?data?.cards.find(entry=>entry.id===cardId):undefined;
  const opened=card?.id;
  function showList(next:'outstanding'|'history'|null,card?:string){
    router.setParams({view:next??'',card:card??''});
  }
  const [cardType,setCardType]=useState<CardType>('asset');
  const [irrigationTarget,setIrrigationTarget]=useState<'trace'|'asset'>('trace');
  const [trace,setTrace]=useState<number|null>(null);
  const [priceEdit,setPriceEdit]=useState<{id:number;value:string;supplier:string|null}|null>(null);
  const [catalogueEdit,setCatalogueEdit]=useState<{mode:'category'|'part';index:number;name:string;number:string;unit:string}|null>(null);
  const [vehicleType,setVehicleType]=useState('');
  const [vehicle, setVehicle] = useState<number|null>(null);
  const [purchaseHistory,setPurchaseHistory]=useState<AssetPurchase[]|null>(null);
  const [historyError,setHistoryError]=useState('');
  const [date,setDate]=useState(()=>new Date().toLocaleDateString('en-GB'));
  const [description, setDescription] = useState('');
  const [parts, setParts] = useState<Part[]>(()=>[newPart()]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [reservationPart, setReservationPart] = useState<number|null>(null);
  const [quotePart,setQuotePart]=useState<number|null>(null);
  const [cancelPart,setCancelPart]=useState<{id:number;quantity:number;reason:string}|null>(null);
  const [reservationQuantity, setReservationQuantity] = useState('');
  const [reservationOwner,setReservationOwner]=useState('');

  const load = useCallback(async () => {
    try { setData(await stockRequest('?job_cards=1')); }
    catch (failure) { setError((failure as Error).message); }
  }, []);
  useFocusEffect(useCallback(() => {void load();}, [load]));

  useEffect(()=>{
    let current=true;
    setPurchaseHistory(null);
    setHistoryError('');
    if(editing&&vehicle) {
      stockRequest('?job_asset_purchase_history='+vehicle)
        .then(result=>{if(current)setPurchaseHistory(result.rows);})
        .catch(failure=>{if(current)setHistoryError((failure as Error).message);});
    }
    return ()=>{current=false;};
  },[editing,vehicle]);

  function editPart(index: number, changes: Partial<Part>) {
    setParts(current => current.map((part, offset) => offset === index ? {...part, ...(changes.item_code!==undefined&&changes.item_code!==part.item_code?{unit_price:'',price_supplier_id:null}:{}), ...changes} : part));
  }

  function closeForm() {
    setEditing(false);setEditingCard(null);setLineDetails(null);
    setVehicle(null);setVehicleType('');setTrace(null);setCardType('asset');setIrrigationTarget('trace');setCatalogueEdit(null);
    setDescription('');
    setParts([]);
  }

  function openSaved(card:JobCard){
    setEditingCard(card);setCardType(card.card_type);setIrrigationTarget(card.vehicle_id?'asset':'trace');
    setVehicle(card.vehicle_id);setVehicleType(String(data?.vehicles?.find(v=>v.vehicle_id===card.vehicle_id)?.vehicle_type_id??''));setTrace(card.tracecode_id);
    setDate(displayJsplDate(card.transaction_date));setDescription(card.work_description);
    const ordinary:Part[]=card.parts.map(p=>({part_id:p.part_id,category_id:p.category_id,item_code:p.item_code,quantity:String(p.quantity),unit_price:String(p.unit_price??''),price_supplier_id:p.price_supplier_id??null,sample_details:p.sample_details??'',line_purpose:p.line_purpose??''}));
    setParts([...ordinary,...(card.supplier_lines??[]).map(p=>({...newPart(),kind:p.kind,supplier_line_id:p.supplier_line_id,supplier_id:p.supplier_id==null?null:String(p.supplier_id),category_id:Number(p.category_id),sample_details:p.description,quantity:String(p.quantity)}))]);
    setEditing(true);setError('');setConfirmClose(false);
  }
  async function finalise(card:JobCard){
    setBusy(true);setError('');
    try{
      await stockMutation('job-card',{action:'finalise_job_card',id:card.id,revision:card.revision});
      closeDetails();
      showList('outstanding');
      setData(undefined);
      setNotice('Job Card '+card.job_number+' finalised and moved to Historical Job Cards.');
      await load();
    }
    catch(failure){setError((failure as Error).message);}finally{setBusy(false);}
  }

  async function save() {
    if (busy || !valid) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const {result} = await stockMutation('job-card', {
        action:editingCard?'edit_job_card':'create_job_card',
        payload:{...(editingCard?{id:editingCard.id,revision:editingCard.revision}:{}),card_type:cardType,vehicle_id:vehicle,tracecode_id:trace,work_description:description.trim(),transaction_date:parseJsplDateInput(date),parts:parts.map(({quantity,unit_price,...part})=>({...part,quantity:Number(quantity),unit_price:unit_price.trim()?Number(unit_price):null}))},
      });
      closeForm();
      if(from==='job-requirements'&&parentLocation)router.replace(stockParent({returnTo:parentLocation}).href);
      else if(from==='job-requirements')router.replace({pathname:'/job-requirements',params:{job:result.id,returnTo:'/buying'}});
      else showList('outstanding',result.id);
      setNotice('Job Card ' + result.job_number + ' saved.');
      await load();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function cancelBalance(){
    if(busy||!cancelPart)return;
    setBusy(true);setError('');setNotice('');
    try{
      await stockMutation('job-card',{action:'cancel_job_part_balance',part_id:cancelPart.id,quantity:cancelPart.quantity,reason:cancelPart.reason.trim()});
      setCancelPart(null);setNotice('Remaining quantity cancelled.');await load();
    }catch(failure){setError((failure as Error).message);}finally{setBusy(false);}
  }
  async function changeReservation(partId: number, action: 'reserve'|'release'|'issue') {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const quantity=Number(reservationQuantity);
      const {result}=await stockMutation('job-reservation', action==='issue'
        ? {action:'issue_job_part',part_id:partId,quantity}
        : {action:'reserve_job_part',part_id:partId,quantity_delta:action==='reserve'?quantity:-quantity,...(action==='reserve'&&reservationOwner?{owner_code:reservationOwner}:{})});
      setReservationPart(null);
      setReservationQuantity('');
      setNotice(action==='issue'?'Stock issued against this Job Card.':action==='reserve'?'Stock reserved.':'Reservation released.');
      await load();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const usingAsset=cardType==='asset'||(cardType==='irrigation'&&irrigationTarget==='asset');
  const destinationLines=useJobDestination(usingAsset?vehicle:null,usingAsset?null:trace,editing);
  const blockingLine=(code:string)=>destinationLines.rows.find(r=>r.kind==='part'&&r.item_code===code&&(r.source||r.stage==='Awaiting PO Approval'));
  const duplicate=parts.filter(p=>!p.kind&&p.item_code&&!editingCard?.parts.some(old=>old.part_id===p.part_id&&old.item_code===p.item_code)).map(p=>blockingLine(p.item_code)).find(Boolean);
  const isIrrigation=(type:string)=>/pump|pivot/i.test(type);
  const assets=(data?.vehicles??[]).filter(row=>isIrrigation(row.type_code+' '+row.vehicle_type)===(cardType==='irrigation'));
  const asset=assets.find(row=>row.vehicle_id===vehicle);
  const types=[...new Map(assets.map(row=>[String(row.vehicle_type_id??'unclassified'),row.vehicle_type])).entries()];
  const group=cardType==='asset'?(asset?.catalogue_group??'vehicle'):cardType;
  const categories=(data?.categories??[]).filter(category=>category.catalogue_group===group);
  const stockItems=data?.items??[];
  const categoryFor=(id:number|null)=>categories.find(c=>c.category_id===id);
  const traces=(data?.traces??[]).filter(entry=>cardType!=='irrigation'||/^IRR/i.test(entry.name));
  const validPrice=(value:string)=>!value.trim()||(Number.isFinite(Number(value))&&Number(value)>=0&&Number(value)<=999999999);
  const suppliers=(data?.suppliers??[]).map(s=>({id:s.supplier_id,label:s.supplier_name}));
  type SavedPart=JobCard['parts'][number];
  function supplierOptions(prior?:SavedPart) {
    if(prior?.price_supplier_id && !suppliers.some(s=>s.id===prior.price_supplier_id))
      return [...suppliers,{id:prior.price_supplier_id,label:prior.price_supplier_name+' (inactive)'}];
    return suppliers;
  }
  function priceReady(value:string,supplier:string|null,prior?:SavedPart,allowLegacy=false) {
    if(!validPrice(value))return false;
    if(!value.trim())return true;
    if(supplier && suppliers.some(s=>s.id===supplier))return true;
    return !!prior && prior.unit_price!=null && Number(value)===Number(prior.unit_price)
      && supplier===(prior.price_supplier_id??null) && (!!supplier||allowLegacy);
  }
  const priorLine=(part:Part)=>editingCard?.parts.find(p=>p.part_id===part.part_id&&p.item_code===part.item_code);
  const valid=destinationLines.ready&&!duplicate&&!!parseJsplDateInput(date)&&(usingAsset?!!asset:!!trace)&&description.trim().length>0&&description.trim().length<=1000
    && parts.length>0&&parts.every(part=>part.category_id&&(part.kind?part.sample_details.trim().length>0:!!part.item_code)&&Number(part.quantity)>=0.000001
      &&Number(part.quantity)<=100000&&priceReady(part.unit_price,part.price_supplier_id,priorLine(part),true))
    && new Set(parts.filter(p=>!p.kind).map(p=>p.item_code)).size===parts.filter(p=>!p.kind).length;

  function resetDestination(){
    setVehicleType('');setVehicle(null);setTrace(null);setParts([newPart()]);setCatalogueEdit(null);
  }
  async function saveCatalogue(){
    if(!catalogueEdit||busy)return;
    const entry=catalogueEdit;
    setBusy(true);setError('');
    try{
      if(entry.mode==='category'){
        const {result}=await stockMutation('job-card-category',{action:'create_job_category',payload:{group,name:entry.name}});
        editPart(entry.index,{category_id:result.category_id,item_code:''});
      }else{
        const line=parts[entry.index];
        if(!line||categoryFor(line.category_id)?.stock_only)throw Error('Choose a lubricant from Stock Inputs.');
        const {result}=await stockMutation('job-card-catalogue',{action:'save_job_catalogue_part',
          payload:{category_id:line.category_id,name:entry.name,part_number:entry.number,unit:entry.unit}});
        editPart(entry.index,{item_code:result.item_code});
      }
      await load();
      setCatalogueEdit(null);
    }catch(failure){setError((failure as Error).message);}
    finally{setBusy(false);}
  }
  async function selectCategory(index:number,value:string|number|null){
    const category_id=value===null?null:Number(value);
    const line=parts[index];
    setCatalogueEdit(null);
    if(categoryFor(category_id)?.stock_only){
      editPart(index,{category_id,item_code:stockItems.some(i=>i.item_code===line.item_code&&i.stock_lubricant)?line.item_code:''});
      return;
    }
    if(!category_id||!line.item_code||line.category_id){editPart(index,{category_id,item_code:''});return;}
    setBusy(true);setError('');
    try{
      await stockMutation('job-card-catalogue',{action:'save_job_catalogue_part',payload:{category_id,item_code:line.item_code}});
      editPart(index,{category_id});await load();
    }catch(failure){setError((failure as Error).message);}
    finally{setBusy(false);}
  }
  async function savePrice(){
    if(!priceEdit||busy||!priceReady(priceEdit.value,priceEdit.supplier,data?.cards.find(c=>c.id===opened)?.parts.find(p=>p.part_id===priceEdit.id)))return;
    setBusy(true);setError('');
    try{
      await stockMutation('job-card-price',{action:'set_job_part_price',payload:{
        part_id:priceEdit.id,price_supplier_id:priceEdit.supplier,unit_price:priceEdit.value.trim()?Number(priceEdit.value):null}});
      setPriceEdit(null);await load();
    }catch(failure){setError((failure as Error).message);}
    finally{setBusy(false);}
  }
  function addHistoricalPart(purchase:AssetPurchase){
    const item=stockItems.find(i=>i.item_code===purchase.item_code);
    if(!item||blockingLine(purchase.item_code))return;
    const category_id=(item.stock_lubricant?categories.find(c=>c.category_name==='Lubricants'):
      categories.find(c=>item.category_ids.includes(c.category_id)))?.category_id??null;
    const line={...newPart(),item_code:purchase.item_code,category_id};
    setParts(lines=>{
      if(lines.some(row=>row.item_code===line.item_code))return lines;
      const empty=lines.findIndex(row=>!row.item_code&&!row.category_id&&!row.unit_price);
      return empty>=0?lines.map((row,index)=>index===empty?line:row):lines.length<30?[...lines,line]:lines;
    });
  }
  function closeDetails(){
    setPriceEdit(null);setQuotePart(null);setReservationPart(null);setConfirmClose(false);
  }
  const openCards=data?.cards.filter(card=>!card.closed_at)??[];
  const currentList=card?(card.closed_at?'history':'outstanding'):list;
  const listTitle=currentList==='history'?'Historical Job Cards':'Outstanding Job Cards';
  const outstandingTitle=data?'Outstanding Job Cards ('+openCards.length+')':'Outstanding Job Cards';
  const listedCards=currentList==='history'?(data?.cards.filter(card=>card.closed_at)??[]):openCards;
  const returnToMenu=!!list&&!(view===list&&(from==='outstanding-issues'||from==='direct-issue'));
  const returnTo=stockLocation('/job-cards',{from,view:currentList??undefined,card:opened??undefined});
  function goBack(){
    if(busy)return;
    if(from==='job-requirements'&&(!editingCard||!editing)){if(parentLocation)router.replace(stockParent({returnTo:parentLocation}).href);else if(router.canGoBack())router.back();else router.replace('/job-requirements');return;}
    if(editing){closeForm();if(view==='new')showList(null);return;}
    if(opened){showList(currentList);closeDetails();return;}
    if(returnToMenu){showList(null);return;}
  }


  if(data&&!editing&&!list&&!cardId&&(data.can_buy||data.can_reserve))return <JobRequirements home outstandingCount={openCards.length}/>;
  return <ScrollView contentContainerStyle={styles.page}>
    <StockV2Header title={editing?(editingCard?'Edit Job Card':'New Job Card'):opened?'Job Card details':list==='outstanding'?outstandingTitle:list?listTitle:'Job Cards'} dashboard allowMain={data?.can_main}
      backLabel={editing?(editingCard?'← Job Card details':'← Job Cards'):from==='job-requirements'?'← Requirements':opened?'← '+listTitle:returnToMenu?'← Job Cards':undefined}
      onStock={editing||opened||returnToMenu?goBack:undefined}
      onRefresh={()=>void load()}/>
    {error ? <><Text style={styles.error}>{error}</Text><StockRecovery scope={reservationPart!==null?'job-reservation':priceEdit?'job-card-price':'job-card'} onRecovered={() => void load()}/></> : null}
    {notice ? <Text style={styles.success}>{notice}</Text> : null}
    {data&&!editing&&!list?<View style={styles.row}>
      {data.can_create?<StockButton title="New Job Card" onPress={()=>{setEditing(true);setDate(new Date().toLocaleDateString('en-GB'));setParts([newPart()]);setError('');setNotice('');}}/>:null}
      <StockButton title={outstandingTitle} onPress={()=>showList('outstanding')}/>
      <StockButton title="Historical Job Cards" onPress={()=>showList('history')}/>
    </View>:null}
    {editing ? <View style={styles.card}>
      <View style={{flexDirection:wide?'row':'column',gap:16,alignItems:'stretch'}}>
      <View style={{width:wide?250:'100%',gap:8}}>
      <StockSelect label="Job Card type" disabled={!!editingCard} value={cardType} options={[{id:'general',label:'General'},{id:'asset',label:'Asset'},{id:'irrigation',label:'Irrigation'}]}
        onChange={value=>{if(value&&value!==cardType){setCardType(value as CardType);resetDestination();}}}/>
      {cardType==='irrigation'?<StockSelect label="Irrigation assignment" disabled={!!editingCard} value={irrigationTarget}
        options={[{id:'trace',label:'General supplies'},{id:'asset',label:'Pump or Pivot'}]}
        onChange={value=>{if(value&&value!==irrigationTarget){setIrrigationTarget(value as 'trace'|'asset');resetDestination();}}}/>:null}
      {usingAsset?<><StockSelect label="Vehicle Type" disabled={!!editingCard} value={vehicleType||null} options={types.map(([id,label])=>({id,label}))}
        onChange={value=>{setVehicleType(String(value??''));setVehicle(null);setParts([newPart()]);setCatalogueEdit(null);}}/>
      <StockSelect label="Vehicle or implement" value={vehicle} disabled={!!editingCard||!vehicleType}
        options={assets.filter(row=>String(row.vehicle_type_id??'unclassified')===vehicleType).map(row=>({id:row.vehicle_id,label:row.vehicle_name}))}
        onChange={value=>{setVehicle(value===null?null:Number(value));}}/></>:<StockSelect label="Open trace" disabled={!!editingCard} value={trace} options={traces.map(entry=>({id:entry.id,label:entry.name}))}
        onChange={value=>setTrace(value===null?null:Number(value))}/>}
      {asset?<Text style={styles.muted}>Order for · {orderCompany(asset.owner_code)||asset.owner_name}{asset.farm_name?' · '+asset.farm_name:''}</Text>:null}
      </View><View style={{flex:1,minWidth:0}}><JobDestinationRequirements destination={usingAsset?asset?.vehicle_name??'':traces.find(t=>t.id===trace)?.name??''} lines={destinationLines} canEdit={!!data?.can_buy} onEdit={setOpenRequirement}/></View></View>
      {openRequirement?<Modal visible onRequestClose={()=>setOpenRequirement('')}><JobRequirements initialLine={openRequirement} onDone={()=>{setOpenRequirement('');destinationLines.refresh();void load()}}/></Modal>:null}
      <StockDateField label="Transaction date" value={date} onChange={setDate}/>
      <StockField label={usingAsset?'Problem description':'Purpose'} value={description} onChange={setDescription}/>
      <StockLineTable fit columns={partColumns} rows={parts.map((part,index)=>{
        const stockOnly=categoryFor(part.category_id)?.stock_only===true;
        const saved=!!part.supplier_line_id;
        const partChoices=[...(!stockOnly?[{id:'@sample',label:'Match from sample'},{id:'@repair',label:'Send for repair'}]:[]),
          ...itemsForLine()];
        function itemsForLine(){return stockItems.filter(i=>stockOnly?i.stock_lubricant:i.item_code===part.item_code||(!i.stock_lubricant&&part.category_id!==null&&i.category_ids.includes(part.category_id)))
          .map(i=>({id:i.item_code,label:stockOnly?i.item_name+' · '+i.item_code:[i.part_number,i.item_name].filter(Boolean).join(' · ')}));}

        return {key:index,cells:[
          <StockSelect hideLabel label={'Category '+(index+1)} value={part.category_id} disabled={saved}
            options={categories.filter(c=>!c.stock_only||c.category_name==='Lubricants'||c.category_id===part.category_id).map(c=>({id:c.category_id,label:c.category_name}))}
            onChange={value=>{if(part.kind)editPart(index,{kind:undefined,item_code:'',category_id:value===null?null:Number(value)});else void selectCategory(index,value)}}
            createLabel="+ Add category" onCreate={name=>setCatalogueEdit({mode:'category',index,name,number:'',unit:''})}/>,
          <View><StockSelect hideLabel label={(stockOnly?'Stock Input ':'Part ')+(index+1)} value={part.kind?'@'+part.kind:part.item_code} disabled={saved||!part.category_id}
            options={partChoices}
            onChange={value=>editPart(index,value==='@sample'||value==='@repair'?{kind:value==='@sample'?'sample':'repair',item_code:'',unit_price:'',price_supplier_id:null}:{kind:undefined,item_code:String(value??'')})}
            createLabel="+ Add part" onCreate={stockOnly?undefined:name=>setCatalogueEdit({mode:'part',index,name,number:'',unit:'each'})}/>
            {part.kind?<StockField label={part.kind==='sample'?'Sample description':'Item and fault'} value={part.sample_details} onChange={sample_details=>editPart(index,{sample_details})}/>:null}
            {stockOnly?<Text style={styles.muted}>Add missing lubricants in Stock Balances → New Product.</Text>:null}</View>,
          <StockField hideLabel numeric label={'Qty '+(index+1)} value={part.quantity} onChange={quantity=>editPart(index,{quantity})}/>,
          part.kind?null:<StockField hideLabel numeric label={'Unit price '+(index+1)} value={part.unit_price} placeholder="Optional"
            onChange={unit_price=>editPart(index,{unit_price,...(!unit_price.trim()?{price_supplier_id:null}:{})})}/>,
          part.kind?<StockSelect hideLabel label={'Supplier '+(index+1)} value={part.supplier_id??null} options={suppliers} onChange={value=>editPart(index,{supplier_id:value===null?null:String(value)})}/>:part.unit_price.trim()?<StockSelect hideLabel label={'Supplier for price '+(index+1)} value={part.price_supplier_id}
            options={supplierOptions(priorLine(part))} onChange={value=>editPart(index,{price_supplier_id:value==null?null:String(value)})}/>:null,
          <StockButton title="Details" onPress={()=>setLineDetails(lineDetails===index?null:index)}/>,
          <StockButton title="Remove" disabled={busy||saved} onPress={()=>{setCatalogueEdit(null);setParts(lines=>lines.filter((_,offset)=>offset!==index));}}/>,
        ]};
      })}/>
      {lineDetails!==null&&parts[lineDetails]?<View style={styles.card}>
        <StockField label={'Line '+(lineDetails+1)+' purpose'} value={parts[lineDetails].line_purpose} onChange={line_purpose=>editPart(lineDetails,{line_purpose})}/>
        <StockField label="Sample or collection instructions" value={parts[lineDetails].sample_details} onChange={sample_details=>editPart(lineDetails,{sample_details})}/>
        <StockButton title="Done" onPress={()=>setLineDetails(null)}/>
      </View>:null}
      {catalogueEdit?<View style={styles.card}>
        <StockField label={catalogueEdit.mode==='category'?'Category name':'Part name'} value={catalogueEdit.name}
          onChange={name=>setCatalogueEdit({...catalogueEdit,name})}/>
        {catalogueEdit.mode==='part'?<>
          {cardType!=='general'?<StockField label="Part number" value={catalogueEdit.number} onChange={number=>setCatalogueEdit({...catalogueEdit,number})}/>:null}
          <StockField label="Unit of measure" value={catalogueEdit.unit} onChange={unit=>setCatalogueEdit({...catalogueEdit,unit})}/>
        </>:null}
        <View style={styles.row}><StockButton title="Save to catalogue" disabled={busy} onPress={()=>void saveCatalogue()}/>
          <StockButton title="Cancel" disabled={busy} onPress={()=>setCatalogueEdit(null)}/></View>
      </View>:null}
      <View style={styles.row}>
        <StockButton title="+ Add line" disabled={busy || parts.length >= 30} onPress={() => setParts(current => [...current,newPart()])}/>
        {duplicate?<Text style={styles.error}>{duplicate.description} already has an unconfirmed requirement on JC-{duplicate.job_number}. Use the outstanding list above.</Text>:null}
        <StockButton title="Save Job Card" disabled={busy || !valid} onPress={() => void save()}/>
      </View>
      {vehicle?<View style={styles.card}>
        <Text style={styles.title}>Equipment purchase history</Text>
        {historyError?<Text style={styles.error}>{historyError}</Text>:purchaseHistory===null
          ?<Text style={styles.muted}>Loading purchases…</Text>
          :purchaseHistory.length===0?<Text style={styles.muted}>No recorded purchases for this equipment.</Text>
          :purchaseHistory.map(purchase=><View key={purchase.id} style={styles.row}>
            <View style={{flex:1}}>
              <Text style={styles.text}>{purchase.item_name} · {purchase.part_number??purchase.item_code}</Text>
              <Text style={styles.muted}>{displayJsplDate(purchase.document_date)} · {purchase.supplier_name} · {purchase.receipt} · {purchase.unit_price===null?'Price pending':Number(purchase.unit_price).toFixed(2)+' per unit'}</Text>
            </View>
            {blockingLine(purchase.item_code)?<Text style={styles.muted}>Open on JC-{blockingLine(purchase.item_code)?.job_number}</Text>:parts.some(line=>line.item_code===purchase.item_code)?<Text style={styles.muted}>On card</Text>:
              purchase.active&&stockItems.some(i=>i.item_code===purchase.item_code)
                ?<StockButton title="+" disabled={busy||parts.length>=30} onPress={()=>addHistoricalPart(purchase)}/>
                :<Text style={styles.muted}>{purchase.active?'Unavailable for new Job Cards':'Inactive part'}</Text>}
          </View>)}
      </View>:null}
    </View> : null}
    {data&&list&&!editing&&!opened&&listedCards.length===0?<Text style={styles.muted}>{currentList==='history'?'No historical job cards.':'No outstanding job cards.'}</Text>:null}
    {list&&!editing&&!opened?listedCards.map(card=><View key={card.id} style={[styles.card,!card.closed_at&&{borderColor:'#b91c1c'}]}><Text style={!card.closed_at?styles.error:styles.muted}>{card.closed_at?'Finalised':'Outstanding'} · {displayJsplDate(card.transaction_date)}</Text><StockButton title={'Job Card '+card.job_number+' · '+card.vehicle_name} onPress={()=>{showList(card.closed_at?'history':'outstanding',card.id);setConfirmClose(false);}}/></View>):null}
    {!editing&&list&&data&&card?<View key={card.id} style={styles.card}>
      <Text style={styles.title}>Job Card {card.job_number} · {card.vehicle_name}</Text>
      <Text style={styles.text}>{displayJsplDate(card.transaction_date)} · {card.closed_at?'Finalised':'Open'}</Text><Text style={styles.text}>{card.work_description}</Text>
      {data.can_buy&&!card.closed_at?<View style={styles.row}>
        <StockButton title="Edit Job Card" disabled={busy} onPress={()=>openSaved(card)}/>
        <StockButton title={confirmClose?'Confirm finalisation':'Finalise Job Card'} disabled={busy||!!card.clearance_reason} onPress={()=>confirmClose?void finalise(card):setConfirmClose(true)}/>
      </View>:null}
      {!card.closed_at&&card.clearance_reason?<Text style={styles.muted}>{card.clearance_reason}</Text>:null}
      {data.can_buy&&card.parts.length>0?<StockSelect label="Item for purchase history and quotes" value={quotePart}
        options={card.parts.filter(part=>!part.direct_expense).map(part=>({id:part.part_id,label:part.item_name}))}
        onChange={value=>setQuotePart(value==null?null:Number(value))}/>:null}
      {(card.supplier_lines??[]).map(line=><View key={line.ref} style={styles.card}>
        <Text style={styles.title}>{line.ref} · {line.description}</Text>
        <Text>{line.quantity} requested · {line.supplier_name??'Choose supplier'} · {line.returned_on?'Returned '+displayJsplDate(line.returned_on):Number(line.verified_quantity)>=Number(line.quantity)?'Received':line.declined_on?'Declined':line.sent_on?'At supplier since '+displayJsplDate(line.sent_on):'Awaiting dispatch'}</Text>
        {line.part_number?<Text>Part number · {line.part_number}</Text>:null}
        {Number(line.verified_quantity)>0?<Text>Verified cost · {Number(line.verified_cost).toFixed(2)}</Text>:null}
      </View>)}
      {data.can_buy&&!card.closed_at?<StockButton title="Review Job Card requirements" onPress={()=>router.push({pathname:'/job-requirements',params:{job:card.id,returnTo}})}/>:null}
      {card.parts.map(part => {
        const outstanding=part.remaining_quantity??part.quantity-part.issued-(part.cancelled_quantity??0);
        const available=part.owner_code?(part.available??0):(part.stock_sources?.find(s=>s.code===reservationOwner)?.available??0);
        return <View key={part.part_id} style={{gap:8}}>
        <Text style={styles.text}>{part.item_name}{part.owner_code?' · '+(part.owner_name||part.owner_code):''} · {part.quantity} {part.unit}{part.sample_details ? ' · ' + part.sample_details : ''}</Text>
        {part.line_purpose&&part.line_purpose!==card.work_description?<Text style={styles.muted}>{part.line_purpose}</Text>:null}
        {part.part_number?<Text style={styles.muted}>Part number · {part.part_number}</Text>:null}
        <Text style={styles.text}>{part.unit_price===null?'Unit price pending':'Unit price · '+Number(part.unit_price).toFixed(2)+' · '+(part.price_supplier_name||'Supplier not recorded')}</Text>
        {data.can_buy&&!card.closed_at?(priceEdit?.id===part.part_id?<StockLineTable fit
          columns={[{label:'Unit price',width:100},{label:'Supplier',width:190,grow:1},{label:'',width:112},{label:'',width:86}]}
          rows={[{key:part.part_id,cells:[
            <StockField hideLabel label="Unit price" value={priceEdit.value} numeric onChange={value=>setPriceEdit({...priceEdit,value,supplier:value.trim()?priceEdit.supplier:null})}/>,
            priceEdit.value.trim()?<StockSelect hideLabel label="Supplier for price" value={priceEdit.supplier} options={supplierOptions(part)}
              onChange={value=>setPriceEdit({...priceEdit,supplier:value==null?null:String(value)})}/>:null,
            <StockButton title="Save price" disabled={busy||!priceReady(priceEdit.value,priceEdit.supplier,part)} onPress={()=>void savePrice()}/>,
            <StockButton title="Cancel" disabled={busy} onPress={()=>setPriceEdit(null)}/>,
          ]}]}/>:<StockButton title="Edit unit price" disabled={busy} onPress={()=>setPriceEdit({id:part.part_id,value:String(part.unit_price??''),supplier:part.price_supplier_id??null})}/>):null}
        {part.direct_expense?<Text style={styles.muted}>Direct expense</Text>:null}
        <Text style={styles.muted}>{part.reserved} {part.unit} reserved · {part.issued} {part.unit} issued</Text>
        {part.cancelled_quantity?<Text style={styles.muted}>{part.cancelled_quantity} {part.unit} cancelled · {part.cancellation_reason}{part.cancelled_at?' · '+displayJsplDate(part.cancelled_at.slice(0,10)):''}</Text>:null}
        {data.can_buy&&!card.closed_at&&!part.direct_expense&&outstanding>0?(cancelPart?.id===part.part_id?<View style={{gap:8}}>
          <Text style={styles.text}>Cancel the remaining {cancelPart.quantity} {part.unit} of {part.item_name}?</Text>
          <StockField label="Cancellation reason" value={cancelPart.reason} onChange={reason=>setCancelPart({...cancelPart,reason})}/>
          <View style={styles.row}><StockButton title="Confirm cancellation" disabled={busy||!cancelPart.reason.trim()||cancelPart.reason.trim().length>500} onPress={()=>void cancelBalance()}/>
          <StockButton title="Keep requested quantity" disabled={busy} onPress={()=>setCancelPart(null)}/></View>
        </View>:<StockButton title="Cancel remaining quantity" disabled={busy||part.reserved>0} onPress={()=>{setError('');setCancelPart({id:part.part_id,quantity:outstanding,reason:''});}}/>):null}
        {part.issued>0 ? <Text style={styles.text}>
          {part.repair_cost===null?'Inventory cost pending':'Parts cost '+Number(part.repair_cost).toFixed(2)+(part.pending_cost?' (provisional)':'')}
        </Text> : null}
        {data.can_buy&&!part.direct_expense&&quotePart===part.part_id?<JobPartQuotes key={part.part_id} partId={part.part_id} readOnly={!!card.closed_at||outstanding<=0} onUse={quoteId=>router.push({
          pathname:'/stock-v2-purchase-orders',params:{from:'job-card',returnTo,job:card.id,owner:part.owner_code,part:String(part.part_id),quote:quoteId},
        })}/>:null}
        {data.can_reserve && !card.closed_at && (outstanding>0||part.reserved>0) && (!!part.owner_code||part.stock_sources!=null) && !part.direct_expense && (reservationPart===part.part_id ? <>
          {part.owner_code&&part.issue_enabled===false?<Text style={styles.error}>This company is not enabled to own stock.</Text>:null}
          {!part.owner_code&&part.stock_sources?<StockSelect label="Issue from stock owner" value={reservationOwner||null}
            options={part.stock_sources.map(s=>({id:s.code,label:s.name+' · '+s.available+' '+part.unit}))}
            onChange={v=>setReservationOwner(String(v??''))}/>:null}
          <Text style={styles.muted}>{available} {part.unit} available to reserve</Text>
          <StockField label="Quantity" value={reservationQuantity} numeric onChange={setReservationQuantity}/>
          <View style={styles.row}>
            <StockButton title="Reserve" disabled={busy||(!!part.owner_code&&part.issue_enabled===false)||!(Number(reservationQuantity)>0)||Number(reservationQuantity)>Math.min(outstanding-part.reserved,available)} onPress={()=>void changeReservation(part.part_id,'reserve')}/>
            <StockButton title="Release" disabled={busy||!(Number(reservationQuantity)>0)||Number(reservationQuantity)>part.reserved} onPress={()=>void changeReservation(part.part_id,'release')}/>
            <StockButton title="Issue reserved stock" disabled={busy||part.issue_enabled===false||!(Number(reservationQuantity)>0)||Number(reservationQuantity)>part.reserved} onPress={()=>void changeReservation(part.part_id,'issue')}/>
            <StockButton title="Close" disabled={busy} onPress={()=>setReservationPart(null)}/>
          </View>
        </> : <StockButton title="Manage reservation" disabled={busy} onPress={()=>{setReservationPart(part.part_id);setReservationQuantity('');setReservationOwner('');}}/>)}
      </View>;})}
      {card.purchase_orders.map(order => <View key={order.request_number} style={styles.row}>
        <Text style={[styles.muted,{flex:1}]}>{order.order_number ?? 'PO Request ' + order.request_number} · {order.owner_code} · {order.status==='applied'?'Approved':order.status==='pending'?'Awaiting Admin approval':order.status}</Text>
        {canApprove&&order.status==='pending'?<StockButton title={'Review & Approve PO '+order.request_number} onPress={()=>router.push(purchaseOrderApproval(returnTo,String(order.request_number)))}/>:null}
      </View>)}

    </View>:null}
  </ScrollView>;
}
