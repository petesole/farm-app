import type {BuyingLine,Desk,Option,PurchaseLine} from './buying-desk';

export type DieselOrder={
 id:string;number:number;owner:string;supplier:string;supplier_id:number;funded:boolean;paper:string|null;rate:number|null;
 day:string;litres:number;status:string;version:number;cancelled:number;reason:string|null;available:number;awaiting_receipt:number;issued:boolean
};
export type DieselPO={id:number;bo:string;litres:number;received:number;released:number;separate:boolean;day:string};
export type DieselLoad={
 receipt:number;po:number;bo:string;bo_number:number;owner:string;supplier:string;carrier:string|null;funded:boolean;paper:string|null;
 day:string;note:string;tanker:number;dip:number;estimate:number|null;freight:number;diesel_actual:number|null;freight_actual:number|null;
 diesel_invoice:string|null;freight_invoice:string|null;diesel_type:string|null;freight_type:string|null
};
export type DieselData={orders:DieselOrder[];pos:DieselPO[];loads:DieselLoad[];suppliers:Option[];opening:{day:string;litres:number;value:number}|null};
export type DieselMovement={day:string;kind:string;source:number;details:string;quantity:number;movement_value:number|null;balance:number;tank_value:number|null;average:number|null;valuation:string};
export type DieselLedger={rows:DieselMovement[];unpriced:{id:number;date:string;supplier:string;litres:number}[]};
export function withDieselOrders(desk:Desk):Desk{
 const fuel=desk.diesel;
 if(!fuel)return desk;
 const orders=new Map(fuel.orders.map(o=>[o.id,o]));
 const bos:BuyingLine[]=fuel.orders.map(o=>({id:o.id,number:o.number,origin:'direct',status:o.status,version:o.version,owner:o.owner,supplier:o.supplier,
  finance_aid:o.funded,requisition_no:o.paper,issued:o.issued,awaiting_receipt:o.awaiting_receipt,position:1,line:{item_code:'',kind:'diesel'},
  item:'Diesel',destination:'Fuel tank',job_number:null,authorised:o.litres,price:o.rate,available:o.available,cancelled:o.cancelled,date:o.day,reason:o.reason}));
 const pos:PurchaseLine[]=fuel.pos.flatMap(p=>{
  const o=orders.get(p.bo);if(!o)return [];
  return [{id:p.id,po:p.id,reference:'PO-'+p.id,owner:o.owner,supplier:o.supplier,status:'approved',terms:o.funded?'Finance Aid':'Cash',
   date:p.day,finance_aid:o.funded,requisition_no:o.paper,quantity:p.litres,price:o.rate,received:p.received,item:'Diesel',job_number:null,
   destination:'Fuel tank',kind:'diesel',released:p.released,bo_id:o.id,bo_number:o.number,trip_id:null,trip_number:null,
   to_collect:p.litres-p.received-p.released,collected:p.received,paid:0}];
 });
 return {...desk,bos:[...desk.bos,...bos].sort((a,b)=>b.number-a.number||a.position-b.position),pos:[...desk.pos,...pos].sort((a,b)=>b.po-a.po||a.id-b.id)};
}
export function dieselCosts(l:DieselLoad){
 const diesel=l.diesel_actual??(l.estimate==null?null:l.estimate*l.tanker),freight=l.freight_actual??l.freight;
 return {diesel,freight,total:diesel==null?null:diesel+freight,status:diesel==null?'Awaiting price':l.diesel_invoice&&(!l.carrier||l.freight_invoice)?'Confirmed':'Provisional'};
}
