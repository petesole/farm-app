import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const {PGlite}=await import(process.env.JSPL_PGLITE_MODULE??'@electric-sql/pglite');
const db=new PGlite();
const sqlFile=name=>readFile(new URL('../supabase/migrations/'+name,import.meta.url),'utf8');
const scalar=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const login=async n=>{
  await db.exec('reset role; set role authenticated');
  await scalar("select set_config('test.uid',$1,false)",[id(n)]);
};
const add=name=>scalar('select public.potato_market_add_market($1)',[name]);
const options=()=>scalar('select public.wb_market_receipt_options()');
const history=()=>scalar('select public.wb_market_account_rows()');
const potato=()=>scalar('select public.potato_market_statement_context()');
const post=(operation,payload)=>scalar('select public.cash_book_market_receipt($1,$2)',[JSON.stringify(payload),id(operation)]);
const cash=async account=>Number(await scalar('select balance from cash_book.account_balance where id=$1',[id(account)]));

try {
  await db.exec(`
    create role anon; create role authenticated; create schema auth; create schema cash_book; create schema potato_market_private;
    create table auth.users(id uuid primary key);
    create table public.app_user_role(user_id uuid,role_name text);
    create function auth.uid() returns uuid language sql stable as 'select current_setting(''test.uid'',true)::uuid';
    create function potato_market_private.is_admin() returns boolean language sql stable security definer as
      'select exists(select from public.app_user_role where user_id=auth.uid() and role_name=''admin'')';
    create table public.wb_customer(customer_id bigint generated always as identity primary key,customer_name text not null,
      customer_name_key text generated always as(upper(regexp_replace(trim(customer_name),'[[:space:]]+',' ','g'))) stored unique,
      client_uuid uuid unique,active boolean default true);
    create table public.crop(crop_id bigint primary key,crop_name text,active boolean,not_crop boolean);
    create table public.potato_market_transaction_v(entry_type text,entry_id text,entry_date date,reference text,
      customer_id bigint,market_name text,signed_amount numeric,notes text);
    create function public.potato_market_statement_context() returns jsonb language sql as
      'select jsonb_build_object(''season_stock_balances'',''[]''::jsonb,''transaction_rows'',jsonb_agg(to_jsonb(t))) from public.potato_market_transaction_v t';
    create table cash_book.trip_advance(id uuid); create table cash_book.trip_settlement(return_entry_id uuid);
    create table cash_book.supplier_refund(entry_id uuid);
  `);
  // Exercise the existing cash tables, balance calculation, and entry guard used on the farm.
  const base=await sqlFile('20261122142036_job_card_stock_cash_book.sql');
  function excerpt(start,end) {
    const first=base.indexOf(start),last=base.indexOf(end,first);
    assert.ok(first>=0&&last>first);
    return base.slice(first,last);
  }
  await db.exec(excerpt('create table cash_book.counterparty (','create table cash_book.trip_advance ('));
  await db.exec(excerpt('create view cash_book.account_balance with','alter table cash_book.account enable'));
  await db.exec(excerpt('alter table cash_book.entry add column payer_name','create function cash_book.lock_allocated_payment'));
  const operations=await sqlFile('20261206070703_cash_book_payment_reconciliation.sql');
  await db.exec(operations.slice(0,operations.indexOf('create table cash_book.quick_payment')));
  await db.exec(`
    insert into auth.users values ('${id(1)}'),('${id(2)}');
    insert into public.app_user_role values ('${id(1)}','admin'),('${id(2)}','labour');
    insert into cash_book.account(id,name,currency,opening_date,opening_balance,created_by) values
      ('${id(3)}','USD cash','USD','2026-12-01',100,'${id(1)}'),('${id(4)}','ZiG cash','ZiG','2026-12-01',50,'${id(1)}');
    insert into public.crop values (1,'Potatoes',true,false),(2,'Wheat',true,false),(3,'Old crop',false,false),(4,'Workshop',true,true);
    insert into public.wb_customer(customer_name,active) values ('Old market',false);
  `);
  await db.exec(await sqlFile('20261207091311_fix_weighbridge_add_market.sql'));
  await db.exec(await sqlFile('20261207091312_cashbook_weighbridge_market_receipts.sql'));
  await login(2);
  for(const fn of [options,history,potato,()=>add('Denied'),()=>post(5,{})]) await assert.rejects(fn,/Admin access required/);
  await login(1);
  const market=Number(await add('  Test   Market '));
  assert.equal(Number(await add('test market')),market);
  await assert.rejects(()=>add(' OLD Market '),/inactive/);
  await assert.rejects(()=>add('  '),/name/);
  assert.deepEqual(await options(),{markets:[{id:market,label:'Test Market'}],crops:[{id:1,label:'Potatoes'},{id:2,label:'Wheat'}]});
  const payment={account:id(3),market,date:'2026-12-07',amount:'150',crops:[{crop_id:1,amount:'150'}]};
  await db.exec('reset role');
  assert.ok(await scalar('select client_uuid from public.wb_customer where customer_id=$1',[market]));
  await db.exec(`insert into public.potato_market_transaction_v values
    ('normal_sale','s1','2026-12-02','DN-1',${market},'Test Market',120,null),
    ('normal_sale','s2','2026-12-03','DN-2',${market},'Test Market',80,null),
    ('payment','p1','2026-12-04','OLD-01',${market},'Test Market',-10,null)`);
  await login(1);
  const saved=await post(5,payment);
  assert.match(saved.reference,/^MR-/);
  assert.deepEqual(await post(5,payment),saved);
  await assert.rejects(()=>post(5,{...payment,amount:'12'}),/already in use/);
  for(const change of [{market:1},{date:'2026-11-30'},{amount:'NaN'},{amount:'0'}, {crops:[]},
      {crops:[{crop_id:1,amount:'149'}]}, {crops:[{crop_id:1,amount:'100'},{crop_id:1,amount:'50'}]},
      {crops:[{crop_id:3,amount:'150'}]}, {crops:[{crop_id:4,amount:'150'}]}]) {
    await assert.rejects(()=>post(8,{...payment,...change}));
  }
  const split=await post(6,{...payment,amount:'60.25',crops:[{crop_id:1,amount:'20'},{crop_id:2,amount:'40.25'}]});
  const other=Number(await add('Wheat buyer'));
  await post(7,{...payment,market:other,account:id(4),amount:'75',crops:[{crop_id:2,amount:'75'}]});
  const ledger=await history();
  assert.equal(ledger.filter(r=>r.reference===saved.reference).length,1);
  assert.equal(ledger.filter(r=>r.reference===split.reference).length,2);
  assert.equal(ledger.find(r=>r.customer_id===other).currency,'ZiG');
  assert.equal(ledger.filter(r=>r.customer_id===market&&r.crop_id===1).reduce((sum,r)=>sum+r.sale-r.receipt,0),20);
  assert.equal((await potato()).transaction_rows.length,5);
  await db.exec('reset role');
  assert.equal(await cash(3),310.25);
  assert.equal(await cash(4),125);
  assert.equal(await scalar('select count(*)::int from cash_book.entry'),3);
  await assert.rejects(()=>db.query('insert into cash_book.supplier_refund values($1)',[id(5)]),/belongs to a Weighbridge market/);
  await db.query(`insert into cash_book.entry (id,kind,currency,account_id,amount,entry_date,value_date,reference,narrative,
    counterparty,status,created_by,decided_by,decided_at,reversal_of) select $1,kind,currency,account_id,amount,
    '2026-12-08','2026-12-08','REV-1','Correction',counterparty,'confirmed',created_by,created_by,now(),id
    from cash_book.entry where id=$2`,[id(10),id(6)]);
  assert.equal(await cash(3),250);
  await login(1);
  assert.deepEqual((await history()).filter(r=>r.kind==='Receipt reversal').map(r=>r.receipt),[-20,-40.25]);
  const oldReport=await potato();
  assert.ok(oldReport.season_stock_balances);
  assert.equal(oldReport.transaction_rows.find(r=>r.reference==='REV-1').signed_amount,20);
  assert.equal(oldReport.transaction_rows.filter(r=>r.entry_type==='payment').reduce((sum,r)=>sum-r.signed_amount,0),160);
  console.log('Passed shared markets, permissions, cash balances, retries, validation, crop splits, historical sales, currency separation and reversals.');
} finally { await db.close(); }
