const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const {displayFixture}=require('./buying-development-browser.cjs');
module.exports=async function buyingBrowser(db,admin,buyer,day){
 const browser=await chromium.launch({executablePath:process.env.BUYING_TEST_BROWSER});
 const site=process.env.BUYING_TEST_URL;
 const ctx=await browser.newContext({viewport:{width:1366,height:900},serviceWorkers:'block'});
 const errors=[],failures=[],posts=[];let p;
 try{
  await ctx.route('**/*',r=>r.abort());await displayFixture(ctx,'admin');
  const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS'};

  await ctx.route(/\/rest\/v1\/rpc\/(jspl_buying_desk|cash_book_trip)$/,async r=>{
   if(r.request().method()==='OPTIONS')return r.fulfill({headers,status:204});
   const req=r.request().postDataJSON(),fn=new URL(r.request().url()).pathname.split('/').pop();
   try{
    await db.query("select set_config('request.jwt.claim.sub',$1,false)",[admin]);
    const res=await db.query('select public.'+fn+'($1,$2,$3) as result',[req.p_command,req.p_payload??{},req.p_operation??null]);
    if(!['snapshot','funds'].includes(req.p_command))posts.push([req.p_command,res.rows[0].result]);
    return r.fulfill({headers,json:res.rows[0].result});
   }catch(e){failures.push(req.p_command+' '+e.message);return r.fulfill({headers,status:400,json:{message:e.message,code:e.code}});}
  });
  p=await ctx.newPage();p.setDefaultTimeout(8000);p.on('pageerror',e=>errors.push(e.message));
  const field=n=>p.getByRole('textbox',{name:n,exact:true});const button=n=>p.getByRole('button',{name:n,exact:true});
  const pick=async(n,v)=>{await field(n).fill(v);await button(v).click();};
  const tab=n=>p.getByRole('tab',{name:n,exact:true}).click();
  const scalar=async(s,a=[])=>Object.values((await db.query(s,a)).rows[0])[0];
  await p.goto(site+'/login');await p.getByPlaceholder('email@example.com').fill('screen@example.invalid');await p.getByPlaceholder('password',{exact:true}).fill('display-fixture-only');await p.getByText('Sign In',{exact:true}).click();await p.waitForURL(u=>u.pathname!=='/login');
  await p.goto(site+'/buying?view=Direct%20Orders');await button('New Direct Order').click();
  await pick('Direct Order type','Service payment');await pick('Order for','HS');await pick('Payee / supplier','Medical Aid Society');
  await field('Payment description').fill('UI subscription');await field('Account or membership reference').fill('HS-UI');await field('Period or statement number').fill('December');
  await field('Amount (USD)').fill('25');await button('Send payment for authorisation').click();await p.getByText('Service payment sent for BO authorisation.',{exact:true}).waitFor();
  const bo=await scalar("select b.number from buying_desk.bo_line b where item='UI subscription'");
  await tab('Authorisations');await button('BO BO-'+bo).click();await button('Authorise BO').click();await tab('BOs');await button('BO BO-'+bo).click();await button('Issue cash PO').click();await button('Issue cash PO').click();
  await p.getByText(/Cash PO issued/).waitFor();const po=await scalar("select s.po from buying_desk.service_order s join buying_desk.bo_line b on b.id=s.bo where b.number=$1",[bo]);
  await tab('Town Trips');await button('New town trip').click();await field('Driver').click();
  const driver=await scalar("select buying_desk.snapshot($1)->'drivers'->0->>'label'",[admin]);await button(driver).click();
  await p.getByRole('checkbox',{name:'Select PO-'+po,exact:true}).click();
  for(const [i,name,amount] of [[1,'Lunches','5'],[2,'Toll gates','6']]){await button('Add trip expense').click();await field('Expense '+i).fill(name);await field('Allowance '+i+' ($)').fill(amount);}
  await button('Save trip plan').click();await p.getByText(/Trip planned\. Open the trip/).waitFor();
  const created=posts.findLast(([command])=>command==='plan_trip')[1];
  const openTrip=()=>button('Town trip TL-'+created.number).click();await openTrip();
  await field('Cash account').click();await p.getByRole('button',{name:/Farm USD.*USD/}).click();
  await button('Confirm cash advance').click();await p.getByText('Cash advance posted to Cashbook.',{exact:true}).waitFor();await openTrip();
  await button('Record trip return').click();
  await field('Actual Lunches').fill('4');await field('Proof Lunches').fill('Lunch slip');
  await field('Actual Toll gates').fill('6');await field('Proof Toll gates').fill('Toll slip');
  await p.getByRole('textbox',{name:/^Actual PO-/}).fill('25');await p.getByRole('textbox',{name:/^Proof PO-/}).fill('Medical Aid receipt');
  await p.getByRole('textbox',{name:/^Actual cash returned/}).fill('1');
  await button('Confirm return and close trip').click();await p.getByText('Trip return recorded.',{exact:true}).waitFor();
  assert.equal(Number(await scalar('select cash_returned from cash_book.trip_settlement s join cash_book.trip_advance a on a.id=s.advance_id where a.trip_id=$1',[created.id])),1);

  console.log('PASS browser with database · direct Medical Aid request, approval, PO, trip planning, USD 36 advance, receipts, USD 1 returned');
  await tab('Direct Orders');await button('New Direct Order').click();await pick('Direct Order type','Diesel');await pick('Order for','HS');await pick('Order funding','Finance Aid growing account');
  await field('Finance Aid requisition no.').fill('UI-DIESEL');await field('Diesel requested (L)').fill('500');
  await button('Send to Admin').click();await p.getByText('Diesel BO sent for authorisation.',{exact:true}).waitFor();
  const dieselBO=await scalar("select number from buying_desk.diesel_bo where paper='UI-DIESEL'");
  await tab('Authorisations');await button('BO BO-'+dieselBO).click();await button('Authorise BO').click();await tab('BOs');await button('BO BO-'+dieselBO).click();await button('Create diesel PO').click();
  await pick('Transport','Included in diesel price');await button('Issue supplier PO').click();await p.getByText(/^Diesel PO issued\./).waitFor();
  const fuelPO=await scalar("select po.id from buying_desk.diesel_po po join buying_desk.diesel_bo bo on bo.id=po.bo where bo.paper='UI-DIESEL'");
  await tab('Receiving');await button('PO PO-'+fuelPO).click();await field('Delivery note number').fill('UI-4500');await field('Tanker note (L)').fill('4500');await field('Dip received (L)').fill('4500');
  await button('Record delivery discrepancy').click();await p.getByText(/Discrepancy recorded/).waitFor();
  assert.equal(Number(await scalar("select count(*) from buying_desk.diesel_load where note='UI-4500'")),0);
  await button('PO PO-'+fuelPO).click();await field('Additional order authorisation reference or decline reason').fill('FA approval UI-4000');
  await button('Approve additional litres and post delivery').click();await p.getByText(/^Approved delivery posted to Diesel Received\./).waitFor();
  assert.equal(Number(await scalar("select sum(dip) from buying_desk.diesel_load where note='UI-4500'")),4500);
  assert.deepEqual(errors,[]);assert.deepEqual(failures,[]);
  console.log('PASS browser with database · HS Finance Aid diesel from order to delivery hold, authorised excess and a single fuel receipt');
 }catch(e){console.error({failures,errors,steps:posts.map(x=>x[0]),page:p? (await p.locator('body').innerText()).slice(-1600):''});throw e;}finally{await browser.close();}
};
