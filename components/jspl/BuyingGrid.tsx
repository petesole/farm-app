import {ReactNode,useState} from 'react';
import {Platform,Pressable,ScrollView,StyleSheet,Text,useWindowDimensions,View} from 'react-native';
import {jsplColors as C} from '@/constants/jspl-design';
import {ReportColumn,reportFilterColumns,reportValue} from '@/utils/stock-report';

// Stack related values inside a cell. The underlying columns stay separate for filters, print and Excel.
const layouts = {
  jobs: ['card stage','po','trip','company','type','destination','category','supplier','quantity','item kind ref','price','total_cost','date invoice'],
  orders: ['job','number','owner funding','destination','supplier requisition','qty','item kind','price','balance','awaiting','state'],
  purchases: ['job','reference bo','trip','owner','destination','supplier requisition','qty','item kind','price','received released','paid terms','collection'],
  repairs: ['job','ref','asset','supplier','item','status'],
  receipts: ['job','note grv','owner','asset','supplier requisition','qty','item','date'],
  allocations: ['job','owner','dest','request','item','reserved','stock','issued','reassign'],
  diesel: ['reference note','po requisition','date','owner','supplier diesel','tanker','dip','loss','rate','carrier transport','freight','cost','status'],
  list: [],
};
export type BuyingLayout=keyof typeof layouts;
const weights:Record<string,number>={
  card:128,job:87,po:84,reference:96,number:90,trip:84,company:100,owner:100,type:104,
  destination:135,category:112,supplier:158,quantity:65,qty:75,item:190,price:88,
  state:140,collection:145,balance:88,awaiting:100,received:95,paid:100,asset:135,
};
const numeric=new Set(['qty','quantity','price','balance','awaiting','received','paid','released','request','reserved','stock','issued','dip','tanker','loss','rate','freight','cost']);
const firstFilters=['stage','state','status','collection','settlement','valuation'];
const jobWidths:Record<string,number>={card:108,po:80,trip:77,company:62,type:80,destination:105,category:145,supplier:108,quantity:48,item:195,price:76,total_cost:82,date:100};
export function BuyingGrid<Row>({layout,rows,columns,filters,primaryFilter,selector,toolbar,summary,decimals,renderCell,highlightRow}:{
  layout:BuyingLayout; rows:Row[]; columns:ReportColumn<Row>[]; filters:Record<string,string>; primaryFilter?:string;
  selector:(column:ReportColumn<Row>,label:string)=>ReactNode; toolbar:ReactNode; summary:string; decimals:number;
  renderCell?:(row:Row,column:ReportColumn<Row>)=>ReactNode; highlightRow?:(row:Row)=>boolean;
}){
  const [more,setMore]=useState(false);
  const {width}=useWindowDimensions();
  const compactJobs=layout==='jobs'&&Platform.OS==='web'&&width>=800;
  const byKey=new Map(columns.map(c=>[c.key,c]));
  const groups=layouts[layout].map(keys=>keys.split(' ').flatMap(k=>byKey.get(k)??[])).filter(group=>group.length);
  const used=new Set(groups.flat());
  for(const c of columns)if(!used.has(c))groups.push([c]);
  const available=columns.filter(c=>c.filterable!==false&&!c.filterWith);
  const status=available.find(c=>firstFilters.includes(c.key));
  const primary=available.find(c=>c.key===primaryFilter);
  const top=layout==='jobs'?['card','kind','supplier']:['owner'];
  const extra=available.filter(c=>c!==status&&c!==primary&&!top.includes(c.key));
  const active=extra.filter(c=>filters[c.key]).length;
  function filter(c:ReportColumn<Row>){
    const label=reportFilterColumns(columns,c.key).map(f=>f.title).join(' / ');
    return <View key={c.key} style={c===status||c===primary?undefined:s.filter}>{selector(c,'Filter '+label)}</View>;
  }
  function cellStyle(c:ReportColumn<Row>){
    return [s.cell,compactJobs&&s.jobCell,{flexGrow:(layout==='jobs'?jobWidths[c.key]:undefined)??weights[c.key]??c.width??130}];
  }
  function value(row:Row,c:ReportColumn<Row>,secondary:boolean){
    const custom=renderCell?.(row,c);
    if(custom!==undefined)return custom;
    const raw=reportValue(row,c);
    if(raw===''||raw==='-'||raw==null)return secondary?null:<Text style={s.sub}>—</Text>;
    const amount=typeof raw==='number'?raw.toLocaleString('en-GB',{maximumFractionDigits:c.decimals??decimals,minimumFractionDigits:c.decimals??(c.key==='price'||c.key==='paid'?2:0)}):String(raw);
    if(c.key==='kind')return raw==='Part'?null:<Text style={s.kind}>({amount})</Text>;
    if(c.onPress)return <Pressable accessibilityRole="button" accessibilityLabel={c.title+' '+String(raw)} onPress={()=>c.onPress?.(row)}><Text style={[s.link,compactJobs&&s.jobLink]}>{amount}</Text></Pressable>;
    const prefix=secondary&&!['stage','ref','bo','funding'].includes(c.key)?c.title+'  ':'';
    return <Text style={[secondary?s.sub:s.text,(numeric.has(c.key)||c.kind==='number')&&s.right,
      (c===status||c.key==='stage')&&s.status]}>{prefix}{prefix?<Text>{amount}</Text>:amount}</Text>;
  }
  return <View style={s.body}>
    <View style={s.controls}>
      {(status||primary)&&<View style={s.stack}>{status&&filter(status)}{primary&&primary!==status&&filter(primary)}</View>}
      <View style={s.actions}>
        <View style={s.controls}>{available.filter(c=>top.includes(c.key)&&c!==primary&&c!==status).map(filter)}</View>
        <View style={s.controls}>
          {!!extra.length&&<Pressable accessibilityRole="button" accessibilityState={{expanded:more}} style={s.more} onPress={()=>setMore(!more)}>
            <Text style={s.moreText}>{more?'Fewer filters':'More filters'}{active?' ('+active+')':''}</Text>
          </Pressable>}
          {toolbar}
        </View>
      </View>
    </View>
    {more&&<View style={s.controls}>{extra.map(filter)}</View>}
    <Text style={s.summary}>{summary}</Text>
    <ScrollView horizontal nestedScrollEnabled keyboardShouldPersistTaps="handled" contentContainerStyle={[s.scroll,{minWidth:Math.min(690,groups.length*84)}]}>
      <View testID="buying-grid" style={s.table}>
        <View testID="buying-head" style={[s.row,s.head,compactJobs&&s.jobHead]}>
          {groups.map(([c])=><View key={c.key} style={cellStyle(c)}>
            <Text style={[s.heading,(numeric.has(c.key)||c.kind==='number')&&s.right]}>{c.title}</Text>
          </View>)}
        </View>
        {rows.map((row,i)=><View testID="buying-row" key={i} style={[s.row,compactJobs&&s.jobRow,{backgroundColor:highlightRow?.(row)?C.dangerTint:i%2?C.background:C.surface}]}>
          {groups.map(group=><View key={group[0].key} style={cellStyle(group[0])}>
            {group.map((c,j)=>{const content=value(row,c,j>0);return content==null?null:<View key={c.key}>{content}</View>})}
          </View>)}
        </View>)}
        {!rows.length&&<Text style={s.empty}>No matching records.</Text>}
      </View>
    </ScrollView>
  </View>;
}
const s=StyleSheet.create({
  body:{gap:9},controls:{flexDirection:'row',flexWrap:'wrap',gap:8,alignItems:'flex-start'},
  actions:{flex:1,minWidth:260,gap:8},stack:{width:210,maxWidth:'100%',gap:6},
  filter:{flexGrow:1,flexBasis:150,maxWidth:285,minWidth:145},
  more:{paddingVertical:8,paddingHorizontal:10,backgroundColor:C.surface,borderWidth:1,borderColor:C.primary,borderRadius:7},
  moreText:{fontWeight:'700',color:C.primaryDark,fontSize:14},summary:{fontSize:13,fontWeight:'600',color:C.primaryDark},
  scroll:{width:'100%'},table:{flex:1,borderRadius:8,overflow:'hidden',borderColor:C.border,borderWidth:1},
  row:{flexDirection:'row',alignItems:'center',minHeight:43,borderBottomWidth:1,borderColor:C.border},
  head:{backgroundColor:C.primaryDark,minHeight:38},heading:{fontWeight:'700',color:C.surface,fontSize:13},
  cell:{flexBasis:0,minWidth:0,paddingHorizontal:4,paddingVertical:5,gap:2},
  jobCell:{paddingHorizontal:3,paddingVertical:2,gap:0},jobHead:{minHeight:30},jobRow:{minHeight:35},jobLink:{paddingVertical:0,lineHeight:17},
  text:{color:C.text,fontSize:14},sub:{fontSize:12,color:C.textSecondary},status:{fontWeight:'600',color:C.primaryDark},
  link:{fontSize:14,fontWeight:'700',color:C.primary,textDecorationLine:'underline',paddingVertical:2},
  kind:{color:C.danger,fontWeight:'700',fontSize:13},right:{textAlign:'right',fontVariant:['tabular-nums']},
  empty:{padding:14,color:C.textSecondary,backgroundColor:C.surface},
});
