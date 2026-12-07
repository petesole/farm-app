import {useEffect,useRef,useState} from 'react';
import {Modal,ScrollView,Text,View} from 'react-native';
import {StockV2Header} from './StockV2Header';
import {StockButton as Button,StockField as Field,StockSelect as Select,stockStyles as S} from './StockWorkflowControls';
import {stockMutation,stockRequest} from '@/utils/stock-workflow';

import {isChemical,isFertilizer,hasStockMeasure,stockMeasure,concentrationUnit,displayConcentration} from '@/supabase/functions/_shared/stock-product-measures';

export type StockProduct={item_code:string;item_name:string;base_unit:string;input_type:string;input_category:string;pastel_stock_code:string|null;version:number;active:boolean;is_foliar?:boolean;actives:{name:string;amount:string;unit:string}[]};
export function StockProductEditor({product,initialName='',detailsOnly=false,standalonePurchase=false,onCancel,onSaved}:{product:StockProduct|null;initialName?:string;detailsOnly?:boolean;standalonePurchase?:boolean;onCancel:()=>void;onSaved:(product:StockProduct)=>void|Promise<void>}){
 const [catalog,setCatalog]=useState<{items:StockProduct[];can_create:boolean;can_edit:boolean;can_edit_balance_details?:boolean}|null>(null);
 const [type,setType]=useState(product?.input_type??''),[category,setCategory]=useState(product?.input_category??''),[name,setName]=useState(product?.item_name??initialName),[unit,setUnit]=useState(hasStockMeasure(product?.input_type)?stockMeasure(product?.base_unit):product?.base_unit??''),[pastel,setPastel]=useState(product?.pastel_stock_code??'');
 const [actives,setActives]=useState(product?.actives??[]),[newActive,setNewActive]=useState(''),[newActiveIndex,setNewActiveIndex]=useState<number|null>(null),[confirmType,setConfirmType]=useState<string|null>(null);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[pending,setPending]=useState<Record<string,unknown>|null>(null);
 const confirmed=useRef<StockProduct|null>(null);
 const load=()=>stockRequest('?product_catalog=1').then(setCatalog).catch(e=>setError(e.message));
 useEffect(()=>{void load()},[]);
 const [foliar,setFoliar]=useState(product?.is_foliar===true),[confirmFoliar,setConfirmFoliar]=useState(false);
 const chemical=isChemical(type),fertilizer=isFertilizer(type),measured=hasStockMeasure(type),withActives=chemical||(fertilizer&&foliar),locked=busy||!!pending;
 const expectedUnit=concentrationUnit(unit);
 const changeUnit=(value:string)=>{
  setUnit(value);
  const expected=concentrationUnit(value);
  if(expected)setActives(rows=>rows.map(a=>a.unit===expected?a:{...a,unit:expected,amount:''}));
 };
 const normalized=(s:string)=>s.trim().replace(/\s+/g,' ').toLowerCase();
 const duplicates=catalog?.items.filter(p=>p.item_code!==product?.item_code&&normalized(p.item_name)===normalized(name))??[];
 const similar=catalog?.items.filter(p=>p.item_code!==product?.item_code&&name.trim().length>=3&&normalized(p.item_name).includes(normalized(name))).slice(0,6)??[];
 const options=(xs:string[])=>[...new Set(xs.filter(Boolean))].sort((a,b)=>a.localeCompare(b)).map(x=>({id:x,label:x}));
 const applyType=(v:string)=>{setType(v);setCategory('');setFoliar(false);changeUnit(hasStockMeasure(v)?stockMeasure(unit):product?.base_unit??'')};
 const changeType=(v:string)=>{if(v===type)return;if(withActives&&!isChemical(v)&&actives.length){setConfirmType(v);return;}applyType(v)};
 const save=async()=>{
  if(busy)return;setBusy(true);setError('');
  const details={item_code:product?.item_code??null,version:product?.version??0,base_unit:unit,is_foliar:fertilizer&&foliar,actives:withActives?actives.map(a=>({...a,amount:Number(a.amount)})):[]};
  const request=pending??(detailsOnly?{action:'balance_details_save',payload:details}:{action:'product_save',payload:{...details,item_name:name,input_type:type,input_category:category,pastel_stock_code:pastel}});
  try{
   let saved=confirmed.current;
   if(!saved){setPending(request);const response=await stockMutation(detailsOnly?'stock-balance-details':'product-catalogue',request);saved={...product,...response.result.product,actives:response.result.product.actives.map((a:StockProduct['actives'][number])=>({...a,amount:String(a.amount)}))};confirmed.current=saved;}
   await onSaved(saved!);
  }catch(e){setError((e as Error).message);if((e as {confirmed?:boolean}).confirmed)setPending(null)}finally{setBusy(false)}
 };
 const allowed=detailsOnly?catalog?.can_edit_balance_details:product?catalog?.can_edit:catalog?.can_create;
 const purchaseTypes=['Chemical','Fertilizer','Seed','Lubricants','Fuel','Welfare'];
 const valid=(!standalonePurchase||(purchaseTypes.includes(type)&&(type!=='Fuel'||normalized(name)==='petrol')))&&!!(unit&&(detailsOnly||(type&&category&&name.trim()&&!duplicates.length))&&(!measured||stockMeasure(unit))&&(product||unit!=='UNVERIFIED')&&(!chemical||product||actives.length)&&(!withActives||actives.every(a=>a.name.trim()&&Number.isFinite(Number(a.amount))&&Number(a.amount)>0&&a.unit===expectedUnit))&&new Set(actives.map(a=>normalized(a.name))).size===actives.length);
 return <Modal visible onRequestClose={()=>!locked&&onCancel()}><ScrollView contentContainerStyle={S.page} keyboardShouldPersistTaps="handled">
 <StockV2Header title={detailsOnly?'Edit Stock Details':product?'Edit Product':'New Product'} backLabel="← Return" onStock={()=>!locked&&onCancel()}/>
 {error?<Text style={S.error}>{error}</Text>:null}
 {!catalog?<Button title="Reload product list" disabled={busy} onPress={()=>void load()}/>:null}
 {catalog&&!allowed?<Text style={S.error}>You do not have permission to {product?'edit':'create'} products.</Text>:null}
 <View style={S.card}>
 {detailsOnly?<Text style={S.title}>{name}</Text>:<>
 <Select label="Type" value={type} disabled={locked} options={options(standalonePurchase?purchaseTypes:[...(catalog?.items.map(p=>p.input_type)??[]),'Chemical','Fertilizer','Seed','Packaging',type])} onChange={v=>changeType(String(v??''))}/>
 <Select label="Category" value={category} disabled={locked||!type} options={options([...(catalog?.items.filter(p=>p.input_type===type).map(p=>p.input_category)??[]),...(type===product?.input_type?[product?.input_category??'']:[])])} onChange={v=>setCategory(String(v??''))}/>
 {!locked?<Field label={product?'Product Name / Rename':'Product Name'} value={name} onChange={setName}/>:<Text>{name}</Text>}
 {standalonePurchase&&type==='Fuel'?<Text style={S.muted}>Petrol is the only fuel available on a purchase order without a Job Card.</Text>:null}
 {duplicates.length?<Text style={S.error}>A product with this name already exists: {duplicates.map(p=>p.item_name).join(', ')}. Use the existing product.</Text>:similar.length?<Text style={S.muted}>Existing matches: {similar.map(p=>p.item_name).join(', ')}</Text>:null}
 </>}
 <Select label="Unit of Measure" value={unit} disabled={locked||(!!product&&!measured)} options={measured?options(['Lts','Kgs']):options(['L','kg','Unit',...(catalog?.items.map(p=>p.base_unit).filter(x=>x!=='UNVERIFIED')??[]),unit])} onChange={v=>changeUnit(String(v??''))}/>
 {fertilizer?<Select label="Foliar fertilizer" value={foliar?'Yes':'No'} options={options(['Yes','No'])} disabled={locked} onChange={v=>{if(v==='No'&&actives.length)setConfirmFoliar(true);else setFoliar(v==='Yes')}}/>:null}
 {withActives?<View style={{gap:12}}><Text style={S.title}>Active Ingredients</Text>{actives.map((a,i)=><View key={i} style={S.card}>
 <Text>{expectedUnit?'Concentration in '+displayConcentration(expectedUnit):'Choose the product unit to enter its concentration.'}</Text>
 <Select label={'Active Ingredient '+(i+1)} value={a.name} disabled={locked} options={options([...(catalog?.items.flatMap(p=>p.actives.map(x=>x.name))??[]),...actives.map(x=>x.name)])} onChange={v=>setActives(old=>old.map((x,j)=>j===i?{...x,name:String(v??'')}:x))}/>
 <Button title={'Add New Active Ingredient '+(i+1)} disabled={locked} onPress={()=>{setNewActiveIndex(i);setNewActive('')}}/>
 {newActiveIndex===i?<><Field label="New Active Ingredient Name" value={newActive} onChange={setNewActive}/><Button title="Use Active Ingredient" disabled={locked||!newActive.trim()} onPress={()=>{const existing=catalog?.items.flatMap(p=>p.actives).find(x=>normalized(x.name)===normalized(newActive));setActives(old=>old.map((x,j)=>j===i?{...x,name:existing?.name??newActive.trim()}:x));setNewActiveIndex(null)}}/></>:null}
 {!locked?<Field label={'Concentration ('+(displayConcentration(expectedUnit)||'choose unit')+') '+(i+1)} numeric value={a.amount} onChange={amount=>setActives(old=>old.map((x,j)=>j===i?{...x,amount}:x))}/>:<Text>{a.amount} {displayConcentration(a.unit)}</Text>}
 <Button title={'Remove Active '+(i+1)} disabled={locked} onPress={()=>setActives(old=>old.filter((_,j)=>j!==i))}/>
 </View>)}<Button title="Add Active Ingredient" disabled={locked||!expectedUnit||actives.length>=20} onPress={()=>setActives(old=>[...old,{name:'',amount:'',unit:expectedUnit}])}/></View>:null}
 {!detailsOnly&&(!locked?<Field label="Pastel Stock Code (optional)" value={pastel} onChange={setPastel}/>:<Text>Pastel Stock Code: {pastel||'Not set'}</Text>)}
 {confirmType!==null?<View style={S.card}><Text>Changing Type will clear the active ingredients.</Text><Button title="Confirm Type Change" onPress={()=>{applyType(confirmType);setActives([]);setConfirmType(null)}}/><Button title="Keep Chemical Type" onPress={()=>setConfirmType(null)}/></View>:null}
 {confirmFoliar?<View style={S.card}><Text>Changing this fertilizer to non-foliar will remove its active ingredients when you save.</Text><Button title="Remove Ingredients" onPress={()=>{setFoliar(false);setActives([]);setConfirmFoliar(false)}}/><Button title="Keep Foliar" onPress={()=>setConfirmFoliar(false)}/></View>:null}
 <Text style={S.muted}>Saving product details does not create stock. Receive goods through GRV.</Text>
 <View style={S.row}><Button title={busy?'Saving…':pending?'Verify Save / Return':detailsOnly?'Save Details':'Save Product'} disabled={busy||!allowed||(!pending&&!valid)||confirmType!==null||confirmFoliar} onPress={()=>void save()}/><Button title="Cancel" disabled={locked} onPress={onCancel}/></View>
 {pending&&!busy?<Text style={S.muted}>Your entries are retained. Verify the previous save before changing anything.</Text>:null}
 </View></ScrollView></Modal>;
}
