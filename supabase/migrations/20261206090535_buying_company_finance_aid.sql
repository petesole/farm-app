alter table buying_desk.bo
 add column finance_aid boolean not null default false,
 add column requisition_no text,
 add constraint finance_aid_book_reference check (requisition_no is null or
   (finance_aid and requisition_no=btrim(requisition_no) and length(requisition_no)>0));

-- Buying commands serialize with PO issue; references are immutable once printed on an issued PO.
create function buying_desk.save_bo_funding(bo_id uuid, details jsonb) returns void
language plpgsql set search_path='' as $$
declare b buying_desk.bo; company_code text; use_aid boolean; ref text;
begin
 select * into strict b from buying_desk.bo where document_id=bo_id for update;
 select payload->>'owner_code' into strict company_code from stock_v2.approval_document where id=bo_id;
 if details is null then
   use_aid:=b.finance_aid; ref:=b.requisition_no;
 else
   if jsonb_typeof(details->'finance_aid') is distinct from 'boolean'
      or coalesce(jsonb_typeof(details->'requisition_no'),'null') not in ('string','null') then
     raise exception 'Choose the order funding and enter the paper number as text';
   end if;
   use_aid:=(details->>'finance_aid')::boolean;
   ref:=nullif(btrim(details->>'requisition_no'),'');
 end if;
 if use_aid and company_code is distinct from 'JS' then raise exception 'Finance Aid is available for HS orders only';end if;
 if ref is not null and not use_aid then raise exception 'A Finance Aid requisition belongs to a Finance Aid BO';end if;
 if (use_aid,ref) is distinct from (b.finance_aid,b.requisition_no) then
   if exists(select from buying_desk.issue_line i where i.bo_id=b.document_id) then
     raise exception 'This BO funding is locked because a PO has been issued';
   end if;
   update buying_desk.bo set finance_aid=use_aid,requisition_no=ref where document_id=b.document_id;
 end if;
end $$;

alter function buying_desk.run(uuid,text,jsonb,uuid) rename to run_before_bo_funding;
create function buying_desk.run(actor uuid, cmd text, p jsonb, op uuid) returns jsonb
language plpgsql set search_path='' as $$
declare result jsonb; d stock_v2.approval_document; b buying_desk.bo; grp jsonb; count_groups int:=0;
 has_aid boolean; all_aid boolean; missing_ref boolean; adm boolean;
begin
 if cmd not in ('direct','submit_jobs','issue_po','bo_funding') then
   return buying_desk.run_before_bo_funding(actor,cmd,p,op);
 end if;
 perform pg_advisory_xact_lock(hashtext('stock_v2_inventory_posting'));
 if cmd='issue_po' then
   select bool_or(f.finance_aid),bool_and(f.finance_aid),bool_or(f.finance_aid and f.requisition_no is null)
   into has_aid,all_aid,missing_ref from jsonb_array_elements(p->'lines') x
   join buying_desk.bo f on f.document_id=(x->>'bo')::uuid;
   if has_aid then
     if not all_aid then raise exception 'Issue Finance Aid and ordinary purchases on separate POs';end if;
     if missing_ref then raise exception 'Enter the paper requisition number on the Finance Aid BO before issuing a PO';end if;
     if p->>'basis' is distinct from 'Account' then raise exception 'Use Account terms for a Finance Aid purchase';end if;
   end if;
   return buying_desk.run_before_bo_funding(actor,cmd,p,op);
 elsif cmd='bo_funding' then
   select * into strict d from stock_v2.approval_document where id=(p->>'id')::uuid for update;
   select * into strict b from buying_desk.bo where document_id=d.id for update;
   adm:=coalesce((stock_v2.workflow_access(actor)->>'is_admin')::boolean,false);
   if not (adm or coalesce(stock_v2.can_buy(actor),false) or
     (b.origin='direct' and coalesce((stock_v2.workflow_access(actor)->>'is_stock')::boolean,false))) then
     raise exception 'Buying access required' using errcode='42501';
   end if;
   if d.status not in ('draft','rejected','pending','approved') or d.version is distinct from (p->>'version')::int
       or jsonb_build_object('finance_aid',b.finance_aid,'requisition_no',b.requisition_no) is distinct from p->'previous' then
     raise exception 'The BO has changed. Reopen it before saving funding';
   end if;
   if d.status='approved' and not adm and (p->'funding'->>'finance_aid')::boolean is distinct from b.finance_aid then
     raise exception 'Admin confirms funding changes on an approved BO' using errcode='42501';
   end if;
   perform buying_desk.save_bo_funding(d.id,p->'funding');
   perform set_config('jspl.buying_desk','command',true);
   update stock_v2.approval_document set version=version+1,updated_by=actor,updated_at=now() where id=d.id;
   return jsonb_build_object('number',d.request_number);
 end if;
 result:=buying_desk.run_before_bo_funding(actor,cmd,p,op);
 if cmd='direct' then
   perform buying_desk.save_bo_funding((result->>'id')::uuid,p->'funding');
 elsif p ? 'funding_groups' then
   if jsonb_typeof(p->'funding_groups') is distinct from 'array' then raise exception 'Review funding for each Buying Order';end if;
   for d in select doc.* from stock_v2.approval_document doc join buying_desk.bo f on f.document_id=doc.id
     where doc.request_number in (select value::bigint from jsonb_array_elements_text(result->'requests')) and doc.created_by=actor loop
     select x into strict grp from jsonb_array_elements(p->'funding_groups') x
       where x->>'owner'=d.payload->>'owner_code' and x->>'supplier_id'=d.payload->'lines'->0->>'supplier_id';
     perform buying_desk.save_bo_funding(d.id,grp->'funding');count_groups:=count_groups+1;
   end loop;
   if count_groups<>jsonb_array_length(p->'funding_groups') then raise exception 'Review the supplier and company on each BO';end if;
 end if;
 return result;
