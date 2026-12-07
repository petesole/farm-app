import {useCallback,useState} from 'react';
import {Text,View} from 'react-native';
import {useFocusEffect} from 'expo-router';
import {supabase} from '@/supabase';
import {displayJsplDate} from '@/utils/jspl-input';
import {money} from '@/utils/cash-reconciliation';
import {stockStyles as S} from './StockWorkflowControls';

type Settlement={number:string;supplier:string;owner:string;date:string;total:number;invoiced:number;remaining:number;currency:string|null;
  receipts:{number:number;date:string;amount:number;currency:string;status:string}[]};
export function CreditSettlement({creditId}:{creditId:string}){
  const [data,setData]=useState<Settlement|null>(null),[error,setError]=useState('');
  useFocusEffect(useCallback(()=>{
    let current=true;setData(null);setError('');
    async function load(){
      try{
        const result=await supabase.rpc('jspl_buying_desk',{p_command:'credit_settlement',p_payload:{credit:creditId},p_operation:null});
        if(result.error)throw Error(result.error.message);
        if(!result.data)throw Error('No posted credit note found.');
        if(current)setData(result.data);
      }catch(e){if(current)setError((e as Error).message);}
    }
    void load();return ()=>{current=false;};
  },[creditId]));
  if(!data)return <Text style={error?S.error:S.muted}>{error||'Loading credit balance…'}</Text>;
  const currency=data.currency?data.currency+' ':'';
  return <View style={S.card}>
    <Text style={S.title}>{data.number} · {data.supplier} · {data.owner==='JS'?'HS':data.owner}</Text>
    <Text>{displayJsplDate(data.date)} · Credit {currency}{money(data.total)} · Applied to invoices {currency}{money(data.invoiced)}</Text>
    {data.receipts.map((r,i)=><Text key={i}>Cash receipt CB-{r.number} · {displayJsplDate(r.date)} · {r.currency} {money(r.amount)} · {r.status}</Text>)}
    <Text style={S.title}>Unused credit · {currency}{money(data.remaining)}</Text>
  </View>;
}
