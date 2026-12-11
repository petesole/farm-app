const assert=require('node:assert/strict');
const {randomUUID:uuid}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path');
const {fixture}=require('./fixture.cjs');
const {equipmentSchema}=require('./equipment-fuel.cjs');
const {installBuying}=require('./job-card-destination.cjs');
const {edge}=require('./edge-harness.cjs');
const root=path.resolve(__dirname,'../../supabase');
async function run(){
const db=await fixture();
try{
const exec=sql=>db.exec(sql);
const q=async(sql,args=[])=> (await db.query(sql,args)).rows;
const one=async(sql,args=[])=>Object.values((await q(sql,args))[0])[0];
for(const file of ['drafts/stock_approval_workflow.sql','drafts/stock_audit_rectification.sql','drafts/combined_stocktake.sql','drafts/stocktake_print_permissions.sql','drafts/stock_operator_role.sql','migrations/20261113145707_stock_adjustment_report.sql','drafts/dated_adjustment_reconciliation.sql','drafts/sprayer_phone.sql','migrations/20261114060000_item_active_ingredients.sql','migrations/20261114060001_spray_similar_actives.sql','migrations/20261117044313_stock_product_catalogue.sql']) await exec(fs.readFileSync(path.join(root,file),'utf8'));
await equipmentSchema(db);await installBuying(db);
await exec(`alter table auth.users add column raw_user_meta_data jsonb;
create table public.labour_payment_requests(id uuid primary key,request_number bigint,requested_date date,submitted_at timestamptz,cashbook_entry_id uuid,created_by uuid);
create table public.labour_payment_lines(request_id uuid,snapshot jsonb,amount_due numeric);
create table public.supplier(supplier_id bigint primary key,supplier_name text);
create table public.fuel_received(fuel_received_id bigint generated always as identity primary key,fuel_received_date date,supplier_id bigint,fuel_received numeric,invoice_no text not null,created_at timestamptz);
insert into public.supplier values(1,'Finance Aid');
insert into stock_v2.owner(owner_code,owner_name) values('TEST_JS','HS'),('TEST_AO','AO');
insert into stock_v2.location(location_code,location_name) values('TEST_WH','Stores');
update stock_v2.owner o set company_id=c.company_id from public.company c where o.owner_code='TEST_'||c.stock_owner_code;
insert into stock_v2.supplier(supplier_name) values('Acol'),('Medical Aid Society'),('Chemical merchant');
insert into stock_v2.item(item_code,item_name,base_unit,input_type) values('CHEM1','Chemical A','L','Chemical'),('CHEM2','Chemical B','L','Chemical'),('FILTER-X','Filter X','each','Parts');
`);
for(const name of fs.readdirSync(root+'/migrations').filter(f=>/^202612(0514|06070|06071|060905|07050|07054|100530)/.test(f)).sort()){
 try{await exec(fs.readFileSync(root+'/migrations/'+name,'utf8'))}catch(e){throw Error(name+' '+e.message+' '+(e.position?fs.readFileSync(root+'/migrations/'+name,'utf8').slice(Number(e.position)-60,Number(e.position)+60):''),{cause:e})}
}
const admin=uuid(),buyer=uuid(),driver=uuid();
for(const [id,role] of [[admin,'admin'],[buyer,'buyer'],[driver,'driver']]){
await q('insert into auth.users(id,email) values($1,$2)',[id,role+'@example.invalid']);await q('insert into public.app_user_role values($1,$2)',[id,role]);}
const login=actor=>one("select set_config('request.jwt.claim.sub',$1,false)",[actor]);
const cmd=async(actor,command,payload={},op=uuid())=>{await login(actor);return one('select public.jspl_buying_desk($1,$2,$3)',[command,payload,op]);};
const day=await one('select current_date::text');
console.log('PASS schema and six-scenario fixture');
const api=actor=>edge(db,'stock-v2-demo-workflow',actor);
const call=async(actor,body)=>{const r=await api(actor)('',{operation_id:uuid(),...body});assert.equal(r.status,200,JSON.stringify(r.body));return r.body.result??r.body};
const authorised=async id=>cmd(admin,'approve_bo',{id,version:await one('select version from stock_v2.approval_document where id=$1',[id])});
const contract=await one("insert into stock_v2.contracts(contract_name,contract_code,active) values('HS seasonal','HS',true) returning contract_id");
const acct=uuid();await q("insert into cash_book.account(id,name,currency,opening_date,opening_balance,created_by) values($1,'Farm USD','USD',$2,500,$3)",[acct,day,admin]);
const policy=await q("select owner_id from stock_v2.owner where owner_code='TEST_JS'");
await q("insert into stock_v2.owner_policy(owner_id,allow_direct_grv,po_requires_contract,po_required_for_grv) values($1,true,true,true) on conflict(owner_id) do update set po_requires_contract=true",[policy[0].owner_id]);
const chemical=uuid(), funding={finance_aid:true,requisition_no:'FA-CHEM-1'};
const chemLines=['CHEM1','CHEM2'].map(item_code=>({item_code,quantity:10,unit_price:6}));
const chemReq={id:chemical,owner:'JS',funding,date:day,supplier:'Chemical merchant',submit:true,lines:chemLines};
await assert.rejects(()=>cmd(buyer,'stock_direct',{...chemReq,id:uuid(),owner:'AO'}),/HS/);
await cmd(buyer,'stock_direct',chemReq);await authorised(chemical);
const chemPO=await cmd(admin,'issue_po',{date:day,basis:'Account',terms:'90 days',collection_supplier:'Chemical merchant',contract,lines:[1,2].map(position=>({bo:chemical,position,quantity:10}))});
assert.equal(await one('select payment_terms from stock_v2.order_header where order_id=$1',[chemPO.po]),'Account - 90 days');
const chemAlloc=await q('select order_line_id,i.item_code,10 as quantity from stock_v2.order_line join stock_v2.item i using(item_id) where order_id=$1',[chemPO.po]);
const chemInv=chemLines.map(l=>({...l,invoice_quantity:l.quantity}));
await call(buyer,{action:'combined_grv',payload:{owner_code:'JS',supplier:'Chemical merchant',invoice_number:'FA-INV',invoice_date:day,receipt_date:day,allocations:[],po_allocations:chemAlloc,new_receipts:chemInv,invoice_lines:chemInv}});
const cr=await one("select id from stock_v2.receipt_verification where payload->>'invoice_number'='FA-INV'");
await call(admin,{action:'decide_receipt',receipt_id:cr,decision:'verify'});
assert.equal(Number(await one('select sum(received_quantity) from stock_v2.order_line where order_id=$1',[chemPO.po])),20);
assert.equal(Number(await one("select invoice_amount from cash_book.verified_invoice_balance where invoice_number='FA-INV'")),120);
assert(await one("select exists(select from buying_desk.finance_document_reference where kind='invoice' and requisition_no='FA-CHEM-1')"));
console.log('PASS 1 · HS Finance Aid chemicals, both lines received, USD 120 invoice, paper reference and Account terms');

const dbo=uuid();await cmd(buyer,'diesel_order',{id:dbo,owner:'JS',supplier:1,funded:true,paper:'FA-DIESEL-1',date:day,litres:500,rate:null,submit:true});
await cmd(admin,'diesel_approve',{bo:dbo,version:1});
const dp=await cmd(admin,'diesel_issue',{bo:dbo,version:2,payment:'Finance Aid',litres:500,date:day,separate:false});
const tanker={po:dp.po,date:day,ref:'DN-4500',litres:4500,dip:4500,freight:0};
await assert.rejects(()=>cmd(admin,'diesel_accept',tanker));
await cmd(admin,'record_diesel_difference',tanker);
assert.equal(Number(await one('select count(*) from public.fuel_received')),0);
const diff=await one('select id from buying_desk.diesel_discrepancy where po=$1',[dp.po]);
await assert.rejects(()=>cmd(buyer,'approve_diesel_difference',{po:dp.po,discrepancy:diff,reason:'FA-ADDITIONAL'}));
const resolution={po:dp.po,discrepancy:diff,reason:'FA-ADDITIONAL'},op=uuid();
await cmd(admin,'approve_diesel_difference',resolution,op);await cmd(admin,'approve_diesel_difference',resolution,op);
assert.equal(Number(await one('select sum(fuel_received) from public.fuel_received')),4500);
assert.equal(Number(await one("select (delivery->>'litres')::numeric-outstanding from buying_desk.diesel_discrepancy where state='accepted'")),4000);
console.log('PASS 2 · 500 L ordered, 4,500 L recorded, 4,000 L authorised; one 4,500 L fuel posting');

await exec("insert into public.vehicle_type(type_code,type_name) values('TEST-TRACTOR','Test tractor');update public.vehicle set vehicle_type_id=(select vehicle_type_id from public.vehicle_type where type_code='TEST-TRACTOR'),ownership_status='owned',owner_company_id=(select company_id from public.company where stock_owner_code='JS') where vehicle_id=1");
const cat=await one("select category_id from stock_v2.buying_category where catalogue_group='vehicle' and category_name='Filters'");
const supplier=await one("select supplier_id from stock_v2.supplier where supplier_name='Acol'");
await q("insert into stock_v2.buying_item_category(item_id,category_id) select item_id,$1 from stock_v2.item where item_code='FILTER-X'",[cat]);
const picks=[];
for(let i=0;i<5;i++){
 const [v]=await q("insert into public.vehicle(vehicle_id,vehicle_name,vehicle_type_id,fuel_type,ownership_status,owner_company_id) select $1,$2,vehicle_type_id,'DIESEL','owned',owner_company_id from public.vehicle where vehicle_id=1 returning vehicle_id",[70+i,'Tractor '+i]);
 const jc=await call(buyer,{action:'create_job_card',payload:{card_type:'asset',vehicle_id:v.vehicle_id,work_description:'Repair',transaction_date:day,parts:[{category_id:cat,item_code:'FILTER-X',quantity:5,unit_price:4,price_supplier_id:supplier}]}});
 const key=await one('select key from stock_v2.job_requirements where job_id=$1',[jc.id]);
 const r=await cmd(buyer,'submit_jobs',{date:day,lines:[{key,owner:'JS',supplier_id:supplier,quantity:5,unit_price:4}]});
 const id=await one('select id from stock_v2.approval_document where request_number=$1',[r.requests[0]]);
 await authorised(id);picks.push({bo:id,position:1,quantity:5});
}
const acol=await cmd(admin,'issue_po',{date:day,basis:'Cash',lines:picks});
assert.equal(Number(await one('select count(distinct bo_id) from buying_desk.issue_line where po_id=$1',[acol.po])),5);
assert.equal(Number(await one('select count(*) from stock_v2.town_trip')),0);
console.log('PASS 3a · five approved Acol BOs issued as one cash PO before a trip exists');

const service=uuid();await cmd(buyer,'service_request',{id:service,owner:'JS',supplier:'Medical Aid Society',reference:'JSPL-42',period:'December',description:'Medical aid contribution',date:day,amount:'35.00'});
await authorised(service);const sp=await cmd(admin,'issue_service',{bo:service,date:day});
assert.equal(Number(await one('select count(*) from stock_v2.order_line where order_id=$1',[sp.po])),0);

const acolRows=await q('select order_line_id as line from buying_desk.issue_line where po_id=$1 order by order_line_id',[acol.po]);
await assert.rejects(()=>cmd(admin,'new_trip',{driver,date:day,advance:{amount:111}}),/plan before issuing cash/);
const plan=await cmd(admin,'plan_trip',{driver,date:day,orders:acolRows,expenses:[{description:'Lunches',amount:5},{description:'Toll gates',amount:6}]});
const planState=await q('select * from buying_desk.trip_cash_plan where trip=$1',[plan.id]);
assert.deepEqual([Number(planState[0].orders),Number(planState[0].extras),Number(planState[0].advanced)],[100,11,0]);
const fund=(trip,amount)=>cmd(admin,'fund_planned_trip',{trip,amount,date:day,account:acct});
await assert.rejects(()=>fund(plan.id,110),/requirement changed/);
await assert.rejects(()=>cmd(admin,'return_trip',{trip:plan.id}),/reconciliation/);
const adv=await fund(plan.id,111);await assert.rejects(()=>fund(plan.id,111));
console.log('PASS 4 · trip first, USD 100 orders + USD 11 extras, then one USD 111 cash advance');
const returnTrip=async(trip,advance,body,replay=uuid())=>{
 await login(admin);const version=await one('select plan_version from stock_v2.town_trip where id=$1',[trip]);
 return one("select public.cash_book_trip('return',$1,$2)",[{trip,version,cash_date:day,lines:[],repairs:[],payments:[],expenses:[],services:[],returns:[{advance,amount:0}],...body},replay]);
};
const ex=await q('select id,planned from buying_desk.trip_expense where trip=$1 order by id',[plan.id]);
const actuals=ex.map((e,i)=>({id:e.id,actual:e.planned,advance:adv.entry,proof:i?'Toll slip T1':'Lunch slip L1'}));
const body={lines:acolRows.map(l=>({...l,quantity:5})),payments:[{po:acol.po,amount:100,cash:100,funding:'advance',fund_id:adv.entry,reference:'AC-100'}],expenses:actuals};
await assert.rejects(()=>returnTrip(plan.id,adv.entry,{...body,expenses:[]}));
assert.equal(await one('select finalised_at from stock_v2.town_trip where id=$1',[plan.id]),null);
await returnTrip(plan.id,adv.entry,body);
assert.equal(Number(await one('select orders from buying_desk.trip_cash_plan where trip=$1',[plan.id])),100);
const settlement=(id)=>q('select spend,cash_returned from cash_book.trip_settlement where advance_id=$1',[id]);
assert.deepEqual(Object.values((await settlement(adv.entry))[0]).map(Number),[111,0]);
assert.equal(Number(await one('select sum(amount) from cash_book.payment_allocation where entry_id=$1 and expense_payee is not null',[adv.entry])),11);
console.log('PASS 6 · USD 5 lunches and USD 6 tolls confirmed individually, USD 100 supplier payment, zero change, closed trip');
const jr=await one("select stock_v2.job_delivery_command($1,'receive',$2)",[admin,{order_id:acol.po,invoice_number:'AC-100',date:day,invoice_date:day,lines:acolRows.map(l=>({order_line_id:l.line,quantity:5,unit_price:4}))}]);
await one("select stock_v2.job_delivery_command($1,'verify',$2)",[admin,{receipt_id:jr.id,numbers:{}}]);
assert.equal(Number(await one('select sum(received_quantity) from stock_v2.order_line where order_id=$1',[acol.po])),25);
assert.equal(Number(await one("select available from cash_book.verified_invoice_balance where invoice_number='AC-100'")),0);
console.log('PASS 3b · same part for five Job Cards, 25 received on one invoice, USD 100 matched once');

const t2=await cmd(admin,'plan_trip',{driver,date:day,orders:[{service:sp.po}],expenses:[]});const a2=await fund(t2.id,35);
await returnTrip(t2.id,a2.entry,{services:[{id:sp.po,actual:35,proof:'Medical Aid receipt 82',advance:a2.entry}]});
assert.deepEqual(Object.values((await settlement(a2.entry))[0]).map(Number),[35,0]);
assert.equal(await one('select status from stock_v2.order_header where order_id=$1',[sp.po]),'closed');
assert.equal(Number(await one('select count(*) from stock_v2.order_line where order_id=$1',[sp.po])),0);
assert.equal(Number(await one('select balance from cash_book.account_balance where id=$1',[acct])),354);
console.log('PASS 5 · Medical Aid cash PO, receipt and USD 35 reconciled, zero inventory, final cash USD 354');

if(process.env.BUYING_TEST_EXPORT)await require('./buying-workflow-ui.cjs')(db,admin,buyer,day);
await require('./trip-create-advance.cjs')(db,admin,api(admin),api(buyer));
}finally{await db.close()}}
module.exports={testBuyingScenarios:run};
if(require.main===module)run().catch(e=>{console.error(e.stack,e.cause?.where||e.where||'',e.cause?.detail||e.detail||'');process.exitCode=1});
