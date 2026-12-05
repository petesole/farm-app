-- Buying Orders authorise expenditure. Only an issued supplier PO creates an order_header.
-- Existing orders and posted transactions keep their original identities and lifecycle.
create schema if not exists buying_desk;
revoke all on schema buying_desk from public, anon, authenticated;
create table buying_desk.bo (
 document_id uuid primary key references stock_v2.approval_document,
 origin text not null check (origin in ('job','direct')), created_at timestamptz not null default now()
);
create table buying_desk.issue_line (
 bo_id uuid not null references buying_desk.bo, position integer not null,
 po_id bigint not null references stock_v2.order_header, order_line_id bigint not null unique references stock_v2.order_line,
 quantity numeric not null check(quantity>0), primary key(bo_id,position,order_line_id)
);
create index buying_issue_order on buying_desk.issue_line(po_id);
create table buying_desk.command_log (
 id uuid primary key, actor uuid not null references auth.users, command text not null, payload jsonb not null,
 result jsonb not null, at timestamptz not null default now()
);
create table buying_desk.repair_handover (
 trip_id uuid not null references stock_v2.town_trip, repair_id bigint not null references stock_v2.job_supplier_line,
 movement text not null check(movement in ('drop','collect')), outcome text, recorded_by uuid references auth.users,
 recorded_at timestamptz, primary key(trip_id,repair_id)
);
create unique index buying_repair_one_trip on buying_desk.repair_handover(repair_id) where outcome is null;
create table buying_desk.repair_ready (
 repair_id bigint primary key references stock_v2.job_supplier_line, actor uuid not null references auth.users, at timestamptz not null default now()
);
create table buying_desk.trip_return_line (
 trip_id uuid not null, order_line_id bigint not null, planned numeric not null check(planned>0),
 collected numeric not null check(collected between 0 and planned), actor uuid not null references auth.users,
 primary key(trip_id, order_line_id), foreign key(trip_id,order_line_id) references stock_v2.trip_plan_line
);
create index buying_return_order_line on buying_desk.trip_return_line(order_line_id);
create table buying_desk.trip_payment (
 trip_id uuid not null references stock_v2.town_trip, po_id bigint not null references stock_v2.order_header,
 amount numeric(18,2) not null check(amount>0), reference text, actor uuid not null references auth.users,
 at timestamptz not null default now(), primary key(trip_id,po_id)
);
create index buying_payment_order on buying_desk.trip_payment(po_id);
alter table buying_desk.bo enable row level security;
alter table buying_desk.issue_line enable row level security;
alter table buying_desk.command_log enable row level security;
alter table buying_desk.repair_handover enable row level security;
alter table buying_desk.repair_ready enable row level security;
alter table buying_desk.trip_return_line enable row level security;
alter table buying_desk.trip_payment enable row level security;

create function buying_desk.protect_bo() returns trigger language plpgsql set search_path='' as $$
begin
 if exists(select from buying_desk.bo where document_id=old.id) and current_setting('jspl.buying_desk',true) is distinct from 'command' then
  raise exception 'Open Buying to change this Buying Order';end if;
 return new;
end $$;
create trigger protect_buying_order before update on stock_v2.approval_document for each row execute function buying_desk.protect_bo();

create view buying_desk.bo_line with(security_invoker=true) as
select b.document_id id,d.request_number number,b.origin,d.status,d.version,d.payload->>'owner_code' owner,
 d.payload->>'supplier' supplier,i.n::int position,i.x line,i.x->>'item_name' item,
 coalesce(r.destination,case when b.origin='direct' then 'Stores' end) destination,r.job_number,r.job_id,
 (i.x->>'quantity')::numeric authorised,(i.x->>'unit_price')::numeric price,
 (i.x->>'quantity')::numeric-coalesce(a.used,0) available
