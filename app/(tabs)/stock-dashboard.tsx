import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import {router,useFocusEffect} from 'expo-router';
import {useCallback,useState} from 'react';
import {ActivityIndicator,ScrollView,Text,View} from 'react-native';
import {JsplDashboardButton} from '@/components/jspl/JsplDashboardButton';
import {StockV2Header} from '@/components/jspl/StockV2Header';
import {StockSelect,stockStyles} from '@/components/jspl/StockWorkflowControls';
import {jsplColors,jsplSpacing} from '@/constants/jspl-design';

import {stockRequest} from '@/utils/stock-workflow';

const modules=[
  {title:'Stock',description:'Stock balances, issues, stocktakes and spray planning',icon:'inventory-2',route:'/stock'},
  {title:'Buying',description:'Job Cards, Buying Orders, town trips and receiving',icon:'shopping-cart',route:'/buying'},
  {title:'Cash Book',description:'Accounts, payments, and reconciliation',icon:'account-balance-wallet',route:'/cashbook'},
  {title:'Town Trips',description:'Driver assignments and supplier collections',icon:'local-shipping',route:'/town-trips'},
  {title:'Job Cards',description:'Equipment repairs and general requests',icon:'build',route:'/job-cards'},
] as const;

export default function StockDashboard(){
  const [access,setAccess]=useState<Record<string,boolean>|null>(null);
  const [preview,setPreview]=useState('actual');
  const [error,setError]=useState('');
  useFocusEffect(useCallback(()=>{
    let active=true;
    stockRequest('?stock_access=1').then(result=>{
      if(active){setError('');setAccess(result.access);}
    }).catch(failure=>{
      if(active){setError(failure.message);setAccess({});}
    });
    return ()=>{active=false;};
  },[]));

  const visible=preview==='actual'?access:{can_main:preview==='admin',is_admin:preview==='admin',is_stock:['admin','buyer','stock'].includes(preview),is_buyer:['admin','buyer','stock'].includes(preview),is_driver:preview==='driver',is_workshop:false};
  return <ScrollView contentContainerStyle={stockStyles.page}>
    <StockV2Header title="Work areas" dashboard stockRoot allowMain={access?.can_main===true}/>
    {access===null?<ActivityIndicator/>:null}
    {!!error?<Text style={stockStyles.error}>{error||'Main Dashboard access is required.'}</Text>:null}
    {access&&!error?<>
      {process.env.EXPO_PUBLIC_STOCK_DEVELOPMENT==='true'&&access.can_main?<StockSelect label="Test User Role" value={preview} options={['actual','admin','buyer','driver','stock'].map(id=>({id,label:id==='actual'?'My assigned roles':id[0].toUpperCase()+id.slice(1)}))} onChange={v=>setPreview(String(v??'actual'))}/>:null}
      {preview!=='actual'?<Text style={stockStyles.muted}>Dashboard preview. Select My assigned roles to open a module.</Text>:null}
      <View style={{flexDirection:'row',flexWrap:'wrap',gap:jsplSpacing.lg}}>
        {modules.filter(m=>visible&&(m.route==="/job-cards"?visible.is_workshop:m.route==="/town-trips"?visible.is_driver:m.route==="/buying"||m.route==="/stock"?(visible.is_stock||visible.is_buyer):visible.can_main)).map(module=><View key={module.route} style={{width:240,maxWidth:'100%'}}>
          <JsplDashboardButton fillTile disabled={preview!=='actual'} title={module.title} description={module.description}
            icon={<MaterialIcons name={module.icon} size={28} color={jsplColors.primaryDark}/>}
            onPress={()=>router.push({pathname:module.route,params:{from:'stock-dashboard'}})}/>
        </View>)}
      </View>
    </>:null}
  </ScrollView>;
}
