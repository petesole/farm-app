// Desktop routing and pickers. Database permissions and posting use the companion rollback test.
const assert=require('node:assert/strict');
const path=require('node:path');
const {chromium}=require('playwright');
process.env.BUYING_TEST_URL='http://127.0.0.1:43731';
process.env.BUYING_TEST_EXPORT=path.resolve(process.env.BUYING_TEST_EXPORT||'dist');
const {displayFixture}=require('./buying-development-browser.cjs');
const site=process.env.BUYING_TEST_URL;

async function check(browser,role){
  const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});
  let page;
  try{
    const admin=role==='admin';
    const access={is_stock:true,is_buyer:true,is_admin:admin,can_main:admin,home_role:role};
    const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*'};
    await context.route('**/*',r=>r.abort());
    await displayFixture(context,role,fixtures=>{
      Object.assign(fixtures,{
        stock_access:{access},combined_stocktake_groups:{groups:[],is_admin:admin,can_print:admin},
        combined_stocktake_list:{rows:[]},owner_workflow:{owners:[],balances:[]},
        spray_admin:{is_admin:admin},stock_adjustment_report:{is_admin:admin,rows:[],history:[]},
      });
      fixtures.workflow_context.access={...access,can_adjustments:admin};
      fixtures.job_requirements.access=access;
      fixtures.snapshot.items.push({...fixtures.snapshot.items[0],item_code:'WIRE',item_name:'Wire',input_type:'Structures(New)',input_category:'Trellising(New)'});
    });
    const options=['Wire','Maize seed','Petrol','Gear oil'].map(id=>({id,label:id}));
    const desk={access,items:options,stock_order_codes:['Wire','Maize seed'],owners:[{id:'JS',label:'HS'}],suppliers:[],bos:[],pos:[],contracts:[],drivers:[],moves:[],repairs:[],availability:[],trips:[],job_notes:[]};
    let sent;
    await context.route('**/rest/v1/rpc/jspl_buying_desk',r=>{
      if(r.request().method()==='OPTIONS')return r.fulfill({headers});
      const body=r.request().postDataJSON();
      if(body.p_command==='snapshot')return r.fulfill({headers,json:desk});
      sent=body;
      return r.fulfill({headers,json:{number:123}});
    });
    page=await context.newPage();
    page.setDefaultTimeout(12000);
    const errors=[];page.on('pageerror',e=>errors.push(e.message));
    const button=name=>page.getByRole('button',{name,exact:true});
    await page.goto(site+'/login');
    await page.getByPlaceholder('email@example.com').fill('screen@example.invalid');
    await page.getByPlaceholder('password',{exact:true}).fill('display-fixture-only');
    await page.getByText('Sign In',{exact:true}).click();
    if(admin){
      await page.waitForURL('**/main-dashboard');
      for(const module of ['Cashbook','Buying','Stock']){
        await page.getByText(module,{exact:true}).click();
        await page.waitForURL('**/'+module.toLowerCase());
        if(module!=='Stock')await button('← Main').click();
      }
    }else if(role==='buyer'){
      await page.waitForURL('**/buying');await button('Stock').click();
    }
    await page.waitForURL('**/stock');
    for(const title of ['New Direct Order','Direct Issue','Stock Balances','Stock Take','Stock Transfer','Spray Planning'])
      await page.getByRole('button',{name:new RegExp(title)}).first().waitFor();
    assert.equal(await page.getByRole('button',{name:/Stock Adjustment/}).count(),Number(admin));
    assert.equal(await button('Purchase Orders').count(),0);
    for(const [action,heading] of [
      ['Stock Take','Stock Take'],['Stock Transfer','Stock Transfer'],['Spray Planning','Weekly Spray Planning'],
      ...(admin?[['Stock Adjustment','Stock Adjustment']]:[]),
    ]){
      await page.getByRole('button',{name:new RegExp(action)}).click();
      await page.getByText(heading,{exact:true}).filter({visible:true}).first().waitFor();
      await button('← Stock').click();
      await page.getByRole('button',{name:/Direct Issue/}).waitFor();
    }
    await page.getByRole('button',{name:/Stock Balances/}).click();
    await page.getByText('STOCK BALANCES',{exact:true}).filter({visible:true}).first().waitFor();
    await button('← Stock').click();
    await page.getByRole('button',{name:/Direct Issue/}).click();
    await page.getByText('Select product ▾',{exact:true}).click();
    for(const name of ['Wire','Petrol','Mineral spray oil'])await page.getByText(new RegExp('^'+name+' .*Available:')).waitFor();
    assert.equal(await page.getByText(/^Gear Oil .*Available:/).count(),0);
    await button('← Stock').click();
    await page.getByRole('button',{name:/New Direct Order/}).click();
    const field=(label,index=0)=>page.getByRole('textbox',{name:label,exact:true}).nth(index);
    const pick=async(label,value,index=0)=>{await field(label,index).fill(value);await button(value).click();};
    await pick('Order for','HS');
    await field('Stock input').fill('Petrol');
    assert.equal(await button('Petrol').count(),0);
    await pick('Stock input','Wire');await field('Quantity').fill('3');
    await button('+ Add line').click();await pick('Stock input','Maize seed',1);await field('Quantity',1).fill('2');
    await button('Save draft').click();await page.getByText(/BO-123 saved as a draft/).waitFor();
    assert.equal(sent.p_command,'stock_direct');
    assert.deepEqual(sent.p_payload.lines.map(l=>[l.item_code,l.quantity]),[['Wire',3],['Maize seed',2]]);
    await button('View in Buying').click();await page.getByRole('tab',{name:'Direct Orders',exact:true}).waitFor();
    assert.equal(await page.getByRole('tab',{name:'Authorisations',exact:true}).count(),Number(admin));
    await button('New Direct Order').click();await field('Stock input').fill('Maize');
    assert.equal(await button('Maize seed').count(),0);await pick('Stock input','Gear oil');
    await button('← Direct Orders').click();
    if(!admin){await button('Stock').click();await button('Buying').click();await page.waitForURL('**/buying');}
    assert.deepEqual(errors,[]);
    console.log('PASS dashboard, stock issue picker, mixed order, Buying and return navigation: '+role);
  }catch(e){if(page)console.error((await page.locator('body').innerText()).slice(0,2200));throw e;}finally{await context.close();}
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.BUYING_TEST_BROWSER});
  try{for(const role of ['buyer','stock','admin'])await check(browser,role);}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
