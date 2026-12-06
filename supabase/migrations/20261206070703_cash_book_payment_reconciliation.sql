-- Post cash once. Reconciliation only applies the amount of an existing payment.
create table cash_book.payment_operation (
  id uuid primary key, actor uuid not null references auth.users(id),
  command text not null, payload jsonb not null, result jsonb not null
);
create table cash_book.quick_payment (
  entry_id uuid primary key references cash_book.entry(id)
);
create table cash_book.payment_allocation (
  id uuid primary key default gen_random_uuid(), entry_id uuid not null references cash_book.entry(id),
  request_id uuid references public.labour_payment_requests(id),
  invoice_id bigint references stock_v2.accounting_grv(id),
  stock_note bigint references stock_v2.document(document_id),
  job_note uuid references stock_v2.receipt_verification(id),
  expense_payee text, description text not null, reference text,
  amount numeric(16,2) not null check(amount>0 and amount <> 'NaN'::numeric),
  actor uuid not null references auth.users(id), linked_at timestamptz not null default now(),
  check(num_nonnulls(request_id,invoice_id,stock_note,job_note,expense_payee)=1),
  check(length(btrim(description)) between 1 and 500)
);
create index payment_allocation_entry on cash_book.payment_allocation(entry_id);
create index payment_allocation_request on cash_book.payment_allocation(request_id) where request_id is not null;
create index payment_allocation_invoice on cash_book.payment_allocation(invoice_id) where invoice_id is not null;
create index payment_allocation_stock_note on cash_book.payment_allocation(stock_note) where stock_note is not null;
create index payment_allocation_job_note on cash_book.payment_allocation(job_note) where job_note is not null;
alter table cash_book.payment_operation enable row level security;
alter table cash_book.quick_payment enable row level security;
alter table cash_book.payment_allocation enable row level security;

create view cash_book.applied_payment with(security_invoker=true) as
select a.*, e.reference payment_reference,e.entry_date,e.currency
from cash_book.payment_allocation a join cash_book.entry e on e.id=a.entry_id
where e.status='confirmed' and not exists(select from cash_book.entry rev where rev.reversal_of=e.id);

create view cash_book.request_balance with(security_invoker=true) as
select r.id,r.request_number,r.requested_date,l.work_date,l.total,coalesce(p.paid,0) paid,
  l.total-coalesce(p.paid,0) remaining,p.payment_date,p.refs,
  coalesce(p.history,'[]'::jsonb) history
from public.labour_payment_requests r
join lateral (select round(sum((snapshot->>'total_cost')::numeric),2) total,
  max((snapshot->>'labour_date')::date) work_date from public.labour_payment_lines where request_id=r.id) l on l.total>0
left join cash_book.entry old on old.id=r.cashbook_entry_id
left join lateral (select sum(a.amount) paid,max(a.entry_date) payment_date,
  string_agg(distinct a.payment_reference,', ' order by a.payment_reference) refs,
  jsonb_agg(jsonb_build_object('date',a.entry_date,'reference',a.payment_reference,'amount',a.amount)
    order by a.entry_date,a.linked_at) history
  from cash_book.applied_payment a where a.request_id=r.id) p on true
where r.submitted_at is not null and (old.id is null or old.status='voided'
  or exists(select from cash_book.entry rev where rev.reversal_of=old.id));

-- Older clients may still offer the legacy full-request draft. Prevent a second payment.
create function cash_book.protect_request_links() returns trigger language plpgsql set search_path='' as $$
begin
 if new.cashbook_entry_id is not null and new.cashbook_entry_id is distinct from old.cashbook_entry_id
   and exists(select from cash_book.applied_payment where request_id=new.id) then
   raise exception 'This request already has cash linked. Open Labour Payments in Cash Book to pay the balance.';
 end if;
 return new;
end $$;
create trigger protect_request_links before update of cashbook_entry_id on public.labour_payment_requests
for each row execute function cash_book.protect_request_links();

create view cash_book.linkable_payment with(security_invoker=true) as
select e.id,e.reference,e.entry_date,e.narrative,e.currency,e.counterparty,e.amount,e.account_id,
 q.entry_id is not null quick,e.amount-coalesce(a.total,0)-coalesce(j.total,0) remaining