from buying_desk.bo b join stock_v2.approval_document d on d.id=b.document_id
cross join lateral jsonb_array_elements(d.payload->'lines') with ordinality i(x,n)
left join stock_v2.job_requirements r on r.key=i.x->>'source_key'
left join lateral(select sum(case when h.status='cancelled' then l.received_quantity else m.quantity end) used
 from buying_desk.issue_line m join stock_v2.order_header h on h.order_id=m.po_id join stock_v2.order_line l using(order_line_id)
 where m.bo_id=b.document_id and m.position=i.n) a on true;

create function buying_desk.issue_po(actor uuid,p jsonb) returns jsonb language plpgsql set search_path='' as $$
declare
 entry jsonb; r buying_desk.bo_line; header jsonb; lines jsonb:='[]'; group_id text; child stock_v2.approval_document;
 allocation stock_v2.job_order_allocation; pos integer:=0; q numeric; terms text; issued bigint; ol bigint; tmp jsonb;
begin
 perform stock_v2.workflow_require(actor,true);
 if jsonb_typeof(p->'lines') is distinct from 'array' or jsonb_array_length(p->'lines') not between 1 and 100
  or (select count(distinct (x->>'bo',x->>'position')) from jsonb_array_elements(p->'lines') x)<>jsonb_array_length(p->'lines') then raise exception 'Select each BO line once'; end if;
 if p->>'basis' is null or p->>'basis' not in ('Cash','Transfer','Account') or nullif(btrim(p->>'terms'),'') is null or length(p->>'terms')>180 or nullif(p->>'date','')::date is null then raise exception 'Select payment terms and PO date';end if;
 terms:=(p->>'basis')||' · '||btrim(p->>'terms');
 for entry in select value from jsonb_array_elements(p->'lines') loop
  select * into strict r from buying_desk.bo_line where id=(entry->>'bo')::uuid and position=(entry->>'position')::int and status='approved';
  q:=(entry->>'quantity')::numeric;
  if q is null or q<=0 or q>r.available or r.price is null or r.price<0 then raise exception 'Check the approved quantity and price for %',r.item;end if;
  if header is null then header:=jsonb_build_object('supplier',r.supplier,'owner_code',r.owner,'order_date',p->>'date','payment_terms',terms);
   select header||jsonb_strip_nulls(jsonb_build_object('contract_id',payload->'contract_id')) into header from stock_v2.approval_document where id=r.id;
   group_id:=r.origin;
  elsif r.supplier<>header->>'supplier' or r.owner<>header->>'owner_code' or group_id<>r.origin then raise exception 'Select lines for one supplier, stock owner and receipt workflow'; end if;
  lines:=lines||jsonb_build_array(r.line||jsonb_build_object('quantity',q));
 end loop;
 header:=header||jsonb_build_object('lines',lines);
 if group_id='job' then header:=header||'{"job_requirements":true}'::jsonb;end if;
 perform set_config('jspl.job_po_command','submit',true);
 insert into stock_v2.approval_document(id,kind,status,payload,created_by,updated_by)
 values(gen_random_uuid(),'po','pending',header,actor,actor) returning * into child;
 if group_id='job' then
  for entry in select value from jsonb_array_elements(p->'lines') loop
   pos:=pos+1;q:=(entry->>'quantity')::numeric;
   select * into strict allocation from stock_v2.job_order_allocation where document_id=(entry->>'bo')::uuid and position=(entry->>'position')::int and order_line_id is null for update;
   if allocation.quantity<q then raise exception 'Refresh the approved quantity';end if;
   if allocation.quantity=q then delete from stock_v2.job_order_allocation where document_id=allocation.document_id and position=allocation.position;
   else update stock_v2.job_order_allocation set quantity=quantity-q where document_id=allocation.document_id and position=allocation.position;end if;
   insert into stock_v2.job_order_allocation(document_id,position,part_id,supplier_line_id,quantity)
   values(child.id,pos,allocation.part_id,allocation.supplier_line_id,q);
  end loop;
  tmp:=stock_v2.job_requirements_command(actor,'authorise',jsonb_build_object('id',child.id,'version',child.version,'payment_terms',terms));
 else
  tmp:=stock_v2.buying_workflow_command(actor,gen_random_uuid(),'approve',jsonb_build_object('id',child.id,'version',child.version));
  tmp:=stock_v2.buying_workflow_command(actor,gen_random_uuid(),'finalise',jsonb_build_object('id',child.id,'version',tmp->'version'));
 end if;
 select target_order_id into strict issued from stock_v2.approval_document where id=child.id;
 pos:=0;
 for entry in select value from jsonb_array_elements(p->'lines') loop
  pos:=pos+1;
  if group_id='job' then select order_line_id into strict ol from stock_v2.job_order_allocation where document_id=child.id and position=pos;
  else select l.order_line_id into strict ol from stock_v2.order_line l join stock_v2.item i using(item_id) where l.order_id=issued and i.item_code=lines->(pos-1)->>'item_code';end if;
  insert into buying_desk.issue_line values((entry->>'bo')::uuid,(entry->>'position')::int,issued,ol,(entry->>'quantity')::numeric);
 end loop;
 if p->>'trip' is not null then
  if exists(select from jsonb_array_elements(lines) z where z->>'kind'='repair') then raise exception 'Issue the repair PO directly, then plan collection from Out for Repair';end if;
  if not exists(select from stock_v2.town_trip where id=(p->>'trip')::uuid and line_plan and finalised_at is null for update) then raise exception 'Select an open town trip';end if;
  insert into stock_v2.trip_plan_line(trip_id,order_line_id,quantity,payment_basis,terms_note)
   select (p->>'trip')::uuid,order_line_id,ordered_quantity,p->>'basis',p->>'terms' from stock_v2.order_line where order_id=issued;
  update stock_v2.town_trip set plan_version=plan_version+1 where id=(p->>'trip')::uuid;
 end if;
 return jsonb_build_object('po',issued);
