import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const { PGlite } = await import(process.env.JSPL_PGLITE_MODULE ?? '@electric-sql/pglite');
const db = new PGlite();
const scalar = async (sql, params = []) => Object.values((await db.query(sql, params)).rows[0])[0];
const migration = async name => db.exec(await readFile(new URL('../supabase/migrations/' + name, import.meta.url), 'utf8'));
const user = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const login = async n => {
  await db.exec('reset role; set role authenticated');
  await scalar("select set_config('test.uid', $1, false)", [user(n)]);
};
const jobs = () => scalar('select public.labour_payment_outstanding()');
const read = (mode, day = null) => scalar('select public.labour_payment_read($1,$2)', [mode, day]);
const change = (action, ids = [], request = null, account = null) => scalar(
  "select public.labour_payment_change($1,'2026-12-13',$2,$3,$4,'Casual wages','PAY-01')",
  [action, JSON.stringify(ids.map(source_id => ({ source_type: 'App', source_id }))), request, account]);

try {
  await db.exec(`
    create role anon; create role authenticated; create schema auth; create schema cash_book;
    create table auth.users(id uuid primary key, role_name text);
    create function auth.uid() returns uuid language sql stable as
      'select nullif(current_setting(''test.uid'',true),'''')::uuid';
    create function public.my_farm_app_roles() returns text[] language sql security definer stable as
      'select array(select role_name from auth.users where id=auth.uid())';
    create table public.season(season_id int primary key, season_name text);
    create table public.field(field_id int primary key, field_name text);
    create table public.tracecode(tracecode_id int primary key, field_id int, season_id int);
    create table public.labour_v2_report_rows(source_type text,source_id bigint,labour_date date,
      labour_week text,tracecode_id int,tracecode_name text,activity_id int,activity_name text,
      labour_qty numeric,kgs numeric,unit_cost numeric,total_cost numeric,farm_name text,crop_name text,report_farm text);
    create table cash_book.account(id uuid primary key,name text,currency text,opening_date date,opening_balance numeric,active bool);
    create table cash_book.entry(id uuid primary key,kind text,currency text,account_id uuid,amount numeric,
      entry_date date,value_date date,reference text,narrative text,counterparty text,created_by uuid,
      status text default 'draft',reversal_of uuid references cash_book.entry);
    create table cash_book.labour_payment_source(entry_id uuid references cash_book.entry, source_type text,
      source_id text, amount numeric, active boolean not null default true);
    create unique index one_active_source on cash_book.labour_payment_source(source_type,source_id) where active;
    create view cash_book.account_balance as select a.id,a.opening_balance -
      coalesce(sum(case when e.reversal_of is null then e.amount else -e.amount end),0) as balance
      from cash_book.account a left join cash_book.entry e on e.account_id=a.id and e.status='confirmed' group by a.id;
    insert into public.field values (1,'Pivot 1'); insert into public.season values(1,'Summer');
    insert into public.tracecode values(1,1,1);
    insert into public.labour_v2_report_rows
      select case when i=1 then 'Access' else 'App' end,i,date '2026-12-03'+i,'26/50',1,'HSCP1',1,'Weeding',
        3,null,5,15,'Heyshott','Seed maize','JS' from generate_series(1,7) i;
    insert into auth.users values('${user(1)}','labour'),('${user(2)}','admin'),('${user(3)}','labour'),('${user(4)}','fuel');
    insert into cash_book.account values('${user(10)}','JSPL USD','USD','2026-01-01',20,true);
  `);
  await migration('20261124151555_labour_payment_requests.sql');
  await db.exec(`insert into public.labour_v2_report_rows(source_type,source_id,labour_date,tracecode_id,unit_cost,total_cost)
    values('App',8,'2026-12-05',1,5,10)`);
  // A previously confirmed line keeps its original reference through the opening reconciliation.
  await db.exec(`insert into cash_book.entry(id,account_id,amount,status,entry_date,reference)
    values('${user(11)}','${user(10)}',5,'confirmed','2026-12-05','OLD-01');
    insert into cash_book.labour_payment_source values('${user(11)}','App','2',5,true);`);
  await migration('20261206063008_labour_outstanding_jobs.sql');
  assert.equal(await scalar('select count(*)::int from cash_book.entry'), 1);
  assert.equal(await scalar('select balance::int from cash_book.account_balance'), 15);
  await login(4);
  await assert.rejects(jobs, /Labour access required/);
  await login(1);
  assert.deepEqual((await jobs()).map(r => r.source_id), ['7','6','5','4','3']);
  assert.equal((await read('history','2026-12-04')).rows[0].payment_reference, 'Refer Historical');
  const lastPaidDay = (await read('history','2026-12-05')).rows;
  assert.equal(lastPaidDay.find(r => r.source_id === '2').payment_reference, 'OLD-01');
  assert.equal(lastPaidDay.find(r => r.source_id === '8').payment_reference, 'Refer Historical');
  assert.ok((await jobs()).every(r => r.week_start === '2026-12-05' && r.field_name === 'Pivot 1'));
  await assert.rejects(() => change('add',[2]), /reserved|paid/);
  await assert.rejects(() => change('add',[8]), /already in use/);
  await change('add',[3,4]);
  const draft = await read('draft');
  assert.equal(draft.lines.length, 2);
  assert.equal((await jobs()).filter(r => r.payment_status === 'Requested').length, 2);
  await login(3);
  await assert.rejects(() => change('add',[3,5]), /already in use/);
  assert.equal(await read('draft'), null);
  await login(1);
  await change('remove',[4],draft.id);
  assert.equal((await jobs()).find(r => r.source_id === '4').payment_status, 'Unpaid');
  await change('add',[4],draft.id);
  await change('submit',[],draft.id);
  await assert.rejects(() => change('cashbook',[],draft.id,user(10)), /Admin access required/);
  await login(2);
  assert.equal((await read('admin')).requests.length, 1);
  await change('cashbook',[],draft.id,user(10));
  await change('cashbook',[],draft.id,user(10));
  await db.exec('reset role');
  const entry = await scalar("select id from cash_book.entry where reference='PAY-01'");
  assert.equal(await scalar('select count(*)::int from cash_book.entry'), 2);
  const confirm = () => db.query("update cash_book.entry set status='confirmed' where id=$1", [entry]);
  await assert.rejects(confirm, /Insufficient funds/);
  await db.exec('update cash_book.account set opening_balance=100');
  await confirm();
  await login(1);
  assert.ok((await jobs()).every(r => !['3','4'].includes(r.source_id)));
  for (const day of ['2026-12-06','2026-12-07']) {
    assert.equal((await read('history',day)).rows[0].payment_reference, 'PAY-01');
  }
  await db.exec('reset role');
  await db.query(`insert into cash_book.entry(id,reversal_of,account_id,amount,status)
    select $2,id,account_id,amount,'confirmed' from cash_book.entry where id=$1`, [entry,user(12)]);
  await db.query('update cash_book.labour_payment_source set active=false where entry_id=$1', [entry]);
  await login(2);
  assert.equal((await read('admin')).requests[0].id,draft.id);
  assert.equal((await jobs()).filter(r => r.payment_status === 'Requested').length,2);
  console.log('Passed opening reconciliation, outstanding jobs, role checks, reservations, Cashbook confirmation, insufficient funds, history and reversal.');
} finally {
  await db.close();
}
