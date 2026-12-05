const { chromium, expect } = require('@playwright/test');

// Exercise the published frontend. Keep all authentication and farm data inside this browser fixture.
const site = 'https://jspl-farmingmain.expo.app';
const backend = 'https://azxaymxnicrsezeoxiau.supabase.co';
const user = {id:'00000000-0000-4000-8000-000000000001',email:'test-admin@example.test',aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
const row = {source_id:234,source_type:'App',labour_date:'2026-11-29',tracecode_id:1,tracecode_name:'Test trace',crop_name:'Peas',activity_id:1,activity_name:'Test picking',labour_qty:0,kgs:2,unit_cost:6,total_cost:12};
const fixture = {
  user, my_farm_app_roles:['admin'], jobs_app_can_access:false,
  labour_v2_report_rows:[row], labour_v2_date_options:[{labour_date:row.labour_date}],
  labour_v2_activity:[{activity_id:1,activity_name:row.activity_name,active:true,labour_measure:'Kgs'}],
  tracecode:[{tracecode_id:1,tracecode_name:row.tracecode_name}]
};

async function check() {
  const browser = await chromium.launch();
  const context = await browser.newContext({serviceWorkers:'block'});
  try {
    await context.routeWebSocket('**/*', sock => sock.close());
    await context.route('**/*', async route => {
      const req=route.request(), url=new URL(req.url());
      if (url.origin===site && req.method()==='GET' && ['document','script','stylesheet','font','image','manifest'].includes(req.resourceType())) return route.continue();
      if (url.origin!==backend) return route.abort();
      const headers={'Access-Control-Allow-Origin':site,'Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':req.headers()['access-control-request-headers']||'*'};
      if(req.method()==='OPTIONS') return route.fulfill({status:204,headers});
      const endpoint=url.pathname.split('/').pop();
      let result=fixture[endpoint] ?? [];
      if(url.pathname==='/auth/v1/token'){
        const exp=Math.floor(Date.now()/1000)+3600;
        const payload=Buffer.from(JSON.stringify({sub:user.id,exp})).toString('base64url');
        result={token_type:'bearer',access_token:'e30.'+payload+'.fixture',refresh_token:'fixture',expires_in:3600,expires_at:exp,user};
      }
      return route.fulfill({json:result,headers});
    });
    const page=await context.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror',err=>console.log('Browser error:',err.message));
    await page.goto(site+'/?utm_source=chatgpt.com');
    await page.getByPlaceholder('email@example.com').fill(user.email);
    await page.getByPlaceholder('password',{exact:true}).fill('fixture-only');
    await page.getByText('Sign In',{exact:true}).click();
    await page.getByText('Labour',{exact:true}).click();
    await page.getByText('Input History',{exact:true}).click();
    await page.getByPlaceholder('Search dates or clear for latest').click();
    await page.getByRole('button',{name:'29/11/2026',exact:true}).click();
    await page.getByRole('button',{name:'Edit Labour Line 234',exact:true}).click();
    await expect(page.getByRole('button',{name:'Save Correction',exact:true})).toBeVisible();
    await expect(page.getByText('Validate Preview',{exact:true})).toHaveCount(0);
    console.log('STAFF EDIT PASS',page.url());
    await page.getByText('Back to History',{exact:true}).click();
    await page.getByRole('button',{name:'Add Line to Saved Date',exact:true}).click();
    await expect(page.getByRole('button',{name:'Save Additional Line',exact:true})).toBeVisible();
    await expect(page.getByText('Validate Preview',{exact:true})).toHaveCount(0);
    console.log('STAFF ADD PASS',page.url());
  } finally { await browser.close(); }
}
check().catch(err=>{console.error(err);process.exitCode=1;});
