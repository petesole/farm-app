create table cash_book.trip_funding (
 id uuid primary key default gen_random_uuid(), trip_id uuid not null,po_id bigint not null,
 entry_id uuid not null references cash_book.entry(id),amount numeric(16,2) not null check(amount>0),
 unique(trip_id,po_id), foreign key(trip_id,po_id) references buying_desk.trip_payment(trip_id,po_id)
);
alter table cash_book.trip_funding enable row level security;
alter table cash_book.payment_allocation add column trip_funding_id uuid references cash_book.trip_funding(id);
create index trip_cash_source on cash_book.trip_funding(entry_id);
create index trip_cash_order on cash_book.trip_funding(po_id);
create index trip_cash_applied on cash_book.payment_allocation(trip_funding_id) where trip_funding_id is not null;
revoke all on cash_book.trip_funding from public,anon,authenticated;

create or replace view cash_book.linkable_payment with(security_invoker=true) as
select e.id,e.reference,e.entry_date,e.narrative,e.currency,e.counterparty,e.amount,e.account_id,
 q.entry_id is not null quick,e.amount-coalesce(a.total,0)-coalesce(j.total,0)-coalesce(f.total,0) remaining
from cash_book.entry e left join cash_book.quick_payment q on q.entry_id=e.id
left join lateral(select sum(amount) total from cash_book.payment_allocation where entry_id=e.id and trip_funding_id is null) a on true
left join lateral(select sum(amount) total from cash_book.job_expense where entry_id=e.id) j on true
left join lateral(select sum(amount) total from cash_book.trip_funding where entry_id=e.id) f on true
where e.kind='payment' and e.status='confirmed' and e.reversal_of is null
 and not exists(select from cash_book.entry rev where rev.reversal_of=e.id)
 and not exists(select from cash_book.trip_advance where id=e.id)
 and not exists(select from cash_book.labour_payment_source where entry_id=e.id)
 and not exists(select from cash_book.supplier_payment where entry_id=e.id);

-- Attribute receipts only as far as the underlying PO lines establish a value.
create view cash_book.po_document with(security_invoker=true) as
select 'job_note'::text kind,n.receipt::text source,l.order_id po,round(sum(n.available*n.price),2) amount
from buying_desk.unbilled_job_note n join stock_v2.order_line l on l.order_line_id=n.line group by 1,2,3
union all
select 'stock_note',lk.document_id::text,l.order_id,round(sum(lk.qty*coalesce(lk.received_unit_price,l.ordered_unit_price)),2)
from stock_v2.demo_grv_line_link lk join stock_v2.order_line l using(order_line_id) group by 1,2,3
union all
select 'invoice',v.posting_result->>'grv_id',l.order_id,round(sum(r.qty*r.price),2)
from stock_v2.receipt_verification v cross join lateral stock_v2.po_receipt_rows(v.receipt_action,v.payload) r
join stock_v2.order_line l using(order_line_id)
where v.status='posted' and v.posting_result->>'grv_id' is not null group by 1,2,3
union all
select 'invoice',g.grv_id::text,l.order_id,round(sum(m.quantity*m.price),2)
from buying_desk.job_note_match m join stock_v2.accounting_grv_line g on g.id=m.invoice_line_id
join stock_v2.order_line l using(order_line_id) group by 1,2,3
union all
select 'invoice',g.grv_id::text,order_value.order_id,round(sum(m.quantity*g.invoice_unit_price*order_value.share),2)
from stock_v2.accounting_grv_allocation m join stock_v2.accounting_grv_line g on g.id=m.grv_line_id
join stock_v2.document_line dl on dl.line_id=m.receipt_line_id
cross join lateral(select l.order_id,sum(lk.qty)/nullif(sum(sum(lk.qty)) over(),0) share
 from stock_v2.demo_grv_line_link lk join stock_v2.order_line l using(order_line_id)
 where lk.document_id=dl.document_id and l.item_id=dl.item_id group by l.order_id) order_value