from cash_book.entry e left join cash_book.quick_payment q on q.entry_id=e.id
left join lateral(select sum(amount) total from cash_book.payment_allocation where entry_id=e.id) a on true
left join lateral(select sum(amount) total from cash_book.job_expense where entry_id=e.id) j on true
where e.kind='payment' and e.status='confirmed' and e.reversal_of is null
 and not exists(select from cash_book.entry rev where rev.reversal_of=e.id)
 and not exists(select from cash_book.trip_advance where id=e.id)
 and not exists(select from cash_book.labour_payment_source where entry_id=e.id)
 and not exists(select from cash_book.supplier_payment where entry_id=e.id);

-- Invoices can follow payment against a signed delivery note. Distribute the paid
-- amount over each matched invoice's share, in matching order, once per note.
create view cash_book.note_invoice_value with(security_invoker=true) as
select 'stock_note'::text kind,dl.document_id::text source,gl.grv_id,round(sum(m.quantity*gl.invoice_unit_price),2) amount
from stock_v2.accounting_grv_allocation m join stock_v2.document_line dl on dl.line_id=m.receipt_line_id
join stock_v2.accounting_grv_line gl on gl.id=m.grv_line_id group by dl.document_id,gl.grv_id
union all
select 'job_note',m.receipt_id::text,gl.grv_id,round(sum(m.quantity*m.price),2)
from buying_desk.job_note_match m join stock_v2.accounting_grv_line gl on gl.id=m.invoice_line_id group by m.receipt_id,gl.grv_id;

create table cash_book.note_invoice_application (
 allocation_id uuid not null references cash_book.payment_allocation(id),grv_id bigint not null references stock_v2.accounting_grv(id),
 amount numeric(16,2) not null check(amount>0),primary key(allocation_id,grv_id)
);
alter table cash_book.note_invoice_application enable row level security;
revoke all on cash_book.note_invoice_application from public,anon,authenticated;
create index note_invoice_application_grv on cash_book.note_invoice_application(grv_id);
create view cash_book.note_invoice_cash with(security_invoker=true) as
select case when a.stock_note is not null then 'stock_note' else 'job_note' end kind,
 coalesce(a.stock_note::text,a.job_note::text) source,m.grv_id,a.currency,m.amount,a.entry_date,a.payment_reference
from cash_book.note_invoice_application m join cash_book.applied_payment a on a.id=m.allocation_id;

create view cash_book.invoice_before_reconciliation with(security_invoker=true) as
 SELECT g.id,
    g.invoice_number,
    g.invoice_date,
    g.supplier_name,
    gross.amount AS invoice_amount,
    replace(owner.owner_code, 'TEST_'::text, ''::text) AS owner_code,
    linked.credit_id AS linked_credit_id,
    COALESCE(credit.amount, 0::numeric) AS credited,
    COALESCE(paid.amount, 0::numeric) + COALESCE(trip_paid.amount, 0::numeric) AS paid,
    COALESCE(draft.amount, 0::numeric) AS drafted,
    gross.amount - COALESCE(paid.amount, 0::numeric) - COALESCE(draft.amount, 0::numeric) - COALESCE(trip_paid.amount, 0::numeric) - COALESCE(credit.amount, 0::numeric) AS available,
    COALESCE(paid.currency, draft.currency, trip_paid.currency, credit.currency) AS payment_currency,
    receipt.town_trip_id
   FROM stock_v2.accounting_grv g
     JOIN stock_v2.owner owner USING (owner_id)
     LEFT JOIN stock_v2.grv_credit_link linked ON linked.grv_id = g.id
     JOIN LATERAL (
       select r.town_trip_id from stock_v2.receipt_verification r where r.status='posted'
       and r.receipt_action in ('combined_grv','job_delivery') and r.posting_result->>'grv_id'=g.id::text
       union all
       select r.town_trip_id from cash_book.note_invoice_value n
       left join stock_v2.receipt_verification r on n.kind='job_note' and r.id::text=n.source
       where n.grv_id=g.id
       limit 1) receipt on true
     JOIN LATERAL ( SELECT round(sum(l.invoice_quantity * l.invoice_unit_price), 2) AS amount
           FROM stock_v2.accounting_grv_line l
          WHERE l.grv_id = g.id) gross ON gross.amount > 0::numeric
     LEFT JOIN LATERAL ( SELECT sum(e.amount) AS amount,
            min(e.currency) AS currency
           FROM cash_book.supplier_payment p
             JOIN cash_book.entry e ON e.id = p.entry_id
          WHERE p.grv_id = g.id AND e.status = 'confirmed'::text AND NOT (EXISTS ( SELECT 1
                   FROM cash_book.entry r
                  WHERE r.reversal_of = e.id))) paid ON true
     LEFT JOIN LATERAL ( SELECT sum(e.amount) AS amount,
            min(e.currency) AS currency
           FROM cash_book.supplier_payment p
             JOIN cash_book.entry e ON e.id = p.entry_id
          WHERE p.grv_id = g.id AND e.status = 'draft'::text) draft ON true
     LEFT JOIN LATERAL ( SELECT sum(p.amount) AS amount,
            min(e.currency) AS currency
           FROM cash_book.trip_invoice_payment p
             JOIN cash_book.entry e ON e.id = p.advance_id
          WHERE p.grv_id = g.id) trip_paid ON true
     LEFT JOIN LATERAL ( SELECT sum(a.amount) AS amount,
            min(a.currency) AS currency
           FROM cash_book.supplier_credit_application a
          WHERE a.grv_id = g.id) credit ON true
  WHERE g.status = 'matched'::text;