end $$;
revoke all on function buying_desk.save_bo_funding(uuid,jsonb),buying_desk.run(uuid,text,jsonb,uuid) from public,anon,authenticated;

-- Keep the supplier's paper and invoice traceable through their actual receipt/order lines.
create view buying_desk.finance_document_reference with(security_invoker=true) as
with source as (
 select 'stock_note'::text kind,l.document_id::text source,l.order_line_id from stock_v2.demo_grv_line_link l
 union all
 select 'job_note',j.receipt_id::text,j.order_line_id from stock_v2.job_delivery_line j
 union all
 select 'invoice',g.grv_id::text,m.order_line_id from buying_desk.job_note_match m
 join stock_v2.accounting_grv_line g on g.id=m.invoice_line_id
 union all
 select 'invoice',g.grv_id::text,l.order_line_id from stock_v2.accounting_grv_allocation a
 join stock_v2.accounting_grv_line g on g.id=a.grv_line_id join stock_v2.document_line d on d.line_id=a.receipt_line_id
 join stock_v2.demo_grv_line_link l using(document_id) join stock_v2.order_line ol on ol.order_line_id=l.order_line_id and ol.item_id=d.item_id
 union all
 select 'invoice',r.posting_result->>'grv_id',l.order_line_id from stock_v2.receipt_verification r
 cross join lateral stock_v2.po_receipt_rows(r.receipt_action,r.payload) l where r.status='posted' and r.posting_result->>'grv_id' is not null
)
select distinct s.kind,s.source,b.requisition_no from source s join buying_desk.issue_line i using(order_line_id)
join buying_desk.bo b on b.document_id=i.bo_id where b.finance_aid;
revoke all on buying_desk.finance_document_reference from public,anon,authenticated;
create or replace view cash_book.payment_target with(security_invoker=true) as
select t.*,array(select f.requisition_no from buying_desk.finance_document_reference f
  where (f.kind,f.source)=(t.kind,t.source) order by f.requisition_no) as requisitions
from (SELECT 'labour'::text AS kind,
    r.id::text AS source,
    'Labour request '::text || r.request_number AS reference,
    'Labour'::text AS party,
    r.work_date AS date,
    'USD'::text AS currency,
    r.total,
    r.remaining,
    r.history
   FROM cash_book.request_balance r
UNION ALL
 SELECT 'invoice'::text AS kind,
    i.id::text AS source,
    i.invoice_number AS reference,
    i.supplier_name AS party,
    i.invoice_date AS date,
    i.payment_currency AS currency,
    i.invoice_amount AS total,
    i.available AS remaining,
    COALESCE(( SELECT jsonb_agg(jsonb_build_object('date', a.entry_date, 'reference', a.payment_reference, 'amount', a.amount) ORDER BY a.entry_date, a.linked_at) AS jsonb_agg
           FROM ( SELECT applied_payment.entry_date,
                    applied_payment.payment_reference,
                    applied_payment.amount,
                    applied_payment.linked_at
                   FROM cash_book.applied_payment
                  WHERE applied_payment.invoice_id = i.id
                UNION ALL
                 SELECT note_invoice_cash.entry_date,
                    note_invoice_cash.payment_reference,
                    note_invoice_cash.amount,
                    NULL::timestamp with time zone AS timestamptz
                   FROM cash_book.note_invoice_cash
                  WHERE note_invoice_cash.grv_id = i.id) a), '[]'::jsonb) AS history
   FROM cash_book.supplier_invoice_balance i
UNION ALL
 SELECT n.kind,
    n.source,
    n.reference,
    n.supplier AS party,
    n.date,
    n.currency,
    n.total,
    n.remaining,
    COALESCE(( SELECT jsonb_agg(jsonb_build_object('date', a.entry_date, 'reference', a.payment_reference, 'amount', a.amount) ORDER BY a.entry_date, a.linked_at) AS jsonb_agg
           FROM cash_book.applied_payment a
          WHERE n.kind = 'stock_note'::text AND a.stock_note::text = n.source OR n.kind = 'job_note'::text AND a.job_note::text = n.source), '[]'::jsonb) AS history
   FROM cash_book.open_note n) t;

