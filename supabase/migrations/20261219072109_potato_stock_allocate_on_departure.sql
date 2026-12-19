
-- Departure stock allocation is independent of price entry; never invent stock.
create or replace function potato_market_private.reconcile_departures(p_season_id bigint)
returns void language plpgsql security definer set search_path='' as $$
declare dep record; l record; g record; remaining integer; take_qty integer; contract_id uuid; contract_count integer; matching_contracts integer;
begin
 perform pg_catalog.pg_advisory_xact_lock(742219,1);
 for dep in
  select d.dispatch_id,d.season_id,w.customer_id,
    (coalesce(w.second_at,w.first_at,w.local_created_at) at time zone 'Africa/Harare')::date departure_date,
    s.sale_id
  from public.wb_potato_dispatch d
  join public.wb_scale_transaction w on w.transaction_id=d.wb_transaction_id
  join public.season se on se.season_id=d.season_id
  left join public.potato_market_sale s on s.dispatch_id=d.dispatch_id
  where d.season_id=p_season_id and not coalesce(se.season_complete,false)
    and d.status in ('issued','pending_stock') and w.status='completed'
    and not exists(select 1 from public.potato_stock_allocation a where a.dispatch_id=d.dispatch_id and a.kind in ('presale_dispatch','divert'))
    and exists(select 1 from public.wb_potato_dispatch_line dl0 where dl0.dispatch_id=d.dispatch_id and dl0.pockets>
        coalesce((select sum(a.pockets) from public.potato_stock_allocation a where a.dispatch_id=d.dispatch_id and a.size_code=dl0.size_code and a.kind='normal_dispatch'),0))
  order by coalesce(w.second_at,w.first_at,w.local_created_at),w.official_slip_number,d.dispatch_id
 loop
  -- Never automatically divert a contract. An unpriced matching customer collects
  -- a unique fully covered active pre-sale first; ambiguous collections stay for admin review.
  if dep.sale_id is null and not exists(select 1 from public.potato_stock_allocation a where a.dispatch_id=dep.dispatch_id) then
   select count(*) into matching_contracts from public.potato_presale c
    where c.season_id=dep.season_id and c.customer_id=dep.customer_id and c.status='active'
      and exists(select 1 from public.potato_presale_position_v pp where pp.presale_id=c.presale_id and pp.collected_pockets<pp.contracted_pockets);
   if matching_contracts>0 then
    select count(*),min(c.presale_id::text)::uuid into contract_count,contract_id
    from public.potato_presale c
    where c.season_id=dep.season_id and c.customer_id=dep.customer_id and c.status='active'
      and not exists(
       select 1 from public.wb_potato_dispatch_line dl
       where dl.dispatch_id=dep.dispatch_id and dl.pockets>0 and dl.pockets>coalesce((
        select sum(case when a.kind='reserve' then a.pockets when a.kind in ('divert','presale_dispatch') then -a.pockets else 0 end)
        from public.potato_stock_allocation a join public.wb_potato_grading_batch b using(grading_id)
        where a.presale_id=c.presale_id and a.size_code=dl.size_code and b.status='posted' and b.grading_date<=dep.departure_date),0));
    if contract_count=1 then
     for l in select size_code,pockets from public.wb_potato_dispatch_line where dispatch_id=dep.dispatch_id and pockets>0 loop
      remaining:=l.pockets;
      for g in select a.grading_id,b.grading_date,
       sum(case when a.kind='reserve' then a.pockets when a.kind in ('divert','presale_dispatch') then -a.pockets else 0 end) available
       from public.potato_stock_allocation a join public.wb_potato_grading_batch b using(grading_id)
       where a.presale_id=contract_id and a.size_code=l.size_code and b.status='posted' and b.grading_date<=dep.departure_date
       group by a.grading_id,b.grading_date
       having sum(case when a.kind='reserve' then a.pockets when a.kind in ('divert','presale_dispatch') then -a.pockets else 0 end)>0
       order by b.grading_date,a.grading_id
      loop
       exit when remaining=0;
       take_qty:=least(remaining,g.available);
       insert into public.potato_stock_allocation(grading_id,size_code,kind,pockets,presale_id,dispatch_id,reason)
       values(g.grading_id,l.size_code,'presale_dispatch',take_qty,contract_id,dep.dispatch_id,'Automatic departure: matching prepaid contract');
       remaining:=remaining-take_qty;
      end loop;
      if remaining<>0 then raise exception 'Pre-sale departure reconciliation changed concurrently'; end if;
     end loop;
    end if;
    continue;
   end if;
  end if;
  -- Normal stock is assigned FIFO by real departure date. Missing historical grading
  -- is left outstanding, never covered by a grade from after the truck left.
  for l in select dl.size_code,dl.pockets-coalesce((
    select sum(a.pockets) from public.potato_stock_allocation a where a.dispatch_id=dep.dispatch_id
     and a.size_code=dl.size_code and a.kind='normal_dispatch'),0) remaining
    from public.wb_potato_dispatch_line dl where dl.dispatch_id=dep.dispatch_id and dl.pockets>0
  loop
   remaining:=greatest(l.remaining,0);
   for g in select grading_id,normal_available from public.potato_grade_pool_v
    where season_id=dep.season_id and size_code=l.size_code and normal_available>0 and grading_date<=dep.departure_date
      and tracecode_id is not null order by grading_date,grading_id
   loop
    exit when remaining=0;
    take_qty:=least(remaining,g.normal_available);
    insert into public.potato_stock_allocation(grading_id,size_code,kind,pockets,dispatch_id,reason)
    values(g.grading_id,l.size_code,'normal_dispatch',take_qty,dep.dispatch_id,'Automatic departure FIFO; actual posted grading only');
    remaining:=remaining-take_qty;
   end loop;
  end loop;
  if dep.sale_id is not null then
   insert into public.potato_market_field_allocation(sale_id,tracecode_id,size_code,pockets)
   select dep.sale_id,b.tracecode_id,a.size_code,sum(a.pockets)::integer
    from public.potato_stock_allocation a join public.wb_potato_grading_batch b using(grading_id)
    where a.dispatch_id=dep.dispatch_id and a.kind='normal_dispatch'
    group by b.tracecode_id,a.size_code
   on conflict (sale_id,tracecode_id,size_code) do update set pockets=excluded.pockets;
  end if;
 end loop;
