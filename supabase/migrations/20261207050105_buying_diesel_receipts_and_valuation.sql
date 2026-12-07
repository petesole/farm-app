-- Diesel can arrive on a delivery note before an invoice number exists.
alter table public.fuel_received alter column invoice_no drop not null;
-- Bulk deliveries use the existing physical fuel register. Buying records paperwork separately.
create table buying_desk.diesel_bo(
 id uuid primary key, number bigint not null unique default nextval('stock_v2.approval_document_request_number_seq'),
 owner_id bigint not null references stock_v2.owner, supplier_id bigint not null references public.supplier,
 funded boolean not null, paper text, day date not null, litres numeric(15,3) not null check(litres>0),
 rate numeric(16,6) check(rate>0), status text not null check(status in ('draft','pending','rejected','approved')),
 version int not null default 1, cancelled numeric(15,3) not null default 0 check(cancelled>=0),
 reason text,created_by uuid not null, approved_by uuid, check(funded or paper is null));
create table buying_desk.diesel_po(
 id bigint primary key default nextval('stock_v2.order_header_order_id_seq'),bo uuid not null references buying_desk.diesel_bo,
 litres numeric(15,3) not null check(litres>0),separate boolean not null,day date not null,
 released numeric(15,3) not null default 0 check(released>=0),created_by uuid not null);
create index diesel_po_bo on buying_desk.diesel_po(bo);
create table buying_desk.diesel_load(
 receipt bigint primary key references public.fuel_received(fuel_received_id), po bigint not null references buying_desk.diesel_po,
 note text not null, tanker numeric(15,3) not null check(tanker>0),dip numeric(15,3) not null check(dip>0 and dip<=tanker),
 supplier_id bigint not null references public.supplier, haulier bigint references public.supplier,
 estimate numeric(16,6) check(estimate>0), freight numeric(16,2) not null check(freight>=0), accepted_by uuid not null);
create unique index diesel_load_note on buying_desk.diesel_load(supplier_id,lower(note));
create index diesel_load_po on buying_desk.diesel_load(po);
create table buying_desk.diesel_invoice(
 grv bigint primary key references stock_v2.accounting_grv(id),receipt bigint not null references buying_desk.diesel_load,
 kind text not null check(kind in('diesel','transport')), type text not null check(type in('Tax Invoice with VAT','Tax Invoice without VAT','Basic Invoice')),
 amount numeric(16,2) not null check(amount>0), matched_by uuid not null, matched_at timestamptz not null default clock_timestamp(),
 unique(receipt,kind));
create table buying_desk.diesel_opening(
 singleton boolean primary key default true check(singleton),day date not null,litres numeric(15,3) not null check(litres>=0),
 value numeric(16,2) not null check(value>=0 and (litres>0 or value=0)), recorded_by uuid not null);
create table buying_desk.diesel_legacy_value(
 receipt bigint primary key references public.fuel_received(fuel_received_id),amount numeric(16,2) not null check(amount>0),recorded_by uuid not null);
alter table buying_desk.diesel_bo enable row level security;
alter table buying_desk.diesel_po enable row level security;
alter table buying_desk.diesel_load enable row level security;
alter table buying_desk.diesel_invoice enable row level security;
alter table buying_desk.diesel_opening enable row level security;
alter table buying_desk.diesel_legacy_value enable row level security;
revoke all on buying_desk.diesel_bo,buying_desk.diesel_po,buying_desk.diesel_load,buying_desk.diesel_invoice,buying_desk.diesel_opening,buying_desk.diesel_legacy_value from public,anon,authenticated;
create view buying_desk.diesel_load_detail with(security_invoker=true) as
select l.*,f.fuel_received_date as day,b.number as bo_number,b.id as bo,b.funded,b.paper,c.owner_code as owner,
 s.supplier_name as supplier,h.supplier_name as carrier,di.amount as diesel_actual,ti.amount as freight_actual,
 dg.invoice_number diesel_invoice,tg.invoice_number freight_invoice,di.type diesel_type,ti.type freight_type
