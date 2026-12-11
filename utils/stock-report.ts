import {displayJsplDate} from './jspl-input';
export type ReportColumn<Row>={key:string;title:string;value?:(row:Row)=>unknown;render?:(row:Row)=>unknown;onPress?:(row:Row)=>void;kind?:string;width?:number;filterable?:boolean;filterWith?:string;exportValue?:boolean;decimals?:number;totalTitle?:string};
export function reportValue<Row>(row:Row,c:ReportColumn<Row>){const v=(c.value??c.render)?.(row);return c.key.includes('date')&&typeof v==='string'?displayJsplDate(v.slice(0,10)):v??'—'}
export function reportFilterColumns<Row>(columns:ReportColumn<Row>[],key:string){
 return columns.filter(c=>(c.filterWith??c.key)===key);
}
export function reportRows<Row>(rows:readonly Row[],columns:ReportColumn<Row>[],filters:Record<string,string>,omit?:string){
 const active=columns.filter(c=>!c.filterWith&&c.key!==omit&&filters[c.key])
  .map(c=>({value:filters[c.key],columns:reportFilterColumns(columns,c.key)}));
 return rows.filter(row=>active.every(f=>f.columns.some(c=>String(reportValue(row,c))===f.value)));
}
export function reportOptions<Row>(rows:readonly Row[],columns:ReportColumn<Row>[],filters:Record<string,string>,key:string){
 const members=reportFilterColumns(columns,key),values=new Set<string>();
 for(const row of reportRows(rows,columns,filters,key)){
  for(const c of members){
   const value=String(reportValue(row,c));
   if(value)values.add(value);
  }
 }
 return [...values].sort((a,b)=>a.localeCompare(b,'en',{numeric:true}));
}
export function reportTotals<Row>(rows:readonly Row[],columns:ReportColumn<Row>[],measures:string[],groupKey?:string){const groups=new Map<string,Record<string,number>>();for(const r of rows){const group=groupKey?String(reportValue(r,columns.find(c=>c.key===groupKey)!)):'';const totals=groups.get(group)??Object.fromEntries(measures.map(k=>[k,0]));for(const k of measures){const v=Number(reportValue(r,columns.find(c=>c.key===k)!));if(Number.isFinite(v))totals[k]+=v}groups.set(group,totals)}return [...groups].map(([group,totals])=>({group,totals}))}
export const reportEscape=(v:unknown)=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
export function reportHTML(title:string,columns:{title:string;key:string;decimals?:number}[],rows:Record<string,unknown>[],summary:string,issuer='JOHN SOLE (PVT) LTD'){return `<!doctype html><html><head><meta charset="utf-8"><title>${reportEscape(title)}</title><style>@page{size:A4 landscape;margin:10mm}body{font:12px Arial;color:#173e27}table{border-collapse:collapse;width:100%}td,th{border:1px solid #bbb;padding:6px;text-align:left}th{background:#e9f0eb}thead{display:table-header-group}tr{break-inside:avoid}</style></head><body><h1>${reportEscape(issuer)}</h1><h2>${reportEscape(title)}</h2><p>${reportEscape(summary)}</p><table><thead><tr>${columns.map(c=>`<th>${reportEscape(c.title)}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr>${columns.map(c=>`<td>${reportEscape(typeof r[c.key]==='number'&&c.decimals!=null?Number(r[c.key]).toLocaleString('en-GB',{minimumFractionDigits:c.decimals,maximumFractionDigits:c.decimals}):r[c.key])}</td>`).join('')}</tr>`).join('')}</tbody></table></body></html>`}
