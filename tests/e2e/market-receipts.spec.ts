import {expect,test} from '@playwright/test';

test('record a new market once in Cashbook and read its crop statement',async({page})=>{
  const user={id:'00000000-0000-4000-8000-000000000001',email:'test@example.test',aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
  const account='00000000-0000-4000-8000-000000000002';
  const expiry=Math.floor(Date.now()/1000)+7200;
  const token='e30.'+Buffer.from(JSON.stringify({sub:user.id,exp:expiry,iat:expiry-7200})).toString('base64url')+'.fixture';
  await page.addInitScript(({user,token,expiry})=>{
    localStorage.setItem('sb-azxaymxnicrsezeoxiau-auth-token',JSON.stringify({user,access_token:token,refresh_token:'fixture',expires_at:expiry}));
  },{user,token,expiry});
  const markets=[{id:1,label:'Existing buyer'}], crops=[{id:10,label:'Potatoes'},{id:11,label:'Wheat'}];
  const entries:{entry_id:string;customer_id:number;market:string;reference:string;entry_date:string;kind:string;sale:number;receipt:number;currency:string;crop_id:number;crop:string}[]=[];
  let posts=0;
  await page.route('**/*.supabase.co/**', async route=>{
    const req=route.request(),url=new URL(req.url()),rpc=url.pathname.split('/').pop();
    if(req.method()==='OPTIONS')return route.fulfill({status:204,headers:{'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,OPTIONS'}});
    let data:unknown=[];
    if(url.pathname==='/auth/v1/user')data=user;
    if(rpc==='my_farm_app_roles')data=['admin'];
    if(url.searchParams.has('cash_book'))data={accounts:[{id:account,name:'Farm cash',currency:'USD',active:true}],
      entries:[],balances:[],notes:[],trips:[],advances:[],tripInvoices:[],counterparties:[],expenses:[]};
    if(url.searchParams.has('cash_book_supplier_invoices'))data={invoices:[],creditOptions:[]};
    if(rpc==='cash_book_reconcile')data={credits:[],refunds:[],payments:[],targets:[],links:[]};
    if(rpc==='wb_market_receipt_options')data={markets,crops};
    if(rpc==='wb_market_account_rows')data=entries;
    if(rpc==='potato_market_add_market'){
      expect(req.postDataJSON().p_market_name).toBe('Glendale buyer');
      markets.push({id:2,label:'Glendale buyer'});data=2;
    }
    if(rpc==='cash_book_market_receipt'){
      const {p_payload:p,p_operation:op}=req.postDataJSON();
      expect(p).toEqual({account,amount:'120.50',date:'2026-12-07',market:2,crops:[{crop_id:10,amount:'120.50'}]});
      posts++;
      entries.push({entry_id:op,entry_date:p.date,customer_id:2,market:'Glendale buyer',kind:'Receipt',reference:'MR-26',crop_id:10,
        crop:'Potatoes',currency:'USD',sale:0,receipt:120.50});
      entries.push({entry_id:'earlier',entry_date:'2026-12-05',customer_id:2,market:'Glendale buyer',kind:'Receipt',reference:'MR-20',crop_id:11,
        crop:'Wheat',currency:'ZiG',sale:0,receipt:80});
      data={entry:op,reference:'MR-26',amount:120.50};
    }
    await route.fulfill({json:data});
  });
  await page.goto('/cashbook');
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  await button('Market Receipt').click();
  await button('Add market').click();
  await page.getByLabel('New market name',{exact:true}).fill('Glendale buyer');
  await button('Save market').click();
  await expect(page.getByLabel('Market',{exact:true})).toHaveValue('2');
  await page.getByLabel('Date received').fill('07/12/2026');
  await page.getByLabel('Amount received (USD)',{exact:true}).fill('120.50');
  await page.getByLabel('Crop',{exact:true}).selectOption('10');
  await button('Confirm market receipt').click();
  await expect(page.getByText('MR-26 confirmed in Cash Book.',{exact:true})).toBeVisible();
  expect(posts).toBe(1);
  await page.goto('/weighbridge-market-accounts');
  await page.getByLabel('Market',{exact:true}).selectOption('2');
  await expect(page.getByText('MR-26',{exact:true})).toBeVisible();
  await page.getByLabel('Crop',{exact:true}).selectOption('10');
  await button('Print').click();
  await expect(page.frameLocator('iframe').getByText('MR-26',{exact:true})).toBeVisible();
  await button('Close Preview').click();
  await expect(page.getByLabel('Crop',{exact:true})).toHaveValue('10');
  const download=page.waitForEvent('download');
  await button('Export to Excel (.xlsx)').click();
  const workbook=await (await download).createReadStream();
  const chunks:Buffer[]=[];
  for await (const chunk of workbook!) chunks.push(Buffer.from(chunk));
  const xml=Buffer.concat(chunks).toString('utf8');
  expect(xml).toContain('MR-26');
  expect(xml).toContain('-120.5');
  expect(xml).not.toContain('MR-20');
  await expect(page.getByText('-120.50',{exact:true})).toHaveCount(2);
  await page.getByLabel('From date').fill('08/12/2026');
  await expect(page.getByText('MR-26',{exact:true})).toHaveCount(0);
  await expect(page.getByText('-120.50',{exact:true})).toHaveCount(2);
  await page.getByLabel('Currency',{exact:true}).selectOption('ZiG');
  await expect(page.getByText('-120.50',{exact:true})).toHaveCount(0);
  await button('Record market receipt').click();
  await expect(page.getByLabel('Market',{exact:true})).toHaveValue('2');
});
