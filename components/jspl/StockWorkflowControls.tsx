import {Pressable,StyleSheet,Text,TextInput,View} from 'react-native';
import {Picker} from '@react-native-picker/picker';
import {JsplSearchCombo} from './JsplSearchCombo';
import {jsplColors as C,jsplSizes} from '@/constants/jspl-design';
import {ApprovalDocument,documentLabel} from '@/utils/stock-workflow';
import {displayJsplDate,parseJsplDateInput} from '@/utils/jspl-input';
import {recoverStockSave} from '@/utils/stock-workflow';
import {useState} from 'react';
export const stockStyles=StyleSheet.create({page:{padding:20,gap:14,backgroundColor:C.background},card:{backgroundColor:C.surface,padding:18,borderRadius:12,gap:10,borderWidth:1,borderColor:C.border},row:{flexDirection:'row',gap:12,flexWrap:'wrap',alignItems:'center'},title:{fontSize:20,fontWeight:'800',color:C.primaryDark},text:{color:C.text,fontSize:16},muted:{color:C.textSecondary,fontSize:14},error:{color:'#9C2424',fontSize:16},success:{color:C.primaryDark,fontSize:16},input:{backgroundColor:C.surface,borderWidth:1,borderColor:C.border,borderRadius:8,padding:12,minWidth:130,fontSize:16,color:C.text},button:{backgroundColor:C.primaryDark,padding:13,borderRadius:8,minHeight:jsplSizes.inputHeight+2,justifyContent:'center'},buttonText:{color:'#fff',fontWeight:'700',fontSize:16}});
export function StockButton({title,onPress,disabled=false,dense=false}:{dense?:boolean;title:string;onPress:()=>void;disabled?:boolean}){return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={[stockStyles.button,dense&&{minHeight:35,padding:9},disabled&&{opacity:.45}]}><Text style={[stockStyles.buttonText,dense&&{fontSize:14}]}>{title}</Text></Pressable>}
export function StockField({label,value,onChange,numeric=false,hideLabel=false,placeholder}:{label:string;value:string;onChange:(s:string)=>void;numeric?:boolean;hideLabel?:boolean;placeholder?:string}){return <View style={{gap:5,flexGrow:1}}>{!hideLabel&&<Text style={stockStyles.text}>{label}</Text>}<TextInput accessibilityLabel={label} value={value} onChangeText={onChange} placeholder={placeholder} keyboardType={numeric?'decimal-pad':'default'} style={[stockStyles.input,hideLabel&&{minWidth:0,minHeight:jsplSizes.inputHeight+2}]}/></View>}
export function StockDateField({label,value,onChange}:{label:string;value:string;onChange:(value:string)=>void}){
 const [visited,setVisited]=useState(false);
 const date=parseJsplDateInput(value);
 return <View style={{gap:5,flexGrow:1}}>
  <Text style={stockStyles.text}>{label}</Text>
  <TextInput accessibilityLabel={label} placeholder="dd/mm/yyyy" value={value} onChangeText={onChange} style={stockStyles.input}
    onBlur={()=>{setVisited(true);if(date)onChange(displayJsplDate(date));}}/>
  {visited&&value.trim()&&!date?<Text style={stockStyles.error}>Enter a valid date in dd/mm/yyyy format.</Text>:null}
 </View>;
}
export function StockSelect({dense,label,value,options,onChange,disabled=false,hideLabel=false,onCreate,createLabel="+ New Product"}:{dense?:boolean;label:string;value:string|number|null;options:{id:string|number;label:string;active?:boolean}[];onChange:(v:string|number|null)=>void;disabled?:boolean;hideLabel?:boolean;onCreate?:(query:string)=>void;createLabel?:string}){return <JsplSearchCombo dense={dense} label={label} hideLabel={hideLabel} selector="product" value={value} options={options} onChange={onChange} disabled={disabled} onCreate={onCreate} createLabel={createLabel}/>}
export function StockRecovery({scope,onRecovered}:{scope:string;onRecovered?:()=>void}){
 const [busy,setBusy]=useState(false),[message,setMessage]=useState('');
 return <View style={{gap:8}}><StockButton title="Verify Previous Save" disabled={busy} onPress={()=>{setBusy(true);void recoverStockSave(scope).then(()=>{setMessage('Previous save confirmed. Reopen the saved document before making further changes.');onRecovered?.();}).catch(e=>setMessage(e.message)).finally(()=>setBusy(false));}}/>{message?<Text style={stockStyles.text}>{message}</Text>:null}</View>;
}
export function StockDocumentSummary({document:d}:{document:ApprovalDocument}){
 const p=d.payload;
 return <View style={{gap:6}}><Text style={stockStyles.title}>{documentLabel(d)} · {d.kind==='po'&&d.status==='pending'?'Awaiting Admin approval':d.kind==='po'&&d.status==='applied'?'Approved for receiving':d.status}</Text>
 <Text style={stockStyles.text}>{p.supplier||p.supplier_name||(d.kind==='po'&&p.owner_code==='AO'?'Supplier confirmed on receipt':'')} · {p.owner_code} · {displayJsplDate(p.order_date??p.credit_note_date??'')}</Text>
 {d.kind==='po'&&p.payment_terms?<Text style={stockStyles.text}>Payment terms: {p.payment_terms}</Text>:null}
 {d.kind==='po'?(p.lines??[]).map((l:any,i:number)=><Text key={i} style={stockStyles.text}>{l.job_number?'JC-'+l.job_number+' · ':''}{l.ref?l.ref+' · ':''}{l.item_name??l.item_code}{l.part_number?' · '+l.part_number:''}{l.quote_work?' · '+l.quote_work+' ('+l.quote_ref+')':''} · {l.quantity} × {l.unit_price==null?'Price not set':Number(l.unit_price).toFixed(2)}</Text>):<><Text style={stockStyles.text}>Supplier credit: {Number(p.total_amount).toFixed(2)} · {p.action==='return_credit'?'Returned stock':'Price only'}</Text>{(p.allocations??[]).map((l:any,i:number)=><Text key={i}>{l.item_name??'Return line '+l.return_line_id} · {l.quantity} × {Number(l.unit_credit_price).toFixed(2)}</Text>)}{p.receipt_label?<Text>{p.receipt_label}</Text>:null}{p.reason?<Text>{p.reason}</Text>:null}{p.notes?<Text>{p.notes}</Text>:null}</>}
 {d.received?<Text style={stockStyles.muted}>Locked — stock has been received.</Text>:null}{d.kind==='credit'&&d.status==='applied'?<Text style={stockStyles.muted}>Approved and applied — locked.</Text>:null}{d.decision_reason?<Text style={stockStyles.error}>{d.decision_reason}</Text>:null}
 </View>
}
export function StockDropdown({label,value,options,onChange,disabled=false}:{
 label:string;value:string|number|null;options:{id:string|number;label:string}[];
 onChange:(value:string|number|null)=>void;disabled?:boolean;
}){
 return <View style={{gap:5,flexGrow:1,minWidth:150}}><Text style={stockStyles.text}>{label}</Text>
  <View style={{borderWidth:1,borderColor:C.border,borderRadius:8,overflow:'hidden'}}>
   <Picker accessibilityLabel={label} mode="dropdown" enabled={!disabled} selectedValue={value===null?'':String(value)}
    onValueChange={v=>onChange(options.find(option=>String(option.id)===String(v))?.id??null)}
    style={{backgroundColor:C.surface,color:C.text,minHeight:44}}>
    <Picker.Item label={'Choose '+label.toLowerCase()} value=""/>
    {options.map(option=><Picker.Item key={option.id} label={option.label} value={String(option.id)}/>)}
   </Picker>
  </View></View>;
}