create or replace view cash_book.verified_invoice_balance as
select v.id,v.invoice_number,v.invoice_date,v.supplier_name,v.invoice_amount,v.owner_code,v.linked_credit_id,
 v.credited,v.paid+coalesce(a.amount,0) paid,v.drafted,v.available-coalesce(a.amount,0) available,
 coalesce(v.payment_currency,a.currency) payment_currency,v.town_trip_id
from cash_book.invoice_before_reconciliation v left join lateral (
 select sum(pay.amount) amount,min(pay.currency) currency from (
   select amount,currency from cash_book.applied_payment where invoice_id=v.id
   union all select amount,currency from cash_book.note_invoice_cash where grv_id=v.id
 ) pay
) a on true;

-- Run when the receiving transaction finishes, after invoice quantities and its status are final.
create function cash_book.carry_note_cash() returns trigger language plpgsql security definer set search_path='' as $$
declare invoice bigint; share record; pay record; capacity numeric; applied numeric; use_amount numeric; balance cash_book.verified_invoice_balance;
begin
 if tg_table_name='job_note_match' then select grv_id into invoice from stock_v2.accounting_grv_line where id=new.invoice_line_id;
 elsif tg_table_name='accounting_grv_allocation' then select grv_id into invoice from stock_v2.accounting_grv_line where id=new.grv_line_id;
 else invoice:=new.id;end if;
 perform 1 from stock_v2.accounting_grv where id=invoice and status='matched' for update;
 if not found then return null;end if;
 for share in select * from cash_book.note_invoice_value where grv_id=invoice order by kind,source loop
   select share.amount-coalesce(sum(amount),0) into capacity from cash_book.note_invoice_cash
     where grv_id=invoice and kind=share.kind and source=share.source;
   for pay in select a.* from cash_book.applied_payment a
     where (share.kind='stock_note' and a.stock_note::text=share.source) or (share.kind='job_note' and a.job_note::text=share.source)
     order by a.linked_at,a.id loop
     exit when capacity<=0;
     perform 1 from cash_book.payment_allocation where id=pay.id for update;
     select coalesce(sum(amount),0) into applied from cash_book.note_invoice_application where allocation_id=pay.id;
     select * into balance from cash_book.verified_invoice_balance where id=invoice;
     if not found or (balance.payment_currency is not null and balance.payment_currency<>pay.currency) then continue;end if;
     use_amount:=least(capacity,pay.amount-applied,balance.available);
     if use_amount>0 then
       insert into cash_book.note_invoice_application values(pay.id,invoice,use_amount)
       on conflict(allocation_id,grv_id) do update set amount=cash_book.note_invoice_application.amount+excluded.amount;
       capacity:=capacity-use_amount;
     end if;
   end loop;
 end loop;
 return null;
end $$;
revoke all on function cash_book.carry_note_cash() from public,anon,authenticated;
create constraint trigger carry_job_note_cash after insert on buying_desk.job_note_match
 deferrable initially deferred for each row execute function cash_book.carry_note_cash();
create constraint trigger carry_stock_note_cash after insert on stock_v2.accounting_grv_allocation
 deferrable initially deferred for each row execute function cash_book.carry_note_cash();
