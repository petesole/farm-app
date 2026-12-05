create table buying_desk.reallocation (
 id uuid primary key,source_part bigint not null references stock_v2.job_card_part,target_part bigint not null references stock_v2.job_card_part,
 quantity numeric not null check(quantity>0),status text not null default 'pending' check(status in ('pending','approved','returned')),reason text,
 requested_by uuid not null references auth.users,requested_at timestamptz not null default now(),decided_by uuid references auth.users,decided_at timestamptz,
 check(source_part<>target_part)
);
create unique index buying_pending_move on buying_desk.reallocation(source_part,target_part) where status='pending';
alter table buying_desk.reallocation enable row level security;
create function buying_desk.move_reserved(actor uuid,cmd text,p jsonb,op uuid) returns jsonb language plpgsql set search_path='' as $$
declare a stock_v2.job_card_part;b stock_v2.job_card_part;m buying_desk.reallocation;q numeric;outstanding numeric;
begin
 perform pg_advisory_xact_lock(hashtext('stock_v2_inventory_posting'));
 if cmd='request_move' then
  if not stock_v2.can_buy(actor) and not coalesce((stock_v2.workflow_access(actor)->>'is_stock')::boolean,false) then raise exception 'Buying or Stores access required';end if;
  m.source_part:=(p->>'source')::bigint;m.target_part:=(p->>'target')::bigint;m.quantity:=(p->>'quantity')::numeric;
 else
  perform stock_v2.workflow_require(actor,true);
  select * into strict m from buying_desk.reallocation where id=(p->>'id')::uuid and status='pending' for update;
  if cmd='return_move' then
   if length(trim(coalesce(p->>'reason','')))<3 then raise exception 'Give a reason for returning the request';end if;
   update buying_desk.reallocation set status='returned',reason=p->>'reason',decided_by=actor,decided_at=now() where id=m.id;
   return '{}'::jsonb;
  end if;
 end if;
 select * into strict a from stock_v2.job_card_part where id=m.source_part for update;
 select * into strict b from stock_v2.job_card_part where id=m.target_part for update;
 if a.job_id=b.job_id or a.item_id<>b.item_id or b.owner_id is distinct from a.owner_id or a.owner_id is null then raise exception 'Select the same stock item and owner on two different Job Cards';end if;
 if exists(select from stock_v2.job_card where id in (a.job_id,b.job_id) and closed_at is not null) then raise exception 'Both Job Cards must be open';end if;
 select quantity into strict q from stock_v2.job_part_reserved where part_id=a.id;
 select r.quantity-r.cancelled-r.issued_reserved into strict outstanding from stock_v2.job_requirements r where r.part_id=b.id;
 if m.quantity is null or m.quantity<=0 or m.quantity>least(q,outstanding) then raise exception 'The held stock or target requirement has changed';end if;
 if cmd='request_move' then
  insert into buying_desk.reallocation(id,source_part,target_part,quantity,requested_by) values(op,a.id,b.id,m.quantity,actor);
 else
  insert into stock_v2.job_part_reservation_event(id,part_id,quantity_delta,actor) values(gen_random_uuid(),a.id,-m.quantity,actor);
  insert into stock_v2.job_part_reservation_event(id,part_id,quantity_delta,actor) values(gen_random_uuid(),b.id,m.quantity,actor);
  update buying_desk.reallocation set status='approved',decided_by=actor,decided_at=now() where id=m.id;
 end if;
 return jsonb_build_object('id',coalesce(m.id,op));
end $$;
create table buying_desk.released_to_bo (
 trip_id uuid not null,order_line_id bigint not null,quantity numeric not null check(quantity>0),reason text not null,actor uuid not null references auth.users,
 primary key(trip_id,order_line_id),foreign key(trip_id,order_line_id) references buying_desk.trip_return_line
);
alter table buying_desk.released_to_bo enable row level security;
create function buying_desk.release_shortfall(actor uuid,p jsonb) returns void language plpgsql set search_path='' as $$
declare x jsonb;rl buying_desk.trip_return_line;il buying_desk.issue_line;a stock_v2.job_order_allocation;released numeric;value_left numeric;
begin
 for x in select value from jsonb_array_elements(p->'lines') where value->>'shortfall'='release' loop
  select * into strict rl from buying_desk.trip_return_line where trip_id=(p->>'trip')::uuid and order_line_id=(x->>'line')::bigint;
  select * into strict il from buying_desk.issue_line where order_line_id=rl.order_line_id;
  released:=rl.planned-rl.collected;
  if released<=0 or length(btrim(coalesce(x->>'reason','')))<3 then raise exception 'Enter the reason for returning an uncollected quantity to its BO';end if;
  insert into buying_desk.released_to_bo values(rl.trip_id,rl.order_line_id,released,btrim(x->>'reason'),actor);
  select sum((l.ordered_quantity-coalesce(v.qty,0))*l.ordered_unit_price) into value_left from stock_v2.order_line l
  left join lateral(select sum(quantity) qty from buying_desk.released_to_bo where order_line_id=l.order_line_id) v on true where l.order_id=il.po_id;
  if value_left<(select coalesce(sum(amount),0) from buying_desk.trip_payment where po_id=il.po_id) then raise exception 'This stock is prepaid. Keep it on the PO for collection.';end if;
  select * into a from stock_v2.job_order_allocation where order_line_id=il.order_line_id;
  if found then
   insert into stock_v2.job_order_allocation(document_id,position,part_id,supplier_line_id,quantity) values(il.bo_id,il.position,a.part_id,a.supplier_line_id,released)
   on conflict(document_id,position) do update set quantity=stock_v2.job_order_allocation.quantity+excluded.quantity;
  end if;
 end loop;
