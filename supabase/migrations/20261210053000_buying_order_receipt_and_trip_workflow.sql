-- Keep one auditable receipt link per ordered line, including repeated SKUs on different jobs.
alter table stock_v2.demo_grv_order_link drop constraint demo_grv_order_link_pkey,
  add primary key (document_id,order_line_id);

-- Restore the terms already authorised on direct POs which lost them during finalisation.
update stock_v2.order_header h set payment_terms=d.payload->>'payment_terms'
from stock_v2.approval_document d
where d.target_order_id=h.order_id and h.payment_terms is null
 and nullif(d.payload->>'payment_terms','') is not null
 and exists(select from buying_desk.issue_line i where i.po_id=h.order_id);

create table buying_desk.diesel_discrepancy (
 id bigint generated always as identity primary key, po bigint not null references buying_desk.diesel_po,
 outstanding numeric not null, delivery jsonb not null, state text not null default 'pending'
 check(state in ('pending','accepted','declined')), recorded_by uuid not null, recorded_at timestamptz not null default now(),
 resolution text, decided_by uuid, decided_at timestamptz
);
create unique index diesel_open_discrepancy on buying_desk.diesel_discrepancy(po) where state='pending';
alter table buying_desk.diesel_discrepancy enable row level security;

create function buying_desk.resolve_diesel(actor uuid,cmd text,p jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare h buying_desk.diesel_po_balance; d buying_desk.diesel_discrepancy; due numeric; excess numeric; result jsonb;
begin
 perform stock_v2.workflow_require(actor,true);
 perform 1 from buying_desk.diesel_po where id=(p->>'po')::bigint for update;
 select * into strict h from buying_desk.diesel_po_balance where id=(p->>'po')::bigint;
 due:=h.litres-h.received-h.released;
 if cmd='record_diesel_difference' then
  if not coalesce((p->>'litres')::numeric>due and (p->>'dip')::numeric between 0.001 and (p->>'litres')::numeric
   and due>0 and length(btrim(p->>'ref'))>0 and (p->>'date')::date>=h.day,false)
   then raise exception 'Check the delivery note, date, tanker litres and measured dip';end if;
  insert into buying_desk.diesel_discrepancy(po,outstanding,delivery,recorded_by) values(h.id,due,p,actor);
  return jsonb_build_object('pending',true);
 end if;
 select * into strict d from buying_desk.diesel_discrepancy where id=(p->>'discrepancy')::bigint and po=h.id and state='pending' for update;
 if coalesce(length(btrim(p->>'reason')),0)<3 then raise exception 'Enter the authorisation reference or reason for declining';end if;
 if cmd='approve_diesel_difference' then
  if due<>d.outstanding then raise exception 'PO balance changed. Decline this discrepancy and record the current delivery';end if;
  excess:=(d.delivery->>'litres')::numeric-due;
  update buying_desk.diesel_bo set litres=litres+excess,version=version+1 where id=h.bo;
  update buying_desk.diesel_po set litres=litres+excess where id=h.id;
  result:=buying_desk.diesel_command(actor,'diesel_accept',d.delivery);
 end if;
 update buying_desk.diesel_discrepancy set state=case when cmd='approve_diesel_difference' then 'accepted' else 'declined' end,
 decided_by=actor,decided_at=now(),resolution=btrim(p->>'reason') where id=d.id;
 return coalesce(result,'{}');
end $$;

-- Non-stock obligations have a BO and a supplier PO. They never create an inventory line.
create table buying_desk.service_order(
 bo uuid primary key references buying_desk.bo, reference text not null, period text not null,
 po bigint unique references stock_v2.order_header
);
create table buying_desk.service_visit(
 trip uuid not null references stock_v2.town_trip, po bigint not null references buying_desk.service_order(po),
 settled boolean, primary key(trip,po)
);
create unique index service_open_visit on buying_desk.service_visit(po) where settled is null;
create table buying_desk.trip_expense(
 id bigint generated always as identity primary key, trip uuid not null references stock_v2.town_trip,
 description text not null, planned numeric(16,2) not null check(planned>0), actual numeric(16,2) check(actual>=0),
 evidence text, advance uuid references cash_book.trip_advance, confirmed_by uuid, confirmed_at timestamptz
);
alter table buying_desk.service_order enable row level security;
alter table buying_desk.service_visit enable row level security;
alter table buying_desk.trip_expense enable row level security;

-- Service requests have their own authorised payee and amount validation. Stock controls
-- still apply to every ordinary or mixed request.
do $migration$
declare def text:=pg_get_functiondef('stock_v2.check_po_job_source()'::regprocedure);
 marker text:='if new.kind<>''po'' or new.status';
begin
 if strpos(def,marker)=0 then raise exception 'Unknown job-source validation';end if;
 execute replace(def,marker,$guard$if new.kind='po' and jsonb_array_length(new.payload->'lines')=1
  and new.payload->'lines'->0->>'kind'='service'
  and exists(select from buying_desk.service_order so where so.bo=new.id) then return new;end if;
  $guard$||marker);
end $migration$;

create function buying_desk.service_request(actor uuid,p jsonb) returns jsonb language plpgsql set search_path='' as $$
declare d stock_v2.approval_document; doc uuid:=(p->>'id')::uuid; v_payload jsonb; amt numeric:=(p->>'amount')::numeric;
begin
 if not coalesce(stock_v2.can_buy(actor),false) then raise exception 'Buyer access required';end if;
 if not exists(select from stock_v2.supplier where supplier_name=p->>'supplier' and active)
  or not exists(select from stock_v2.issue_company where owner_code=p->>'owner' and enabled)
  or (p->>'date')::date is null or amt is null or amt<=0 or amt<>round(amt,2)
  or coalesce(length(btrim(p->>'reference')),0)=0 or coalesce(length(btrim(p->>'period')),0)=0 or coalesce(length(btrim(p->>'description')),0)=0
  then raise exception 'Enter company, supplier, payment description, account reference, period and amount';end if;
 perform set_config('jspl.buying_desk','command',true);
 v_payload:=jsonb_build_object('supplier',p->>'supplier','owner_code',p->>'owner','order_date',p->>'date','lines',jsonb_build_array(
 jsonb_build_object('kind','service','item_name',btrim(p->>'description'),'quantity',1,'unit_price',amt)));
 select * into d from stock_v2.approval_document where id=doc for update;
 if found then
  if d.status not in ('draft','rejected') or d.version is distinct from (p->>'version')::int or not exists(select from buying_desk.service_order where bo=doc) then raise exception 'This service request has changed';end if;
  perform set_config('jspl.buying_desk','command',true);
  update stock_v2.approval_document set status='pending',payload=v_payload,version=version+1,updated_by=actor,updated_at=now() where id=doc;
  update buying_desk.service_order set reference=btrim(p->>'reference'),period=btrim(p->>'period') where bo=doc;
 else
  insert into stock_v2.approval_document(id,kind,status,payload,created_by,updated_by) values(doc,'po','draft',v_payload||jsonb_build_object('lines','[]'::jsonb),actor,actor);
  insert into buying_desk.bo(document_id,origin) values(doc,'direct');
  insert into buying_desk.service_order(bo,reference,period) values(doc,btrim(p->>'reference'),btrim(p->>'period'));
  perform set_config('jspl.buying_desk','command',true);
  update stock_v2.approval_document set status='pending',payload=v_payload where id=doc;
 end if;
 return jsonb_build_object('id',doc);
end $$;

create function buying_desk.issue_service(actor uuid,p jsonb) returns jsonb language plpgsql set search_path='' as $$
declare b buying_desk.bo_line; issued_id bigint; ownerid bigint;
begin
 perform stock_v2.workflow_require(actor,true);
 select * into strict b from buying_desk.bo_line where id=(p->>'bo')::uuid and status='approved';
 perform 1 from buying_desk.service_order s where s.bo=b.id and s.po is null for update;
 if not found then raise exception 'Service order already issued or unavailable';end if;
 select owner_id into strict ownerid from stock_v2.issue_company where owner_code=b.owner and enabled;
 issued_id:=nextval('stock_v2.order_header_order_id_seq');
 insert into stock_v2.order_header(order_id,order_number,owner_id,supplier_name,status,order_date,payment_terms)
 overriding system value values(issued_id,'PO-'||issued_id,ownerid,b.supplier,'approved',(p->>'date')::date,'Cash');
 update buying_desk.service_order set po=issued_id where bo=b.id;
 return jsonb_build_object('po',issued_id);
end $$;

create function buying_desk.plan_trip(actor uuid,p jsonb,op uuid) returns jsonb language plpgsql set search_path='' as $$
declare created jsonb; tid uuid; version int; selection jsonb; expense jsonb; service buying_desk.service_order;
begin
 perform stock_v2.workflow_require(actor,true);
 if jsonb_typeof(p->'orders') is distinct from 'array' or jsonb_typeof(coalesce(p->'repairs','[]')) is distinct from 'array'
  or jsonb_typeof(coalesce(p->'expenses','[]')) is distinct from 'array'
  or jsonb_array_length(p->'orders')+jsonb_array_length(coalesce(p->'repairs','[]'))=0
  then raise exception 'Select an issued PO or repair handover for this trip';end if;
 created:=buying_desk.run_before_workflow(actor,'new_trip',p-'advance',op);
 tid:=(created->>'id')::uuid;
 for selection in select value from jsonb_array_elements(p->'orders') loop
  if selection ? 'service' then
   select * into strict service from buying_desk.service_order where po=(selection->>'service')::bigint for update;
   if exists(select from buying_desk.service_visit where po=service.po and settled is distinct from false) then raise exception 'Service PO already paid or scheduled';end if;
   insert into buying_desk.service_visit(trip,po) values(tid,service.po);
  else
   select plan_version into version from stock_v2.town_trip where id=tid;
   perform buying_desk.run_before_workflow(actor,'plan_collection',jsonb_build_object('trip',tid,'version',version,'line',selection->'line'),op);
  end if;
 end loop;
 for selection in select value from jsonb_array_elements(p->'repairs') loop
  select plan_version into version from stock_v2.town_trip where id=tid;
  perform buying_desk.run_before_workflow(actor,'plan_repair',jsonb_build_object('trip',tid,'version',version,'repair',selection),op);
 end loop;
 for expense in select value from jsonb_array_elements(p->'expenses') loop
  if coalesce(length(btrim(expense->>'description')),0) not between 1 and 180 or coalesce(expense->>'amount','') !~ '^[0-9]+([.][0-9]{1,2})?$' then raise exception 'Enter an expense description and positive amount';end if;
  insert into buying_desk.trip_expense(trip,description,planned) values(tid,btrim(expense->>'description'),(expense->>'amount')::numeric);
 end loop;
 return created;
end $$;

create or replace function buying_desk.check_payment_balance() returns trigger language plpgsql security definer set search_path='' as $$
declare outstanding numeric;
begin
 perform pg_advisory_xact_lock(hashtext('stock_v2_inventory_posting'));
 select sum((p.quantity-p.released)*p.price) into outstanding from buying_desk.po_line p where p.po=new.po_id;
 if outstanding is null then select b.price into outstanding from buying_desk.service_order s join buying_desk.bo_line b on b.id=s.bo where s.po=new.po_id;end if;
 if outstanding is null or new.amount>outstanding-coalesce((select sum(amount) from buying_desk.trip_payment where po_id=new.po_id),0) then raise exception 'Payment exceeds the outstanding supplier PO value';end if;
 return new;
end $$;

create function buying_desk.confirm_trip_costs(actor uuid,tid uuid,p jsonb) returns void language plpgsql set search_path='' as $$
declare x jsonb; e buying_desk.trip_expense; s record; amt numeric; src uuid; ref text; tf uuid; line record;
begin
 for line in select 'expenses' as kind,id from buying_desk.trip_expense where trip=tid
             union all select 'services',po from buying_desk.service_visit where trip=tid loop
  select value into strict x from jsonb_array_elements(p->line.kind) where (value->>'id')::bigint=line.id;
  if coalesce(x->>'actual','') !~ '^[0-9]+([.][0-9]{1,2})?$' then raise exception 'Confirm actual spend for each trip expense and service';end if;
  amt:=(x->>'actual')::numeric; ref:=nullif(btrim(x->>'proof'),''); src:=nullif(x->>'advance','')::uuid;
  if amt>0 then
   if ref is null then raise exception 'Enter the receipt reference or approved missing-slip explanation';end if;
   if not exists(select from cash_book.trip_advance a join cash_book.entry f on f.id=a.id where a.id=src and a.trip_id=tid
    and f.currency='USD' and not exists(select from cash_book.trip_settlement where advance_id=a.id)) then raise exception 'Select the trip USD advance used';end if;
  end if;
  if line.kind='expenses' then
   update buying_desk.trip_expense set actual=amt,evidence=ref,advance=case when amt>0 then src end,confirmed_by=actor,confirmed_at=now() where id=line.id and trip=tid returning * into strict e;
   if amt>0 then insert into cash_book.payment_allocation(entry_id,expense_payee,description,reference,amount,actor)
    values(src,e.description,e.description,ref,amt,actor);end if;
  else
   select h.order_number,h.supplier_name,b.price,b.item into strict s from buying_desk.service_order o join stock_v2.order_header h on h.order_id=o.po join buying_desk.bo_line b on b.id=o.bo where o.po=line.id;
   if amt<>0 and amt<>s.price then raise exception 'Confirm the full service PO payment or leave it unpaid';end if;
   update buying_desk.service_visit set settled=amt>0 where trip=tid and po=line.id;
   if amt>0 then
    insert into buying_desk.trip_payment(trip_id,po_id,amount,reference,actor) values(tid,line.id,amt,ref,actor);
    insert into cash_book.trip_funding(trip_id,po_id,entry_id,amount) values(tid,line.id,src,amt) returning id into tf;
    insert into cash_book.payment_allocation(entry_id,expense_payee,description,reference,amount,actor,trip_funding_id)
      values(src,s.supplier_name,s.order_number||' '||s.item,ref,amt,actor,tf);
    update stock_v2.order_header set status='closed' where order_id=line.id;
   end if;
  end if;
 end loop;
 if coalesce(jsonb_array_length(p->'expenses'),0)<>(select count(*) from buying_desk.trip_expense where trip=tid)
 or coalesce(jsonb_array_length(p->'services'),0)<>(select count(*) from buying_desk.service_visit where trip=tid)
 then raise exception 'Review every trip expense and service once';end if;
end $$;

create table buying_desk.trip_closing_plan(
 trip uuid primary key references stock_v2.town_trip, orders numeric not null, extras numeric not null, advanced numeric not null);
alter table buying_desk.trip_closing_plan enable row level security;
revoke all on buying_desk.trip_closing_plan from public,anon,authenticated;

-- Settle the same advance and close the journey in one existing idempotent transaction.
do $migration$
declare def text:=pg_get_functiondef('public.cash_book_trip(text,jsonb,uuid)'::regprocedure);
 start_mark text:='for x in select value from jsonb_array_elements(p_payload->''payments'') loop';
 total_mark text:='refund:=(entered->>''amount'')::numeric;';
begin
 if strpos(def,start_mark)=0 or strpos(def,total_mark)=0 then raise exception 'Unexpected trip settlement definition';end if;
 if strpos(def,'result:=public.jspl_buying_desk(''return_trip''')=0 then raise exception 'Unexpected trip return definition';end if;
 def:=replace(def,'result:=public.jspl_buying_desk(''return_trip''',$closing$
 if buying_desk.planned_trip(trip) then
  insert into buying_desk.trip_closing_plan select p.* from buying_desk.trip_cash_plan p where p.trip=(p_payload->>'trip')::uuid;
  perform set_config('jspl.reconciled_trip',trip::text,true);
 end if;
 result:=public.jspl_buying_desk('return_trip'$closing$);
 def:=replace(def,start_mark,'perform buying_desk.confirm_trip_costs(actor,trip,p_payload);'||chr(10)||start_mark);
 execute replace(def,total_mark,$code$
  spent:=spent+coalesce((select sum(ex.actual) from buying_desk.trip_expense ex where ex.advance=adv.id and ex.trip=adv.trip_id),0);
  if spent>adv.amount then raise exception 'Spend exceeds the cash advance';end if;
  refund:=(entered->>'amount')::numeric;$code$);
end $migration$;

create view buying_desk.trip_cash_plan with (security_invoker=true) as
with planned_lines as (
 select pl.trip_id, p.po, pl.quantity*p.price as planned
 from stock_v2.trip_plan_line pl join buying_desk.po_line p on p.id=pl.order_line_id
 where pl.payment_basis='Cash'
 union all
 select rh.trip_id, p.po, alloc.quantity*p.price from buying_desk.repair_handover rh
 join stock_v2.job_order_allocation alloc on alloc.supplier_line_id=rh.repair_id
 join buying_desk.po_line p on p.id=alloc.order_line_id
 where rh.movement='collect' and split_part(lower(coalesce(p.terms,'')),' ',1)='cash'
), orders as (
 select trip_id,po,sum(planned) planned from planned_lines group by trip_id,po
), outstanding as (
 select po,greatest(0,sum((quantity-released)*price)-max(paid)) unpaid from buying_desk.po_line group by po
)
select t.id as trip, coalesce((select sum(least(o.planned,d.unpaid)) from orders o join outstanding d using(po) where o.trip_id=t.id),0)
 + coalesce((select sum(b.price) from buying_desk.service_visit v join buying_desk.service_order s using(po) join buying_desk.bo_line b on b.id=s.bo where v.trip=t.id),0) as orders,
 coalesce((select sum(e.planned) from buying_desk.trip_expense e where e.trip=t.id),0) extras,
 coalesce((select sum(a.amount) from cash_book.trip_advance a join cash_book.entry e on e.id=a.id where a.trip_id=t.id and e.currency='USD'),0) advanced
from stock_v2.town_trip t where t.line_plan and not exists(select from buying_desk.trip_closing_plan c where c.trip=t.id)
union all select trip,orders,extras,advanced from buying_desk.trip_closing_plan;
revoke all on buying_desk.trip_cash_plan from public,anon,authenticated;

create function buying_desk.fund_trip(actor uuid,p jsonb,op uuid) returns jsonb language plpgsql set search_path='' as $$
declare plan buying_desk.trip_cash_plan; a cash_book.account; t stock_v2.town_trip; amt numeric; day date:=(p->>'date')::date;
begin
 if not exists(select from public.app_user_role where user_id=actor and lower(role_name)='admin') then raise exception 'Cash Book Admin access required';end if;
 select * into strict t from stock_v2.town_trip where id=(p->>'trip')::uuid and finalised_at is null for update;
 select * into strict plan from buying_desk.trip_cash_plan where trip=t.id;
 amt:=plan.orders+plan.extras-plan.advanced;
 if amt<=0 or amt is distinct from (p->>'amount')::numeric then raise exception 'Trip cash requirement changed. Review the current plan';end if;
 select * into strict a from cash_book.account where id=(p->>'account')::uuid and active and currency='USD' and opening_date<=day for update;
 if (select balance from cash_book.account_balance where id=a.id)<amt then raise exception 'Insufficient cash on this account';end if;
 insert into cash_book.entry(id,kind,currency,account_id,amount,entry_date,value_date,reference,narrative,counterparty,status,created_by,decided_by,decided_at)
 select op,'payment',a.currency,a.id,amt,day,day,'TRIP-ADV-'||t.trip_number,'Town Trip cash advance',u.email,'confirmed',actor,actor,now() from auth.users u where u.id=t.driver_id;
 insert into cash_book.trip_advance(id,trip_id,account_id,amount) values(op,t.id,a.id,amt);
 return jsonb_build_object('amount',amt,'entry',op);
end $$;
revoke all on function buying_desk.fund_trip(uuid,jsonb,uuid) from public,anon,authenticated;

alter function buying_desk.run(uuid,text,jsonb,uuid) rename to run_before_workflow;
create function buying_desk.run(actor uuid,cmd text,p jsonb,op uuid) returns jsonb language plpgsql set search_path='' as $$
declare result jsonb; basis text:=p->>'basis'; terms text:=btrim(p->>'terms');
begin
 perform pg_advisory_xact_lock(hashtext('stock_v2_inventory_posting'));
 if cmd='new_trip' and p ? 'advance' then raise exception 'Select issued orders and save the trip plan before issuing cash';end if;
 if cmd='return_trip' and buying_desk.planned_trip((p->>'trip')::uuid) and current_setting('jspl.reconciled_trip',true) is distinct from p->>'trip'
 then raise exception 'Confirm this trip return through Cashbook reconciliation';end if;
 if cmd='fund_planned_trip' then return buying_desk.fund_trip(actor,p,op);end if;
 if cmd='service_request' then return buying_desk.service_request(actor,p);end if;
 if cmd='issue_service' then return buying_desk.issue_service(actor,p);end if;
 if cmd='plan_trip' then return buying_desk.plan_trip(actor,p,op);end if;
 if cmd in ('record_diesel_difference','approve_diesel_difference','decline_diesel_difference') then return buying_desk.resolve_diesel(actor,cmd,p);end if;
 if cmd='diesel_accept' and exists(select from buying_desk.diesel_discrepancy where po=(p->>'po')::bigint and state='pending') then raise exception 'Resolve the pending diesel discrepancy first';end if;
 if cmd='issue_po' then
  if exists(select from jsonb_array_elements(p->'lines') l join buying_desk.service_order s on s.bo=(l->>'bo')::uuid) then raise exception 'Use Issue cash PO for a service payment';end if;
  if p->>'trip' is not null then raise exception 'Issue the supplier PO first. Plan collection in Town Trips';end if;
  if basis in ('Cash','Transfer') then terms:=basis;end if;
  result:=buying_desk.run_before_workflow(actor,cmd,p||jsonb_build_object('terms',terms),op);
  update stock_v2.order_header set payment_terms=case when basis='Account' then 'Account - '||terms else basis end where order_id=(result->>'po')::bigint;
  return result;
 end if;
 if cmd in ('direct','buying_direct','stock_direct','bo_funding','cancel_bo') and exists(select from buying_desk.service_order where bo=(p->>'id')::uuid) then raise exception 'Use the service payment workflow for this BO';end if;
 return buying_desk.run_before_workflow(actor,cmd,p,op);
end $$;

alter function buying_desk.snapshot(uuid) rename to snapshot_before_workflow;
create function buying_desk.snapshot(actor uuid) returns jsonb language sql stable set search_path='' as $$
 select buying_desk.snapshot_before_workflow(actor)||jsonb_build_object(
 'services',coalesce((select jsonb_agg(jsonb_build_object('bo',s.bo,'po',s.po,'reference',s.reference,'period',s.period,'number',b.number,'owner',b.owner,'supplier',b.supplier,'amount',b.price,'item',b.item,'date',h.order_date,'paid',h.status='closed',
 'trip',v.trip,'trip_number',t.trip_number)) from buying_desk.service_order s join buying_desk.bo_line b on b.id=s.bo left join stock_v2.order_header h on h.order_id=s.po
 left join buying_desk.service_visit v on v.po=s.po and v.settled is distinct from false left join stock_v2.town_trip t on t.id=v.trip),'[]'),
 'cash_plans',coalesce((select jsonb_agg(to_jsonb(p)) from buying_desk.trip_cash_plan p),'[]'),
 'service_visits',coalesce((select jsonb_agg(to_jsonb(v)||jsonb_build_object('amount',b.price,'item',b.item,'supplier',b.supplier,'reference',s.reference,'period',s.period))
 from buying_desk.service_visit v join buying_desk.service_order s on s.po=v.po join buying_desk.bo_line b on b.id=s.bo),'[]'),
 'expenses',coalesce((select jsonb_agg(to_jsonb(e) order by e.id) from buying_desk.trip_expense e),'[]'),
 'diesel_differences',coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'po',d.po,'delivery',d.delivery,'outstanding',d.outstanding)) from buying_desk.diesel_discrepancy d where d.state='pending'),'[]'));
