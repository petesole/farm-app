// Check the published desktop layout from the development export. All network requests are intercepted.
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require('playwright');
process.env.BUYING_TEST_URL = 'http://127.0.0.1:43731';
process.env.BUYING_TEST_EXPORT = path.resolve(process.env.BUYING_TEST_EXPORT || 'dist');
const {displayFixture} = require('./buying-development-browser.cjs');

async function checkFit(page,label,testId='buying-grid'){
  const table=page.getByTestId(testId).first();
  await table.waitFor();
  const result=await table.evaluate(el=>{
    const parent=el.parentElement.parentElement, box=el.getBoundingClientRect();
    const overflow=[...el.querySelectorAll('div')].filter(n=>n.clientWidth>0&&n.scrollWidth>n.clientWidth+2).map(n=>n.textContent.slice(0,32));
    return {width:box.width, right:box.right,viewport:innerWidth,scroll:parent.scrollWidth-parent.clientWidth,overflow};
  });
  if(result.viewport>=800)assert(result.right<=result.viewport&&result.scroll<=1&&result.overflow.length===0,label+' '+JSON.stringify(result));
  else assert(result.scroll>0,'Phone scroll access '+label);
}
async function checkJobLayout(page){
  const field=name=>page.getByRole('textbox',{name,exact:true});
  const click=name=>page.getByRole('button',{name,exact:true}).click();
  const pick=async(name,choice)=>{await field(name).fill(choice);await click(choice);};
  const headers=['Job Card','BO / PO','Town Order','Company','Job type','Asset / trace','Category','Supplier','Qty','Item','Unit price','Total cost'];
  await page.getByText('Starter motor',{exact:true}).waitFor();
  assert.deepEqual(await page.getByTestId('buying-head').locator(':scope > *').allTextContents(),headers);
  for(const width of [1440,1366,1280,1024,800,390]){
    await page.setViewportSize({width,height:800});
    await page.waitForTimeout(120);
    await checkFit(page,'Job Cards');
    if(process.env.BUYING_SCREENSHOTS)await page.screenshot({path:process.env.BUYING_SCREENSHOTS+'/jobs-'+width+'.png'});
  }
  await page.setViewportSize({width:1366,height:768});
  const rowFor=item=>page.getByTestId('buying-row').filter({has:page.getByText(item,{exact:true})});
  const cost=item=>rowFor(item).locator(':scope > *').nth(headers.indexOf('Total cost'));
  for(const [item,expected] of [['Pens -Red','10.00'],['Pens -Blue','10.00'],['Bond Paper','25.00'],['Pens - Black','10.00'],['150mm Rubber Gasket','40.00'],['Brake Drum','88.00'],['Bearing','68.00'],['Awaiting quote','\u2014'],['No charge','0.00'],['Part box','3.38']]){
    assert.equal(await cost(item).innerText(),expected,item);
  }
  const rowHeight=(await rowFor('Bond Paper').boundingBox()).height;
  assert(rowHeight<=42,'Stationery row height at 1366px: '+rowHeight);
  await pick('Filter Job Card / BO / PO','JC-145');
  assert.equal(await page.getByTestId('buying-row').count(),4);
  await page.getByText(/Priced total: 55\.00/).waitFor();
  if(process.env.BUYING_SCREENSHOTS)await page.getByTestId('buying-grid').screenshot({path:path.join(process.env.BUYING_SCREENSHOTS,'job-card-cost-1366.png')});
  await click('Clear Report Filters');
  assert((await field('Filter Status').boundingBox()).y<(await field('Filter Asset / trace').boundingBox()).y);
  const tag=page.getByText('(Repair)',{exact:true}).first();
  assert.equal(await tag.evaluate(n=>getComputedStyle(n).color),'rgb(220, 38, 38)');
  await pick('Filter Item type','Repair');
  await page.getByText('Starter motor',{exact:true}).waitFor();
  assert.equal(await page.getByText('(Sample)',{exact:true}).count(),0);
  await pick('Filter Status','Ready to order');
  await field('Filter Asset / trace').click();
  assert.equal(await page.getByRole('button',{name:'Pump B',exact:true}).count(),0);
  await click('Tractor 42');
  const download=page.waitForEvent('download');
  await click('Export to Excel (.xlsx)');
  const sheet=require('node:fs').readFileSync(await (await download).path()).toString('utf8');
  assert(sheet.includes('Total cost')&&sheet.includes('<v>150</v>'));
  assert(sheet.includes('JC-107-R1')&&sheet.includes('Starter motor')&&sheet.includes('Ready to order')&&!sheet.includes('JC-108-S1'));
  await click('Print');
  const paper=page.frameLocator('iframe[title$=" preview"]');
  await paper.getByText('JC-107-R1',{exact:true}).waitFor();
  await paper.getByRole('columnheader',{name:'Total cost'}).waitFor();
  await paper.getByRole('cell',{name:'150.00',exact:true}).waitFor();
  assert.equal(await paper.getByText('JC-108-S1',{exact:true}).count(),0);
  await click('Close Preview');
  assert.equal(await field('Filter Item type').inputValue(),'Repair');
  await click('Clear Report Filters');
  await page.getByText('(Sample)',{exact:true}).waitFor();
  await click('Open item Starter motor on JC-107');
  await field('Unit price').waitFor();
  assert.equal(await field('Unit price').inputValue(),'75');
  await click('\u2190 Requirements');
  await page.getByRole('checkbox',{name:'Select JC-107-R1 for BO'}).click();
  await click('Review selected lines (1)');
  await checkFit(page,'Review BO','entry-grid');
  await field('Order quantity').fill('1');
  await click('\u2190 Requirements');
  await page.setViewportSize({width:800,height:900});
  console.log('PASS Job Card sequence, status, sample/repair filter, editing, selection and review across laptop and phone widths');
}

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
    await filter.waitFor();
    for(const width of [1366,1024,800]){
      await page.setViewportSize({width,height:900});
      await page.waitForTimeout(100);
      await checkFit(page,tab);
      if(width===1366&&process.env.BUYING_SCREENSHOTS)await page.screenshot({path:process.env.BUYING_SCREENSHOTS+'/'+tab+'-laptop.png'});
    }
    if(process.env.BUYING_SCREENSHOTS)await page.screenshot({path:process.env.BUYING_SCREENSHOTS+'/'+tab+'.png'});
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
      lookups.cash_book.trips=[{id:'sample-trip',trip_number:7,trip_date:'2026-12-09',driver_name:'Test driver'}];
      lookups.outstanding_dnotes={rows:[{delivery_note:'DN-stock-A',supplier_name:'Supplier A',item_name:'Bearing A',quantity:3,owner_code:'JS',document_date:'2026-12-06'}]};
    });
    const headers = {'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS'};
    const access = {is_admin:role==='admin',is_stock:role!=='buyer',is_buyer:role!=='stock',can_main:role==='admin'};
    const samples=['A','B'].map((suffix,i)=>({supplier:'Supplier '+suffix,item:'Bearing '+suffix,destination:'Pump '+suffix,id:'doc-'+suffix,number:i+1,position:1,origin:'direct',status:'pending',available:2,authorised:2,job_number:i+1,owner:i?'AO':'JS',finance_aid:!i,requisition_no:i?null:'00A-1842',awaiting_receipt:0}));
    const desk = {access,bos:samples,pos:samples.map((s,i)=>({...s,id:i+1,reference:'PO-'+(i+1),po:i+1,status:'approved',quantity:2,received:0,released:0})),trips:[],
      repairs:samples.map((s,i)=>({...s,id:i+1,ref:'REP-'+(i+1),stage:'At supplier'})),
      job_notes:samples.map((s,i)=>({...s,receipt:s.id,line:i+1,note:i?'DN-job-B':'DN-job-A',available:2})),
      drivers:[{id:'driver',label:'Farm driver'}],items:[],owners:[{id:'JS',label:'JS'},{id:'AO',label:'Agri Orange'}],suppliers:[],contracts:[],availability:[],moves:[]};
    const jobs=['repair','sample'].map((kind,i)=>({
      key:'line'+i,job_id:'job'+i,job_number:107+i,stage:i?'At supplier':'Ready to order',quantity:2,remaining:2,qty:2,source:true,
      kind,ref:i?'JC-108-S1':'JC-107-R1',card_type:'Machinery',category_name:'Electrical parts',owner_code:'JS',
      description:i?'Oil filter':'Starter motor',supplier_name:'Acol',supplier_id:'s1',supplier:'Acol',destination:i?'Pump B':'Tractor 42',
      sent_on:'2026-11-12',unit_price:75,price:75,quote_ref:'Q-11',quote_work:'Rebuild starter',
    }));
    const progress=samples.map(s=>({...s,key:s.id,job_id:s.id,stage:'Awaiting Order',qty:2,source:false,
      description:s.item,card_type:'Irrigation',category_name:'Bearings',trip:7,po:'PO-1',price:12.25})).concat(jobs);
    const exampleLines=[
      [145,'PO-144','Pens -Red',10,1],[145,'PO-144','Pens -Blue',10,1],[145,'PO-144','Bond Paper',5,5],[145,'PO-144','Pens - Black',10,1],
      [144,'BO-235','150mm Rubber Gasket',2,20],[57,'PO-59','Brake Drum',4,22],[22,'Request 100','Bearing',2,34],
      [109,null,'Awaiting quote',1,null],[110,null,'No charge',1,0],[111,null,'Part box',1.5,2.25],
    ];
    for(const [job_number,po,description,qty,price] of exampleLines){
      progress.push({key:description,job_id:'job-'+job_number,job_number,po,description,qty,price,kind:'part',source:false,stage:'Awaiting Order',
        card_type:'general',category_name:'Stationery',owner_code:'JS',destination:'ADMINHS',supplier:'Aims'});
    }
    await context.route('**/rest/v1/rpc/jspl_buying_desk',r=>r.fulfill({headers,json:desk}));
    await context.route('**/*{stock-buying-development,stock-v2-demo-workflow}*',r=>new URL(r.request().url()).searchParams.has('job_requirements')
      ? r.fulfill({headers,json:{rows:jobs,progress,owners:desk.owners,suppliers:[{id:'s1',label:'Acol'}],access}}) : r.fallback());
    const page = await context.newPage();
    page.setDefaultTimeout(12000);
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
    if(role==='admin'){await checkJobLayout(page);await checkListFilters(page);await page.getByRole('tab',{name:'Town Trips',exact:true}).click();await page.getByRole('button',{name:'New town trip',exact:true}).waitFor();await checkFit(page,'Town Trips');}
    await page.getByRole('tab',{name:'Direct Orders',exact:true}).click();
    await page.getByRole('button',{name:'New Direct Order',exact:true}).click();
    const field=name=>page.getByRole('textbox',{name,exact:true});
    async function pick(name,option){
      await field(name).fill(option);
      await page.getByRole('button',{name:option,exact:true}).click();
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
    if(role==='admin'){
      await page.goto(process.env.BUYING_TEST_URL+'/cashbook?view=trips');
      await page.getByRole('button',{name:'Trip TL-7',exact:true}).waitFor();
      await checkFit(page,'Town Trip Cash');
      await page.goto(process.env.BUYING_TEST_URL+'/job-cards?view=new');
      await page.getByRole('button',{name:'+ Add line',exact:true}).click();
      await field('Category 2').waitFor();
      await checkFit(page,'New Job Card','entry-grid');
      console.log('PASS Town Trip Cash and multi-line Job Card entry at 800px');
    }
    assert.deepEqual(faults,[]);
    console.log('PASS',role,'sign-in, full-width and half-width desktop buttons, Direct Order entry');
  } finally { await context.close(); }
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.BUYING_TEST_BROWSER||undefined,headless:true});
  try{for(const role of ['admin','buyer','stock'])await check(browser,role);}
  finally{await browser.close();}
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