end $$;
create view buying_desk.po_line with(security_invoker=true) as
select l.order_line_id id,h.order_id po,h.supplier_name supplier,replace(o.owner_code,'TEST_','') owner,h.status,h.payment_terms terms,
 h.order_date date,l.ordered_quantity quantity,l.ordered_unit_price price,l.received_quantity received,
 coalesce(i.item_name,r.description) item,r.job_id,r.job_number,r.destination,r.kind,r.ref,
 m.bo_id,bd.request_number bo_number,pl.trip_id,t.trip_number,
 coalesce(ret.collected,0) collected,coalesce(ret.trips,0) completed_trips,
 greatest(0,l.ordered_quantity-greatest(l.received_quantity,coalesce(ret.collected,0))) to_collect,
 coalesce(pay.paid,0) paid
from stock_v2.order_line l join stock_v2.order_header h using(order_id) join stock_v2.owner o using(owner_id)
left join stock_v2.item i using(item_id) left join stock_v2.job_order_allocation a using(order_line_id)
left join stock_v2.job_requirements r on r.key=coalesce('S'||a.supplier_line_id,'P'||a.part_id)
left join buying_desk.issue_line m using(order_line_id) left join stock_v2.approval_document bd on bd.id=m.bo_id
left join lateral(select p.trip_id from stock_v2.trip_plan_line p join stock_v2.town_trip t on t.id=p.trip_id
 where p.order_line_id=l.order_line_id and t.finalised_at is null order by t.trip_number limit 1) pl on true
left join stock_v2.town_trip t on t.id=pl.trip_id
left join lateral(select sum(collected) collected,count(*) trips from buying_desk.trip_return_line where order_line_id=l.order_line_id) ret on true
left join lateral(select sum(amount) paid from buying_desk.trip_payment where po_id=h.order_id) pay on true
where o.owner_code in ('TEST_JS','TEST_AO') or m.bo_id is not null;