$$;
revoke all on buying_desk.service_order,buying_desk.service_visit,buying_desk.trip_expense,buying_desk.diesel_discrepancy from public,anon,authenticated;
revoke all on function buying_desk.run(uuid,text,jsonb,uuid),buying_desk.snapshot(uuid),buying_desk.confirm_trip_costs(uuid,uuid,jsonb),buying_desk.service_request(uuid,jsonb),buying_desk.issue_service(uuid,jsonb),buying_desk.plan_trip(uuid,jsonb,uuid),buying_desk.resolve_diesel(uuid,text,jsonb) from public,anon,authenticated;
notify pgrst,'reload schema';

create function buying_desk.planned_trip(tid uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from buying_desk.command_log where command='plan_trip' and result->>'id'=tid::text)
$$;
revoke all on function buying_desk.planned_trip(uuid) from public,anon,authenticated;
-- The Edge cashbook uses a direct database connection.
do $$ begin if exists(select from pg_roles where rolname='service_role') then grant execute on function buying_desk.planned_trip(uuid) to service_role;end if;end $$;

create function buying_desk.check_planned_advance() returns trigger language plpgsql security definer set search_path='' as $$
declare plan buying_desk.trip_cash_plan;
begin
 if not buying_desk.planned_trip(new.trip_id) then return new;end if;
 select * into strict plan from buying_desk.trip_cash_plan where trip=new.trip_id;
 if not exists(select from cash_book.entry where id=new.id and currency='USD')
  or new.amount<>plan.orders+plan.extras-plan.advanced then raise exception 'Issue the amount required by the current trip plan';end if;
 return new;
end $$;
revoke all on function buying_desk.check_planned_advance() from public,anon,authenticated;
create trigger check_buying_trip_advance before insert on cash_book.trip_advance for each row execute function buying_desk.check_planned_advance();