from buying_desk.diesel_load l join public.fuel_received f on f.fuel_received_id=l.receipt
join buying_desk.diesel_po p on p.id=l.po join buying_desk.diesel_bo b on b.id=p.bo join stock_v2.issue_company c on c.owner_id=b.owner_id
join public.supplier s on s.supplier_id=l.supplier_id left join public.supplier h on h.supplier_id=l.haulier
left join buying_desk.diesel_invoice di on di.receipt=l.receipt and di.kind='diesel'
left join buying_desk.diesel_invoice ti on ti.receipt=l.receipt and ti.kind='transport'
left join stock_v2.accounting_grv dg on dg.id=di.grv left join stock_v2.accounting_grv tg on tg.id=ti.grv;
create view buying_desk.diesel_po_balance with(security_invoker=true) as
select p.*,coalesce((select sum(l.tanker) from buying_desk.diesel_load l where l.po=p.id),0) received from buying_desk.diesel_po p;
create view buying_desk.diesel_bo_balance with(security_invoker=true) as
select b.*,c.owner_code as owner,s.supplier_name supplier,b.litres-b.cancelled-coalesce(x.ordered,0) available,
 coalesce(x.due,0) awaiting_receipt,coalesce(x.issued,false) issued
from buying_desk.diesel_bo b join stock_v2.issue_company c using(owner_id) join public.supplier s using(supplier_id)
left join lateral(select sum(p.litres-p.released) ordered,sum(p.litres-p.released-p.received) due,count(*)>0 issued
from buying_desk.diesel_po_balance p where p.bo=b.id)x on true;
-- A linked receipt may only be changed through its buying documents.
create function buying_desk.guard_diesel_load() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='UPDATE' and old.invoice_no is null and new.invoice_no is not null and (to_jsonb(new)-'invoice_no')=(to_jsonb(old)-'invoice_no') and exists(select from buying_desk.diesel_invoice i join stock_v2.accounting_grv g on g.id=i.grv where i.receipt=old.fuel_received_id and i.kind='diesel' and g.invoice_number=new.invoice_no) then return new;end if;
 if exists(select from buying_desk.diesel_load where receipt=old.fuel_received_id) and
  (tg_op='DELETE' or new is distinct from old) then raise exception 'This tanker receipt is linked to a diesel PO and invoices.';end if;
 if tg_op='DELETE' then return old;end if;return new;
end $$;
create trigger protect_buying_diesel before update or delete on public.fuel_received for each row execute function buying_desk.guard_diesel_load();
revoke all on function buying_desk.guard_diesel_load() from public,anon,authenticated;

-- Replay in effective-date order so a subsequently matched invoice revalues intervening fuel issues.
create function buying_desk.diesel_valuation()
returns table(day date,kind text,source bigint,details text,quantity numeric,movement_value numeric,
 balance numeric,tank_value numeric,average numeric,valuation text) language plpgsql stable set search_path='' as $$
