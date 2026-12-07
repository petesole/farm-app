import {useCallback,useRef,useState} from 'react';
import {router,useFocusEffect,useLocalSearchParams} from 'expo-router';
import {ScrollView,Text} from 'react-native';
import {DirectEditor,type Action} from '@/components/jspl/BuyingOrderEditor';
import {StockV2Header} from '@/components/jspl/StockV2Header';
import {StockButton,stockStyles as S} from '@/components/jspl/StockWorkflowControls';
import {buyingChange,getBuyingDesk,type Desk} from '@/utils/buying-desk';
import {stockParent} from '@/utils/stock-navigation';

export default function StockDirectOrder(){
  const params=useLocalSearchParams<{order?:string;returnTo?:string}>();
  const [desk,setDesk]=useState<Desk>(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [saved,setSaved]=useState<{number:number;submitted:boolean}|null>(null);
  const saving=useRef(false);
  useFocusEffect(useCallback(()=>{
    let active=true;
    getBuyingDesk().then(value=>{if(active){setDesk(value);setError('');}})
      .catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[]));
  const rows=desk?.bos.filter(row=>row.id===params.order)??[];
  const editable=!params.order||rows.length>0&&rows.every(row=>row.origin==='direct'&&['draft','rejected'].includes(row.status));
  const back=stockParent(params);
  const save:Action=async(command,payload)=>{
    if(saving.current)return false;
    saving.current=true;setBusy(true);setError('');
    try{
      const result=await buyingChange(command,payload);
      setSaved({number:result.number,submitted:payload.submit===true});
      return true;
    }catch(e){setError((e as Error).message);return false;}
    finally{saving.current=false;setBusy(false);}
  };
  return <ScrollView contentContainerStyle={S.page} keyboardShouldPersistTaps="handled">
    <StockV2Header title={params.order?'Edit Direct Order':'New Direct Order'} backLabel={back.label} onStock={()=>{if(!saving.current)router.replace(back.href);}}/>
    {!!error&&<Text style={S.error}>{error}</Text>}
    {saved?<><Text style={S.title}>BO-{saved.number} {saved.submitted?'sent to Admin for authorisation':'saved as a draft'}.</Text>
      <StockButton title="View in Buying" onPress={()=>router.replace({pathname:'/buying',params:{view:'Direct Orders',bo:String(saved.number)}})}/></>:
      !desk?<Text>{error?'':'Loading Direct Order…'}</Text>:
      !editable?<Text>This order is no longer available to edit.</Text>:
      <><Text style={S.muted}>Choose seed, fertiliser, chemicals, welfare or trellising. Each line can be a different input type.</Text>
        <DirectEditor key={params.order??'new'} source="stock" desk={desk} rows={rows} save={save} busy={busy}/></>}
  </ScrollView>;
}
