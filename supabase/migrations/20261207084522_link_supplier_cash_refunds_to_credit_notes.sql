-- A refund settles supplier credit with a confirmed cash receipt. Reversed receipts
-- and corrected links remain in the audit trail and no longer consume the credit.
create table cash_book.supplier_refund (
  id uuid primary key, credit_id bigint not null references stock_v2.supplier_credit_note,
  entry_id uuid not null references cash_book.entry, amount numeric(16,2) not null check(amount>0 and amount<>'NaN'::numeric),
  linked_by uuid not null references auth.users, linked_at timestamptz not null default now(),
  removed_by uuid references auth.users, removed_at timestamptz, removal_reason text,
  check(num_nonnulls(removed_by,removed_at,removal_reason) in (0,3))
);
create index supplier_refund_credit on cash_book.supplier_refund(credit_id);
create index supplier_refund_entry on cash_book.supplier_refund(entry_id);
alter table cash_book.supplier_refund enable row level security;

create view cash_book.supplier_refund_history as
select r.id,r.credit_id,r.entry_id,e.entry_number,e.entry_date,e.currency,r.amount,n.credit_note_number,
  n.owner_code,n.supplier_name,r.removal_reason,
  case when r.removed_at is not null then 'Unlinked' when v.id is not null then 'Reversed' else 'Linked' end as status
from cash_book.supplier_refund r join cash_book.entry e on e.id=r.entry_id
join stock_v2.supplier_credit_note n using(credit_id)
left join cash_book.entry v on v.reversal_of=e.id and v.status='confirmed';

create or replace view cash_book.supplier_credit_balance as
select c.credit_id,c.supplier_name,c.owner_code,c.credit_note_number,c.credit_note_date,
  round(c.total_amount,2)-coalesce(a.used,0) as remaining,a.currency
from stock_v2.supplier_credit_note c left join (
  select credit_id,sum(amount) used,min(currency) currency from (
    select credit_id,amount,currency from cash_book.supplier_credit_application
    union all
    select credit_id,amount,currency from cash_book.supplier_refund_history where status='Linked'
  ) uses group by credit_id
) a using(credit_id) where c.status='posted';

-- The invoice application may originate in an older Cash Book client. Validate
-- both uses under the same credit lock regardless of which screen started them.
create function cash_book.check_credit_use() returns trigger language plpgsql set search_path='' as $$
declare credit cash_book.supplier_credit_balance; use_currency text;
begin
  perform 1 from stock_v2.supplier_credit_note where credit_id=new.credit_id for update;
  select * into credit from cash_book.supplier_credit_balance where credit_id=new.credit_id;
  if credit.remaining is null or new.amount>credit.remaining then raise exception 'Amount exceeds the unused supplier credit. Refresh and review.';end if;
  if tg_table_name='supplier_refund' then
    select currency into strict use_currency from cash_book.entry where id=new.entry_id;
  else use_currency:=new.currency;end if;
  if credit.currency is not null and credit.currency<>use_currency then raise exception 'The refund and invoice applications must use the same credit currency';end if;
  return new;
end $$;
create trigger check_supplier_credit_use before insert on cash_book.supplier_credit_application
for each row execute function cash_book.check_credit_use();
create trigger check_supplier_refund_use before insert on cash_book.supplier_refund
for each row execute function cash_book.check_credit_use();

create function cash_book.record_supplier_refund(actor uuid,cmd text,p jsonb,op uuid) returns jsonb
language plpgsql set search_path='' as $$
declare
  credit cash_book.supplier_credit_balance; receipt cash_book.entry; account cash_book.account;
  allocation cash_book.supplier_refund; amt numeric; day date; free_amount numeric;