create function buying_desk.guard_receipt() returns trigger language plpgsql security definer set search_path='' as $$
declare x record; allowed numeric; pending numeric;
begin
 for x in select order_line_id,sum(qty) qty from stock_v2.po_receipt_rows(new.receipt_action,new.payload) group by order_line_id loop
  if exists(select from buying_desk.issue_line m join stock_v2.job_order_allocation a using(order_line_id) join stock_v2.job_supplier_line s on s.id=a.supplier_line_id where m.order_line_id=x.order_line_id and s.kind='repair') and exists(select from buying_desk.repair_handover rh join stock_v2.job_order_allocation a on a.supplier_line_id=rh.repair_id where a.order_line_id=x.order_line_id and rh.movement='collect') and not exists(select from buying_desk.repair_handover rh join stock_v2.job_order_allocation a on a.supplier_line_id=rh.repair_id where a.order_line_id=x.order_line_id and rh.outcome='collected') then raise exception 'Record the repair collection first';end if;
  if exists(select from buying_desk.issue_line where order_line_id=x.order_line_id) and exists(select from stock_v2.trip_plan_line where order_line_id=x.order_line_id) then
   perform pg_advisory_xact_lock(hashtext('stock_v2_inventory_posting'));
   select greatest(0,collected-received) into strict allowed from buying_desk.po_line where id=x.order_line_id;
   select coalesce(sum(q.qty),0) into pending from stock_v2.receipt_verification v cross join lateral stock_v2.po_receipt_rows(v.receipt_action,v.payload) q where v.status='pending' and q.order_line_id=x.order_line_id;
   if x.qty>allowed-pending then raise exception 'Record the trip return first. Only collected quantities may be received.'; end if;
  end if;
 end loop;
 return new;
end $$;
create trigger buying_collected_quantity before insert on stock_v2.receipt_verification for each row execute function buying_desk.guard_receipt();
alter function buying_desk.protect_bo() security definer;

create function buying_desk.run(actor uuid,cmd text,p jsonb,op uuid) returns jsonb language plpgsql set search_path='' as $$
declare adm boolean:=coalesce((stock_v2.workflow_access(actor)->>'is_admin')::boolean,false);
 stores boolean:=coalesce((stock_v2.workflow_access(actor)->>'is_stock')::boolean,false);
 d stock_v2.approval_document; x jsonb; v jsonb; res jsonb; doc uuid; done date; n bigint; q numeric;
 trip stock_v2.town_trip; repair stock_v2.job_supplier_line; plan record; count_expected int; po record;