create constraint trigger carry_matched_note_cash after update of status on stock_v2.accounting_grv
 deferrable initially deferred for each row when (new.status='matched') execute function cash_book.carry_note_cash();

create view cash_book.open_note with(security_invoker=true) as
with lines as (
 select 'job_note'::text kind,n.receipt::text source,n.note reference,n.supplier,n.received::date date,
   n.available*n.price amount from buying_desk.unbilled_job_note n
 union all
 select 'stock_note',d.document_id::text,g.delivery_note,g.supplier_name,d.document_date,
   greatest(stock_v2.workflow_physical_quantity(dl.line_id)-coalesce((select sum(a.quantity) from stock_v2.accounting_grv_allocation a where a.receipt_line_id=dl.line_id),0),0)
     *coalesce(lp.provisional_unit_cost,price.received,price.ordered)
 from stock_v2.document d join stock_v2.grv_detail g using(document_id) join stock_v2.document_line dl using(document_id)
 left join stock_v2.grv_line_price lp on lp.line_id=dl.line_id
 left join lateral(select max(link.received_unit_price) received,max(ol.ordered_unit_price) ordered
   from stock_v2.demo_grv_line_link link join stock_v2.order_line ol on ol.order_line_id=link.order_line_id
   where link.document_id=d.document_id and ol.item_id=dl.item_id) price on true
 where d.document_type='grv' and d.status='posted' and nullif(btrim(g.delivery_note),'') is not null
   and g.price_status='pending'
), notes as (
 select kind,source,reference,supplier,date,round(sum(amount),2) total from lines group by 1,2,3,4,5 having sum(amount)>0
)
select n.*,p.currency,n.total-coalesce(p.amount,0)+coalesce(i.amount,0) remaining
from notes n left join lateral (select sum(a.amount) amount,min(a.currency) currency from cash_book.applied_payment a
  where (n.kind='stock_note' and a.stock_note::text=n.source) or (n.kind='job_note' and a.job_note::text=n.source)) p on true
left join lateral(select sum(a.amount) amount from cash_book.note_invoice_cash a where a.kind=n.kind and a.source=n.source) i on true;

create view cash_book.payment_target with(security_invoker=true) as
select 'labour'::text kind,r.id::text source,'Labour request '||r.request_number reference,
  'Labour'::text party,r.work_date date,'USD'::text currency,r.total,r.remaining,r.history
from cash_book.request_balance r
union all
select 'invoice',i.id::text,i.invoice_number,i.supplier_name,i.invoice_date,i.payment_currency,i.invoice_amount,i.available,
 coalesce((select jsonb_agg(jsonb_build_object('date',a.entry_date,'reference',a.payment_reference,'amount',a.amount)
 order by a.entry_date,a.linked_at) from (select entry_date,payment_reference,amount,linked_at from cash_book.applied_payment where invoice_id=i.id
 union all select entry_date,payment_reference,amount,null::timestamptz from cash_book.note_invoice_cash where grv_id=i.id) a),'[]'::jsonb)
from cash_book.supplier_invoice_balance i
union all
select n.kind,n.source,n.reference,n.supplier,n.date,n.currency,n.total,n.remaining,
 coalesce((select jsonb_agg(jsonb_build_object('date',a.entry_date,'reference',a.payment_reference,'amount',a.amount)
 order by a.entry_date,a.linked_at) from cash_book.applied_payment a where
 (n.kind='stock_note' and a.stock_note::text=n.source) or (n.kind='job_note' and a.job_note::text=n.source)),'[]'::jsonb)
from cash_book.open_note n;

