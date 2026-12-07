// Check the published desktop layout from the development export. All network requests are intercepted.
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require('playwright');
process.env.BUYING_TEST_URL = 'http://127.0.0.1:43731';
process.env.BUYING_TEST_EXPORT = path.resolve(process.env.BUYING_TEST_EXPORT || 'dist');
const {displayFixture} = require('./buying-development-browser.cjs');

async function checkListFilters(page) {
  const screens=[
    ['Job Cards','Asset / trace','Pump A','Pump B'],
    ['Direct Orders','Item','Bearing A','Bearing B'],
    ...['BOs','Authorisations','POs','Out for Repair','Receiving','Outstanding GRVs'].map(tab=>[tab,'Supplier','Supplier A','Supplier B']),
    ['Allocations','Item','Gear Oil','Service filter'],
  ];
  for(const [tab,label,keep,exclude] of screens){
    await page.getByRole('tab',{name:tab,exact:true}).click();
    const filter=page.getByRole('textbox',{name:'Filter '+label,exact:true});
    await filter.fill(keep);
    await page.getByRole('button',{name:keep,exact:true}).click();
    await page.getByText(keep,{exact:true}).first().waitFor();
    assert.equal(await page.getByText(exclude,{exact:true}).count(),0,tab+' excluded value');
    if(tab==='Outstanding GRVs'){
      await page.getByText('DN-stock-A',{exact:true}).waitFor();
      await page.getByText('DN-job-A',{exact:true}).waitFor();
      const download=page.waitForEvent('download');
      await page.getByRole('button',{name:'Export to Excel (.xlsx)',exact:true}).click();
      const file=await (await download).path();
      const workbook=require('node:fs').readFileSync(file).toString('utf8');
      assert(workbook.includes('DN-stock-A')&&workbook.includes('DN-job-A')&&!workbook.includes('DN-job-B'));
      await page.getByRole('button',{name:'Print',exact:true}).click();
      const printable=page.frameLocator('iframe[title$=" preview"]');
      await printable.getByText('DN-job-A',{exact:true}).waitFor();
      assert.equal(await printable.getByText(exclude,{exact:true}).count(),0);
      await page.getByText('Close Preview',{exact:true}).click();
      assert.equal(await filter.inputValue(),keep);
    }
    await page.getByRole('button',{name:'Clear Report Filters',exact:true}).click();
    await page.getByText(exclude,{exact:true}).first().waitFor();
  }
  console.log('PASS nine Buying list filters, combined GRVs, filtered print and Excel');
}

