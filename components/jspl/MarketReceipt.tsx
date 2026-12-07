import {useEffect,useState} from 'react';
import {Text,View} from 'react-native';
import {supabase} from '@/supabase';
import {parseJsplDateInput} from '@/utils/jspl-input';
import {money,todayCash,validCash,type CashAccount} from '@/utils/cash-reconciliation';
import {StockButton,StockDateField,StockField,StockDropdown,stockStyles as S} from './StockWorkflowControls';
import type {CashSave} from './CashReconciliation';

type Option={id:number;label:string};
type Options={markets:Option[];crops:Option[]};
type Split={crop:number|null;amount:string};
async function options():Promise<Options>{
  const {data,error}=await supabase.rpc('wb_market_receipt_options');
  if(error)throw Error(error.message);
  return data;
}
export function MarketReceipt({accounts,busy,save,done,initialMarket}:{accounts:CashAccount[];busy:boolean;save:CashSave;done:()=>void;initialMarket?:number}){
  const active=accounts.filter(a=>a.active);
  const [masters,setMasters]=useState<Options>(),[reload,setReload]=useState(0),[error,setError]=useState('');
  const [day,setDay]=useState(todayCash),[account,setAccount]=useState(active.length===1?active[0].id:'');
  const [market,setMarket]=useState<number|null>(initialMarket??null),[amount,setAmount]=useState('');
  const [adding,setAdding]=useState(false),[name,setName]=useState(''),[creating,setCreating]=useState(false);
  const [lines,setLines]=useState<Split[]>([{crop:null,amount:''}]);
  useEffect(()=>{let current=true;
    options().then(result=>{if(current)setMasters(result);}).catch(e=>{if(current)setError(e.message);});
    return ()=>{current=false;};
  },[reload]);
  async function addMarket(){
    setCreating(true);setError('');
    try{
      const {data:id,error:failure}=await supabase.rpc('potato_market_add_market',{p_market_name:name.trim()});
      if(failure)throw Error(failure.message);
      const updated=await options();
      if(!updated.markets.some(m=>m.id===id))throw Error('The new market could not be verified. Retry with the same name.');
      setMasters(updated);setMarket(id);setAdding(false);setName('');
    }catch(e){setError((e as Error).message);}finally{setCreating(false);}
  }
  function edit(index:number,patch:Partial<Split>){
    setLines(current=>current.map((l,i)=>i===index?{...l,...patch}:l));
  }
  const split=lines.length>1;
  const crops=lines.map(l=>({crop_id:l.crop,amount:split?l.amount.trim():amount.trim()}));
  const allocated=crops.reduce((sum,l)=>sum+(validCash(l.amount)?Math.round(Number(l.amount)*100):0),0);
  const date=parseJsplDateInput(day),currency=active.find(a=>a.id===account)?.currency;
  const canSave=!!masters?.markets.some(m=>m.id===market)&&!!currency&&!!date&&validCash(amount)
    &&crops.every(l=>l.crop_id&&validCash(l.amount))&&allocated===Math.round(Number(amount)*100);
  return <View style={S.card}>
    {!!error&&<Text accessibilityRole="alert" style={S.error}>{error}</Text>}
    {!masters ? <StockButton title={error?'Retry loading markets and crops':'Loading markets and crops'} disabled={!error}
      onPress={()=>{setError('');setReload(n=>n+1);}}/> : <>
    <View style={S.row}>
      <StockDateField label="Date received" value={day} onChange={setDay}/>
      <StockDropdown label="Receiving cash account" options={active.map(a=>({id:a.id,label:a.name+' · '+a.currency}))}
        value={account||null} disabled={busy} onChange={v=>setAccount(String(v??''))}/>
      <StockField label={'Amount received'+(currency?' ('+currency+')':'')} numeric value={amount} onChange={setAmount}/>
    </View>
    <View style={S.row}>
      <StockDropdown label="Market" value={market} options={masters.markets} disabled={busy||creating}
        onChange={v=>setMarket(v===null?null:Number(v))}/>
      <StockButton title={adding?'Cancel new market':'Add market'} disabled={busy||creating} onPress={()=>setAdding(!adding)}/>
    </View>
    {adding&&<View style={S.row}><StockField label="New market name" value={name} onChange={setName}/>
      <StockButton title="Save market" disabled={busy||creating||!name.trim()} onPress={()=>void addMarket()}/></View>}
    {lines.map((l,i)=><View key={i} style={S.row}>
      <StockDropdown label={split?'Crop '+(i+1):'Crop'} value={l.crop} disabled={busy}
        options={masters.crops.filter(c=>!lines.some((other,j)=>j!==i&&other.crop===c.id))}
        onChange={v=>edit(i,{crop:v===null?null:Number(v)})}/>
      {split&&<><StockField label={'Amount for crop '+(i+1)} numeric value={l.amount} onChange={v=>edit(i,{amount:v})}/>
        <StockButton title="Remove crop" disabled={busy} onPress={()=>setLines(lines.filter((_,j)=>i!==j))}/></>}
    </View>)}
    <View style={S.row}><StockButton title="Add crop" disabled={busy||lines.some(l=>!l.crop)||lines.length>=masters.crops.length}
      onPress={()=>setLines([...lines.map(l=>split?l:{...l,amount}),{crop:null,amount:''}])}/>
      {split&&<Text>Allocated {currency} {money(allocated/100)} of {money(validCash(amount)?amount:0)}</Text>}
      <StockButton title="Confirm market receipt" disabled={busy||adding||creating||!canSave}
        onPress={()=>void save('market_receipt',{date,account,market,amount:amount.trim(),crops}).then(ok=>{if(ok)done();})}/>
    </View></>}
  </View>;
}
