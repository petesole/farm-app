// Exercise the Development screens without creating cash or stock transactions.
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require('playwright');
process.env.BUYING_TEST_URL='http://127.0.0.1:43731';
process.env.BUYING_TEST_EXPORT=path.resolve(process.env.BUYING_TEST_EXPORT||'dist');
const {displayFixture}=require('./buying-development-browser.cjs');

async function check(browser){
  const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});
  let page;
  try{
    await context.route('**/*',r=>r.abort());
    let book;
    await displayFixture(context,'admin',fixtures=>{
      book=fixtures.cash_book;
      book.accounts[0].active=true;
      Object.assign(book.entries[0],{counterparty:'Agri supplier',reference:'EARLIER',amount:'40'});
    });
    const credit={credit_id:'42',credit_note_number:'CN-17',supplier_name:'Agri supplier',owner_code:'JS',credit_note_date:'2026-11-21',remaining:100,currency:'USD'};
    const desk={payments:[],links:[],targets:[],credits:[credit],refunds:[]};
    const commands=[];
    const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS'};
    await context.route('**/rest/v1/rpc/cash_book_reconcile',route=>{
      if(route.request().method()==='OPTIONS')return route.fulfill({headers});
      const {p_command:cmd,p_payload:p,p_operation:id}=route.request().postDataJSON();
      if(cmd==='snapshot')return route.fulfill({headers,json:desk});
      commands.push(cmd);
      if(cmd==='unlink_refund'){
        const r=desk.refunds.find(r=>r.id===p.link);r.status='Unlinked';r.removal_reason=p.reason;credit.remaining+=r.amount;
      }else{
        const entry=cmd==='refund'?{...book.entries[0],id,entry_number:99,reference:p.reference,amount:p.amount,narrative:'Supplier refund · CN-17'}:
          book.entries.find(e=>e.id===p.entry);
        assert(entry);
        if(cmd==='refund')book.entries.push(entry);
        credit.remaining-=Number(p.amount);
        desk.refunds.push({...credit,id,entry_id:entry.id,amount:Number(p.amount),status:'Linked'});
      }
      return route.fulfill({headers,json:{entry:p.entry||id,reference:p.reference||'EARLIER',amount:Number(p.amount||0)}});
    });
    await context.route('**/rest/v1/rpc/jspl_buying_desk',r=>r.fulfill({headers,json:{number:'CN-17',supplier:'Agri supplier',owner:'JS',date:credit.credit_note_date,total:100,invoiced:0,
      remaining:credit.remaining,currency:'USD',receipts:desk.refunds.map(f=>({number:book.entries.find(e=>e.id===f.entry_id).entry_number,date:credit.credit_note_date,amount:f.amount,currency:'USD',status:f.status}))}}));
    await context.route('**/functions/v1/stock-v2-credits',r=>r.fulfill({headers,json:{returns:[],receipts:[],credits:[{...credit,credit_id:42,total_amount:100,credit_kind:'price_only',allocations:[]}]}}));
    page=await context.newPage();page.setDefaultTimeout(12000);
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    const button=name=>page.getByRole('button',{name,exact:true});
    const field=name=>page.getByRole('textbox',{name,exact:true});
    const pick=async(label,text,option)=>{await field(label).fill(text);await page.getByRole('button',{name:option}).click();};
    await page.goto(process.env.BUYING_TEST_URL+'/login');
    await page.getByPlaceholder('email@example.com').fill('screen@example.invalid');
    await page.getByPlaceholder('password',{exact:true}).fill('display-fixture-only');
    await page.getByText('Sign In',{exact:true}).click();
    await page.waitForURL('**/main-dashboard');await page.goto(process.env.BUYING_TEST_URL+'/cashbook');
    await button('Cash In').click();await button('Supplier cash refund').click();
    await pick('Supplier credit note','CN-17',/^CN-17/);
    await pick('Existing Cash In','CB-1',/CB-1 · EARLIER/);
    await field('Refund amount').fill('41');assert(await button('Link receipt to credit note').isDisabled());
    await field('Refund amount').fill('25');await button('Link receipt to credit note').click();
    await page.getByText('Cash receipt linked to the supplier credit note.',{exact:true}).waitFor();
    assert.equal(book.entries.length,2);
    await button('Supplier Invoices').click();await button('Supplier cash refund').click();
    await pick('Supplier credit note','CN-17',/^CN-17/);await pick('Cash receipt','Record new','Record new Cash In');
    await field('Refund amount').fill('30');await field('Refund date').fill('22/11/2026');
    await field('Supplier refund reference (optional)').fill('REF-30');
    await button('Confirm cash refund').click();
    await page.getByText('REF-30 confirmed in Cash Book.',{exact:true}).waitFor();
    assert.equal(book.entries.length,3);assert.equal(credit.remaining,45);
    await page.getByRole('button',{name:/Reference REF-30/}).click();
    await button('Credit note CN-17').click();
    await page.getByText('Unused credit · USD 45.00',{exact:true}).waitFor();
    await button('Remove credit link').click();await field('Reason for removing link').fill('Wrong note');
    await button('Confirm removal').click();await page.getByText('Refund link removed.',{exact:true}).waitFor();
    assert.equal(credit.remaining,75);assert.equal(book.entries.length,3);
    await page.goto(process.env.BUYING_TEST_URL+'/home/stock-v2-credits');
    await page.getByText('CN-17 · Agri supplier',{exact:true}).click();
    await page.getByText('Unused credit · USD 75.00',{exact:true}).waitFor();
    assert.deepEqual(commands,['link_refund','refund','unlink_refund']);assert.deepEqual(errors,[]);
    console.log('PASS existing and new Cash In, refund limits, correction, and credit detail from Buying and Cashbook');
  }catch(e){if(page)console.error((await page.locator('body').innerText()).slice(-2200));throw e;}
  finally{await context.close();}
}
(async()=>{const browser=await chromium.launch({executablePath:process.env.BUYING_TEST_BROWSER});try{await check(browser);}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