declare anchor buying_desk.diesel_opening; e record; q numeric; v numeric; unit numeric; provisional boolean:=false; missing boolean:=false;
begin
 select * into anchor from buying_desk.diesel_opening;
 if not found then return;end if;
 q:=anchor.litres;v:=anchor.value;
 day:=anchor.day;kind:='Opening';source:=0;details:='Opening fuel balance';quantity:=q;movement_value:=v;balance:=q;tank_value:=v;average:=v/nullif(q,0);valuation:='Confirmed';return next;
 for e in
  select z.* from (
   select f.fuel_received_date d,1 seq,f.created_at ts,f.fuel_received_id id,'Receipt'::text k,
    coalesce(l.note,f.invoice_no,'Fuel received') title,f.fuel_received qty,
    case when l.receipt is null then m.amount else coalesce(l.diesel_actual,l.estimate*l.tanker)+coalesce(l.freight_actual,l.freight) end cost,
    l.receipt is not null and (l.diesel_actual is null or l.haulier is not null and l.freight_actual is null) estimated
   from public.fuel_received f left join buying_desk.diesel_load_detail l on l.receipt=f.fuel_received_id
   left join buying_desk.diesel_legacy_value m on m.receipt=f.fuel_received_id where f.fuel_received_date>=anchor.day
   union all
   select i.fuel_issue_date,1,i.created_at,i.fuel_issue_id,'Issue',coalesce(a.vehicle_name,'Fuel issue'),-i.fuel_issued,null::numeric,false
   from public.fuel_issue i left join public.vehicle a using(vehicle_id) where i.fuel_issue_date>=anchor.day
   union all
   select d.fuel_dip_date,case when d.fuel_dip_type_id=1 then 0 else 2 end,d.created_at,d.fuel_dip_id,'Dip',
    case when d.fuel_dip_type_id=1 then 'Opening dip' else 'Closing dip' end,d.dip_reading,null::numeric,false
   from public.fuel_dip d where d.fuel_dip_date>=anchor.day and d.fuel_dip_type_id in (1,2)
    and (d.fuel_dip_date<>anchor.day or d.fuel_dip_type_id<>1)
  )z order by d,seq,ts,id,k
 loop
  day:=e.d;kind:=e.k;source:=e.id;details:=e.title;unit:=v/nullif(q,0);
  if e.k='Receipt' then
   quantity:=e.qty;movement_value:=e.cost;
   missing:=missing or e.cost is null;provisional:=provisional or e.estimated;
   v:=v+e.cost;q:=q+e.qty;
  else
   quantity:=case when e.k='Dip' then e.qty-q else e.qty end;
   if e.k='Dip' and quantity=0 then continue;end if;
   movement_value:=case when quantity=0 then 0 else quantity*unit end;
   v:=v+movement_value;q:=q+quantity;
   if q<0 or movement_value is null then missing:=true;v:=null;end if;
  end if;
  balance:=q;tank_value:=case when q=0 then 0 else v end;average:=v/nullif(q,0);
  valuation:=case when missing then 'Awaiting valuation' when provisional then 'Provisional' else 'Confirmed' end;
  return next;
  if q=0 then v:=0;provisional:=false;missing:=false;end if;
 end loop;
end $$;
revoke all on function buying_desk.diesel_valuation() from public,anon,authenticated;