begin
 perform pg_advisory_xact_lock(hashtext('stock_v2_inventory_posting'));
 perform set_config('jspl.buying_desk','command',true);
 if cmd='submit_jobs' then
  if not stock_v2.can_buy(actor) then raise exception 'Buyer access required';end if;
  res:=stock_v2.job_requirements_command(actor,'submit',p);
  insert into buying_desk.bo(document_id,origin) select a.id,'job' from stock_v2.approval_document a
   where a.request_number in (select value::bigint from jsonb_array_elements_text(res->'requests')) and a.created_by=actor;
  return res;
 elsif cmd='direct' then
  if not(stores or stock_v2.can_buy(actor)) then raise exception 'Buying access required';end if;
  doc:=(p->>'id')::uuid;
  select * into d from stock_v2.approval_document where id=doc for update;
  if found and (not exists(select from buying_desk.bo where document_id=doc and origin='direct') or d.status not in ('draft','rejected') or d.version is distinct from (p->>'version')::int) then raise exception 'This Direct Order has changed or is locked';end if;
  if jsonb_typeof(p->'lines') is distinct from 'array' or jsonb_array_length(p->'lines') not between 1 and 100 or
   not exists(select from stock_v2.owner o join stock_v2.issue_company c using(owner_id) where o.owner_code='TEST_'||(p->>'owner') and c.enabled and o.active)
   or nullif(p->>'date','')::date is null then raise exception 'Enter a valid owner, date and request lines';end if;
  if nullif(p->>'supplier','') is not null and not exists(select from stock_v2.supplier where active and supplier_name=p->>'supplier') then raise exception 'Choose a supplier from the list';end if;
  if exists(select from jsonb_array_elements(p->'lines') l left join stock_v2.item i on i.item_code=l->>'item_code'
    where stock_v2.po_without_job_card(i) is not true or coalesce((l->>'quantity')::numeric,0) not between .000001 and 100000 or (l->>'unit_price')::numeric<0 or
    ((l->>'unit_price' is not null or p->>'submit'='true') and nullif(p->>'supplier','') is null) or (p->>'submit'='true' and l->>'unit_price' is null))
   or exists(select from jsonb_array_elements(p->'lines') l group by l->>'item_code' having count(*)>1) then raise exception 'Check the items, quantities and supplier prices';end if;
  select jsonb_build_object('owner_code',p->>'owner','supplier',p->>'supplier','order_date',p->>'date',
   'contract_id',null::bigint,
   'lines',jsonb_agg(jsonb_build_object('item_code',i.item_code,'item_name',i.item_name,'quantity',(z->>'quantity')::numeric,'unit_price',(z->>'unit_price')::numeric) order by nr)) into v
   from jsonb_array_elements(p->'lines') with ordinality l(z,nr) join stock_v2.item i on i.item_code=z->>'item_code';
  if d.id is null then insert into stock_v2.approval_document(id,kind,status,payload,created_by,updated_by) values(doc,'po',case when p->>'submit'='true' then 'pending' else 'draft' end,v,actor,actor) returning * into d;
   insert into buying_desk.bo values(doc,'direct',now());
  else update stock_v2.approval_document set status=case when p->>'submit'='true' then 'pending' else 'draft' end,payload=v,version=version+1,updated_by=actor,updated_at=now() where id=doc returning * into d;end if;
  return jsonb_build_object('number',d.request_number,'id',d.id);
 end if;
 if cmd='ready_repair' then
  if not stock_v2.can_buy(actor) then raise exception 'Buyer or Admin required';end if;
  select * into strict repair from stock_v2.job_supplier_line where id=(p->>'repair')::bigint and kind='repair' and sent_on is not null and returned_on is null for update;
  if repair.declined_on is null and not exists(select from stock_v2.job_order_allocation a join stock_v2.order_line l using(order_line_id) join stock_v2.order_header h using(order_id) where a.supplier_line_id=repair.id and h.status='approved') then raise exception 'Issue the repair PO before arranging collection';end if;
  insert into buying_desk.repair_ready values(repair.id,actor,now()) on conflict do nothing;return '{}'::jsonb;
 end if;
 if not adm then raise exception 'Admin access required';end if;
 if cmd in ('approve_bo','return_bo') then
  select a.* into strict d from stock_v2.approval_document a join buying_desk.bo b on b.document_id=a.id where a.id=(p->>'id')::uuid and a.status='pending' and a.version=(p->>'version')::int for update of a;
  if cmd='approve_bo' and exists(select from buying_desk.bo_line where id=d.id and price is null) then raise exception 'A supplier price is required on every BO line';end if;
  if cmd='return_bo' and length(btrim(coalesce(p->>'reason','')))<3 then raise exception 'Enter the return reason';end if;
  perform set_config('jspl.job_po_command','authorise',true);
  update stock_v2.approval_document set status=case when cmd='approve_bo' then 'approved' else 'rejected' end,version=version+1,
   approved_by=case when cmd='approve_bo' then actor end,approved_at=case when cmd='approve_bo' then now() end,
   decision_reason=case when cmd='return_bo' then p->>'reason' end,updated_by=actor,updated_at=now() where id=d.id;
  insert into stock_v2.approval_audit(document_id,actor,action,before_values,after_values,reason) select d.id,actor,case when cmd='approve_bo' then 'approve' else 'reject' end,to_jsonb(d),to_jsonb(a),a.decision_reason from stock_v2.approval_document a where a.id=d.id;
  return jsonb_build_object('number',d.request_number);
 elsif cmd='issue_po' then return buying_desk.issue_po(actor,p);
 elsif cmd='new_trip' then
  if not exists(select from public.app_user_role where user_id=(p->>'driver')::uuid and lower(role_name)='driver' union all select from stock_v2.buying_staff_role where user_id=(p->>'driver')::uuid and role_name='driver') then raise exception 'Choose an assigned driver';end if;
  insert into stock_v2.town_trip(id,trip_date,driver_id,created_by,line_plan) values(gen_random_uuid(),(p->>'date')::date,(p->>'driver')::uuid,actor,true) returning * into trip;
  return jsonb_build_object('number',trip.trip_number,'id',trip.id);
 end if;
 select * into strict trip from stock_v2.town_trip where id=(p->>'trip')::uuid and line_plan and finalised_at is null and plan_version=(p->>'version')::int for update;
 if cmd='plan_repair' then
  select * into strict repair from stock_v2.job_supplier_line where id=(p->>'repair')::bigint and kind='repair' and supplier_id is not null and returned_on is null for update;
  if exists(select from buying_desk.repair_handover where repair_id=repair.id and outcome='collected') then raise exception 'Repair already collected';end if;
  if repair.sent_on is not null and repair.declined_on is null and not exists(select from buying_desk.repair_ready where repair_id=repair.id) then raise exception 'Mark this repair ready first';end if;
  insert into buying_desk.repair_handover(trip_id,repair_id,movement) values(trip.id,repair.id,case when repair.sent_on is null then 'drop' else 'collect' end);
 elsif cmd='plan_collection' then
  select * into strict po from buying_desk.po_line where id=(p->>'line')::bigint and status='approved' and trip_id is null and to_collect>0 and kind is distinct from 'repair';
  if not exists(select from buying_desk.issue_line where order_line_id=po.id) then raise exception 'Use the existing planner for legacy POs';end if;
  insert into stock_v2.trip_plan_line(trip_id,order_line_id,quantity,payment_basis,terms_note) values(trip.id,po.id,po.to_collect,stock_v2.po_payment_basis(po.terms),stock_v2.trip_terms_note(po.terms));
 elsif cmd='return_trip' then
  if jsonb_typeof(p->'lines') is distinct from 'array' or jsonb_typeof(p->'repairs') is distinct from 'array' or jsonb_typeof(p->'payments') is distinct from 'array' then raise exception 'Review all trip outcomes';end if;
  select count(*) into count_expected from stock_v2.trip_plan_line where trip_id=trip.id;
  if count_expected<>jsonb_array_length(p->'lines') or count_expected<>(select count(distinct z->>'line') from jsonb_array_elements(p->'lines') z) then raise exception 'Record each planned collection once';end if;
  for x in select value from jsonb_array_elements(p->'lines') loop
   select * into strict plan from stock_v2.trip_plan_detail where trip_id=trip.id and order_line_id=(x->>'line')::bigint;
   q:=(x->>'quantity')::numeric;if q is null or q<plan.posted+plan.pending or q>plan.quantity then raise exception 'Check the collected quantity';end if;
   insert into buying_desk.trip_return_line values(trip.id,plan.order_line_id,plan.quantity,q,actor);
  end loop;
  select count(*) into count_expected from buying_desk.repair_handover where trip_id=trip.id;
  if count_expected<>jsonb_array_length(p->'repairs') or count_expected<>(select count(distinct z->>'repair') from jsonb_array_elements(p->'repairs') z) then raise exception 'Record each repair handover once';end if;
  for x in select value from jsonb_array_elements(p->'repairs') loop
   select * into strict plan from buying_desk.repair_handover where trip_id=trip.id and repair_id=(x->>'repair')::bigint;
   if x->>'outcome' is null or not ((plan.movement='drop' and x->>'outcome' in ('delivered','not delivered')) or (plan.movement='collect' and x->>'outcome' in ('collected','still with supplier'))) then raise exception 'Select the actual repair handover';end if;
   update buying_desk.repair_handover set outcome=x->>'outcome',recorded_by=actor,recorded_at=now() where trip_id=trip.id and repair_id=plan.repair_id;
   if x->>'outcome'='delivered' then update stock_v2.job_supplier_line set sent_on=trip.trip_date where id=plan.repair_id and sent_on is null;if not found then raise exception 'This repair was already sent';end if; end if;
  end loop;
  for x in select value from jsonb_array_elements(p->'payments') loop
   n:=(x->>'po')::bigint;q:=(x->>'amount')::numeric;
   if not exists(select from stock_v2.trip_plan_detail where trip_id=trip.id and order_id=n union all select from buying_desk.repair_handover rh join stock_v2.job_order_allocation a on a.supplier_line_id=rh.repair_id join stock_v2.order_line l using(order_line_id) where rh.trip_id=trip.id and rh.movement='collect' and l.order_id=n)
    or q is null or q<>round(q,2) or q<=0 or q>(select sum(ordered_quantity*ordered_unit_price) from stock_v2.order_line where order_id=n)-coalesce((select sum(amount) from buying_desk.trip_payment where po_id=n),0) then raise exception 'Check the PO and payment balance';end if;
   insert into buying_desk.trip_payment(trip_id,po_id,amount,reference,actor) values(trip.id,n,q,nullif(btrim(x->>'reference'),''),actor);
  end loop;
  update stock_v2.town_trip set finalised_at=now(),finalised_by=actor where id=trip.id;
 else raise exception 'Unknown buying action';end if;
 update stock_v2.town_trip set plan_version=plan_version+1 where id=trip.id;
 return jsonb_build_object('number',trip.trip_number);