group by 1,2,3;

create function cash_book.assign_trip_cash(target_po bigint) returns void language plpgsql security definer set search_path='' as $$
declare f record; doc record; t record; used numeric; capacity numeric; portion numeric; left_to_use numeric;
begin
 for f in select tf.*,e.currency,e.decided_by actor from cash_book.trip_funding tf join cash_book.entry e on e.id=tf.entry_id
    where tf.po_id=target_po order by e.entry_date,tf.id for update of tf loop
   select f.amount-coalesce(sum(amount),0) into left_to_use from cash_book.payment_allocation where trip_funding_id=f.id;
   if left_to_use<=0 then continue;end if;
   for doc in select d.kind,d.source,max(d.amount) maximum from cash_book.po_document d
       where d.po=target_po group by d.kind,d.source order by d.kind,d.source loop
     exit when left_to_use<=0;
     if doc.kind='invoice' then
       perform 1 from stock_v2.accounting_grv where id=doc.source::bigint for update;
       select i.invoice_number reference,i.payment_currency currency,i.available remaining into t from cash_book.verified_invoice_balance i where i.id=doc.source::bigint;
     else
       select reference,currency,remaining into t from cash_book.open_note n where (n.kind,n.source)=(doc.kind,doc.source);
     end if;
     if not found or t.remaining<=0 or (t.currency is not null and t.currency<>f.currency) then continue;end if;
     select coalesce(sum(a.amount),0) into used from cash_book.payment_allocation a join cash_book.trip_funding tf on tf.id=a.trip_funding_id and tf.po_id=target_po
       where case doc.kind when 'invoice' then a.invoice_id::text when 'job_note' then a.job_note::text else a.stock_note::text end=doc.source;
     if doc.kind='invoice' then
       used:=used+coalesce((select sum(m.amount) from cash_book.note_invoice_application m join cash_book.payment_allocation a on a.id=m.allocation_id
         join cash_book.trip_funding tf on tf.id=a.trip_funding_id where tf.po_id=target_po and m.grv_id=doc.source::bigint),0);
     end if;
     capacity:=doc.maximum-used;
     portion:=least(left_to_use,t.remaining,capacity);
     if portion>0 then
       insert into cash_book.payment_allocation(entry_id,invoice_id,stock_note,job_note,description,amount,actor,trip_funding_id)
       values(f.entry_id,case when doc.kind='invoice' then doc.source::bigint end,case when doc.kind='stock_note' then doc.source::bigint end,
         case when doc.kind='job_note' then doc.source::uuid end,t.reference,portion,f.actor,f.id);
       left_to_use:=left_to_use-portion;
     end if;
   end loop;
 end loop;
end $$;
create function cash_book.match_trip_receipt() returns trigger language plpgsql security definer set search_path='' as $$
declare po bigint; invoice bigint; receipt uuid; document bigint;
begin
 if not exists(select from cash_book.trip_funding) then return null;end if;
 if tg_table_name='receipt_verification' then
   receipt:=new.id; invoice:=nullif(new.posting_result->>'grv_id','')::bigint;
   for po in select distinct l.order_id from stock_v2.po_receipt_rows(new.receipt_action,new.payload) r join stock_v2.order_line l using(order_line_id)
     loop perform cash_book.assign_trip_cash(po);end loop;
 elsif tg_table_name='demo_grv_line_link' then
   select order_id into po from stock_v2.order_line where order_line_id=new.order_line_id;perform cash_book.assign_trip_cash(po);
 else
   if tg_table_name='job_note_match' then select grv_id into invoice from stock_v2.accounting_grv_line where id=new.invoice_line_id;
   else select grv_id into invoice from stock_v2.accounting_grv_line where id=new.grv_line_id;end if;
 end if;
 if invoice is not null then
   for po in select distinct d.po from cash_book.po_document d where d.kind='invoice' and d.source=invoice::text
     loop perform cash_book.assign_trip_cash(po);end loop;
 end if;
 return null;
