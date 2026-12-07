const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

module.exports = async function testTripAdvance(db, admin, buyer, adminApi, buyerApi) {
  await db.exec('alter table auth.users add column if not exists raw_user_meta_data jsonb');
  const buying = path.resolve(__dirname, '../../supabase/migrations/20261205142023_buying_desk_orders_and_handovers.sql');
  await db.exec(fs.readFileSync(buying, 'utf8'));
  const driver = randomUUID(), account = randomUUID();
  await db.query('insert into auth.users(id,email) values ($1,$2)', [driver, 'driver@example.test']);
  await db.query("insert into public.app_user_role values ($1,'driver')", [driver]);
  await db.query("insert into cash_book.account(id,name,currency,opening_date,opening_balance,created_by) values ($1,'Trip cash','USD','2026-10-01',120,$2)", [account, admin]);
  const state = async () => (await db.query(`select
    (select count(*)::int from stock_v2.town_trip where driver_id=$1) as trips,
    (select count(*)::int from cash_book.trip_advance where account_id=$2) as advances,
    (select balance::float8 from cash_book.account_balance where id=$2) as balance`, [driver, account])).rows[0];
  const advance = {account_id:account, entry_date:'2026-12-07', amount:'35.50'};
  const payload = {driver, date:'2026-12-08', advance};
  const request = {operation_id:randomUUID(), action:'buying_trip_with_advance', payload};
  const send = (overrides={}) => adminApi('', {...request, ...overrides});
  assert.equal((await buyerApi('?trip_advance_accounts=1')).status, 403);
  assert.equal((await buyerApi('', request)).status, 403);
  assert((await adminApi('?trip_advance_accounts=1')).body.accounts.some(a=>a.id===account && a.label.includes('USD')));
  const failed = await send({payload:{...payload, advance:{...advance, entry_date:'2026-09-01'}}});
  assert.match(failed.body.error, /open account/);
  assert.deepEqual(await state(), {trips:0, advances:0, balance:120});
  const saved = await send();
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const trip = saved.body.result;
  assert.equal((await send()).body.result.id, trip.id);
  assert.equal((await send({payload:{...payload,advance:{...advance,amount:'36'}}})).status, 400);
  assert.deepEqual(await state(), {trips:1, advances:1, balance:84.5});
  const posted = (await db.query(`select a.trip_id,e.reference,e.entry_date::text,e.counterparty,e.currency
    from cash_book.trip_advance a join cash_book.entry e using(id) where a.id=$1`, [trip.advance_id])).rows[0];
  assert.deepEqual(posted, {trip_id:trip.id,reference:'TRIP-ADV-'+trip.number,entry_date:'2026-12-07',counterparty:'driver@example.test',currency:'USD'});
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [admin]);
  const plain = (await db.query("select public.jspl_buying_desk('new_trip',$1::jsonb,$2) as trip", [JSON.stringify({driver,date:payload.date}),randomUUID()])).rows[0].trip;
  assert.deepEqual(await state(), {trips:2, advances:1, balance:84.5});
  const later = await adminApi('', {action:'cash_book_trip_advance', operation_id:randomUUID(), payload:{...advance,trip_id:plain.id}});
  assert.equal(later.status, 200, JSON.stringify(later.body));
  assert.deepEqual(await state(), {trips:2, advances:2, balance:49});
  console.log('PASS Buying and Cashbook advances, separate trip and issue dates, atomic rollback, permissions and replay');
};