create function public.cash_book_reconcile(p_command text,p_payload jsonb default '{}',p_operation uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
 actor uuid:=auth.uid(); prior cash_book.payment_operation; acct cash_book.account; e cash_book.entry;
 target cash_book.payment_target; payment cash_book.linkable_payment; item jsonb; res jsonb;
 target_kind text:=p_payload->>'target_kind'; target_source text:=p_payload->>'source'; ref text:=nullif(btrim(p_payload->>'reference'),'');
 descr text:=nullif(btrim(p_payload->>'description'),''); party text:=nullif(btrim(p_payload->>'payee'),'');
 amt numeric; day date; is_new boolean; entry_kind text;
begin
 if actor is null or not exists(select from public.app_user_role where user_id=actor and lower(role_name)='admin') then
   raise exception 'Cash Book Admin access required' using errcode='42501';
 end if;
 if p_command='snapshot' then
   return jsonb_build_object(
    'payments',coalesce((select jsonb_agg(to_jsonb(p) order by p.entry_date desc,p.reference) from cash_book.linkable_payment p),'[]'),
    'targets',coalesce((select jsonb_agg(to_jsonb(t) order by t.date desc,t.reference) from cash_book.payment_target t),'[]'),
    'links',coalesce((select jsonb_agg(to_jsonb(a)||jsonb_build_object('reversed',exists(select from cash_book.entry v where v.reversal_of=a.entry_id)) order by a.linked_at)
       from cash_book.payment_allocation a),'[]'));
 end if;
 if p_operation is null or p_command is null or p_command not in ('quick','post','link','pay') then raise exception 'Unknown cash operation'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_operation::text,0));
 select * into prior from cash_book.payment_operation where id=p_operation;
 if found then
   if (prior.actor,prior.command,prior.payload) is distinct from (actor,p_command,p_payload) then raise exception 'This save reference is already in use'; end if;
   return prior.result;
 end if;
 amt:=(p_payload->>'amount')::numeric;
 if amt is null or amt<=0 or amt>999999999999.99 or amt<>round(amt,2) then raise exception 'Enter a positive amount with at most two decimal places'; end if;
 if p_command in ('link','pay') then
   if target_kind='labour' then
     perform 1 from public.labour_payment_requests where id=target_source::uuid for update;
   elsif target_kind='invoice' then
     perform pg_advisory_xact_lock(hashtext('stock_v2_inventory_posting'));
     perform 1 from stock_v2.accounting_grv where id=target_source::bigint for update;
   elsif target_kind in ('stock_note','job_note') then
     perform pg_advisory_xact_lock(hashtext('stock_v2_inventory_posting'));
     if target_kind='stock_note' then perform 1 from stock_v2.document where document_id=target_source::bigint for update;
     else perform 1 from stock_v2.receipt_verification where id=target_source::uuid for update; end if;
   elsif target_kind is distinct from 'expense' then raise exception 'Select a submitted request, invoice, delivery note or expense';
   end if;
   if target_kind<>'expense' then
     select * into target from cash_book.payment_target t where t.kind=target_kind and t.source=target_source;
     if not found or amt>target.remaining then raise exception 'The amount exceeds the outstanding balance. Refresh and review.'; end if;
     if target_kind='labour' and exists(select from public.labour_payment_lines l left join labour_payments.report_rows rr
       on rr.source_type=l.source_type and rr.source_id=l.source_id::text
       where l.request_id=target_source::uuid and rr.total_cost is distinct from (l.snapshot->>'total_cost')::numeric) then
        raise exception 'A Labour cost changed after submission. Review the request before payment.';
     end if;
     descr:=target.reference;
     if target_kind<>'labour' then party:=target.party;end if;
   elsif party is null or descr is null then raise exception 'Enter the expense payee and description';
   end if;
 end if;
 is_new:=p_command<>'link';
 if is_new then
   day:=(p_payload->>'date')::date;
   select * into acct from cash_book.account where id=(p_payload->>'account')::uuid and active for update;
   if not found or day is null or day<acct.opening_date then raise exception 'Choose an active cash account and a valid transaction date'; end if;
   entry_kind:=case when p_command='post' then p_payload->>'kind' else 'payment' end;
   if entry_kind is null or entry_kind not in ('payment','receipt') then raise exception 'Choose Cash In or Cash Out'; end if;
   if entry_kind='payment' and (select balance from cash_book.account_balance where id=acct.id)<amt then raise exception 'Insufficient funds in the selected cash account'; end if;
   if p_command='quick' then party:='Quick Cash'; end if;
   if party is null or descr is null or (p_command='post' and ref is null) then raise exception 'Enter the payee or payer, description and reference'; end if;
   insert into cash_book.entry(id,kind,currency,account_id,amount,entry_date,value_date,reference,narrative,counterparty,created_by)
   values(p_operation,entry_kind,acct.currency,acct.id,amt,day,coalesce((p_payload->>'value_date')::date,day),
     coalesce(ref,'Pending reference'),descr,party,actor) returning * into e;
   if p_command='quick' then insert into cash_book.quick_payment values(e.id); end if;
   if p_command='post' and jsonb_array_length(coalesce(p_payload->'expenses','[]'))>0 then
     for item in select value from jsonb_array_elements(p_payload->'expenses') loop
       insert into cash_book.job_expense(entry_id,part_id,amount) values(e.id,(item->>'part_id')::bigint,(item->>'amount')::numeric);
     end loop;
   end if;
   update cash_book.entry set reference=coalesce(ref,case when p_command='quick' then 'QC-' else 'CB-' end||e.entry_number),
     status='confirmed',decided_by=actor,decided_at=now() where id=e.id returning * into e;
 else
   select * into strict e from cash_book.entry where id=(p_payload->>'entry')::uuid for update;
 end if;
 if p_command in ('link','pay') then
   select * into payment from cash_book.linkable_payment where id=e.id;
   if not found or payment.remaining<amt then raise exception 'The selected payment has insufficient unallocated cash'; end if;
   if target.currency is not null and target.currency<>e.currency then raise exception 'Payment currencies must match';end if;
   if target_kind='labour' and e.entry_date<target.date then raise exception 'Payment date precedes the last work day';end if;
   if target_kind in ('invoice','stock_note','job_note') and not payment.quick and lower(e.counterparty)<>lower(target.party) then raise exception 'Select a payment for this supplier'; end if;
   insert into cash_book.payment_allocation(entry_id,request_id,invoice_id,stock_note,job_note,expense_payee,description,reference,amount,actor)
   values(e.id,case when target_kind='labour' then target_source::uuid end,case when target_kind='invoice' then target_source::bigint end,
     case when target_kind='stock_note' then target_source::bigint end,case when target_kind='job_note' then target_source::uuid end,
     case when target_kind='expense' then party end,descr,ref,amt,actor);
 end if;
 res:=jsonb_build_object('entry',e.id,'reference',e.reference,'amount',amt);
 insert into cash_book.payment_operation values(p_operation,actor,p_command,p_payload,res);
 return res;
