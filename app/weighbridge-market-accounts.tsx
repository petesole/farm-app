import {useCallback,useState} from 'react';
import {router,useFocusEffect} from 'expo-router';
import {ScrollView,Text,View} from 'react-native';
import {JsplModuleHeader} from '@/components/jspl/JsplModuleHeader';
import {StockReport} from '@/components/jspl/StockReport';
import {StockButton,StockDateField,StockDropdown,stockStyles as S} from '@/components/jspl/StockWorkflowControls';
import {supabase} from '@/supabase';
import {parseJsplDateInput} from '@/utils/jspl-input';
import {money} from '@/utils/cash-reconciliation';
import {marketStatement,type MarketActivity,type StatementLine} from '@/utils/market-statement';
import type {ReportColumn} from '@/utils/stock-report';

type Option = {id:number;label:string};
type Data = {markets:Option[]; crops:Option[]; activity:MarketActivity[]};
const columns = ([
  {key:'date',title:'Date',value:r=>r.date,width:110},
  {key:'kind',title:'Transaction',value:r=>r.kind,width:165},
  {key:'reference',title:'Reference',value:r=>r.reference},
  {key:'crop',title:'Crop',value:r=>r.crop,width:180},
  {key:'sale',title:'Sales',value:r=>r.sale,kind:'number',width:115},
  {key:'receipt',title:'Receipts',value:r=>r.receipt,kind:'number',width:115},
  {key:'balance',title:'Balance owed',value:r=>r.balance,kind:'number'}
] satisfies ReportColumn<StatementLine>[]).map(column=>({...column,filterable:false}));

function withHistory(current:Option[], historical:Option[]) {
  return [...new Map([...historical,...current].map(o=>[o.id,o])).values()].sort((a,b)=>a.label.localeCompare(b.label));
}

export default function MarketAccounts() {
  const [data,setData] = useState<Data>(), [error,setError] = useState(''), [reload,setReload] = useState(0);
  const [market,setMarket] = useState<number|null>(null), [crop,setCrop] = useState<number|null>(null);
  const [wantedCurrency,setCurrency] = useState('USD'), [from,setFrom] = useState(''), [to,setTo] = useState('');
  useFocusEffect(useCallback(()=>{
    let current=true;
    setData(undefined); setError('');
    async function load() {
      const [options,activity] = await Promise.all([supabase.rpc('wb_market_receipt_options'),supabase.rpc('wb_market_account_rows')]);
      if(options.error || activity.error) throw Error(options.error?.message || activity.error?.message);
      if(current) setData({...options.data,activity:activity.data});
    }
    load().catch(e=>{if(current)setError(e.message);});
    return ()=>{current=false;};
  },[reload]));
  const markets=withHistory(data?.markets??[],data?.activity.map(r=>({id:r.customer_id,label:r.market}))??[]);
  const start=parseJsplDateInput(from), end=parseJsplDateInput(to);
  const activity=data?.activity.filter(r=>r.customer_id===market&&(!end||r.entry_date<=end))??[];
  const currencies=[...new Set(activity.map(r=>r.currency))].sort();
  if(!currencies.length)currencies.push('USD');
  const currency=currencies.includes(wantedCurrency)?wantedCurrency:currencies[0];
  const crops=withHistory([],activity.filter(r=>r.currency===currency).map(r=>({id:r.crop_id,label:r.crop})));
  const selectedCrop=crops.some(c=>c.id===crop)?crop:null;
  const datesValid=(!from.trim()||!!start)&&(!to.trim()||!!end)&&(!start||!end||start<=end);
  const selected=markets.find(m=>m.id===market);
  const statement=data&&selected&&datesValid?marketStatement(data.activity,selected.id,selectedCrop,currency,start||'',end||''):null;
  const closing=statement?.[statement.length-1];
  const title=[selected?.label,crops.find(c=>c.id===selectedCrop)?.label,currency,'statement'].filter(Boolean).join(' ');
  return <ScrollView contentContainerStyle={S.page}>
    <JsplModuleHeader title="Market Accounts" backLabel="Back to Weighbridge" backHref="/weighbridge"/>
    {error?<View style={S.row}><Text accessibilityRole="alert" style={S.error}>{error}</Text>
      <StockButton title="Retry" onPress={()=>setReload(n=>n+1)}/></View>:!data?<Text>Loading market accounts…</Text>:<>
      <View style={S.card}><View style={S.row}>
        <StockDropdown label="Market" value={market} options={markets} onChange={v=>{setMarket(v?Number(v):null);setCrop(null);}}/>
        <StockDropdown label="Currency" value={currency} options={currencies.map(s=>({id:s,label:s}))} onChange={v=>{if(v){setCurrency(String(v));setCrop(null);}}}/>
      </View><View style={S.row}>
        <StockDateField label="From date" value={from} onChange={setFrom}/><StockDateField label="To date" value={to} onChange={setTo}/>
        <StockButton title="Record market receipt" onPress={()=>router.push({pathname:'/(tabs)/cashbook',params:{view:'market',...(data.markets.some(m=>m.id===market)?{market:String(market)}:{})}})}/>
      </View></View>
      {!selected?<Text>Select a market to view its statement.</Text>:!datesValid?<Text style={S.error}>Enter a valid date range.</Text>:statement&&<>
        <Text style={S.title}>{title}</Text>
        {statement.length===2&&<Text>No transactions in this period.</Text>}
        {closing&&<Text style={S.text}>Sales {money(closing.sale??0)} · Receipts {money(closing.receipt??0)} · Balance owed {money(closing.balance)} {currency}</Text>}
        <StockReport compact decimals={2} title={title} columns={columns} rows={statement} headerControls={{crop:
          <StockDropdown label="Crop" value={selectedCrop??'all'} options={[{id:'all',label:'All crops'},...crops]} onChange={v=>setCrop(v&&v!=='all'?Number(v):null)}/>
        }}/>
      </>}
    </>}
  </ScrollView>;
}
