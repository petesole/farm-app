import {jsplColors as C} from '@/constants/jspl-design';
import {router} from 'expo-router';
import {useEffect,useState} from 'react';
import {Modal,ScrollView,Text,View} from 'react-native';
import {StockLineTable} from './StockLineTable';
import {StockButton as Button,StockDocumentSummary,stockStyles as S} from './StockWorkflowControls';
import {StockV2Header} from './StockV2Header';
import {stockRequest,type ApprovalDocument} from '@/utils/stock-workflow';

export type DestinationLine={key:string;job_number:number;job_id:string;description:string;kind:string;ref:string|null;
 item_code:string|null;price:number|null;stage:string;source:boolean;qty:number;po:string|null;trip:number|null;supplier:string|null;declined_on:string|null};
export function useJobDestination(vehicle:number|null,trace:number|null,enabled:boolean){
 const query=enabled&&(vehicle||trace)?'?job_destination='+(vehicle?'asset':'trace')+'&id='+(vehicle||trace):'';
 const [state,setState]=useState<{query:string;rows:DestinationLine[];error?:string}>();
 const [version,setVersion]=useState(0);
 useEffect(()=>{
  if(!query)return;
  let current=true;
  stockRequest(query).then(r=>{
   if(!Array.isArray(r.rows))throw Error('Outstanding requirements are unavailable.');
   if(current)setState({query,rows:r.rows});
  }).catch(e=>{if(current)setState({query,rows:[],error:e.message})});
  return ()=>{current=false};
 },[query,version]);
 const refresh=()=>{setState(undefined);setVersion(n=>n+1)};
 return {query,rows:state?.query===query?state.rows:[],error:state?.query===query?state.error:undefined,ready:!!query&&state?.query===query&&!state.error,refresh};
}
export function JobOrderSummary({reference,onClose}:{reference:string;onClose:()=>void}){
 const [doc,setDoc]=useState<ApprovalDocument>(),[error,setError]=useState('');
 useEffect(()=>{
  let alive=true;stockRequest('?job_po='+encodeURIComponent(reference)).then(r=>{if(alive)setDoc(r.document)}).catch(e=>{if(alive)setError(e.message)});return ()=>{alive=false};
 },[reference]);
 return <Modal visible onRequestClose={onClose}><ScrollView contentContainerStyle={S.page}><StockV2Header title={reference} backLabel="← Return" onStock={onClose}/>
 {error?<Text style={S.error}>{error}</Text>:doc?<StockDocumentSummary document={doc}/>:<Text>Loading purchase order…</Text>}</ScrollView></Modal>;
}
export function JobDestinationRequirements({destination,lines,onEdit,canEdit}:{destination:string;lines:ReturnType<typeof useJobDestination>;onEdit:(key:string)=>void;canEdit:boolean}){
 const [po,setPO]=useState('');
 return <View style={S.card}><Text style={S.title}>{destination?'Outstanding · '+destination:'Outstanding requirements'}</Text>
 {!lines.query?<Text style={S.muted}>Choose an asset or trace to see its outstanding lines.</Text>:
 lines.error?<><Text style={S.error}>{lines.error}</Text><Button title="Reload outstanding lines" onPress={lines.refresh}/></>:
 !lines.ready?<Text>Loading outstanding lines…</Text>:!lines.rows.length?<Text>No outstanding requirements.</Text>:
 <StockLineTable fit columns={[{label:'Job Card',width:130},{label:'BO / PO',width:100},{label:'Supplier',width:111},{label:'Qty',width:52},{label:'Item',width:155,grow:1},{label:'Unit price',width:82}]}
 rows={lines.rows.map((r,i)=>({key:r.key+'-'+i,cells:[
  <View><Text>JC-{r.job_number}</Text><Text style={S.muted}>{r.po&&!r.po.startsWith('BO-')&&r.stage!=='Awaiting PO Approval'?'Approved - ':''}{r.stage}</Text></View>,
  <View>{r.po?<><Text>{r.po}</Text><Button title={r.po.startsWith('BO-')?'View BO':'View PO'} onPress={()=>r.po!.startsWith('BO-')?router.push({pathname:'/buying',params:{view:'BOs',bo:r.po!.slice(3)}}):setPO(r.po!)}/></>:r.source&&canEdit?<Button title="Edit" onPress={()=>onEdit(r.key)}/>:null}{!!r.trip&&<Text>TL-{r.trip}</Text>}</View>,
  <Text>{r.supplier||'-'}</Text>,<Text>{Number(r.qty)}</Text>,
  <View><Text>{r.description}</Text>{(r.kind==='sample'||r.kind==='repair')&&<Text style={{color:C.danger,fontWeight:'700'}}>{r.kind==='sample'?'(Sample)':'(Repair)'}</Text>}{!!r.ref&&<Text style={S.muted}>{r.ref}</Text>}</View>,
  <Text>{r.price==null?'-':Number(r.price).toFixed(2)}</Text>
 ]}))}/>}
 {po?<JobOrderSummary reference={po} onClose={()=>setPO('')}/>:null}</View>;
}
