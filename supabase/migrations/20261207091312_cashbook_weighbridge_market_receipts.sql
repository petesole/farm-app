create table cash_book.market_receipt (
  entry_id uuid primary key references cash_book.entry(id),
  customer_id bigint not null references public.wb_customer(customer_id)
);
create index market_receipt_customer_idx on cash_book.market_receipt(customer_id);
create table cash_book.market_receipt_crop (
  entry_id uuid not null references cash_book.market_receipt(entry_id),
  crop_id bigint not null references public.crop(crop_id),
  amount numeric(18,2) not null check(amount > 0 and amount <> 'NaN'::numeric),
  primary key(entry_id,crop_id)
);
alter table cash_book.market_receipt enable row level security;
alter table cash_book.market_receipt_crop enable row level security;
revoke all on cash_book.market_receipt,cash_book.market_receipt_crop from public,anon,authenticated;

create function public.wb_market_receipt_options() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not coalesce(potato_market_private.is_admin(),false) then raise exception 'Admin access required' using errcode='42501'; end if;
  return jsonb_build_object(
    'markets', coalesce((select jsonb_agg(jsonb_build_object('id',customer_id,'label',customer_name) order by customer_name)
      from public.wb_customer where active),'[]'::jsonb),
    'crops', coalesce((select jsonb_agg(jsonb_build_object('id',crop_id,'label',crop_name) order by crop_name)
      from public.crop where active and not_crop is not true),'[]'::jsonb));
end $$;

create function public.cash_book_market_receipt(p_payload jsonb,p_operation uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid(); acct cash_book.account; customer public.wb_customer;
  posted_entry cash_book.entry; prior cash_book.payment_operation; result jsonb;
  day date := (p_payload->>'date')::date; total numeric := (p_payload->>'amount')::numeric;
  crops jsonb := p_payload->'crops';
begin
  if not coalesce(potato_market_private.is_admin(),false) then raise exception 'Cash Book Admin access required' using errcode='42501'; end if;
  if p_operation is null then raise exception 'Missing receipt operation'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_operation::text,0));
  select * into prior from cash_book.payment_operation where id=p_operation;
  if found then
    if (prior.actor,prior.command,prior.payload) is distinct from (actor,'market_receipt',p_payload)
      then raise exception 'This receipt reference is already in use'; end if;
    return prior.result;
  end if;
  select * into acct from cash_book.account where id=(p_payload->>'account')::uuid and active for share;
  if not found or day is null or day<acct.opening_date then raise exception 'Choose an active cash account and a valid receipt date'; end if;
  select * into customer from public.wb_customer where customer_id=(p_payload->>'market')::bigint and active for share;
  if not found then raise exception 'Choose an active Weighbridge market'; end if;
  if total is null or total<=0 or total>999999999999.99 or total<>round(total,2) then raise exception 'Enter the amount received to two decimal places'; end if;
  if jsonb_typeof(crops) is distinct from 'array' then raise exception 'Choose a crop'; end if;
  if jsonb_array_length(crops)=0 or exists (
    select from jsonb_to_recordset(crops) x(crop_id bigint,amount numeric)
    left join public.crop c using(crop_id)
    where c.active is not true or c.not_crop is true or x.amount is null or x.amount<=0 or x.amount>total or x.amount<>round(x.amount,2)
  ) then raise exception 'Choose active crops and enter positive amounts to two decimal places'; end if;
  if (select count(distinct x.crop_id)<>count(*) or sum(x.amount)<>total from jsonb_to_recordset(crops) x(crop_id bigint,amount numeric))
    then raise exception 'Use each crop once and allocate the full receipt amount'; end if;
  insert into cash_book.entry(id,kind,currency,account_id,amount,entry_date,value_date,reference,narrative,counterparty,created_by)
    values(p_operation,'receipt',acct.currency,acct.id,total,day,day,p_operation::text,'Market receipt',customer.customer_name,actor) returning * into posted_entry;
  update cash_book.entry e set reference='MR-'||posted_entry.entry_number,status='confirmed',decided_by=actor,decided_at=now()
    where e.id=posted_entry.id returning * into posted_entry;
  insert into cash_book.market_receipt values(posted_entry.id,customer.customer_id);
  insert into cash_book.market_receipt_crop select posted_entry.id,x.crop_id,x.amount from jsonb_to_recordset(crops) x(crop_id bigint,amount numeric);
  result:=jsonb_build_object('entry',posted_entry.id,'reference',posted_entry.reference,'amount',posted_entry.amount);
  insert into cash_book.payment_operation values(p_operation,actor,'market_receipt',p_payload,result);
  return result;
