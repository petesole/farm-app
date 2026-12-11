import {BuyingGrid,BuyingLayout} from './BuyingGrid';
import {jsplColors as C} from '@/constants/jspl-design';
import {useEffect,useMemo,useState,ReactNode} from 'react';
import {Modal,ScrollView,Text,View,Pressable} from 'react-native';
import {StockV2Header} from './StockV2Header';
import {StockButton,StockSelect,stockStyles as S} from './StockWorkflowControls';
import {labourExportXLSX} from '@/lib/labour-xlsx-export';
import {printStockSheet} from '@/utils/stock-sheet';
import {ReportColumn,reportValue,reportRows,reportOptions,reportFilterColumns,reportTotals,reportHTML} from '@/utils/stock-report';
export function StockReport<Row>({dashboard,title,rows,columns,initialFilters,primaryFilter,onPrimaryFilterChange,measures=[],groupKey,decimals=3,compact=false,renderCell,onVisibleRowsChange,highlightRow,headerControls}:{dashboard?:BuyingLayout;initialFilters?:Record<string,string>;primaryFilter?:string;onPrimaryFilterChange?:(value:string)=>void;compact?:boolean;decimals?:number;title:string;rows:readonly Row[];columns:ReportColumn<Row>[];measures?:string[];groupKey?:string;renderCell?:(row:Row,column:ReportColumn<Row>)=>ReactNode;onVisibleRowsChange?:(rows:Row[])=>void;highlightRow?:(row:Row)=>boolean;headerControls?:Record<string,ReactNode>}){
 const [filters,setFilters]=useState<Record<string,string>>(()=>initialFilters??{}),[preview,setPreview]=useState(false),[error,setError]=useState('');
 useEffect(()=>{setFilters(old=>{const next={...old};for(const c of columns)if(next[c.key]&&!reportOptions(rows,columns,old,c.key).includes(next[c.key]))delete next[c.key];return JSON.stringify(next)===JSON.stringify(old)?old:next})},[rows,columns]);
 const visible=useMemo(()=>reportRows(rows,columns,filters),[rows,columns,filters]);
 const primaryColumn=columns.find(c=>c.key===primaryFilter);
 const primaryValue=primaryFilter?filters[primaryFilter]??'':'';
 useEffect(()=>{onPrimaryFilterChange?.(primaryValue)},[primaryValue,onPrimaryFilterChange]);
 useEffect(()=>{onVisibleRowsChange?.(visible)},[visible,onVisibleRowsChange]);
 const totals=reportTotals(visible,columns,measures,groupKey);
 const summary=visible.length+' rows'+(measures.length?totals.map(t=>' · '+t.group+' '+measures.map(k=>{
   const column=columns.find(c=>c.key===k)!;
   const digits=column.decimals??decimals;
   return (column.totalTitle??column.title)+': '+t.totals[k].toLocaleString('en-GB',{minimumFractionDigits:digits,maximumFractionDigits:digits});
 }).join(' · ')).join(''):'');
 const data=visible.map(r=>Object.fromEntries(columns.map(c=>[c.key,reportValue(r,c)])));
 const totalRows=measures.length?totals.map(t=>{const row:Record<string,unknown>={[columns[0].key]:'Total'+(t.group?' · '+t.group:'')};for(const k of measures)row[k]=t.totals[k];return row}):[];
 const exportColumns=columns.filter(c=>!c.onPress||c.exportValue);
 const html=reportHTML(title,exportColumns,data,compact&&!measures.length?visible.length+' rows':summary);
 const run=(fn:()=>void)=>{try{setError('');fn()}catch(e){setError((e as Error).message)}};
 function selector(c:ReportColumn<Row>,label:string){
  const members=reportFilterColumns(columns,c.key);
  return <StockSelect dense={!!dashboard} label={label} value={filters[c.key]??''}
   options={[{id:'',label:'All'},...reportOptions(rows,columns,filters,c.key).map(v=>({id:v,label:v,searchAlias:members.length>1?v.match(/\d+$/)?.[0]:undefined}))]}
   onChange={v=>setFilters(f=>({...f,[c.key]:String(v??'')}))}/>;
 }
 const toolbar=<><StockButton dense={!!dashboard} title="Print" onPress={()=>setPreview(true)}/><StockButton dense={!!dashboard} title="Export to Excel (.xlsx)" onPress={()=>run(()=>labourExportXLSX(title,exportColumns.map(c=>({label:c.title,field:c.key})),[...data,...totalRows]))}/>{(!compact||Object.values(filters).some(Boolean))?<StockButton dense={!!dashboard} title={compact?'Clear filters':'Clear Report Filters'} onPress={()=>setFilters({})}/>:null}</>;
 return <View style={{gap:12}}>{dashboard?<><BuyingGrid layout={dashboard} rows={visible} columns={columns} filters={filters} selector={selector} primaryFilter={primaryFilter} toolbar={toolbar} summary={summary} decimals={decimals} renderCell={renderCell} highlightRow={highlightRow}/>{error?<Text style={S.error}>{error}</Text>:null}</>:<><View style={S.row}>{primaryColumn&&<View style={{width:260,maxWidth:'100%'}}>{selector(primaryColumn,'Filter '+primaryColumn.title)}</View>}{toolbar}</View>{!compact||measures.length>0?<Text>{summary}</Text>:null}{error?<Text style={S.error}>{error}</Text>:null}
 <ScrollView horizontal><View><View style={{flexDirection:'row',alignItems:'flex-start',backgroundColor:compact?C.background:undefined}}>{columns.map(c=>{
  const showFilter=c.key!==primaryFilter&&c.filterable!==false&&!c.filterWith&&!(compact&&(c.kind==='number'||c.onPress));
  const members=showFilter?reportFilterColumns(columns,c.key):[];
  const label=members.map(column=>column.title).join(' / ');
  return <View key={c.key} style={{width:c.width??155,paddingHorizontal:8,paddingVertical:4}}>
   {headerControls?.[c.key]??((!compact||!showFilter)&&<Text style={{fontWeight:'700',textAlign:compact&&c.kind==='number'?'right':compact&&c.onPress?'center':'left'}}>{c.title}</Text>)}
   {showFilter&&selector(c,compact?label:'Filter '+label)}
  </View>;
 })}</View>
 {visible.map((r,i)=><View key={i} style={{flexDirection:'row',alignItems:'center',minHeight:44,borderBottomWidth:1,borderColor:'#d5dfd8',backgroundColor:highlightRow?.(r)?'#fde8e8':(i%2?'#f0f5f1':'#fff')}}>{columns.map(c=>renderCell&&c.filterable===false?<View key={c.key} style={{width:c.width??155,padding:8}}>{renderCell(r,c)}</View>:<Pressable key={c.key} accessibilityRole={c.onPress?'button':undefined} accessibilityLabel={c.onPress?c.title+' '+String(reportValue(r,c)):undefined} disabled={!c.onPress} onPress={()=>c.onPress?.(r)} style={{width:c.width??155,padding:8}}><Text style={c.onPress?{backgroundColor:C.primary,color:'#fff',fontWeight:'700',textAlign:'center',borderRadius:6,paddingVertical:8,paddingHorizontal:5,overflow:'hidden'}:{textAlign:c.kind==='number'?'right':'left'}}>{typeof reportValue(r,c)==='number'?Number(reportValue(r,c)).toLocaleString('en-GB',{minimumFractionDigits:decimals,maximumFractionDigits:decimals}):String(reportValue(r,c))}</Text></Pressable>)}</View>)}{!visible.length?<Text>No matching records.</Text>:null}</View></ScrollView></>}

 <Modal visible={preview} onRequestClose={()=>setPreview(false)}><ScrollView contentContainerStyle={S.page}><StockV2Header title={title+' — Print Preview'} backLabel="Close Preview" onStock={()=>setPreview(false)}/><StockButton title="Print Report" onPress={()=>run(()=>printStockSheet(html,setError))}/>{error?<Text style={S.error}>{error}</Text>:null}{typeof document!=='undefined'?<iframe title={title+' preview'} srcDoc={html} style={{width:'100%',height:'75vh',border:0}}/>:<Text>Open this report in a web browser to print.</Text>}</ScrollView></Modal>
 </View>;
}