end $$;
revoke all on function potato_market_private.reconcile_departures(bigint) from public,anon,authenticated;
create or replace function potato_market_private.reconcile_departure_trigger()
returns trigger language plpgsql security definer set search_path='' as $$
declare season_key bigint;
begin
 if tg_table_name='wb_potato_dispatch_line' then
  select season_id into season_key from public.wb_potato_dispatch where dispatch_id=new.dispatch_id;
 elsif tg_table_name='wb_potato_grading_line' then
  select season_id into season_key from public.wb_potato_grading_batch where grading_id=new.grading_id;
 else season_key:=new.season_id;
 end if;
 if season_key is not null then perform potato_market_private.reconcile_departures(season_key); end if;
 return null;
end $$;
revoke all on function potato_market_private.reconcile_departure_trigger() from public,anon,authenticated;
create constraint trigger potato_departure_allocate
after insert on public.wb_potato_dispatch_line deferrable initially deferred
for each row execute function potato_market_private.reconcile_departure_trigger();
create constraint trigger potato_departure_reconcile_grading
after insert or update on public.wb_potato_grading_line deferrable initially deferred
for each row execute function potato_market_private.reconcile_departure_trigger();
create constraint trigger potato_departure_reconcile_posted_batch
after update of status on public.wb_potato_grading_batch deferrable initially deferred
for each row when (new.status='posted' and old.status is distinct from new.status)
execute function potato_market_private.reconcile_departure_trigger();

create constraint trigger potato_departure_allocate_header
after insert or update on public.wb_potato_dispatch deferrable initially deferred
for each row execute function potato_market_private.reconcile_departure_trigger();


