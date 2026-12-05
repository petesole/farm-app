-- Admin cancellation carries a reason and preserves the issued supplier copy.
create table buying_desk.bo_cancellation(
 id uuid primary key,bo_id uuid not null references buying_desk.bo,position int not null,
 quantity numeric not null check(quantity>0),reason text not null,actor uuid not null references auth.users,at timestamptz not null default now()
);
alter table buying_desk.bo_cancellation enable row level security;
create index buying_cancel_bo_position on buying_desk.bo_cancellation(bo_id,position);
alter table buying_desk.released_to_bo add column release_id uuid not null default gen_random_uuid();
alter table buying_desk.released_to_bo drop constraint released_to_bo_pkey,add primary key(release_id),add unique(trip_id,order_line_id);
alter table buying_desk.released_to_bo alter column trip_id drop not null;
do $views$ declare original text;
begin
 original:=rtrim(pg_get_viewdef('buying_desk.bo_line'::regclass,true),E'; \r\n\t');
 execute 'create or replace view buying_desk.bo_line with(security_invoker=true) as with base as ('||original||') select b.id,b.number,b.origin,b.status,b.version,b.owner,b.supplier,b.position,b.line,b.item,b.destination,b.job_number,b.job_id,b.authorised,b.price,b.available-coalesce(x.qty,0) available,coalesce(x.qty,0) cancelled from base b left join lateral(select sum(c.quantity) qty from buying_desk.bo_cancellation c where c.bo_id=b.id and c.position=b.position) x on true';
 original:=rtrim(pg_get_viewdef('stock_v2.trip_job_progress'::regclass,true),E'; \r\n\t');
 execute 'create or replace view stock_v2.trip_job_progress with(security_invoker=true) as with base as ('||original||') select p.key,p.stage,p.qty-coalesce(c.cancelled,0) qty,p.po,p.trip,p.invoice,p.receipt_date,p.price,p.supplier,p.source,p.job_id,p.job_number,p.card_type,p.destination,p.category_name,p.description,p.ref from base p left join buying_desk.bo_line c on p.po=''BO-''||c.number and c.line->>''source_key''=p.key and p.stage=''Awaiting PO issue'' where p.qty>coalesce(c.cancelled,0)';
end $views$;
create function buying_desk.cancel_balance(actor uuid,cmd text,p jsonb,op uuid) returns jsonb language plpgsql set search_path='' as $$
declare reason text:=btrim(p->>'reason');b buying_desk.bo_line;r buying_desk.po_line; a stock_v2.job_order_allocation; il buying_desk.issue_line;
begin
 perform stock_v2.workflow_require(actor,true);
 perform pg_advisory_xact_lock(hashtext('stock_v2_inventory_posting'));
 if length(coalesce(reason,''))<3 then raise exception 'Give a cancellation reason';end if;
 if cmd='cancel_bo_balance' then
  select * into strict b from buying_desk.bo_line where id=(p->>'bo')::uuid and position=(p->>'position')::int and status='approved';
  if b.available<=0 or b.available is distinct from (p->>'expected')::numeric then raise exception 'Outstanding BO quantity has changed';end if;
  insert into buying_desk.bo_cancellation(id,bo_id,position,quantity,reason,actor) values(op,b.id,b.position,b.available,reason,actor);
 else
  select * into strict r from buying_desk.po_line where id=(p->>'line')::bigint and status='approved' and bo_id is not null;
  if r.paid>0 or r.trip_id is not null or exists(select from stock_v2.trip_receipt_quantities q where q.order_line_id=r.id and q.status='pending') then raise exception 'Review the payment, open town trip or pending receipt first';end if;
  if r.to_collect<=0 or r.to_collect is distinct from (p->>'expected')::numeric then raise exception 'Uncollected quantity has changed';end if;
  insert into buying_desk.released_to_bo(trip_id,order_line_id,quantity,reason,actor) values(null,r.id,r.to_collect,reason,actor);
  select * into strict il from buying_desk.issue_line where order_line_id=r.id;
  select * into a from stock_v2.job_order_allocation where order_line_id=r.id;
  if found then insert into stock_v2.job_order_allocation(document_id,position,part_id,supplier_line_id,quantity) values(il.bo_id,il.position,a.part_id,a.supplier_line_id,r.to_collect) on conflict(document_id,position) do update set quantity=stock_v2.job_order_allocation.quantity+excluded.quantity;end if;
 end if;
 return '{}'::jsonb;
end $$;
alter function buying_desk.run(uuid,text,jsonb,uuid) rename to allocation_command;
create function buying_desk.run(actor uuid,cmd text,p jsonb,op uuid) returns jsonb language plpgsql set search_path='' as $$
begin
 if cmd in ('cancel_bo_balance','cancel_po_balance') then return buying_desk.cancel_balance(actor,cmd,p,op);end if;
 return buying_desk.allocation_command(actor,cmd,p,op);
end $$;
revoke all on buying_desk.bo_cancellation from public,anon,authenticated;
revoke all on function buying_desk.run(uuid,text,jsonb,uuid),buying_desk.cancel_balance(uuid,text,jsonb,uuid) from public,anon,authenticated;
