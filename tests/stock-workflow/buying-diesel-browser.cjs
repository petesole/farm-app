const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require('playwright');
process.env.BUYING_TEST_URL='http://127.0.0.1:43731';
process.env.BUYING_TEST_EXPORT=path.resolve(process.env.BUYING_TEST_EXPORT||'dist');
const {displayFixture}=require('./buying-development-browser.cjs');
const diesel={orders:[],pos:[],loads:[],suppliers:[{id:'31',label:'Finance Aid'},{id:'42',label:'Bulk Transport'}],opening:null};
const desk={bos:[],pos:[],moves:[],job_notes:[],items:[],drivers:[],suppliers:[],repairs:[],trips:[],contracts:[],availability:[],owners:[{id:'JS',label:'JS'}],diesel};
const calls=[];
function command(role,cmd,p){
 if(cmd==='snapshot')return {...desk,access:{is_admin:role==='admin',can_main:role==='admin',is_stock:role==='admin',is_buyer:true}};
 if(cmd==='diesel_ledger')return {rows:[],unpriced:[]};
 calls.push(cmd);
 const o=diesel.orders[0];
 switch(cmd){
 case 'diesel_order':
  assert.equal(p.rate,null);assert.equal(p.litres,5000);assert.equal(p.funded,true);
  diesel.orders=[{...p,number:71,day:p.date,supplier:'Finance Aid',supplier_id:31,status:'pending',version:1,cancelled:0,available:5000,awaiting_receipt:0,issued:false}];break;
 case 'diesel_approve':assert.equal(role,'admin');o.status='approved';o.version++;break;
 case 'diesel_issue':
  assert.equal(p.payment,'Finance Aid');assert.equal(p.separate,true);o.available=0;o.awaiting_receipt=5000;o.issued=true;
  diesel.pos=[{id:21,bo:o.id,day:p.date,litres:5000,received:0,released:0,separate:true}];return {po:21};
 case 'diesel_accept':
  assert.equal(role,'admin');assert.equal(p.dip,4466);assert.equal(p.litres,4500);assert.equal(p.haulier,42);assert.equal(p.freight,300);
  diesel.pos[0].received=4500;o.awaiting_receipt=500;
  diesel.loads=[{receipt:91,po:21,bo:o.id,bo_number:71,owner:'JS',supplier:'Finance Aid',funded:true,paper:o.paper,note:p.ref,day:p.date,tanker:4500,dip:4466,freight:300,carrier:'Bulk Transport',estimate:null,diesel_actual:null,freight_actual:null}];break;
 case 'diesel_invoice':{
  const l=diesel.loads[0];assert.equal(p.receipt,91);assert.equal(p.type,'Basic Invoice');
  if(p.kind==='diesel'){assert.equal(p.amount,6750);l.diesel_invoice=p.ref;l.diesel_actual=p.amount;}
  else{assert.equal(p.amount,320);l.freight_invoice=p.ref;l.freight_actual=p.amount;}break;}
 default:throw Error(cmd);
 }
 return {saved:true};
}
async function signIn(browser,role){
 const ctx=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});
 await ctx.route('**/*',r=>r.abort());await displayFixture(ctx,role,l=>{l.outstanding_dnotes={rows:[]};});
 await ctx.route('**/rest/v1/rpc/jspl_buying_desk',r=>{
  const {p_command,p_payload}=r.request().postDataJSON();return r.fulfill({headers:{'access-control-allow-origin':'*'},json:command(role,p_command,p_payload)});
 });
 const page=await ctx.newPage();page.setDefaultTimeout(10000);await page.goto(process.env.BUYING_TEST_URL+'/login');
 await page.getByPlaceholder('email@example.com').fill('screen@example.invalid');await page.getByPlaceholder('password',{exact:true}).fill('display-fixture-only');
 await page.getByText('Sign In',{exact:true}).click();await page.waitForURL(u=>u.pathname!=='/login');return page;
}
const button=(p,name)=>p.getByRole('button',{name,exact:true});
const box=(p,name)=>p.getByRole('textbox',{name,exact:true});
const tab=(p,name)=>p.getByRole('tab',{name,exact:true}).click();
async function pick(p,name,choice){await box(p,name).fill(choice);await button(p,choice).click();}
async function checklist(browser){
 const buyer=await signIn(browser,'buyer');await buyer.goto(process.env.BUYING_TEST_URL+'/buying?view=Direct%20Orders');
 await button(buyer,'New Direct Order').click();await pick(buyer,'Direct Order type','Diesel');await pick(buyer,'Order for','HS');await pick(buyer,'Order funding','Finance Aid growing account');
 await box(buyer,'Finance Aid requisition no.').fill('00-D-71');
 await box(buyer,'Diesel requested (L)').fill('5000');assert.equal(await box(buyer,'Quoted price per litre ($, optional)').count(),0);
 await button(buyer,'Send to Admin').click();await button(buyer,'BO BO-71').waitFor();
 const admin=await signIn(browser,'admin');await admin.goto(process.env.BUYING_TEST_URL+'/buying?view=Authorisations');await button(admin,'BO BO-71').click();
 await button(admin,'Authorise BO').click();await tab(admin,'BOs');await button(admin,'BO BO-71').click();await button(admin,'Create diesel PO').click();
 await pick(admin,'Transport','Separate transport invoice');await button(admin,'Issue supplier PO').click();
 await tab(admin,'Receiving');await button(admin,'PO PO-21').click();await box(admin,'Delivery note number').fill('DN-4500');
 await box(admin,'Tanker note (L)').fill('4500');await box(admin,'Dip received (L)').fill('4466');await pick(admin,'Transport invoice supplier','Bulk Transport');
 await box(admin,'Agreed transport for this load ($)').fill('300');await admin.getByText(/34 L delivery loss.*500 L still due/).waitFor();await button(admin,'Accept delivery').click();await button(admin,'PO PO-21').waitFor();
 await tab(buyer,'Outstanding GRVs');await buyer.getByText('Diesel transport',{exact:true}).waitFor();assert.equal(await button(buyer,'Delivery note DN-4500').count(),2);
 for(const [k,total] of [['Transport','320'],['Diesel','6750']]){
  await button(buyer,'Delivery note DN-4500').nth(k==='Transport'?1:0).click();await box(buyer,'Invoice number').fill(k+'-71');await pick(buyer,'Invoice type','Basic Invoice');
  await box(buyer,'Invoice total ($)').fill(total);await button(buyer,'Match invoice').click();await buyer.getByText('Invoice matched to fuel GRV-91.').waitFor();
  // The confirmation renders before the refreshed outstanding list returns.
  const remaining=k==='Transport'?1:0;
  await button(buyer,'Delivery note DN-4500').nth(remaining).waitFor({state:'detached'});
  assert.equal(await button(buyer,'Delivery note DN-4500').count(),remaining);
 }
 assert.equal(await button(buyer,'Delivery note DN-4500').count(),0);await tab(buyer,'Receiving');await button(buyer,'Diesel Received and fuel costing').click();
 await buyer.getByText('Transport-71',{exact:true}).waitFor();await buyer.getByText('Diesel-71',{exact:true}).waitFor();
 for(const width of [1366,1024,800]){
  await buyer.setViewportSize({width,height:900});
  const fits=await buyer.getByTestId('buying-grid').filter({hasText:'Diesel-71'}).evaluate(el=>{
   const scroller=el.parentElement.parentElement;
   return el.getBoundingClientRect().right<=innerWidth&&scroller.scrollWidth<=scroller.clientWidth+1;
  });
  assert(fits,'Diesel register overflow at '+width);
 }
 assert.deepEqual(calls,['diesel_order','diesel_approve','diesel_issue','diesel_accept','diesel_invoice','diesel_invoice']);
 console.log('PASS diesel direct order, authorisation, partial tanker, independent invoice matching and Fuel register');
}
(async()=>{const browser=await chromium.launch({headless:true,executablePath:process.env.BUYING_TEST_BROWSER||undefined});try{await checklist(browser);}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
