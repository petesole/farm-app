const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {click,displayFixture}=require('./buying-development-browser.cjs');
const site=process.env.BUYING_TEST_URL||'https://jspl-farmingmain--development.expo.app';
const field=(p,name)=>p.getByRole('textbox',{name,exact:true});
async function pick(p,name,value){await field(p,name).click();await p.getByRole('button',{name:value,exact:true}).click();}
async function checkReportFilters(p){
 const status=field(p,'Filter Status');
 await status.waitFor();
 const documentFilter='Filter Job Card / PO';
 for(const [label,choice] of [[documentFilter,'JC-12'],['Filter Unit price','75.00']]){
  const input=field(p,label);
  await input.click();
  const option=p.getByRole('button',{name:choice,exact:true});
  await option.waitFor();
  const boxes=await input.evaluate(el=>{
   const row=el.parentElement;
   const rect=node=>{const {left,right,top}=node.getBoundingClientRect();return {left,right,top}};
   return {input:rect(el),row:rect(row),clear:rect(row.querySelector('[role="button"]')),
    baseline:rect(document.querySelector('input[aria-label="Filter Status"]')).top};
  });
  const menu=await option.boundingBox();
  assert(Math.abs(boxes.input.top-boxes.baseline)<1,label+' must line up with Status');
  assert(boxes.input.left>=boxes.row.left&&boxes.input.right<=boxes.clear.left+1&&boxes.clear.right<=boxes.row.right,label+' input and clear button must fit the column');
  assert(menu.x>=boxes.row.left-1&&menu.x+menu.width<=boxes.row.right+1,label+' choices must fit the column');
  await option.click();
  assert.equal(await input.inputValue(),choice);
 }
 await p.getByRole('button',{name:'Job Card JC-12',exact:true}).waitFor();
 assert.equal(await p.getByRole('button',{name:'Job Card JC-11',exact:true}).count(),0);
 await click(p,'Clear Report Filters');
 await p.getByRole('button',{name:'Job Card JC-11',exact:true}).first().waitFor();
 const documentInput=field(p,documentFilter);
 assert.equal(await field(p,'Filter PO').count(),0);
 await documentInput.click();await documentInput.fill('12');
 await p.getByRole('button',{name:'JC-12',exact:true}).waitFor();
 await p.getByRole('button',{name:'PO-12',exact:true}).waitFor();
 await p.getByRole('button',{name:'JC-12',exact:true}).click();
 await p.getByRole('checkbox',{name:'Select JC-12-R1 for PO',exact:true}).waitFor();
 assert.equal(await p.getByRole('button',{name:'PO PO-12',exact:true}).count(),0);
 await pick(p,documentFilter,'JC-11');
 for(const number of ['PO-7','PO-12'])await p.getByRole('button',{name:'PO '+number,exact:true}).first().waitFor();
 await pick(p,documentFilter,'PO-7');
 await p.getByText(/2 rows.*Qty: 4\.000/).waitFor();
 for(const number of [11,12])await p.getByRole('button',{name:'Job Card JC-'+number,exact:true}).waitFor();
 assert.equal(await p.getByRole('checkbox').count(),0);
 await p.getByRole('button',{name:'PO PO-7',exact:true}).first().click();
 await p.getByText(/Service filter · 3 × 4.00/).waitFor();await click(p,'← Return');
 await click(p,'Print');
 const preview=p.locator('iframe[title="Outstanding Job Card items preview"]');
 await preview.waitFor();
 const html=await preview.getAttribute('srcdoc');
 assert.equal((html.match(/<td>PO-7<\/td>/g)||[]).length,2);
 assert(html.includes('JC-11')&&html.includes('JC-12')&&!html.includes('PO-12'));
 await click(p,'Close Preview');
 assert.equal(await documentInput.inputValue(),'PO-7');
 const [download]=await Promise.all([p.waitForEvent('download'),click(p,'Export to Excel (.xlsx)')]);
 const workbook=require('node:fs').readFileSync(await download.path()).toString();
 assert.equal((workbook.match(/>PO-7<\/t>/g)||[]).length,2);
 assert(workbook.includes('JC-11')&&workbook.includes('JC-12')&&!workbook.includes('PO-12'));
 await click(p,'Clear Report Filters');
 await pick(p,'Show requirements','Received');
 await pick(p,documentFilter,'PO-8');
 await p.getByText(/1 rows.*Qty: 1\.000/).waitFor();
 await pick(p,'Show requirements','Outstanding');
 await p.getByRole('checkbox',{name:'Select JC-12-R1 for PO',exact:true}).waitFor();
}
async function run(browser,width){
 const context=await browser.newContext({viewport:{width,height:900}});
 const supplier={id:'61',label:'Screen supplier'},other={id:'62',label:'Second supplier'};
 const base={key:'S1',kind:'sample',ref:'JC-11-S1',description:'Outer hub',job_id:'service-card',job_number:11,destination:'Screen test tractor',card_type:'asset',category_name:'Filters',quantity:1,remaining:1,unit_price:null,owner_code:'JS',supplier_id:'61',supplier_name:supplier.label,sent_on:'2026-11-23',verified_quantity:0};
 const rows=[{...base,quantity:2},{...base,key:'S2',quantity:3,kind:'repair',ref:'JC-12-R1',job_id:'fixture-card',job_number:12,description:'Starter motor',unit_price:75,quote_ref:'Q1',quote_work:'Rebuild starter'},{...base,key:'S3',ref:'JC-11-S2',description:'Inner hub',supplier_id:'62',supplier_name:other.label}];
 const deliveries=rows.slice(0,2).map((r,i)=>({...r,order_id:'7',order_number:'PO-7',order_line_id:String(71+i),outstanding:1,ordered_unit_price:r.unit_price}));
 const filter={...base,key:'P31',ref:null,kind:'part',description:'Service filter',item_code:'FILTER-A',quantity:5,remaining:2,unit_price:4};
 const free={...filter,source:true,stage:'Ready for PO',qty:2,po:null,supplier:supplier.label,price:4},ordered={...free,source:false,stage:'Awaiting Order',qty:3,po:'PO-7'};
 const payloads=[],errors=[];
 await displayFixture(context,'admin',d=>{
  d.job_destination={rows:[free,ordered]};
  d.job_po={document:{kind:'po',status:'applied',request_number:17,target_order_id:7,payload:{supplier:supplier.label,lines:[{item_name:'Service filter',quantity:3,unit_price:4}]}}};
  const sharedOrder={...rows[1],source:false,stage:'Awaiting Order',qty:1,po:'PO-7',supplier:supplier.label,price:65};
  const secondOrder={...rows[0],source:false,stage:'Awaiting Order',qty:1,po:'PO-12',supplier:supplier.label,price:12};
  d.job_requirements={rows:[...rows,filter],progress:[...rows.map(r=>({...r,source:true,qty:1,stage:'Ready for PO',supplier:r.supplier_name,price:r.unit_price})),free,ordered,sharedOrder,secondOrder,{...sharedOrder,stage:'Received',po:'PO-8'}],suppliers:[supplier,other],owners:[{id:'JS',label:'JS Farm'}],orders:deliveries,returned:[{id:'returned-8',request_number:8,decision_reason:'Check the marking',payload:{order_id:7,receipt_date:'2026-11-16',invoice_date:'2026-11-15',invoice_number:'INV-8',lines:[{order_line_id:71,quantity:1,unit_price:8,marking:'FAINT'}]}}],access:{is_buyer:true,is_stock:true,is_admin:true}};
  d.purchasing_feed.can_receive_job_orders=true;
  d.receipt_verification.receipts=[{id:'r7',request_number:7,receipt_action:'job_delivery',payload:{invoice_number:'INV-7',receipt_date:'2026-11-24',owner_code:'JS',supplier:supplier.label,lines:[{order_line_id:71,ref:base.ref,kind:'sample',item_name:'Outer hub',quantity:1,unit_price:12,marking:'MARK-7'}]}}];
 });
 await context.route('**/functions/v1/{stock-buying-development,stock-v2-demo-workflow}',async route=>{
  if(route.request().method()!=='POST')return route.fallback();
  const body=route.request().postDataJSON();
  if(!['job_requirement','job_delivery','create_job_card'].includes(body.action))return route.fallback();
  payloads.push(body);
  return route.fulfill({headers:{'access-control-allow-origin':'*','access-control-allow-headers':'*'},json:{success:true,result:{id:'service-card',job_number:11,requests:[67,68],request_number:7}}});
 });
 const p=await context.newPage();p.setDefaultTimeout(14000);p.on('pageerror',e=>errors.push(e.message));
 try{
  await p.goto(site+'/login');await p.getByPlaceholder('email@example.com').fill('screen@example.invalid');await p.getByPlaceholder('password',{exact:true}).fill('display-fixture-only');await p.getByText('Sign In',{exact:true}).last().click();await p.waitForURL(u=>!u.pathname.endsWith('/login'));
  await p.goto(site+'/job-cards');await checkReportFilters(p);
  await p.goto(site+'/job-requirements?job=fixture-card');
  const linked=field(p,'Filter Job Card / PO');await linked.waitFor();
  assert.equal(await linked.inputValue(),'JC-12');
  await pick(p,'Filter Job Card / PO','PO-7');
  await p.getByRole('button',{name:'Job Card JC-11',exact:true}).waitFor();
  await click(p,'New Job Card');await pick(p,'Vehicle Type','Tractor');await pick(p,'Vehicle or implement','Screen test tractor');
  await field(p,'Problem description').fill('Service front axle');await pick(p,'Category 1','Filters');await pick(p,'Part 1','F-12 · Service filter');
  await p.getByText(/already has an unconfirmed requirement on JC-11/).waitFor();
  assert(await p.getByRole('button',{name:'Save Job Card',exact:true}).isDisabled());
  const left=await field(p,'Vehicle Type').boundingBox(),right=await p.getByText('Outstanding · Screen test tractor',{exact:true}).boundingBox();
  assert(width>900?right.x>left.x+left.width:right.y>left.y);
  await click(p,'View PO');await p.getByText(/Service filter · 3 × 4.00/).waitFor();await click(p,'← Return');
  await click(p,'Edit');await field(p,'Open quantity').waitFor();assert.equal(await field(p,'Open quantity').inputValue(),'2');
  await field(p,'Open quantity').fill('4');await click(p,'Save open quantity');await field(p,'Open quantity').waitFor({state:'hidden'});
  assert.equal(payloads.at(-1).command,'amend_open_quantity');assert.equal(payloads.at(-1).payload.previous_open,2);assert.equal(await field(p,'Problem description').inputValue(),'Service front axle');
  await pick(p,'Part 1','Match from sample');await field(p,'Sample description').fill('Outer hub');await pick(p,'Supplier 1','Screen supplier');
  await click(p,'+ Add line');await pick(p,'Category 2','Filters');await pick(p,'Part 2','Send for repair');await field(p,'Item and fault').fill('Starter motor');await click(p,'Save Job Card');
  await p.waitForFunction(()=>!document.body.innerText.includes('Save Job Card'));
  assert.deepEqual(payloads.find(x=>x.action==='create_job_card').payload.parts.map(x=>[x.kind,x.sample_details,x.unit_price]),[['sample','Outer hub',null],['repair','Starter motor',null]]);
  await p.goto(site+'/stock-v2-purchase-orders?from=buying');await click(p,'Job Card Requirements');await click(p,'← Purchase Orders');
  assert.equal(new URL(p.url()).pathname,'/stock-v2-purchase-orders');
  await p.goto(site+'/buying');await click(p,'Job Cards');
  for(const r of rows)await p.getByRole('checkbox',{name:'Select '+r.ref+' for PO',exact:true}).click();
  await click(p,'Review selected lines (3)');await p.getByText('Screen supplier · JS',{exact:true}).waitFor();await p.getByText('Second supplier · JS',{exact:true}).waitFor();
  await click(p,'Send to Admin for authorisation');await p.getByText(/Sent to Admin/).waitFor();assert.equal(payloads.at(-1).payload.lines.length,3);
  await p.goto(site+'/stock-v2-po-receiving');await click(p,'Receive Job Card orders');await pick(p,'Approved purchase order','PO-7 · Screen supplier');
  await p.getByRole('checkbox',{name:'Receive JC-11-S1',exact:true}).click();await field(p,'Invoice unit price 71').fill('12');await field(p,'Observed marking 71').fill('MARK-7');await field(p,'Supplier invoice number').fill('INV-7');await click(p,'Submit receipt for verification');await p.getByText(/Receipt 7 sent for Admin/).waitFor();
  assert.equal(payloads.at(-1).payload.lines[0].marking,'MARK-7');
  await click(p,'Correct receipt');await field(p,'Observed marking 71').fill('CLEAR-8');await click(p,'Submit receipt for verification');await p.getByText(/Receipt 7 sent for Admin/).waitFor();
  const correction=payloads.at(-1).payload;
  assert.deepEqual([correction.replaces_id,correction.date,correction.invoice_date,correction.invoice_number],['returned-8','2026-11-16','2026-11-15','INV-8']);
  await p.goto(site+'/stock-v2-approvals?view=receipt');await click(p,'Review receipt');await field(p,'Confirm part number JC-11-S1').fill('6205-MATCH');
  await click(p,'Verify and post receipt');await p.getByText('Receipt verified and posted.',{exact:true}).waitFor();
  assert.equal(payloads.at(-1).payload.numbers['71'],'6205-MATCH');
  assert.deepEqual(errors,[]);console.log('PASS combined Job Card / PO filtering, print, Excel, destination layout, duplicate blocking, partial quantity editing, samples, repairs and receiving at '+width+'px');
 }catch(error){throw Error(width+'px '+p.url()+' '+error.message,{cause:error});}finally{await context.close();}
}
(async()=>{const b=await chromium.launch({executablePath:process.env.BUYING_TEST_BROWSER||undefined});try{for(const width of [390,1366])await run(b,width);}finally{await b.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