begin
  perform pg_advisory_xact_lock(hashtext('stock_v2_inventory_posting'));
  if cmd='unlink_refund' then
    select * into strict allocation from cash_book.supplier_refund where id=(p->>'link')::uuid for update;
    if allocation.removed_at is not null then raise exception 'Refund already unlinked';end if;
    if nullif(btrim(p->>'reason'),'') is null then raise exception 'Enter a reason to remove the refund link';end if;
    select * into strict receipt from cash_book.entry where id=allocation.entry_id for update;
    update cash_book.supplier_refund set removed_by=actor,removed_at=now(),removal_reason=btrim(p->>'reason') where id=allocation.id;
    amt:=allocation.amount;
  else
    perform 1 from stock_v2.supplier_credit_note where credit_id=(p->>'credit')::bigint for update;
    select * into credit from cash_book.supplier_credit_balance where credit_id=(p->>'credit')::bigint;
    amt:=(p->>'amount')::numeric;
    if amt is null or amt not between 0.01 and 999999999999.99 or amt<>round(amt,2) then raise exception 'Enter a positive refund amount with at most two decimal places';end if;
    if credit.remaining is null or amt>credit.remaining then raise exception 'Amount exceeds the unused supplier credit. Refresh and review.';end if;
    if cmd='refund' then
      select * into account from cash_book.account where id=(p->>'account')::uuid and active for update;
      day:=(p->>'date')::date;
      if not found or day is null or day<account.opening_date then raise exception 'Choose an active cash account and a valid receipt date';end if;
      insert into cash_book.entry(id,kind,status,currency,account_id,amount,entry_date,value_date,reference,narrative,counterparty,created_by,decided_by,decided_at)
      values(op,'receipt','confirmed',account.currency,account.id,amt,day,day,
        coalesce(nullif(btrim(p->>'reference'),''),left(credit.credit_note_number,120)),
        left('Supplier refund · '||credit.credit_note_number,500),credit.supplier_name,actor,actor,now()) returning * into receipt;
    elsif cmd='link_refund' then
      select * into receipt from cash_book.entry where id=(p->>'entry')::uuid for update;
      if receipt.kind is distinct from 'receipt' or receipt.status<>'confirmed' or receipt.reversal_of is not null
        or exists(select from cash_book.entry where reversal_of=receipt.id and status='confirmed')
        or exists(select from cash_book.trip_settlement where return_entry_id=receipt.id)
        or lower(btrim(receipt.counterparty))<>lower(btrim(credit.supplier_name))
        then raise exception 'Choose a confirmed Cash In receipt from this supplier';end if;
      if exists(select from cash_book.supplier_refund_history where entry_id=receipt.id and status='Linked' and owner_code is distinct from credit.owner_code)
        then raise exception 'This receipt is already linked to another stock owner';end if;
      select receipt.amount-coalesce(sum(amount),0) into free_amount from cash_book.supplier_refund_history where entry_id=receipt.id and status='Linked';
      if amt>free_amount then raise exception 'Amount exceeds the unmatched Cash In receipt';end if;
    else raise exception 'Unknown supplier refund action'; end if;
    insert into cash_book.supplier_refund(id,credit_id,entry_id,amount,linked_by) values(op,credit.credit_id,receipt.id,amt,actor);
  end if;
  return jsonb_build_object('entry',receipt.id,'reference',receipt.reference,'amount',amt);
end $$;

create function cash_book.refund_snapshot() returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object(
  'credits',coalesce((select jsonb_agg(to_jsonb(b)||jsonb_build_object('credit_id',b.credit_id::text)
    order by b.supplier_name,b.credit_note_date desc,b.credit_note_number) from cash_book.supplier_credit_balance b where remaining>0),'[]'),
  'refunds',coalesce((select jsonb_agg(to_jsonb(h)||jsonb_build_object('credit_id',h.credit_id::text)
    order by h.entry_date desc,h.entry_number desc) from cash_book.supplier_refund_history h),'[]'));
$$;
create function cash_book.credit_settlement(note bigint) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('number',b.credit_note_number,'supplier',b.supplier_name,'owner',b.owner_code,'date',b.credit_note_date,
    'total',n.total_amount,'invoiced',coalesce((select sum(amount) from cash_book.supplier_credit_application where credit_id=note),0),
    'remaining',b.remaining,'currency',b.currency,'receipts',coalesce((
   select jsonb_agg(jsonb_build_object('number',entry_number,'date',entry_date,'amount',amount,'currency',currency,'status',status)
     order by entry_date desc,entry_number desc) from cash_book.supplier_refund_history where credit_id=note),'[]'))
 from cash_book.supplier_credit_balance b join stock_v2.supplier_credit_note n using(credit_id) where b.credit_id=note;
$$;
revoke all on cash_book.supplier_refund,cash_book.supplier_refund_history from public,anon,authenticated;
revoke all on function cash_book.check_credit_use(),cash_book.record_supplier_refund(uuid,text,jsonb,uuid),
cash_book.refund_snapshot(),cash_book.credit_settlement(bigint) from public,anon,authenticated;

-- Retain the existing admin/role gates and operation journal on these RPCs.
do $migration$
declare
  body text:=pg_get_functiondef('public.cash_book_reconcile(text,jsonb,uuid)'::regprocedure);
  snap text:='return jsonb_build_object(';
  allowed text:='(''quick'',''post'',''link'',''pay'')';
  amount_line text:='amt:=(p_payload->>''amount'')::numeric;';
  command_marker text:='if cmd=''snapshot'' then';
begin
  if strpos(body,snap)=0 or strpos(body,allowed)=0 or strpos(body,amount_line)=0 then raise exception 'Review Cash Book command entry point';end if;
  body:=replace(body,snap,'return cash_book.refund_snapshot()||jsonb_build_object(');
  body:=replace(body,allowed,'(''quick'',''post'',''link'',''pay'',''refund'',''link_refund'',''unlink_refund'')');
  execute replace(body,amount_line,$new$
    if p_command in ('refund','link_refund','unlink_refund') then
      res:=cash_book.record_supplier_refund(actor,p_command,p_payload,p_operation);
      insert into cash_book.payment_operation values(p_operation,actor,p_command,p_payload,res);
      return res;
    end if;
    $new$||amount_line);
  body:=pg_get_functiondef('buying_desk.api(text,jsonb,uuid)'::regprocedure);
  if strpos(body,command_marker)=0 then raise exception 'Review Buying read entry point';end if;
  execute replace(body,command_marker,'if cmd=''credit_settlement'' then return cash_book.credit_settlement((p->>''credit'')::bigint);end if; '||command_marker);
end $migration$;