async function check(browser, role) {
  const context = await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});
  try {
    await context.route('**/*',route=>route.abort());
    await displayFixture(context,role,lookups=>{
      lookups.trip_advance_accounts={accounts:[{id:'usd',label:'Farm cash · USD',opening_date:'2026-01-01'}]};
      lookups.outstanding_dnotes={rows:[{delivery_note:'DN-stock-A',supplier_name:'Supplier A',item_name:'Bearing A',quantity:3,owner_code:'JS',document_date:'2026-12-06'}]};
    });
    const headers = {'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS'};
    const access = {is_admin:role==='admin',is_stock:role!=='buyer',is_buyer:role!=='stock',can_main:role==='admin'};
    const samples=['A','B'].map((suffix,i)=>({supplier:'Supplier '+suffix,item:'Bearing '+suffix,destination:'Pump '+suffix,id:'doc-'+suffix,number:i+1,position:1,origin:'direct',status:'pending',available:2,authorised:2,job_number:i+1,owner:i?'AO':'JS',finance_aid:!i,requisition_no:i?null:'00A-1842',awaiting_receipt:0}));
    const desk = {access,bos:samples,pos:samples.map((s,i)=>({...s,id:i+1,reference:'PO-'+(i+1),po:i+1,status:'approved',quantity:2,received:0,released:0})),trips:[],
      repairs:samples.map((s,i)=>({...s,id:i+1,ref:'REP-'+(i+1),stage:'At supplier'})),
      job_notes:samples.map((s,i)=>({...s,receipt:s.id,line:i+1,note:i?'DN-job-B':'DN-job-A',available:2})),
      drivers:[{id:'driver',label:'Farm driver'}],items:[],owners:[{id:'JS',label:'JS'},{id:'AO',label:'Agri Orange'}],suppliers:[],contracts:[],availability:[],moves:[]};
    const progress=samples.map(s=>({...s,key:s.id,job_id:s.id,stage:'Awaiting Order',qty:2,source:false,
      description:s.item,card_type:'Irrigation',category_name:'Bearings'}));
    await context.route('**/rest/v1/rpc/jspl_buying_desk',r=>r.fulfill({headers,json:desk}));
    await context.route('**/*{stock-buying-development,stock-v2-demo-workflow}*',r=>new URL(r.request().url()).searchParams.has('job_requirements')
      ? r.fulfill({headers,json:{rows:[],progress,owners:[],suppliers:[],access}}) : r.fallback());
    const page = await context.newPage();
    const faults=[];
    page.on('pageerror',e=>faults.push(e.message));
    await page.goto(process.env.BUYING_TEST_URL+'/login');
    await page.getByPlaceholder('email@example.com').fill('screen@example.invalid');
    await page.getByPlaceholder('password',{exact:true}).fill('display-fixture-only');
    await page.getByText('Sign In',{exact:true}).click();
    await page.waitForURL(u=>u.pathname!=='/login');
    if(role==='buyer') assert(page.url().endsWith('/buying'));
    await page.goto(process.env.BUYING_TEST_URL+'/buying');
    const tabs=page.getByRole('tablist').filter({has:page.getByRole('tab',{name:'BOs',exact:true})}).getByRole('tab');
    await tabs.first().waitFor();
    for(const width of [1440,800]) {
      await page.setViewportSize({width,height:900});
      await page.waitForFunction(w=>window.innerWidth===w,width);
      await page.waitForFunction(()=>{const ts=[...document.querySelectorAll('[role="tablist"] [role="tab"]')].filter(t=>t.getBoundingClientRect().width>0);return ts.length>0&&new Set(ts.map(t=>t.getBoundingClientRect().top)).size===1;});
      const bounds=await tabs.evaluateAll(ns=>ns.map(n=>{const r=n.getBoundingClientRect();return {x:r.x,w:r.width,y:r.y};}));
      assert.equal(bounds.length,role==='admin'?10:9);
      assert.equal(new Set(bounds.map(n=>n.y)).size,1);
      assert(bounds.at(-1).x+bounds.at(-1).w-bounds[0].x>width-72);
      assert(Math.max(...bounds.map(t=>t.w))-Math.min(...bounds.map(t=>t.w))<2);
    }
    if(role==='admin')await checkListFilters(page);
    await page.getByRole('tab',{name:'Direct Orders',exact:true}).click();
    await page.getByRole('button',{name:'New Direct Order',exact:true}).click();
    const field=name=>page.getByRole('textbox',{name,exact:true});
    async function pick(name,option){
      await field(name).fill(option);
      await page.getByRole('button',{name:option,exact:true}).click();
    }
    if(role==='admin'){
      await page.goto(process.env.BUYING_TEST_URL+'/buying?view=Town%20Trips');
      await page.getByRole('button',{name:'New town trip',exact:true}).click();
      await pick('Driver','Farm driver');
      assert(await page.getByRole('button',{name:'Create town trip',exact:true}).isEnabled());
      await page.getByLabel('Issue cash to driver',{exact:true}).click();
      const funded=page.getByRole('button',{name:'Create trip and issue cash',exact:true});
      assert(await funded.isDisabled());
      await pick('Cash account','Farm cash · USD');
      await field('Advance amount').fill('15.55');
      assert(await funded.isEnabled());
      const posted=page.waitForRequest(req=>req.method()==='POST'&&req.postData()?.includes('buying_trip_with_advance'));
      await page.route('**/functions/v1/*',route=>{
        if(route.request().method()==='POST'&&route.request().postDataJSON()?.action==='buying_trip_with_advance')
          return route.fulfill({headers,json:{success:true,result:{id:'trip',number:1}}});
        return route.fallback();
      });
      await funded.click();
      const body=(await posted).postDataJSON();
      assert.equal(body.payload.driver,'driver');
      assert.deepEqual(body.payload.advance,{account_id:'usd',amount:'15.55',entry_date:body.payload.advance.entry_date});
      assert.match(body.payload.advance.entry_date,/^\d{4}-\d{2}-\d{2}$/);
      await page.getByText('Town trip created and cash advance recorded.',{exact:true}).waitFor();
      await page.getByRole('tab',{name:'Direct Orders',exact:true}).click();
      await page.getByRole('button',{name:'New Direct Order',exact:true}).click();
    }
    await pick('Order for','HS');
    await pick('Order funding','Finance Aid growing account');
    await field('Finance Aid requisition no.').fill('00A-1842');
    await pick('Order for','AO');
    assert.equal(await field('Finance Aid requisition no.').count(),0);
    assert.equal(await field('Order funding').count(),0);
    await pick('Order for','HS');
    assert.equal(await field('Order funding').inputValue(),'Ordinary purchase');
    if(role==='admin'){
      await page.getByRole('button',{name:'← Direct Orders',exact:true}).click();
      await page.getByRole('tab',{name:'POs',exact:true}).click();
      await pick('Filter Company','HS');
      await page.getByText('00A-1842',{exact:true}).first().waitFor();
      assert.equal(await page.getByText('Supplier B',{exact:true}).count(),0);
      const downloaded=page.waitForEvent('download');
      await page.getByRole('button',{name:'Export to Excel (.xlsx)',exact:true}).click();
      const file=await (await downloaded).path();
      const workbook=require('node:fs').readFileSync(file).toString('utf8');
      assert(workbook.includes('00A-1842')&&!workbook.includes('Supplier B'));
      await page.getByRole('button',{name:'Print',exact:true}).click();
      const form=page.frameLocator('iframe[title$=" preview"]');
      await form.getByText('00A-1842',{exact:true}).waitFor();
      await form.getByText('HS',{exact:true}).waitFor();
      await page.getByText('Close Preview',{exact:true}).click();
      assert.equal(await field('Filter Company').inputValue(),'HS');
      async function supplierCopy(number){
        await page.getByRole('button',{name:'PO PO-'+number,exact:true}).click();
        await page.evaluate(()=>{
          window.lastSupplierCopy='';
          const observer=new MutationObserver(records=>{
            const frame=records.flatMap(record=>[...record.addedNodes]).find(node=>node.nodeName==='IFRAME'&&node.title==='Stock sheet print document');
            if(frame){window.lastSupplierCopy=frame.srcdoc;observer.disconnect();}
          });
          observer.observe(document.body,{childList:true});
        });
        await page.getByRole('button',{name:'Print supplier PO',exact:true}).click();
        await page.waitForFunction(()=>!!window.lastSupplierCopy);
        return page.evaluate(()=>new DOMParser().parseFromString(window.lastSupplierCopy,'text/html').body.textContent);
      }
      const hs=await supplierCopy(1);assert(hs.includes('Order for HS')&&hs.includes('00A-1842'));
      await page.getByRole('button',{name:'← POs',exact:true}).click();
      await page.getByRole('button',{name:'Clear Report Filters',exact:true}).click();
      const ao=await supplierCopy(2);
      assert(ao.includes('Agri Orange')&&ao.includes('Order for AO')&&!ao.includes('00A-1842'),ao);
    }
    assert.deepEqual(faults,[]);
    console.log('PASS',role,'sign-in, full-width and half-width desktop buttons, Direct Order entry');
  } finally { await context.close(); }
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.BUYING_TEST_BROWSER||undefined,headless:true});
  try{for(const role of ['admin','buyer','stock'])await check(browser,role);}
  finally{await browser.close();}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