end $$;
revoke all on cash_book.quick_payment,cash_book.payment_operation,cash_book.payment_allocation,
 cash_book.applied_payment,cash_book.request_balance,cash_book.linkable_payment,cash_book.note_invoice_value,
 cash_book.note_invoice_cash,cash_book.invoice_before_reconciliation,cash_book.open_note,cash_book.payment_target
 from public,anon,authenticated;
revoke all on function cash_book.protect_request_links(),public.cash_book_reconcile(text,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.cash_book_reconcile(text,jsonb,uuid) to authenticated;

-- Use the actual cash date and references in Labour history, including split payments.
CREATE OR REPLACE FUNCTION public.labour_payment_read(p_mode text, p_period text DEFAULT NULL::text, p_week boolean DEFAULT false, p_filters jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  result jsonb;
  actor uuid := auth.uid();
  roles text[] := coalesce(public.my_farm_app_roles(), array[]::text[]);
begin
  if actor is null or not (roles && array['admin','manager','labour']) then
    raise exception 'Labour access required' using errcode = '42501';
  end if;
  if p_mode = 'admin' then
    if not ('admin' = any(roles)) then
      raise exception 'Admin access required' using errcode = '42501';
    end if;
    return jsonb_build_object(
      'requests', coalesce((
        select jsonb_agg(to_jsonb(r) || jsonb_build_object('lines', (
          select jsonb_agg(l.snapshot order by l.snapshot->>'labour_date', l.source_id)
          from public.labour_payment_lines l where l.request_id = r.id
        )) order by r.request_number)
        from public.labour_payment_requests r left join cash_book.entry e on e.id = r.cashbook_entry_id
        where r.submitted_at is not null and (e.status is null or e.status = 'voided') and not exists(select from cash_book.request_balance rb where rb.id=r.id and rb.remaining=0)
      ), '[]'::jsonb),
      'accounts', coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'label', a.name || ' · ' || a.currency) order by a.name)
        from cash_book.account a where a.active and a.currency = 'USD'), '[]'::jsonb));
  end if;
  if p_mode = 'draft' then
    return (
      select to_jsonb(r) || jsonb_build_object('lines', coalesce((
        select jsonb_agg(l.snapshot order by l.snapshot->>'labour_date', l.source_id)
        from public.labour_payment_lines l where l.request_id = r.id
      ), '[]'::jsonb))
      from public.labour_payment_requests r where r.created_by = actor and r.submitted_at is null
    );
  end if;
  if p_mode is null or p_mode not in ('request', 'history') then
    raise exception 'Invalid Labour payment report.';
  end if;

  with matches as (
    select l.*, case when coalesce(pl.refer_historical, false) then 'Refer Historical' else coalesce(rb.refs,e.reference) end as payment_reference,
      coalesce(rb.payment_date,e.entry_date) as payment_date
    from labour_payments.report_rows l
    left join public.labour_payment_lines pl on pl.source_type = l.source_type and pl.source_id = l.source_id::bigint
    left join cash_book.request_balance rb on rb.id=pl.request_id and rb.remaining=0
    left join cash_book.labour_payment_source cp on cp.active and cp.source_type = l.source_type and cp.source_id = l.source_id
    left join cash_book.entry e on e.id = cp.entry_id and e.status = 'confirmed'
    where (
      (p_mode = 'request' and pl.source_id is null and cp.source_id is null and l.total_cost > 0 and l.unit_cost is not null)
      or (p_mode = 'history' and (pl.refer_historical or e.id is not null or rb.id is not null))
    ) and (p_period is null or case when p_week then l.labour_week = p_period else l.labour_date = p_period::date end)
    and (p_filters = '{}'::jsonb or to_jsonb(l) @> p_filters)
  )
  select case when p_period is null and p_filters = '{}'::jsonb then jsonb_build_object(
    'days', coalesce(jsonb_agg(distinct labour_date), '[]'::jsonb),
    'weeks', coalesce(jsonb_agg(distinct labour_week), '[]'::jsonb),
    'historyOptions', case when p_mode = 'history' then jsonb_build_object(
      'season_name', jsonb_agg(distinct season_name), 'farm_name', jsonb_agg(distinct farm_name),
      'crop_name', jsonb_agg(distinct crop_name), 'tracecode_name', jsonb_agg(distinct tracecode_name),
      'company', jsonb_agg(distinct company), 'activity_name', jsonb_agg(distinct activity_name)
    ) end
  ) else jsonb_build_object('rows', coalesce(jsonb_agg(to_jsonb(matches)
    order by labour_date desc, tracecode_name, activity_name, source_type, source_id), '[]'::jsonb)) end
  into result from matches;
  return result;
