// Check the published desktop layout from the development export. All network requests are intercepted.
const assert = require('node:assert/strict');
const path = require('node:path');
const {chromium} = require('playwright');
process.env.BUYING_TEST_URL = 'http://127.0.0.1:43731';
process.env.BUYING_TEST_EXPORT = path.resolve(process.env.BUYING_TEST_EXPORT || 'dist');
const {displayFixture} = require('./buying-development-browser.cjs');

async function check(browser, role) {
  const context = await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});
  try {
    await context.route('**/*',route=>route.abort());
    await displayFixture(context,role);
    const headers = {'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS'};
    const access = {is_admin:role==='admin',is_stock:role!=='buyer',is_buyer:role!=='stock',can_main:role==='admin'};
    const desk = {access,bos:[],pos:[],trips:[],repairs:[],drivers:[],items:[],owners:[],suppliers:[],contracts:[],availability:[],job_notes:[],moves:[]};
    await context.route('**/rest/v1/rpc/jspl_buying_desk',r=>r.fulfill({headers,json:desk}));
    await context.route('**/*stock-buying-development*',r=>new URL(r.request().url()).searchParams.has('job_requirements')
      ? r.fulfill({headers,json:{rows:[],progress:[],owners:[],suppliers:[],access}}) : r.fallback());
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
    await page.getByRole('tab',{name:'Direct Orders',exact:true}).click();
    await page.getByRole('button',{name:'New Direct Order',exact:true}).click();
    await page.getByText('Stock owner',{exact:true}).first().waitFor();
    assert.deepEqual(faults,[]);
    console.log('PASS',role,'sign-in, full-width and half-width desktop buttons, Direct Order entry');
  } finally { await context.close(); }
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.BUYING_TEST_BROWSER||undefined,headless:true});
  try{for(const role of ['admin','buyer','stock'])await check(browser,role);}
  finally{await browser.close();}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