end $$;

create function buying_desk.snapshot(actor uuid) returns jsonb language sql stable set search_path='' as $$
select jsonb_build_object(
 'access',stock_v2.workflow_access(actor)||jsonb_build_object('is_buyer',stock_v2.can_buy(actor)),
 'bos',coalesce((select jsonb_agg(to_jsonb(b)||jsonb_build_object('date',d.payload->>'order_date','reason',d.decision_reason) order by b.number desc,b.position) from buying_desk.bo_line b join stock_v2.approval_document d on d.id=b.id),'[]'),
 'pos',coalesce((select jsonb_agg(to_jsonb(p)||jsonb_build_object('reference',h.order_number) order by p.po desc,p.id) from buying_desk.po_line p join stock_v2.order_header h on h.order_id=p.po),'[]'),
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
 'items',coalesce((select jsonb_agg(jsonb_build_object('id',i.item_code,'label',i.item_name) order by i.item_name) from stock_v2.item i where stock_v2.po_without_job_card(i)),'[]')
);$$;
create function buying_desk.api(cmd text,p jsonb,op uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); permissions jsonb; previous buying_desk.command_log; result jsonb;
begin
 if actor is null then raise exception 'Please sign in';end if;
 permissions:=stock_v2.workflow_access(actor);
 if not (coalesce((permissions->>'is_admin')::boolean,false) or coalesce((permissions->>'is_stock')::boolean,false) or coalesce(stock_v2.can_buy(actor),false)) then raise exception 'Buying access required';end if;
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
end $$;
create function public.jspl_buying_desk(p_command text,p_payload jsonb default '{}',p_operation uuid default null) returns jsonb language sql security invoker set search_path='' as $$
 select buying_desk.api(p_command,p_payload,p_operation);
$$;
revoke all on all tables in schema buying_desk from public,anon,authenticated;
revoke all on all functions in schema buying_desk from public,anon,authenticated;
revoke all on function public.jspl_buying_desk(text,jsonb,uuid) from public,anon;
grant usage on schema buying_desk to authenticated;
grant execute on function buying_desk.api(text,jsonb,uuid), public.jspl_buying_desk(text,jsonb,uuid) to authenticated;
notify pgrst,'reload schema';