end;
$function$;
create or replace function public.labour_payment_outstanding()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not (coalesce(public.my_farm_app_roles(), array[]::text[]) && array['admin','manager','labour']) then
    raise exception 'Labour access required' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(to_jsonb(job)
    order by labour_date desc, tracecode_name, activity_name, source_type, source_id), '[]'::jsonb)
    from (
      select r.source_type, r.source_id::text, r.labour_date, r.labour_week,
        (r.labour_date - ((extract(dow from r.labour_date)::int + 1) % 7)) as week_start,
        r.tracecode_id::text, r.tracecode_name, f.field_name, r.activity_id::text, r.activity_name, r.labour_qty, r.kgs, r.unit_cost,
        round(r.total_cost, 2) as total_cost, r.farm_name, r.crop_name, s.season_name,
        case when r.report_farm = 'AgriOrange' then 'AO' else 'JS' end as company,
        case when l.request_id is not null or p.entry_id is not null then 'Requested' else 'Unpaid' end as payment_status
      from public.labour_v2_report_rows r
      join public.tracecode t on t.tracecode_id = r.tracecode_id
      join public.field f on f.field_id = t.field_id
      left join public.season s on s.season_id = t.season_id
      left join public.labour_payment_lines l on l.source_type = r.source_type and l.source_id = r.source_id
      left join cash_book.labour_payment_source p on p.active and p.source_type = r.source_type and p.source_id = r.source_id::text
      left join cash_book.entry e on e.id = p.entry_id
      where r.unit_cost is not null and round(r.total_cost, 2) > 0
        and not exists(select from cash_book.request_balance rb where rb.id=l.request_id and rb.remaining=0)
        and l.refer_historical is not true and e.status is distinct from 'confirmed'
    ) job);
end;
$$;
revoke all on function public.labour_payment_outstanding() from public, anon;
grant execute on function public.labour_payment_outstanding() to authenticated;
