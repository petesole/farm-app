import AsyncStorage from '@react-native-async-storage/async-storage';
import {supabase} from '@/supabase';
import {stockUUID} from '@/utils/stock-workflow';

export type CashPayment = {id:string; reference:string; entry_date:string; narrative:string; counterparty:string; currency:string; account_id:string; amount:number; remaining:number; quick:boolean};
export type CashTarget = {requisitions?:string[];kind:'labour'|'invoice'|'stock_note'|'job_note'; source:string; reference:string; party:string; date:string; currency:string|null;
  total:number; remaining:number; history:{date:string;reference:string;amount:number}[]};
export type CashAllocation = {id:string;entry_id:string;description:string;expense_payee:string|null;reference:string|null;amount:number;reversed:boolean};
export type TripCash = {trip:string;entry:string;po:string;trip_number:number;supplier:string;reference:string;currency:string;amount:number;remaining:number};
export type RefundCredit={credit_id:string;supplier_name:string;owner_code:string;credit_note_number:string;credit_note_date:string;remaining:number;currency:string|null};
export type RefundLink={id:string;entry_id:string;credit_id:string;credit_note_number:string;owner_code:string;supplier_name:string;amount:number;status:'Linked'|'Reversed'|'Unlinked';removal_reason:string|null};
export type CashDesk = {credits?:RefundCredit[];refunds?:RefundLink[];tripCash:TripCash[];payments:CashPayment[];targets:CashTarget[];links:CashAllocation[]};
export type CashAccount = {id:string;name:string;currency:string;active:boolean};
export type CashCommand = 'quick'|'post'|'link'|'pay'|'refund'|'link_refund'|'unlink_refund'|'market_receipt';
type Payload = Record<string,unknown>;

async function request(command:string,payload:Payload,operation:string|null){
  const {data,error}=command==='market_receipt'
    ? await supabase.rpc('cash_book_market_receipt',{p_payload:payload,p_operation:operation})
    : await supabase.rpc('cash_book_reconcile',{p_command:command,p_payload:payload,p_operation:operation});
  if(error)throw Object.assign(new Error(error.message),{code:error.code});
  return data;
}
export async function getCashDesk():Promise<CashDesk>{
  const [desk,history]=await Promise.all([request('snapshot',{},null),supabase.rpc('cash_book_trip_history')]);
  if(history.error)throw Error(history.error.message);
  return {...desk,tripCash:history.data??[]};
}
const pending=new Map<string,Promise<{entry:string;reference:string;amount:number}>>();
export async function saveCash(command:CashCommand,payload:Payload){
  const {data:{session}}=await supabase.auth.getSession();
  if(!session)throw Error('Sign in to Cash Book.');
  const key='cash-reconcile:'+session.user.id+':'+JSON.stringify([command,payload]);
  const existing=pending.get(key);
  if(existing)return existing;
  const task=(async()=>{
    const id=(await AsyncStorage.getItem(key))??stockUUID();
    await AsyncStorage.setItem(key,id);
    const result=await request(command,payload,id);
    await AsyncStorage.removeItem(key);
    return result;
  })();
  pending.set(key,task);
  try{return await task;}finally{pending.delete(key);}
}
export const targetKey=(t:CashTarget)=>t.kind+'/'+t.source;
export const money=(value:number|string)=>Number(value).toLocaleString('en-GB',{minimumFractionDigits:2,maximumFractionDigits:2});
export const todayCash=()=>new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Harare',day:'2-digit',month:'2-digit',year:'numeric'}).format(new Date());
export const validCash=(s:string)=>/^\d+(\.\d{1,2})?$/.test(s.trim())&&Number(s)>0;