end $$;
create constraint trigger trip_cash_verified after update of status on stock_v2.receipt_verification deferrable initially deferred
 for each row when(new.status='posted') execute function cash_book.match_trip_receipt();
create constraint trigger trip_cash_stock after insert on stock_v2.demo_grv_line_link deferrable initially deferred for each row execute function cash_book.match_trip_receipt();
create constraint trigger trip_cash_job_invoice after insert on buying_desk.job_note_match deferrable initially deferred for each row execute function cash_book.match_trip_receipt();
create constraint trigger trip_cash_stock_invoice after insert on stock_v2.accounting_grv_allocation deferrable initially deferred for each row execute function cash_book.match_trip_receipt();

create function public.cash_book_trip(p_command text,p_payload jsonb default '{}',p_operation uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); trip uuid:=(p_payload->>'trip')::uuid; day date:=(p_payload->>'cash_date')::date;
 x jsonb; adv record; topic record; e cash_book.entry; usable cash_book.linkable_payment; op cash_book.payment_operation;
 cash numeric; spent numeric; refund numeric; returned uuid; result jsonb; cash_entry uuid; funding text; entered jsonb; code text;
begin
 if actor is null or not exists(select from public.app_user_role where user_id=actor and lower(role_name)='admin') then raise exception 'Cash Book Admin access required' using errcode='42501';end if;
 if p_command='funds' then
   return jsonb_build_object('accounts',coalesce((select jsonb_agg(jsonb_build_object('id',id,'label',name||' · '||currency) order by name) from cash_book.account where active),'[]'),
    'advances',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'label',e.reference||' · '||e.currency||' '||a.amount,'amount',a.amount,'currency',e.currency))
      from cash_book.trip_advance a join cash_book.entry e on e.id=a.id where a.trip_id=trip and not exists(select from cash_book.trip_settlement s where s.advance_id=a.id)),'[]'),
    'payments',coalesce((select jsonb_agg(to_jsonb(p) order by p.entry_date desc) from cash_book.linkable_payment p where p.remaining>0),'[]'));
 end if;
 if p_command is distinct from 'return' or p_operation is null then raise exception 'Unknown trip cash command';end if;
 perform pg_advisory_xact_lock(hashtextextended(p_operation::text,0));
 select * into op from cash_book.payment_operation where id=p_operation;
 if found then
   if (op.command,op.payload,op.actor) is distinct from ('trip',p_payload,actor) then raise exception 'This trip save reference is in use';end if;
   return op.result;
 end if;
 perform pg_advisory_xact_lock(hashtext('stock_v2_inventory_posting'));
 perform 1 from stock_v2.town_trip where id=trip and finalised_at is null for update;
 if not found then raise exception 'Trip already closed';end if;
 result:=public.jspl_buying_desk('return_trip',p_payload,p_operation);
 for x in select value from jsonb_array_elements(p_payload->'payments') loop
   cash:=(x->>'cash')::numeric;
   if cash is null or cash<0 or cash<>round(cash,2) or cash>(x->>'amount')::numeric then raise exception 'Enter the cash portion of each payment';end if;
   if cash=0 then continue;end if;
   if day is null then raise exception 'Enter the actual cash payment date';end if;
   select h.order_id,h.order_number,h.supplier_name,t.trip_number into strict topic from stock_v2.order_header h cross join stock_v2.town_trip t where h.order_id=(x->>'po')::bigint and t.id=trip;
   funding:=x->>'funding';code:='TL-'||topic.trip_number||' / '||topic.order_number;
   if funding='account' then
     entered:=public.cash_book_reconcile('post',jsonb_build_object('kind','payment','amount',cash,'account',x->>'fund_id','date',day,
       'reference',code,'description','Town trip payment · '||code,'payee',topic.supplier_name),gen_random_uuid());
     cash_entry:=(entered->>'entry')::uuid;
   else
     cash_entry:=(x->>'fund_id')::uuid;
     select * into strict e from cash_book.entry where id=cash_entry for update;
     if e.entry_date>day then raise exception 'Cash source is dated after the trip payment';end if;
     if funding='payment' then
       select * into usable from cash_book.linkable_payment where id=cash_entry;
       if not found or usable.remaining<cash or (not usable.quick and lower(usable.counterparty)<>lower(topic.supplier_name)) then raise exception 'Existing payment is unavailable or insufficient for this supplier';end if;
     elsif funding='advance' then
       if not exists(select from cash_book.trip_advance a where a.id=cash_entry and a.trip_id=trip and not exists(select from cash_book.trip_settlement s where s.advance_id=a.id)
         and a.amount>=cash+coalesce((select sum(f.amount) from cash_book.trip_funding f where f.entry_id=a.id),0)) then raise exception 'Trip advance is unavailable or insufficient';end if;
     else raise exception 'Choose the cash source for this PO';end if;
   end if;
   insert into cash_book.trip_funding(trip_id,po_id,entry_id,amount) values(trip,topic.order_id,cash_entry,cash);
 end loop;
 for adv in select ta.*,e.currency,e.counterparty,e.entry_date,e.entry_number from cash_book.trip_advance ta join cash_book.entry e on e.id=ta.id
   where ta.trip_id=trip and not exists(select from cash_book.trip_settlement s where s.advance_id=ta.id) order by ta.id for update of ta loop
   select coalesce(sum(f.amount),0) into spent from cash_book.trip_funding f where f.entry_id=adv.id;
   select z into entered from jsonb_array_elements(p_payload->'returns') z where z->>'advance'=adv.id::text;
   refund:=(entered->>'amount')::numeric;
   if refund is null or day is null or day<adv.entry_date or refund<>adv.amount-spent then raise exception 'Confirm the actual cash returned against each advance';end if;
   returned:=null;
   if refund>0 then
     returned:=gen_random_uuid();
     insert into cash_book.entry(id,kind,currency,account_id,amount,entry_date,value_date,reference,narrative,counterparty,status,created_by,decided_by,decided_at)
     values(returned,'receipt',adv.currency,adv.account_id,refund,day,day,'TRIP-RET-'||adv.entry_number,'Unused town trip cash returned',adv.counterparty,'confirmed',actor,actor,now());
   end if;
   insert into cash_book.trip_settlement(advance_id,id,spend,cash_returned,receipt_reference,return_entry_id,settled_date,settled_by)
   values(adv.id,gen_random_uuid(),spent,refund,'Trip return · '||adv.entry_number,returned,day,actor);
 end loop;
 for topic in select f.po_id from cash_book.trip_funding f where f.trip_id=trip loop perform cash_book.assign_trip_cash(topic.po_id);end loop;
 insert into cash_book.payment_operation values(p_operation,actor,'trip',p_payload,result);
 return result;
end $$;
revoke all on cash_book.po_document from public,anon,authenticated;
revoke all on function cash_book.assign_trip_cash(bigint),cash_book.match_trip_receipt(),public.cash_book_trip(text,jsonb,uuid) from public,anon,authenticated;
grant execute on function public.cash_book_trip(text,jsonb,uuid) to authenticated;

-- Trip spend and the PO return share one audit trail, as existing trip advances do.
create function cash_book.guard_trip_cash_reversal() returns trigger language plpgsql set search_path='' as $$
begin
 if exists(select from cash_book.trip_funding where entry_id=new.reversal_of) then
   raise exception 'This payment is recorded against a closed town trip and is locked with that trip.';
 end if;
 return new;
end $$;
revoke all on function cash_book.guard_trip_cash_reversal() from public,anon,authenticated;
create trigger guard_trip_cash_reversal before insert on cash_book.entry for each row
 when (new.reversal_of is not null) execute function cash_book.guard_trip_cash_reversal();
