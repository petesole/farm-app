import {useState} from 'react';
import {View,Text} from 'react-native';
import {BoFunding,BuyingLine} from '@/utils/buying-desk';
import {StockButton,StockField,StockSelect,stockStyles as S} from './StockWorkflowControls';
import type {Action} from './BuyingOrderEditor';

export function FundingFields({value,onChange,lockFunding=false}:{value:BoFunding;onChange:(v:BoFunding)=>void;lockFunding?:boolean}){
  return <View style={S.row}>
    <StockSelect label="Order funding" value={value.finance_aid?'aid':'standard'} disabled={lockFunding}
      options={[{id:'standard',label:'Ordinary purchase'},{id:'aid',label:'Finance Aid growing account'}]}
      onChange={v=>onChange({finance_aid:v==='aid',requisition_no:v==='aid'?value.requisition_no:null})}/>
    {value.finance_aid&&<StockField label="Finance Aid requisition no." value={value.requisition_no??''}
      onChange={v=>onChange({...value,requisition_no:v||null})}/>}
  </View>;
}
export function BoFundingEditor({bo,save,admin,busy}:{bo:BuyingLine;save:Action;admin:boolean;busy:boolean}){
  const [previous]=useState(()=>({finance_aid:!!bo.finance_aid,requisition_no:bo.requisition_no??null}));
  const [version]=useState(bo.version);
  const [value,setValue]=useState(previous);
  const changed=previous.finance_aid!==value.finance_aid||previous.requisition_no!==(value.requisition_no?.trim()||null);
  return <View style={S.card}><Text style={S.title}>BO-{bo.number} · HS · {bo.supplier}</Text>
    <FundingFields value={value} onChange={setValue} lockFunding={bo.status==='approved'&&!admin}/>
    <StockButton title="Save BO funding" disabled={busy||!changed}
      onPress={()=>void save('bo_funding',{id:bo.id,version,previous,funding:value},'Buying Order funding saved.')}/>
  </View>;
}