end $$;

-- Both sides read the same confirmed entry. Its reversal offsets the original on the reversal date.
create view cash_book.market_activity with (security_invoker=true) as
select m.customer_id, c.customer_name as market, l.crop_id, p.crop_name as crop, e.currency,
  e.entry_date, e.id::text as entry_id,e.reference,
  case when e.reversal_of is null then 'Receipt' else 'Receipt reversal' end as kind,
  case when e.reversal_of is null then l.amount else -l.amount end as receipt
from cash_book.market_receipt m join cash_book.market_receipt_crop l using(entry_id)
join public.wb_customer c using(customer_id) join public.crop p using(crop_id)
join cash_book.entry e on coalesce(e.reversal_of,e.id)=m.entry_id and e.status='confirmed';
revoke all on cash_book.market_activity from public,anon,authenticated;

create function public.wb_market_account_rows() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not coalesce(potato_market_private.is_admin(),false) then raise exception 'Admin access required' using errcode='42501'; end if;
  return (select coalesce(jsonb_agg(to_jsonb(ledger) order by entry_date, entry_id,crop_id),'[]'::jsonb) from (
    select a.customer_id,a.market,a.crop_id,a.crop,a.currency,a.entry_date,a.entry_id,a.reference,a.kind,0::numeric as sale,a.receipt
    from cash_book.market_activity a
    union all
    select t.customer_id,t.market_name,p.crop_id,p.crop_name,'USD',t.entry_date,t.entry_id,t.reference,
      case t.entry_type when 'payment' then 'Market payment' when 'presale_divert' then 'Pre-sale adjustment'
        when 'presale_reserve' then 'Pre-sale' else 'Sale' end,
      case when t.entry_type='payment' then 0 else t.signed_amount end,
      case when t.entry_type='payment' then -t.signed_amount else 0 end
    from public.potato_market_transaction_v t cross join public.crop p
    where lower(btrim(p.crop_name))='potatoes' and t.customer_id>0
  ) ledger);
end $$;

-- Keep the existing potato report, dispatch and season data. Add the potato portion of
-- cash receipts only in its reporting currency. Cashbook receipts can be reversed only in Cashbook.
alter function public.potato_market_statement_context() set schema potato_market_private;
create function public.potato_market_statement_context() returns jsonb
language plpgsql security definer set search_path='' as $$
declare ctx jsonb; cash_rows jsonb;
begin
  if not coalesce(potato_market_private.is_admin(),false) then raise exception 'Admin access required' using errcode='42501'; end if;
  ctx:=potato_market_private.potato_market_statement_context();
  select coalesce(jsonb_agg(jsonb_build_object('entry_type','payment','entry_id',a.entry_id,'entry_date',a.entry_date,
    'reference',a.reference,'customer_id',a.customer_id,'market_name',a.market,'signed_amount',-a.receipt,'notes',a.kind)
    order by a.entry_date,a.entry_id),'[]'::jsonb) into cash_rows from cash_book.market_activity a
    where lower(btrim(a.crop))='potatoes' and a.currency='USD';
  return jsonb_set(ctx,'{transaction_rows}',coalesce(ctx->'transaction_rows','[]'::jsonb)||cash_rows,true);
end $$;

-- A receipt assigned to a market cannot also settle a supplier credit note.
create function cash_book.guard_market_refund() returns trigger language plpgsql set search_path='' as $$
begin
  if exists(select from cash_book.market_receipt where entry_id=new.entry_id) then raise exception 'This receipt already belongs to a Weighbridge market'; end if;
  return new;
end $$;
create trigger guard_market_refund before insert on cash_book.supplier_refund for each row execute function cash_book.guard_market_refund();
revoke all on function potato_market_private.potato_market_statement_context(),cash_book.guard_market_refund() from public,anon,authenticated;
revoke all on function public.wb_market_receipt_options(),public.cash_book_market_receipt(jsonb,uuid),
 public.wb_market_account_rows(),public.potato_market_statement_context() from public,anon;
grant execute on function public.wb_market_receipt_options(),public.cash_book_market_receipt(jsonb,uuid),
 public.wb_market_account_rows(),public.potato_market_statement_context() to authenticated;