CREATE OR REPLACE FUNCTION public.potato_allocate_outgoing(p_dispatch_id uuid, p_source text, p_presale_id uuid DEFAULT NULL::uuid, p_diversion_reason text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare d public.wb_potato_dispatch; line record; grade record;
        remaining_qty integer; take_qty integer; available_qty integer; contract_line record;
begin
  if not potato_market_private.is_admin() then
    raise exception 'Admin access required' using errcode='42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(742219,1);
  select * into d from public.wb_potato_dispatch
   where dispatch_id=p_dispatch_id and status in ('issued','pending_stock') for update;
  if not found then raise exception 'Issued D-Note not found'; end if;
  if p_source not in ('normal','presale','divert') then raise exception 'Choose normal stock, pre-sale collection or authorised diversion'; end if;
  if exists(select 1 from public.potato_stock_allocation where dispatch_id=p_dispatch_id)
  then raise exception 'D-Note already allocated; use an audited correction'; end if;
  -- Normal departures are reconciled independently of pricing. Explicit contract
  -- collection/diversion is not blocked by an unrelated earlier normal shortage.
  if p_source in ('presale','divert') and
    not exists(select 1 from public.potato_presale s
     where s.presale_id=p_presale_id and s.season_id=d.season_id and s.status='active')
  then raise exception 'Active pre-sale required'; end if;
  for line in select size_code,pockets from public.wb_potato_dispatch_line
               where dispatch_id=p_dispatch_id and pockets>0 loop
    remaining_qty:=line.pockets;
    if p_source='normal' then
      for grade in select * from public.potato_grade_pool_v where season_id=d.season_id
        and size_code=line.size_code and normal_available>0 order by grading_date,grading_id loop
        exit when remaining_qty=0;
        take_qty:=least(grade.normal_available,remaining_qty);
        insert into public.potato_stock_allocation(grading_id,size_code,kind,pockets,dispatch_id)
        values(grade.grading_id,line.size_code,'normal_dispatch',take_qty,p_dispatch_id);
        remaining_qty:=remaining_qty-take_qty;
      end loop;
    else
      select * into contract_line from public.potato_presale_line
       where presale_id=p_presale_id and size_code=line.size_code;
      if not found then raise exception 'Size % is not in the selected pre-sale',line.size_code; end if;
      for grade in select g.*,coalesce(sum(case when a.kind='reserve' and a.presale_id=p_presale_id then a.pockets
        when a.kind in ('divert','presale_dispatch') and a.presale_id=p_presale_id then -a.pockets else 0 end),0) as contract_available
        from public.potato_grade_pool_v g
        left join public.potato_stock_allocation a on a.grading_id=g.grading_id and a.size_code=g.size_code
        where g.season_id=d.season_id and g.tracecode_id=(select tracecode_id from public.potato_presale where presale_id=p_presale_id)
         and g.size_code=line.size_code
        group by g.grading_id,g.grading_date,g.season_id,g.tracecode_id,g.size_code,g.graded_pockets,g.normal_available,g.reserved_available
        having coalesce(sum(case when a.kind='reserve' and a.presale_id=p_presale_id then a.pockets
          when a.kind in ('divert','presale_dispatch') and a.presale_id=p_presale_id then -a.pockets else 0 end),0)>0
        order by g.grading_date,g.grading_id loop
        exit when remaining_qty=0;
        take_qty:=least(grade.contract_available,remaining_qty);
        if p_source='presale' then
          insert into public.potato_stock_allocation(grading_id,size_code,kind,pockets,presale_id,dispatch_id)
          values(grade.grading_id,line.size_code,'presale_dispatch',take_qty,p_presale_id,p_dispatch_id);
        else
          if nullif(btrim(coalesce(p_diversion_reason,'')),'') is null then raise exception 'Diversion reason required'; end if;
          insert into public.potato_stock_allocation(grading_id,size_code,kind,pockets,presale_id,dispatch_id,reason)
          values(grade.grading_id,line.size_code,'divert',take_qty,p_presale_id,p_dispatch_id,p_diversion_reason);
          insert into public.potato_stock_allocation(grading_id,size_code,kind,pockets,dispatch_id)
          values(grade.grading_id,line.size_code,'normal_dispatch',take_qty,p_dispatch_id);
        end if;
        remaining_qty:=remaining_qty-take_qty;
      end loop;
    end if;
    if remaining_qty>0 then raise exception 'Insufficient % stock: short by % pockets',line.size_code,remaining_qty; end if;
  end loop;
end $function$
;

CREATE OR REPLACE FUNCTION public.potato_market_allocate_and_price(p_dispatch_id uuid, p_source text, p_presale_id uuid, p_lines jsonb, p_reason text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare sid uuid; rec record; expected integer; has_positive integer; dispatch_status text; season_key bigint;
begin
 if not potato_market_private.is_admin() then
   raise exception 'Admin access required' using errcode='42501'; end if;
 if p_source is null or p_source not in ('normal','presale','divert') then raise exception 'Choose stock source'; end if;
 perform pg_catalog.pg_advisory_xact_lock(742219,1);
 select d.status,d.season_id into dispatch_status,season_key
 from public.wb_potato_dispatch d join public.wb_scale_transaction w
   on w.transaction_id=d.wb_transaction_id
 where d.dispatch_id=p_dispatch_id and d.status in ('issued','pending_stock') and w.status='completed'
 for update of d;
 if not found then raise exception 'Completed potato D-Note not found'; end if;
 if exists(select 1 from public.potato_market_sale s where s.dispatch_id=p_dispatch_id)
   then raise exception 'D-Note has a saved sale; use an audited correction'; end if;
 select count(*) into has_positive from public.wb_potato_dispatch_line
 where dispatch_id=p_dispatch_id and pockets>0;
 if has_positive<=0 then raise exception 'D-Note must have positive pockets'; end if;
 if p_source in ('normal','divert') then
   if jsonb_typeof(p_lines) is distinct from 'object' or
      (select count(*) from jsonb_object_keys(p_lines))<>has_positive
       then raise exception 'Enter a price for every positive D-Note size'; end if;
   for rec in select size_code,pockets from public.wb_potato_dispatch_line
     where dispatch_id=p_dispatch_id and pockets>0 loop
     if coalesce(p_lines->rec.size_code->>'price','') !~ '^[0-9]+([.][0-9]{1,2})?$'
        or (p_lines->rec.size_code->>'price')::numeric<=0
     then raise exception 'Valid price required for %',rec.size_code; end if;
   end loop;
 end if;
 if p_source='normal' and exists(select 1 from public.potato_stock_allocation a where a.dispatch_id=p_dispatch_id and a.kind='presale_dispatch')
 then raise exception 'Pre-sale departure already collected; use an audited correction'; end if;
 -- Normal departure allocation is independent of prices. Existing FIFO rows
 -- remain authoritative; unresolved normal quantities can be priced without inventing stock.
 if p_source<>'normal' then
   if exists(select 1 from public.potato_stock_allocation a where a.dispatch_id=p_dispatch_id)
     then raise exception 'This departure already has a stock allocation; use an audited correction'; end if;
   perform public.potato_allocate_outgoing(p_dispatch_id,p_source,p_presale_id,p_reason);
 end if;
 if p_source='presale' then return null; end if;
 insert into public.potato_market_sale(dispatch_id,sale_date)
 select d.dispatch_id,(coalesce(w.first_at,w.local_created_at) at time zone 'Africa/Harare')::date
 from public.wb_potato_dispatch d join public.wb_scale_transaction w
 on w.transaction_id=d.wb_transaction_id where d.dispatch_id=p_dispatch_id
 returning sale_id into sid;
 if sid is null then raise exception 'Cannot determine D-Note sale date'; end if;
 insert into public.potato_market_sale_line(sale_id,size_code,pockets,price_per_pocket)
 select sid,l.size_code,l.pockets,(p_lines->l.size_code->>'price')::numeric
 from public.wb_potato_dispatch_line l
 where l.dispatch_id=p_dispatch_id and l.pockets>0;
 if p_source='normal' then perform potato_market_private.reconcile_departures(season_key); end if;
 insert into public.potato_market_field_allocation(sale_id,tracecode_id,size_code,pockets)
 select sid,g.tracecode_id,a.size_code,sum(a.pockets)::integer
 from public.potato_stock_allocation a
 join public.wb_potato_grading_batch g on g.grading_id=a.grading_id
 where a.dispatch_id=p_dispatch_id and a.kind='normal_dispatch'
 group by g.tracecode_id,a.size_code
 on conflict (sale_id,tracecode_id,size_code) do update set pockets=excluded.pockets;
 return sid;
end $function$
;

CREATE OR REPLACE FUNCTION public.potato_market_full_context()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare result jsonb;
begin
 if not potato_market_private.is_admin() then
   raise exception 'Admin access required' using errcode='42501'; end if;
 result:=public.potato_market_context();
 result:=jsonb_set(result,'{dispatches}',coalesce((
   select jsonb_agg(jsonb_build_object(
     'dispatch_id',d.dispatch_id,'dnote_number',d.dnote_number,
     'customer_id',w.customer_id,'customer_name',c.customer_name,'market_name',c.customer_name,
     'dnote_date',(coalesce(w.first_at,w.local_created_at) at time zone 'Africa/Harare')::date,
     'counts',(select coalesce(jsonb_object_agg(l.size_code,l.pockets),'{}'::jsonb)
               from public.wb_potato_dispatch_line l where l.dispatch_id=d.dispatch_id))
       order by w.first_at,d.dnote_number)
   from public.wb_potato_dispatch d
   join public.wb_scale_transaction w on w.transaction_id=d.wb_transaction_id
   left join public.wb_customer c on c.customer_id=w.customer_id
   where d.status in ('issued','pending_stock') and w.status='completed'
     and not exists (select 1 from public.potato_market_sale s where s.dispatch_id=d.dispatch_id)
     and not exists (
      select 1 from public.potato_stock_allocation a where a.dispatch_id=d.dispatch_id and a.kind='presale_dispatch'
   )),'[]'::jsonb),true);
 result:=jsonb_set(result,'{presales}',coalesce((
   select jsonb_agg(jsonb_build_object(
    'presale_id',c.presale_id,'reference',c.reference,'contract_date',c.contract_date,
    'customer_id',c.customer_id,'customer_name',cust.customer_name,
    'tracecode_id',c.tracecode_id,'trace_name',t.tracecode_name,
    'status',c.status,'lines',(
      select coalesce(jsonb_agg(jsonb_build_object(
       'size_code',p.size_code,'contracted',p.contracted_pockets,
       'price',p.price_per_pocket,'allocated',p.allocated_to_contract,
       'collected',p.collected_pockets,'awaiting',p.awaiting_grading,
       'reserved',p.reserved_in_storage,'sold_value',p.sales_value)
        order by p.size_code),'[]'::jsonb)
      from public.potato_presale_position_v p where p.presale_id=c.presale_id))
     order by c.contract_date,c.reference)
   from public.potato_presale c
   join public.wb_customer cust on cust.customer_id=c.customer_id
   join public.tracecode t on t.tracecode_id=c.tracecode_id),'[]'::jsonb),true);
 result:=jsonb_set(result,'{pending_stock_by_size}',coalesce((
   select jsonb_agg(jsonb_build_object('size_code',p.size_code,'pockets',p.pockets) order by p.size_code)
   from (
     select l.size_code,sum(greatest(l.pockets-coalesce((
       select sum(a.pockets) from public.potato_stock_allocation a
       where a.dispatch_id=d.dispatch_id and a.size_code=l.size_code and a.kind in ('normal_dispatch','presale_dispatch')
     ),0),0))::bigint pockets
     from public.wb_potato_dispatch d join public.wb_potato_dispatch_line l using(dispatch_id)
     where d.status in ('issued','pending_stock')
     group by l.size_code
   ) p where p.pockets>0),'[]'::jsonb),true);
 result:=jsonb_set(result,'{stock_pools}',coalesce((
  select jsonb_agg(jsonb_build_object(
    'season_id',g.season_id,'tracecode_id',g.tracecode_id,
    'size_code',g.size_code,'normal',g.normal_available,
    'reserved',g.reserved_available,'physical',g.normal_available+g.reserved_available)
    order by g.tracecode_id,g.size_code)
  from (select season_id,tracecode_id,size_code,
        sum(normal_available) normal_available,sum(reserved_available) reserved_available
        from public.potato_grade_pool_v
        group by season_id,tracecode_id,size_code) g),'[]'::jsonb),true);
 result:=jsonb_set(result,'{contract_fields}',coalesce((
   select jsonb_agg(jsonb_build_object('id',t.tracecode_id,'name',t.tracecode_name,'season_id',t.season_id)
     order by t.tracecode_name)
   from public.v_active_tracecodes t where lower(btrim(t.crop_name))='potatoes'),'[]'::jsonb),true);
 result:=jsonb_set(result,'{field_report_v2}',coalesce((
    select jsonb_agg(to_jsonb(r) order by r.tracecode_name,r.sort_order)
    from public.potato_field_report_v2 r),'[]'::jsonb),true);
 result:=jsonb_set(result,'{transaction_rows}',coalesce((
    select jsonb_agg(to_jsonb(r) order by r.entry_date,r.entry_id)
    from public.potato_market_transaction_v r),'[]'::jsonb),true);
 result:=jsonb_set(result,'{pending_dispatches}',coalesce((
   select jsonb_agg(to_jsonb(v) || jsonb_build_object('shortages',coalesce((
    select jsonb_object_agg(l.size_code,l.pockets-s.available_pockets)
    from public.wb_potato_dispatch_line l join public.wb_potato_stock_v s
      on s.season_id=v.season_id and s.size_code=l.size_code
    where l.dispatch_id=v.dispatch_id and l.pockets>s.available_pockets
   ),'{}'::jsonb)) order by v.official_slip_number)
   from public.wb_potato_dispatch_variance_v v where v.status='pending_stock'
 ),'[]'::jsonb),true);
 return result;
end $function$
;

CREATE OR REPLACE FUNCTION potato_market_private.potato_market_statement_context()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare ctx jsonb;
begin
 if not potato_market_private.is_admin() then
   raise exception 'Admin access required' using errcode='42501';
 end if;
 ctx := public.potato_market_extended_context();
 ctx := jsonb_set(ctx,'{pending_market_dnotes}',coalesce((
   select jsonb_agg(jsonb_build_object(
     'dispatch_id',d.dispatch_id,
     'customer_id',w.customer_id,
     'market_name',c.customer_name,
     'dnote_number',d.dnote_number,
     'dnote_date',(coalesce(w.first_at,w.local_created_at) at time zone 'Africa/Harare')::date,
     'pockets',(select coalesce(sum(l.pockets),0)
       from public.wb_potato_dispatch_line l where l.dispatch_id=d.dispatch_id))
     order by coalesce(w.first_at,w.local_created_at),d.dnote_number)
   from public.wb_potato_dispatch d
   join public.wb_scale_transaction w on w.transaction_id=d.wb_transaction_id
   join public.wb_customer c on c.customer_id=w.customer_id
   where d.status in ('issued','pending_stock') and w.status='completed' and w.customer_id is not null
     and not exists (select 1 from public.potato_market_sale s where s.dispatch_id=d.dispatch_id)
     and not exists(select 1 from public.potato_stock_allocation a
                    where a.dispatch_id=d.dispatch_id and a.kind='presale_dispatch')
 ),'[]'::jsonb),true);
 return jsonb_set(ctx,'{season_stock_balances}',coalesce((
   with pending as (
     select d.season_id,l.size_code,sum(l.pockets) pockets
     from public.wb_potato_dispatch d
     join public.wb_potato_dispatch_line l using(dispatch_id)
     where d.status='pending_stock'
     group by d.season_id,l.size_code
   ), seasons_with_stock_activity as (
     select season_id from public.wb_potato_grading_batch where status='posted'
     union
     select season_id from public.wb_potato_dispatch where status in ('issued','pending_stock')
   )
   select jsonb_agg(jsonb_build_object(
     'season_id',s.season_id,'season_name',s.season_name,'size_code',v.size_code,
     'pockets',v.available_pockets-coalesce(p.pockets,0)
   ) order by s.season_name,v.size_code)
   from public.wb_potato_stock_v v
   join public.season s using(season_id)
   join seasons_with_stock_activity a using(season_id)
   left join pending p using(season_id,size_code)
   where not coalesce(s.season_complete,false)
 ),'[]'::jsonb),true);
end $function$
;

create or replace view public.potato_field_report_v2 as  WITH incoming AS (
         SELECT a.tracecode_id,
            sum(a.allocated_kg) AS raw_kg
           FROM (wb_scale_field_allocation a
             JOIN wb_scale_transaction w_1 USING (transaction_id))
          WHERE ((w_1.status = 'completed'::text) AND (w_1.owner_type = 'own'::text) AND (w_1.movement_kind = 'HARVEST_IN'::text))
          GROUP BY a.tracecode_id
        ), processed AS (
         SELECT b.tracecode_id,
            l.size_code,
            sum(l.pockets) AS pockets
           FROM (wb_potato_grading_batch b
             JOIN wb_potato_grading_line l USING (grading_id))
          WHERE (b.status = 'posted'::text)
          GROUP BY b.tracecode_id, l.size_code
        ), waste AS (
         SELECT x.tracecode_id,
            sum(x.waste_kg) AS waste_kg
           FROM ( SELECT a.tracecode_id,
                    w_1.net_kg AS waste_kg
                   FROM ((potato_waste_field_assignment a
                     JOIN wb_scale_transaction w_1 ON ((w_1.transaction_id = a.source_id)))
                     JOIN crop c_1 ON ((c_1.crop_id = w_1.crop_id)))
                  WHERE ((a.source_type = 'scale'::text) AND (w_1.status = 'completed'::text) AND (w_1.movement_kind = 'WASTE_OUT'::text) AND (lower(btrim(c_1.crop_name)) = 'potatoes'::text))
                UNION ALL
                 SELECT a.tracecode_id,
                    m.net_kg AS waste_kg
                   FROM ((potato_waste_field_assignment a
                     JOIN wb_manual_entries m ON ((m.manual_entry_id = a.source_id)))
                     JOIN crop c_1 ON ((c_1.crop_id = m.crop_id)))
                  WHERE ((a.source_type = 'manual'::text) AND (m.status = 'completed'::text) AND (m.movement_kind = 'WASTE_OUT'::text) AND (lower(btrim(c_1.crop_name)) = 'potatoes'::text))) x
          GROUP BY x.tracecode_id
        ), stock AS (
         SELECT potato_grade_pool_v.tracecode_id,
            potato_grade_pool_v.size_code,
            (sum((potato_grade_pool_v.normal_available + potato_grade_pool_v.reserved_available)))::bigint AS pockets
           FROM potato_grade_pool_v
          GROUP BY potato_grade_pool_v.tracecode_id, potato_grade_pool_v.size_code
        ), sold_normal AS (
 select b.tracecode_id,a.size_code,sum(a.pockets) pockets,
  sum(a.pockets::numeric*coalesce(sl.price_per_pocket,0)) value
 from public.potato_stock_allocation a
 join public.wb_potato_grading_batch b using(grading_id)
 join public.wb_potato_dispatch d on d.dispatch_id=a.dispatch_id and d.status in ('issued','pending_stock')
 left join public.potato_market_sale s on s.dispatch_id=d.dispatch_id
 left join public.potato_market_sale_line sl on sl.sale_id=s.sale_id and sl.size_code=a.size_code
 where a.kind='normal_dispatch'
 group by b.tracecode_id,a.size_code
), sold_presale AS (
         SELECT potato_presale_position_v.tracecode_id,
            potato_presale_position_v.size_code,
            (sum(potato_presale_position_v.allocated_to_contract))::bigint AS pockets,
            sum(potato_presale_position_v.sales_value) AS value
           FROM potato_presale_position_v
          GROUP BY potato_presale_position_v.tracecode_id, potato_presale_position_v.size_code
        )
 select t.tracecode_id,t.tracecode_name,t.season_id,t.tracecode_size hectares,
    coalesce(i.raw_kg,0::numeric) raw_kg,coalesce(w.waste_kg,0::numeric) waste_kg,
    sz.size_code,sz.display_name size_name,sz.sort_order,
    coalesce(p.pockets,0::bigint) processed_pockets,coalesce(p.pockets,0::bigint)::numeric*sz.pocket_weight_kg processed_kg,
    coalesce(st.pockets,0::bigint) stock_pockets,coalesce(st.pockets,0::bigint)::numeric*sz.pocket_weight_kg stock_kg,
    coalesce(sn.pockets,0::bigint)+coalesce(sp.pockets,0::bigint) sold_pockets,
    (coalesce(sn.pockets,0::bigint)+coalesce(sp.pockets,0::bigint))::numeric*sz.pocket_weight_kg sold_kg,
    coalesce(sn.value,0::numeric)+coalesce(sp.value,0::numeric) sold_value,
    coalesce(sp.pockets,0::bigint) presale_sold_pockets,coalesce(sp.value,0::numeric) presale_sold_value
 from public.tracecode t join public.crop c using(crop_id) cross join public.wb_potato_size sz
 left join incoming i on i.tracecode_id=t.tracecode_id
 left join waste w on w.tracecode_id=t.tracecode_id
 left join processed p on p.tracecode_id=t.tracecode_id and p.size_code=sz.size_code
 left join stock st on st.tracecode_id=t.tracecode_id and st.size_code=sz.size_code
 left join sold_normal sn on sn.tracecode_id=t.tracecode_id and sn.size_code=sz.size_code
 left join sold_presale sp on sp.tracecode_id=t.tracecode_id and sp.size_code=sz.size_code
 where lower(btrim(c.crop_name))='potatoes';



-- Reconcile the two uniquely matching grading documents before generic FIFO.
-- Both dispatches have an exact same-day, same-size grading batch; no later stock is used.
do $$
declare matched record; matches integer:=0;
begin
 perform pg_catalog.pg_advisory_xact_lock(731104,15);
 perform pg_catalog.pg_advisory_xact_lock(742219,1);
 for matched in
  select d.dispatch_id,b.grading_id,s.sale_id
  from public.wb_potato_dispatch d
  join public.season se using(season_id)
  join public.wb_scale_transaction w on w.transaction_id=d.wb_transaction_id
  join public.potato_market_sale s on s.dispatch_id=d.dispatch_id
  join public.wb_potato_grading_batch b on b.season_id=d.season_id
    and b.status='posted' and b.grading_date=(coalesce(w.second_at,w.first_at,w.local_created_at) at time zone 'Africa/Harare')::date
  join public.tracecode t on t.tracecode_id=b.tracecode_id
  where se.season_name='Veg26' and d.dnote_number in ('06/52','06/53') and t.tracecode_name='HSCP3a'
    and d.status in ('issued','pending_stock')
    and not exists(select 1 from public.potato_stock_allocation a where a.dispatch_id=d.dispatch_id)
    and not exists(select 1 from public.potato_stock_allocation a where a.grading_id=b.grading_id)
    and (select jsonb_object_agg(l.size_code,l.pockets) from public.wb_potato_dispatch_line l where l.dispatch_id=d.dispatch_id and l.pockets>0)
      = (select jsonb_object_agg(l.size_code,l.pockets) from public.wb_potato_grading_line l where l.grading_id=b.grading_id and l.pockets>0)
 loop
  insert into public.potato_stock_allocation(grading_id,size_code,kind,pockets,dispatch_id,reason)
   select matched.grading_id,l.size_code,'normal_dispatch',l.pockets,matched.dispatch_id,'Historical reconciliation: exact same-day HSCP3a grading and D-Note counts match'
   from public.wb_potato_dispatch_line l where l.dispatch_id=matched.dispatch_id and l.pockets>0;
  insert into public.potato_market_field_allocation(sale_id,tracecode_id,size_code,pockets)
   select matched.sale_id,b.tracecode_id,a.size_code,sum(a.pockets)::integer
   from public.potato_stock_allocation a join public.wb_potato_grading_batch b using(grading_id)
   where a.dispatch_id=matched.dispatch_id and a.kind='normal_dispatch'
   group by b.tracecode_id,a.size_code
   on conflict(sale_id,tracecode_id,size_code) do update set pockets=excluded.pockets;
  matches:=matches+1;
 end loop;
 -- The production repair found exactly two; an empty/replayed development database has no documents to repair.
 if matches<>2 and exists(select 1 from public.wb_potato_dispatch d join public.season se using(season_id)
      where se.season_name='Veg26' and d.dnote_number in ('06/52','06/53')
      and d.status in ('issued','pending_stock')
      and not exists(select 1 from public.potato_stock_allocation a where a.dispatch_id=d.dispatch_id))
 then raise exception 'Unresolved 17 December dispatch matching; matched %',matches; end if;
 if exists(select 1 from public.season where season_name='Veg26') then perform potato_market_private.reconcile_departures((select season_id from public.season where season_name='Veg26')); end if;
 -- Verify source stock and dispatched quantities are never over-allocated.
 if exists(select 1 from public.potato_grade_pool_v g join public.season s using(season_id)
    where s.season_name='Veg26' and (normal_available<0 or reserved_available<0))
 then raise exception 'Departure reconciliation would over-allocate grade stock'; end if;
 if exists(select 1 from public.wb_potato_dispatch d join public.season s using(season_id)
  join public.wb_potato_dispatch_line l using(dispatch_id)
  where s.season_name='Veg26' and l.pockets<coalesce((
    select sum(a.pockets) from public.potato_stock_allocation a where a.dispatch_id=d.dispatch_id and a.size_code=l.size_code and a.kind in ('normal_dispatch','presale_dispatch')),0))
 then raise exception 'Departure reconciliation would over-allocate dispatch pockets'; end if;
end $$;
