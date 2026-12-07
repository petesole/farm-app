import {withDieselOrders} from './diesel-buying';
import type {DieselData,DieselLedger} from './diesel-buying';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {supabase} from '@/supabase';
import {stockRequest,stockUUID} from '@/utils/stock-workflow';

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
export type PurchaseLine = BoFunding & {id:number;po:number;reference:string;supplier:string;owner:string;status:string;terms:string;date:string;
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
export type Desk = {stock_order_codes?:string[];diesel?:DieselData;stock_note_requisitions?:Record<string,string[]>;access:{is_admin:boolean;is_stock:boolean;is_buyer:boolean;can_main:boolean};bos:BuyingLine[];pos:PurchaseLine[];
  trips:TownTrip[];repairs:Repair[];drivers:Option[];suppliers:Option[];owners:Option[];contracts:Option[];items:Option[];availability:StockHint[];job_notes:JobNote[];moves:StockMove[]};

async function rpc(command:string,payload:Record<string,unknown>={},operation?:string){
  if(command==='new_trip'&&payload.advance){
    const response=await stockRequest('',{action:'buying_trip_with_advance',payload,operation_id:operation});
    return response.result;
  }
  const {data,error}=await supabase.rpc(command==='cash_trip_return'?'cash_book_trip':'jspl_buying_desk',{p_command:command==='cash_trip_return'?'return':command,p_payload:payload,p_operation:operation??null});
  if(error) throw Object.assign(new Error(error.message),{code:error.code});
  return data;
}
export const getBuyingDesk=async():Promise<Desk>=>withDieselOrders(await rpc('snapshot'));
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