end $$;
-- Preserve the supplier copy while releasing only uncollected, unpaid quantities.
do $views$
declare original text;
begin
 original:=rtrim(pg_get_viewdef('buying_desk.bo_line'::regclass,true),E'; \r\n\t');
 execute 'create or replace view buying_desk.bo_line with(security_invoker=true) as with base as ('||original||') select b.id,b.number,b.origin,b.status,b.version,b.owner,b.supplier,b.position,b.line,b.item,b.destination,b.job_number,b.job_id,b.authorised,b.price,b.available+coalesce(x.qty,0) available from base b left join lateral(select sum(r.quantity) qty from buying_desk.released_to_bo r join buying_desk.issue_line i using(order_line_id) join stock_v2.order_header h on h.order_id=i.po_id where i.bo_id=b.id and i.position=b.position and h.status<>''cancelled'') x on true';
 original:=rtrim(pg_get_viewdef('buying_desk.po_line'::regclass,true),E'; \r\n\t');
 execute 'create or replace view buying_desk.po_line with(security_invoker=true) as with base as ('||original||') select p.id,p.po,p.supplier,p.owner,p.status,p.terms,p.date,p.quantity,p.price,p.received,p.item,p.job_id,p.job_number,p.destination,p.kind,p.ref,p.bo_id,p.bo_number,p.trip_id,p.trip_number,p.collected,p.completed_trips,greatest(0,p.to_collect-coalesce(x.qty,0)) to_collect,p.paid,coalesce(x.qty,0) released from base p left join lateral(select sum(quantity) qty from buying_desk.released_to_bo r where r.order_line_id=p.id) x on true';
 original:=pg_get_viewdef('stock_v2.job_requirements'::regclass,true);
 if position('COALESCE(l.ordered_quantity, a.quantity)' in original)=0 then raise exception 'Job Card commitment calculation has changed';end if;
 execute 'create or replace view stock_v2.job_requirements with(security_invoker=true) as '||replace(original,'COALESCE(l.ordered_quantity, a.quantity)','(COALESCE(l.ordered_quantity, a.quantity)-coalesce((select sum(rel.quantity) from buying_desk.released_to_bo rel where rel.order_line_id=l.order_line_id),0))');
end $views$;
create function buying_desk.guard_release() returns trigger language plpgsql security definer set search_path='' as $$
declare x record;available numeric;pending numeric;
begin
 for x in select order_line_id,sum(qty) qty from stock_v2.po_receipt_rows(new.receipt_action,new.payload) group by order_line_id loop
  if exists(select from buying_desk.released_to_bo where order_line_id=x.order_line_id) then
   perform pg_advisory_xact_lock(hashtext('stock_v2_inventory_posting'));
   select quantity-received-released into strict available from buying_desk.po_line where id=x.order_line_id;
   select coalesce(sum(q.qty),0) into pending from stock_v2.trip_receipt_quantities q where q.order_line_id=x.order_line_id and q.status='pending';
   if x.qty+pending>available then raise exception 'The remaining quantity was returned to the BO';end if;
  end if;
 end loop;
 return new;
end $$;
create trigger buying_released_quantity before insert on stock_v2.receipt_verification for each row execute function buying_desk.guard_release();
alter function buying_desk.run(uuid,text,jsonb,uuid) rename to receipt_command;
create function buying_desk.run(actor uuid,cmd text,p jsonb,op uuid) returns jsonb language plpgsql set search_path='' as $$
declare res jsonb;
begin
 if cmd in ('request_move','approve_move','return_move') then return buying_desk.move_reserved(actor,cmd,p,op);end if;
 res:=buying_desk.receipt_command(actor,cmd,p,op);
 if cmd='return_trip' then perform buying_desk.release_shortfall(actor,p);end if;
 return res;
end $$;
alter function buying_desk.snapshot(uuid) rename to receipt_snapshot;
create function buying_desk.snapshot(actor uuid) returns jsonb language sql stable set search_path='' as $$
 select buying_desk.receipt_snapshot(actor)||jsonb_build_object('moves',coalesce((select jsonb_agg(jsonb_build_object('id',m.id,'from_job',a.job_number,'source',a.destination,'to_job',b.job_number,'target',b.destination,'item',b.description,'quantity',m.quantity,'status',m.status,'reason',m.reason) order by m.requested_at desc) from buying_desk.reallocation m join stock_v2.job_requirements a on a.part_id=m.source_part join stock_v2.job_requirements b on b.part_id=m.target_part),'[]'))
$$;
revoke all on all tables in schema buying_desk from public,anon,authenticated;
revoke all on function buying_desk.run(uuid,text,jsonb,uuid),buying_desk.move_reserved(uuid,text,jsonb,uuid),buying_desk.snapshot(uuid),buying_desk.release_shortfall(uuid,jsonb),buying_desk.guard_release() from public,anon,authenticated;
