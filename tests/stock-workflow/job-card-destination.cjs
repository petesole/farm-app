const assert=require('node:assert/strict');
const {randomUUID:uuid}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path');
const {fixture}=require('./fixture.cjs'),{equipmentSchema}=require('./equipment-fuel.cjs'),{edge}=require('./edge-harness.cjs');
const folder=path.resolve(__dirname,'../../supabase');
async function installBuying(db){
 await db.exec('create table public.farm(farm_id bigint primary key,farm_name text)');
 for(const name of fs.readdirSync(folder+'/migrations').filter(f=>/^202611(221[45]|2216|230|241602|260530)/.test(f)).sort()){
  try{await db.exec(fs.readFileSync(path.join(folder,'migrations',name),'utf8'));}
  catch(e){throw Error(name+' '+e.message);}
 }
}
async function main(){
 const db=await fixture();
 try{
  for(const file of ['drafts/stock_approval_workflow.sql','drafts/stock_audit_rectification.sql','drafts/combined_stocktake.sql','drafts/stocktake_print_permissions.sql','drafts/stock_operator_role.sql','migrations/20261113145707_stock_adjustment_report.sql','drafts/dated_adjustment_reconciliation.sql','drafts/sprayer_phone.sql','migrations/20261114060000_item_active_ingredients.sql','migrations/20261114060001_spray_similar_actives.sql','migrations/20261117044313_stock_product_catalogue.sql'])await db.exec(fs.readFileSync(path.join(folder,file),'utf8'));
  await equipmentSchema(db);await installBuying(db);
  const buyer=uuid(),admin=uuid(),stores=uuid();const query=(s,a)=>db.query(s,a);
  for(const [id,role] of [[buyer,'buyer'],[admin,'admin'],[stores,'stock']]){
   await query('insert into auth.users(id,email) values($1,$2)',[id,role+'@test.invalid']);
   await query('insert into public.app_user_role values($1,$2)',[id,role]);
  }
  await db.exec("insert into stock_v2.owner(owner_code,owner_name) values('TEST_JS','JS'),('TEST_AO','AO');insert into stock_v2.location(location_code,location_name) values('TEST_WH','Stores');insert into stock_v2.supplier(supplier_name) values('Filter supplier');");
  const one=async s=>(await query(s)).rows[0];
  await db.exec("insert into public.vehicle_type(type_code,type_name) values('TEST-TRACTOR','Test tractor');update stock_v2.owner o set company_id=c.company_id from public.company c where o.owner_code='TEST_'||c.stock_owner_code;update public.vehicle set vehicle_type_id=(select vehicle_type_id from public.vehicle_type where type_code='TEST-TRACTOR'),ownership_status='owned',owner_company_id=(select company_id from public.company where stock_owner_code='JS') where vehicle_id=1;insert into public.vehicle(vehicle_id,vehicle_name,vehicle_type_id,fuel_type,ownership_status,owner_company_id) select 71,'Second tractor',vehicle_type_id,'DIESEL','owned',owner_company_id from public.vehicle where vehicle_id=1");
  const {cat}=await one("select category_id as cat from stock_v2.buying_category where catalogue_group='vehicle' and category_name='Filters'");
  const {supplier_id}=await one("select supplier_id from stock_v2.supplier where supplier_name='Filter supplier'");
  await db.exec("insert into stock_v2.item(item_code,item_name,base_unit,input_type) values('FILTER-X','Filter X','each','Parts')");
  await query("insert into stock_v2.buying_item_category(item_id,category_id) select item_id,$1 from stock_v2.item where item_code='FILTER-X'",[cat]);
  const api=id=>edge(db,'stock-v2-demo-workflow',id);const buy=api(buyer),approve=api(admin);
  const send=(api,action,payload,command)=>api('',{operation_id:uuid(),action,payload,command});
  const ok=r=>{assert.equal(r.status,200,JSON.stringify(r));return r.body.result};
  const parts=[{category_id:cat,item_code:'FILTER-X',quantity:5,unit_price:4,price_supplier_id:supplier_id}];
  const card=(vehicle=1,lines=parts)=>send(buy,'create_job_card',{card_type:'asset',vehicle_id:vehicle,work_description:'Test service',transaction_date:'2026-12-05',parts:lines});
  const first=ok(await card());assert.match((await card()).body.error,/unconfirmed/);
  ok(await card(71));
  const read=async()=>{const r=await buy('?job_destination=asset&id=1');assert.equal(r.status,200,JSON.stringify(r));return r.body.rows.filter(r=>r.job_id===first.id)};
  let rows=await read();const key=rows[0].key;assert.equal(Number(rows[0].qty),5);
  const change=(api,open,old,total)=>send(api,'job_requirement',{key,open_quantity:open,previous_open:old,previous_total:total},'amend_open_quantity');
  assert.notEqual((await change(api(stores),7,5,5)).status,200);
  const submit=async(qty)=>ok(await send(buy,'job_requirement',{date:'2026-12-05',lines:[{key,owner:'JS',supplier_id,quantity:qty,unit_price:4}]},'submit'));
  const authorise=async(request)=>{const d=(await query('select id,version from stock_v2.approval_document where request_number=$1',[request])).rows[0];ok(await send(approve,'job_requirement',{...d,payment_basis:'Cash',payment_terms:'Cash'},'authorise'))};
  const req=await submit(3);rows=await read();assert.equal(Number(rows.find(r=>r.stage==='Awaiting PO Approval').qty),3);
  assert.match((await card()).body.error,/unconfirmed/);assert.notEqual((await change(buy,7,5,5)).status,200);
  const over=await send(buy,'job_requirement',{date:'2026-12-05',lines:[{key,owner:'JS',supplier_id,quantity:3,unit_price:4}]},'submit');assert.match(over.body.error,/open quantity changed/);
  await authorise(req.requests[0]);rows=await read();
  assert.equal(Number(rows.find(r=>r.source).qty),2);assert.equal(Number(rows.find(r=>r.po).qty),3);
  const order=rows.find(r=>r.po).po;assert.equal((await buy('?job_po='+encodeURIComponent(order))).body.document.status,'applied');
  ok(await change(buy,4,2,5));rows=await read();assert.equal(Number(rows.find(r=>r.source).qty),4);
  assert.equal(Number(rows.find(r=>r.po===order).qty),3);assert.match((await card()).body.error,/unconfirmed/);
  const rest=await submit(4);assert.match((await card()).body.error,/unconfirmed/);assert.notEqual((await change(buy,8,4,7)).status,200);
  await authorise(rest.requests[0]);ok(await card());
  const samples=[1,2].map(n=>({item_code:'',category_id:cat,kind:'sample',quantity:1,sample_details:'Hub '+n,supplier_id}));
  const sampleCard=ok(await card(1,samples));const sr=(await buy('?job_destination=asset&id=1')).body.rows.filter(r=>r.job_id===sampleCard.id);assert.equal(new Set(sr.map(r=>r.ref)).size,2);
  await db.exec("insert into public.tracecode(tracecode_id,tracecode_name) values(81,'HSAdmin'),(82,'HSWorkshop'),(83,'IRRHS'),(84,'IRRAO');insert into public.vehicle_type(type_code,type_name) values('TEST-PUMP','Pump');insert into public.vehicle(vehicle_id,vehicle_name,vehicle_type_id,fuel_type,ownership_status,owner_company_id) select 72,'Pump #1',(select vehicle_type_id from public.vehicle_type where type_code='TEST-PUMP'),'DIESEL','owned',owner_company_id from public.vehicle where vehicle_id=1");
  for(const [type,destinations] of [['general',[['trace',81],['trace',82]]],['irrigation',[['trace',83],['trace',84],['asset',72]]]]){
   const category=await one("select min(category_id) as id from stock_v2.buying_category where catalogue_group='"+type+"'");
   await query("insert into stock_v2.buying_item_category(item_id,category_id) select item_id,$1 from stock_v2.item where item_code='FILTER-X'",[category.id]);
   for(const [field,id] of destinations){
    const request={card_type:type,[field==='asset'?'vehicle_id':'tracecode_id']:id,work_description:'Test '+type,transaction_date:'2026-12-05',parts:[{...parts[0],category_id:category.id}]};
    const saved=ok(await send(buy,'create_job_card',request));
    assert.match((await send(buy,'create_job_card',request)).body.error,/unconfirmed/);
    const view=await buy('?job_destination='+field+'&id='+id);
    assert.deepEqual(view.body.rows.map(r=>r.job_id),[saved.id]);
   }
  }
  console.log('PASS General traces, irrigation traces and individual pumps use their exact destination');
  await require('./trip-create-advance.cjs')(db,admin,buyer,approve,buy);
  console.log('PASS destination matching, pending PO lock, partial approval, stale edits, Stores read-only, PO detail, fully approved reorder and individual samples');
 }finally{await db.close()}
}
module.exports={installBuying,testJobCardDestination:main};
if(require.main===module)main().catch(e=>{console.error(e.stack);process.exitCode=1});