create function buying_desk.diesel_command(actor uuid,cmd text,p jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare adm boolean:=(stock_v2.workflow_access(actor)->>'is_admin')::boolean;
 buyer boolean:=stock_v2.can_buy(actor); stores boolean:=(stock_v2.workflow_access(actor)->>'is_stock')::boolean;
 b buying_desk.diesel_bo_balance; h buying_desk.diesel_po_balance; l buying_desk.diesel_load_detail;
 dt date:=(p->>'date')::date; localday date:=(now() at time zone 'Africa/Harare')::date;
 q numeric:=(p->>'litres')::numeric; dip numeric; rate numeric; charge numeric;
 ownerid bigint; supp bigint; carrier bigint; rid bigint; pid bigint; gid bigint; reason text:=nullif(btrim(p->>'reason'),'');
 ref text:=nullif(btrim(p->>'ref'),''); funded boolean; paper text; state text; result jsonb; anchor buying_desk.diesel_opening;
begin
 if exists(select from jsonb_each_text(p) entry where key in ('litres','dip','amount','rate','freight','value','expected') and value !~ '^[0-9]+([.][0-9]+)?$') then raise exception 'Enter valid non-negative amounts and litres';end if;
 if cmd='diesel_ledger' then
  return jsonb_build_object('rows',coalesce((select jsonb_agg(to_jsonb(v) order by seq) from buying_desk.diesel_valuation() with ordinality v(day,kind,source,details,quantity,movement_value,balance,tank_value,average,valuation,seq)),'[]'),
   'unpriced',coalesce((select jsonb_agg(jsonb_build_object('id',r.fuel_received_id,'date',r.fuel_received_date,'supplier',s.supplier_name,'litres',r.fuel_received) order by r.fuel_received_date)
    from public.fuel_received r join buying_desk.diesel_opening o on o.day<=r.fuel_received_date join public.supplier s using(supplier_id)
    where not exists(select from buying_desk.diesel_load where receipt=r.fuel_received_id) and not exists(select from buying_desk.diesel_legacy_value where receipt=r.fuel_received_id)),'[]'));
 end if;
 if cmd in ('diesel_order','diesel_invoice') then
  if not (adm or buyer or (stores and cmd='diesel_order')) then raise exception 'Buying access required' using errcode='42501';end if;
 elsif not adm then raise exception 'Admin authorisation required' using errcode='42501';end if;
 if cmd in ('diesel_order','diesel_issue','diesel_accept','diesel_invoice','diesel_opening') and (dt is null or dt>localday) then raise exception 'Enter a valid transaction date up to today';end if;
 if cmd in ('diesel_order','diesel_issue','diesel_accept') and (q is null or q<=0 or q<>round(q,3)) then raise exception 'Enter positive litres with at most three decimals';end if;
 if cmd='diesel_order' then
  funded:=(p->>'funded')::boolean;paper:=nullif(btrim(p->>'paper'),'');supp:=(p->>'supplier')::bigint;rate:=(p->>'rate')::numeric;
  select c.owner_id into strict ownerid from stock_v2.issue_company c where c.owner_code=p->>'owner' and c.enabled;
  if funded is null or funded and p->>'owner'<>'JS' then raise exception 'Finance Aid is available for HS only';end if;
  if funded and rate is not null then raise exception 'Finance Aid diesel is priced from the invoice';end if;
  if not exists(select from public.supplier where supplier_id=supp) then raise exception 'Select the diesel supplier';end if;
  if not funded and paper is not null then raise exception 'Only Finance Aid uses a paper requisition';end if;
  if p->>'submit' is null then raise exception 'Choose draft or submit';end if;
  state:=case when (p->>'submit')::boolean then 'pending' else 'draft' end;
  select * into b from buying_desk.diesel_bo_balance where id=(p->>'id')::uuid;
  if found then
   if b.status not in('draft','rejected') or b.version is distinct from (p->>'version')::int then raise exception 'The diesel BO changed. Reopen it';end if;
   update buying_desk.diesel_bo set owner_id=ownerid,supplier_id=supp,day=dt,litres=q,rate=rate_in,funded=funded_in,paper=paper_in,status=state,reason=null,version=version+1
    from (select (p->>'rate')::numeric rate_in,(p->>'funded')::boolean funded_in,nullif(btrim(p->>'paper'),'') paper_in) input where id=b.id;
  else
   insert into buying_desk.diesel_bo(id,owner_id,supplier_id,day,litres,rate,funded,paper,status,created_by)
   values((p->>'id')::uuid,ownerid,supp,dt,q,rate,funded,paper,state,actor);
  end if;
  return jsonb_build_object('id',p->>'id');
 elsif cmd in ('diesel_approve','diesel_return','diesel_issue','diesel_cancel_bo') then
  perform 1 from buying_desk.diesel_bo where id=(p->>'bo')::uuid for update;
  select * into strict b from buying_desk.diesel_bo_balance where id=(p->>'bo')::uuid;
  if b.version is distinct from (p->>'version')::int then raise exception 'The BO changed. Reopen it';end if;
  if cmd='diesel_issue' then
   if b.status<>'approved' or q>b.available or dt<b.day then raise exception 'Check the approved litres and PO date';end if;
   paper:=coalesce(b.paper,nullif(btrim(p->>'paper'),''));
   funded:=case p->>'payment' when 'Finance Aid' then true when 'Cash' then false end;
   if funded is null or (funded and b.owner<>'JS') or (b.issued and funded<>b.funded) then raise exception 'Check the company and the funding already used for this BO';end if;
   if funded and paper is null then raise exception 'Enter the Finance Aid book number before issuing the PO';end if;
   if jsonb_typeof(p->'separate') is distinct from 'boolean' then raise exception 'Confirm funding and transport on the PO';end if;
   insert into buying_desk.diesel_po(bo,litres,separate,day,created_by) values(b.id,q,(p->>'separate')::boolean,dt,actor) returning id into pid;
   update buying_desk.diesel_bo set version=version+1,funded=(p->>'payment'='Finance Aid'),rate=case when p->>'payment'='Finance Aid' then null else b.rate end,paper=case when p->>'payment'='Finance Aid' then coalesce(b.paper,nullif(btrim(p->>'paper'),'')) end where id=b.id;
   return jsonb_build_object('po',pid);
  elsif cmd='diesel_cancel_bo' then
   if b.status<>'approved' or b.available<=0 or reason is null then raise exception 'An open balance and cancellation reason are required';end if;
   update buying_desk.diesel_bo set cancelled=cancelled+b.available,version=version+1,reason=p->>'reason' where id=b.id;
  else
   if b.status<>'pending' or cmd='diesel_return' and reason is null then raise exception 'Check the pending BO and return reason';end if;
   update buying_desk.diesel_bo set status=case when cmd='diesel_approve' then 'approved' else 'rejected' end,approved_by=case when cmd='diesel_approve' then actor end,reason=p->>'reason',version=version+1 where id=b.id;
  end if;
 elsif cmd in ('diesel_accept','diesel_release') then
  perform 1 from buying_desk.diesel_po where id=(p->>'po')::bigint for update;
  select * into strict h from buying_desk.diesel_po_balance where id=(p->>'po')::bigint;
  select * into strict b from buying_desk.diesel_bo_balance where id=h.bo;
  if cmd='diesel_release' then
   if reason is null or h.litres-h.released-h.received<=0 or (p->>'expected')::numeric is distinct from h.litres-h.released-h.received then raise exception 'Review the unreceived balance and enter a reason';end if;
   update buying_desk.diesel_po set released=h.litres-h.received where id=h.id;
   update buying_desk.diesel_bo set version=version+1 where id=b.id;
  else
   dip:=(p->>'dip')::numeric;charge:=(p->>'freight')::numeric;carrier:=(p->>'haulier')::bigint;
   if exists(select from buying_desk.diesel_opening where day>dt) then raise exception 'Receipt predates the fuel costing opening balance';end if;
   if dt<h.day or q>h.litres-h.received-h.released or dip is null or dip<=0 or dip>q or dip<>round(dip,3) or ref is null then raise exception 'Check the delivery date, note, tanker litres and dip litres against the PO';end if;
   if h.separate and (carrier is null or charge is null or charge<0 or charge<>round(charge,2)) or not h.separate and (carrier is not null or coalesce(charge,0)<>0) then raise exception 'Check the haulier and the agreed transport charge for this delivery';end if;
   if exists(select from buying_desk.diesel_load where supplier_id=b.supplier_id and lower(note)=lower(ref)) then raise exception 'This supplier delivery note is already recorded';end if;
   if b.funded or b.rate is null then
    select i.amount/t.tanker into rate from buying_desk.diesel_invoice i join buying_desk.diesel_load t on t.receipt=i.receipt
    join buying_desk.diesel_po older on older.id=t.po join buying_desk.diesel_bo bill on bill.id=older.bo
    join public.fuel_received rec on rec.fuel_received_id=t.receipt
    where i.kind='diesel' and bill.funded=b.funded and (b.funded or bill.supplier_id=b.supplier_id) and rec.fuel_received_date<=dt
    order by i.matched_at desc,i.grv desc limit 1;
   end if;
   insert into public.fuel_received(fuel_received_date,supplier_id,fuel_received,created_at) values(dt,b.supplier_id,dip,clock_timestamp()) returning fuel_received_id into rid;
   insert into buying_desk.diesel_load(receipt,po,note,tanker,dip,supplier_id,haulier,estimate,freight,accepted_by)
   values(rid,h.id,ref,q,dip,b.supplier_id,carrier,coalesce(b.rate,rate),coalesce(charge,0),actor);
   return jsonb_build_object('receipt',rid);
  end if;
 elsif cmd='diesel_invoice' then
  perform 1 from buying_desk.diesel_load where receipt=(p->>'receipt')::bigint for update;
  select * into strict l from buying_desk.diesel_load_detail where receipt=(p->>'receipt')::bigint;
  select * into strict b from buying_desk.diesel_bo_balance where id=l.bo;
  charge:=(p->>'amount')::numeric;
  if ref is null or charge is null or charge<=0 or charge<>round(charge,2) or p->>'kind' not in ('diesel','transport') or p->>'kind' is null then raise exception 'Enter invoice number, charge type and total';end if;
  if exists(select from buying_desk.diesel_invoice i where i.receipt=l.receipt and i.kind=p->>'kind') or (p->>'kind'='transport' and l.haulier is null) then raise exception 'This invoice line is no longer outstanding';end if;
  insert into stock_v2.accounting_grv(owner_id,supplier_name,invoice_number,invoice_date,status)
  values(b.owner_id,case when p->>'kind'='transport' then l.carrier else l.supplier end,ref,dt,'matched') returning id into gid;
  insert into buying_desk.diesel_invoice(grv,receipt,kind,type,amount,matched_by) values(gid,l.receipt,p->>'kind',p->>'type',charge,actor);
  if p->>'kind'='diesel' then update public.fuel_received set invoice_no=ref where fuel_received_id=l.receipt;end if;
  return jsonb_build_object('invoice',gid);
 elsif cmd='diesel_opening' then
  perform pg_advisory_xact_lock(hashtext('buying diesel opening'));
  if exists(select from buying_desk.diesel_opening) then raise exception 'An opening fuel balance already exists';end if;
  if exists(select from buying_desk.diesel_load_detail where day<dt) then raise exception 'Opening date must include the first tanker receipt';end if;
  insert into buying_desk.diesel_opening(day,litres,value,recorded_by) values(dt,q,(p->>'value')::numeric,actor);
 elsif cmd='diesel_legacy_value' then
  rid:=(p->>'receipt')::bigint;
  if not exists(select from public.fuel_received r join buying_desk.diesel_opening o on r.fuel_received_date>=o.day where r.fuel_received_id=rid)
   or exists(select from buying_desk.diesel_load where receipt=rid) then raise exception 'Choose an unpriced manual fuel receipt';end if;
  insert into buying_desk.diesel_legacy_value values(rid,(p->>'amount')::numeric,actor);
 else raise exception 'Unknown diesel operation';end if;
 return jsonb_build_object('saved',true);
end $$;
alter function buying_desk.run(uuid,text,jsonb,uuid) rename to run_before_diesel;
create function buying_desk.run(actor uuid,cmd text,p jsonb,op uuid) returns jsonb language plpgsql set search_path='' as $$
begin
 if left(cmd,7)='diesel_' then return buying_desk.diesel_command(actor,cmd,p);end if;
 return buying_desk.run_before_diesel(actor,cmd,p,op);
end $$;
revoke all on function buying_desk.run(uuid,text,jsonb,uuid),buying_desk.diesel_command(uuid,text,jsonb) from public,anon,authenticated;

create function buying_desk.diesel_snapshot() returns jsonb language sql stable set search_path='' as $$
select jsonb_build_object(
 'orders',coalesce((select jsonb_agg(to_jsonb(b) order by number desc) from buying_desk.diesel_bo_balance b),'[]'),
 'pos',coalesce((select jsonb_agg(to_jsonb(p) order by id desc) from buying_desk.diesel_po_balance p),'[]'),
 'loads',coalesce((select jsonb_agg(to_jsonb(l) order by day desc,receipt desc) from buying_desk.diesel_load_detail l),'[]'),
 'suppliers',coalesce((select jsonb_agg(jsonb_build_object('id',supplier_id::text,'label',supplier_name) order by supplier_name) from public.supplier where nullif(btrim(supplier_name),'') is not null),'[]'),
 'opening',(select to_jsonb(o)-'recorded_by' from buying_desk.diesel_opening o)
);
$$;
alter function buying_desk.snapshot(uuid) rename to snapshot_before_diesel;
create function buying_desk.snapshot(actor uuid) returns jsonb language sql stable set search_path='' as $$
select buying_desk.snapshot_before_diesel(actor)||jsonb_build_object('diesel',buying_desk.diesel_snapshot());
$$;
revoke all on function buying_desk.diesel_snapshot(),buying_desk.snapshot(uuid) from public,anon,authenticated;

CREATE OR REPLACE FUNCTION buying_desk.api(cmd text, p jsonb, op uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare actor uuid:=auth.uid(); permissions jsonb; previous buying_desk.command_log; result jsonb;
begin
 if actor is null then raise exception 'Please sign in';end if;
 permissions:=stock_v2.workflow_access(actor);
 if not (coalesce((permissions->>'is_admin')::boolean,false) or coalesce((permissions->>'is_stock')::boolean,false) or coalesce(stock_v2.can_buy(actor),false)) then raise exception 'Buying access required';end if;
 if cmd='diesel_ledger' then return buying_desk.diesel_command(actor,cmd,'{}'::jsonb);end if;
 if cmd='snapshot' then return buying_desk.snapshot(actor);end if;
 if op is null or jsonb_typeof(p) is distinct from 'object' then raise exception 'Missing operation details';end if;
 perform pg_advisory_xact_lock(hashtextextended(op::text,0));
 select * into previous from buying_desk.command_log where id=op;
 if found then
  if previous.actor<>actor or previous.command<>cmd or previous.payload<>p then raise exception 'Operation has different details';end if;
  return previous.result;
 end if;
 result:=buying_desk.run(actor,cmd,p,op);
 insert into buying_desk.command_log values(op,actor,cmd,p,result,now());
 return result;
end $function$
;
create or replace view cash_book.invoice_before_reconciliation with(security_invoker=true) as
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
     JOIN LATERAL ( SELECT r.town_trip_id
           FROM stock_v2.receipt_verification r
          WHERE r.status = 'posted'::text AND (r.receipt_action = ANY (ARRAY['combined_grv'::text, 'job_delivery'::text])) AND (r.posting_result ->> 'grv_id'::text) = g.id::text
        UNION ALL
         SELECT r.town_trip_id
           FROM cash_book.note_invoice_value n
             LEFT JOIN stock_v2.receipt_verification r ON n.kind = 'job_note'::text AND r.id::text = n.source
          WHERE n.grv_id = g.id
 UNION ALL
 SELECT null::uuid FROM buying_desk.diesel_invoice d WHERE d.grv=g.id
 LIMIT 1) receipt ON true
     JOIN LATERAL ( SELECT round(sum(l.invoice_quantity * l.invoice_unit_price), 2) AS amount
           FROM stock_v2.accounting_grv_line l
          WHERE l.grv_id = g.id
 UNION ALL SELECT d.amount FROM buying_desk.diesel_invoice d WHERE d.grv=g.id) gross ON gross.amount > 0::numeric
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
revoke all on buying_desk.diesel_load_detail,buying_desk.diesel_po_balance,buying_desk.diesel_bo_balance from public,anon,authenticated;