create function buying_desk.guard_financed_trip_cash() returns trigger language plpgsql set search_path='' as $$
begin
 if exists(select from buying_desk.issue_line i join buying_desk.bo b on b.document_id=i.bo_id where i.po_id=new.po_id and b.finance_aid) then
   raise exception 'This purchase is on the Finance Aid growing account. Check the cash paid on the trip.';
 end if;
 return new;
end $$;
revoke all on function buying_desk.guard_financed_trip_cash() from public,anon,authenticated;
create trigger check_growing_account_trip_cash before insert on cash_book.trip_funding
 for each row execute function buying_desk.guard_financed_trip_cash();
CREATE OR REPLACE FUNCTION buying_desk.order_snapshot(actor uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
select jsonb_build_object(
 'stock_note_requisitions',coalesce((select jsonb_object_agg(n.source,n.refs) from (
  select source,array_agg(requisition_no order by requisition_no) refs from buying_desk.finance_document_reference where kind='stock_note' group by source) n),'{}'),
 'access',stock_v2.workflow_access(actor)||jsonb_build_object('is_buyer',stock_v2.can_buy(actor)),
 'bos',coalesce((select jsonb_agg(to_jsonb(b)||jsonb_build_object('finance_aid',f.finance_aid,'requisition_no',f.requisition_no,
    'issued',exists(select from buying_desk.issue_line il where il.bo_id=b.id),
    'awaiting_receipt',coalesce((select sum(greatest(l.ordered_quantity-l.received_quantity-coalesce(rel.qty,0),0))
       from buying_desk.issue_line il join stock_v2.order_line l using(order_line_id) join stock_v2.order_header ord on ord.order_id=il.po_id
       left join lateral (select sum(quantity) qty from buying_desk.released_to_bo where order_line_id=il.order_line_id) rel on true
       where il.bo_id=b.id and il.position=b.position and ord.status='approved'),0),'date',d.payload->>'order_date','reason',d.decision_reason) order by b.number desc,b.position) from buying_desk.bo_line b join buying_desk.bo f on f.document_id=b.id join stock_v2.approval_document d on d.id=b.id),'[]'),
 'pos',coalesce((select jsonb_agg(to_jsonb(p)||jsonb_build_object('reference',h.order_number,'finance_aid',coalesce(f.finance_aid,false),'requisition_no',f.requisition_no) order by p.po desc,p.id) from buying_desk.po_line p join stock_v2.order_header h on h.order_id=p.po left join buying_desk.bo f on f.document_id=p.bo_id),'[]'),
 'trips',coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'number',t.trip_number,'date',t.trip_date,'version',t.plan_version,'closed',t.finalised_at is not null,'driver',coalesce(u.raw_user_meta_data->>'full_name',split_part(u.email,'@',1)),
 'lines',coalesce((select jsonb_agg(jsonb_build_object('line',pl.order_line_id,'po',p.po,'reference',h.order_number,'supplier',p.supplier,'item',p.item,'quantity',pl.quantity,'basis',pl.payment_basis,'price',p.price,'collected',rl.collected) order by p.supplier,p.id) from stock_v2.trip_plan_line pl join buying_desk.po_line p on p.id=pl.order_line_id join stock_v2.order_header h on h.order_id=p.po left join buying_desk.trip_return_line rl on rl.trip_id=pl.trip_id and rl.order_line_id=pl.order_line_id where pl.trip_id=t.id),'[]'),
 'repairs',coalesce((select jsonb_agg(jsonb_build_object('repair',rh.repair_id,'item',r.description,'supplier',r.supplier_name,'movement',rh.movement,'outcome',rh.outcome,'po',p.po,'reference',h.order_number)) from buying_desk.repair_handover rh join stock_v2.job_requirements r on r.supplier_line_id=rh.repair_id left join buying_desk.po_line p on p.ref=r.ref and p.status='approved' left join stock_v2.order_header h on h.order_id=p.po where rh.trip_id=t.id),'[]'),
 'payments',coalesce((select jsonb_agg(jsonb_build_object('po',po_id,'amount',amount,'reference',reference)) from buying_desk.trip_payment where trip_id=t.id),'[]')) order by t.trip_number desc)
 from stock_v2.town_trip t join auth.users u on u.id=t.driver_id where t.line_plan),'[]'),
 'repairs',coalesce((select jsonb_agg(jsonb_build_object('id',s.id,'key',r.key,'job_number',r.job_number,'item',r.description,'destination',r.destination,'ref',r.ref,'supplier',r.supplier_name,'sent',s.sent_on,'closed',s.returned_on,'declined',s.declined_on,'quote',s.quote_ref,'ready',rr.repair_id is not null,'trip',rh.trip_id,'collected',rh.outcome='collected','stage',case when s.returned_on is not null then 'Returned' when rh.outcome='collected' then 'Awaiting receipt' when rh.trip_id is not null and rh.outcome is null then 'On town list' when rr.repair_id is not null or s.declined_on is not null then 'Ready for collection' when s.sent_on is null then 'Awaiting dispatch' when s.quote_ref is null then 'Awaiting quote' else 'Quoted' end) order by s.id desc)
 from stock_v2.job_supplier_line s join stock_v2.job_requirements r on r.supplier_line_id=s.id left join buying_desk.repair_ready rr on rr.repair_id=s.id
 left join lateral(select * from buying_desk.repair_handover x where x.repair_id=s.id and (x.outcome='collected' or x.outcome is null) limit 1) rh on true where s.kind='repair'),'[]'),
 'drivers',coalesce((select jsonb_agg(jsonb_build_object('id',u.id,'label',coalesce(u.raw_user_meta_data->>'full_name',split_part(u.email,'@',1)))) from auth.users u where u.id in (select user_id from public.app_user_role where lower(role_name)='driver' union select user_id from stock_v2.buying_staff_role where role_name='driver')),'[]'),
 'suppliers',coalesce((select jsonb_agg(jsonb_build_object('id',supplier_name,'label',supplier_name) order by supplier_name) from stock_v2.supplier where active),'[]'),
 'owners',coalesce((select jsonb_agg(jsonb_build_object('id',replace(o.owner_code,'TEST_',''),'label',c.company_name) order by c.company_name) from stock_v2.owner o join stock_v2.issue_company c using(owner_id) where c.enabled and o.active and o.owner_code like 'TEST\_%'),'[]'),
 'contracts',coalesce((select jsonb_agg(jsonb_build_object('id',contract_id::text,'label',contract_name) order by contract_name) from stock_v2.contracts where active),'[]'),
 'items',coalesce((select jsonb_agg(jsonb_build_object('id',i.item_code,'label',i.item_name) order by i.item_name) from stock_v2.item i where stock_v2.po_without_job_card(i)),'[]')
);$function$;


