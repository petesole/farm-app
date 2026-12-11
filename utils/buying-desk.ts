import {withDieselOrders} from './diesel-buying';
import type {DieselData,DieselLedger} from './diesel-buying';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {supabase} from '@/supabase';
import {stockUUID} from '@/utils/stock-workflow';

export type Option = {id:string;label:string};
export type BoFunding={finance_aid:boolean;requisition_no:string|null};
export const ordinaryFunding:BoFunding={finance_aid:false,requisition_no:null};
export function orderCompany(code?:string|null){
  const id=code?.replace(/^TEST_/,'');
  return id==='JS'?'HS':id??'';
}
export function orderCompanyOptions(owners:Option[]){
  return owners.map(o=>({...o,label:['JS','AO'].includes(o.id)?orderCompany(o.id):o.label}));
}
export type BuyingLine = BoFunding & {issued:boolean;awaiting_receipt:number;id:string;number:number;origin:'job'|'direct';status:string;version:number;owner:string;supplier:string|null;
  position:number;line:{item_code:string;kind?:string};item:string;destination:string;job_number:number|null;authorised:number;price:number|null;available:number;cancelled:number;date:string;reason:string|null};
export type PurchaseLine = BoFunding & {ref?:string|null;id:number;po:number;reference:string;supplier:string;owner:string;status:string;terms:string;date:string;
  quantity:number;price:number|null;received:number;item:string;job_number:number|null;destination:string|null;kind:string|null;
  released:number;bo_id:string|null;bo_number:number|null;trip_id:string|null;trip_number:number|null;to_collect:number;collected:number;paid:number};
export type Repair = {id:number;key:string;job_number:number;item:string;destination:string;ref:string;supplier:string|null;
  sent:string|null;closed:string|null;declined:string|null;quote:string|null;ready:boolean;trip:string|null;stage:string};
export type TownTrip = {id:string;number:number;date:string;version:number;closed:boolean;driver:string;
  lines:{line:number;po:number;reference:string;supplier:string;item:string;quantity:number;basis:string;price:number;collected:number|null}[];
  repairs:{repair:number;item:string;supplier:string;movement:string;outcome:string|null;po:number|null;reference:string|null}[];
  payments:{po:number;amount:number;reference:string|null}[]};
export type JobNote={receipt:string;request_number:number;note:string;supplier:string;owner:string;received:string;line:number;job_number:number;destination:string;item:string;kind:string;available:number;price:number};
export type StockHint={code:string;owner:string;free:number;held:{job:number;destination:string;quantity:number}[]};
export function stockHint(rows:StockHint[],code:string|undefined,owner:string|null){
 const matches=rows.filter(r=>r.code===code&&(!owner||r.owner===owner));
 return matches.flatMap(r=>[...(r.free>0?[r.owner+' · '+r.free+' available in stock']:[]),...r.held.map(h=>r.owner+' · '+h.quantity+' reserved for '+h.destination+' (JC-'+h.job+')')]).join(' / ');
}
export type StockMove={id:string;from_job:number;source:string;to_job:number;target:string;item:string;quantity:number;status:string;reason:string|null};
export type ServiceOrder={bo:string;po:number|null;number:number;reference:string;period:string;owner:string;supplier:string;amount:number;item:string;date:string;paid:boolean;trip:string|null;trip_number:number|null};
export type ServiceVisit={trip:string;po:number;settled:boolean|null;amount:number;supplier:string;item:string;reference:string;period:string};
export type TripExpense={id:number;trip:string;description:string;planned:number;actual:number|null;evidence:string|null};
export type DieselDifference={id:number;po:number;outstanding:number;delivery:{ref:string;litres:number;dip:number;date:string}};
function includeServices(desk:Desk):Desk {
 const services=desk.services??[];
 const servicePOs:PurchaseLine[]=services.flatMap(s=>s.po?[{
  id:-s.po,po:s.po,reference:'PO-'+s.po,supplier:s.supplier,status:s.paid?'closed':'approved',owner:s.owner,finance_aid:false,requisition_no:null,terms:'Cash',
  date:s.date,quantity:1,price:s.amount,received:0,item:s.item,job_number:null,destination:'Service payment',kind:'service',released:0,bo_id:s.bo,bo_number:s.number,
  trip_id:s.trip,trip_number:s.trip_number,to_collect:s.paid?0:1,collected:0,paid:s.paid?s.amount:0,
 }]:[]);
 return {...desk,bos:desk.bos.map(b=>{const s=services.find(s=>s.bo===b.id);return s?{...b,destination:'Service payment',issued:!!s.po,available:s.po?0:1}:b}),pos:[...desk.pos,...servicePOs].sort((a,b)=>b.po-a.po||a.id-b.id)};
}
export type Desk = {cash_plans?:{trip:string;orders:number;extras:number;advanced:number}[];services?:ServiceOrder[];service_visits?:ServiceVisit[];expenses?:TripExpense[];diesel_differences?:DieselDifference[];stock_order_codes?:string[];diesel?:DieselData;stock_note_requisitions?:Record<string,string[]>;access:{is_admin:boolean;is_stock:boolean;is_buyer:boolean;can_main:boolean};bos:BuyingLine[];pos:PurchaseLine[];
  trips:TownTrip[];repairs:Repair[];drivers:Option[];suppliers:Option[];owners:Option[];contracts:Option[];items:Option[];availability:StockHint[];job_notes:JobNote[];moves:StockMove[]};

async function rpc(command:string,payload:Record<string,unknown>={},operation?:string){
  const {data,error}=await supabase.rpc(command==='cash_trip_return'?'cash_book_trip':'jspl_buying_desk',{p_command:command==='cash_trip_return'?'return':command,p_payload:payload,p_operation:operation??null});
  if(error) throw Object.assign(new Error(error.message),{code:error.code});
  return data;
}
export const getBuyingDesk=async():Promise<Desk>=>includeServices(withDieselOrders(await rpc('snapshot')));
export const getDieselLedger=():Promise<DieselLedger>=>rpc('diesel_ledger');
const pendingSaves=new Map<string,Promise<any>>();
export async function buyingChange(command:string,payload:Record<string,unknown>){
  const {data:{session}}=await supabase.auth.getSession();
  if(!session) throw Error('Please sign in');
  const key='buying:'+session.user.id+':'+JSON.stringify([command,payload]);
  const existing=pendingSaves.get(key);
  if(existing)return existing;
  const save=(async()=>{
    const id=(await AsyncStorage.getItem(key))??stockUUID();
    await AsyncStorage.setItem(key,id);
    try{
      const result=await rpc(command,payload,id);
      await AsyncStorage.removeItem(key);
      return result;
    }catch(error){
      const rejected=error as {code?:string;confirmed?:boolean};
      if(rejected.code||rejected.confirmed) await AsyncStorage.removeItem(key);
      throw error;
    }
  })();
  pendingSaves.set(key,save);
  try{return await save;}finally{pendingSaves.delete(key);}
}