-- A financed input BO can precede the merchant assignment. The issued PO always
-- names the merchant supplying that collection. Repair quotes retain their workshop.
do $upgrade$
declare definition text; old_check text; marker text;
begin
 select pg_get_functiondef('buying_desk.order_command(uuid,text,jsonb,uuid)'::regprocedure) into definition;
 old_check:=$old$((l->>'unit_price' is not null or p->>'submit'='true') and nullif(p->>'supplier','') is null)$old$;
 if strpos(definition,old_check)=0 then raise exception 'Review Direct Order supplier validation before migration';end if;
 execute replace(definition,old_check,$new$((l->>'unit_price' is not null or p->>'submit'='true') and nullif(p->>'supplier','') is null
   and not (p->>'owner'='JS' and coalesce(p->'funding'->>'finance_aid','false')='true'))$new$);
 select pg_get_functiondef('buying_desk.issue_po(uuid,jsonb)'::regprocedure) into definition;
 marker:='header:=header||jsonb_strip_nulls';
 if strpos(definition,marker)=0 then raise exception 'Review collection PO creation before migration';end if;
 definition:=replace(definition,$old$r.supplier<>header->>'supplier'$old$,$new$r.supplier is distinct from header->>'supplier'$new$);
 execute replace(definition,marker,$new$if nullif(btrim(p->>'collection_supplier'),'') is not null then
   if group_id<>'direct' or exists(select from jsonb_array_elements(p->'lines') x
       join buying_desk.bo b on b.document_id=(x->>'bo')::uuid where not b.finance_aid)
       or not exists(select from stock_v2.supplier where active and supplier_name=p->>'collection_supplier') then
     raise exception 'Select an active supplying merchant for this Finance Aid input order';
   end if;
   header:=header||jsonb_build_object('supplier',p->>'collection_supplier');
 end if;
 if nullif(btrim(header->>'supplier'),'') is null then raise exception 'Choose the merchant supplying this collection';end if;
 header:=header||jsonb_strip_nulls$new$);
end $upgrade$;
