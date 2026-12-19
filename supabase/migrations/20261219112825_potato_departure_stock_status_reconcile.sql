CREATE OR REPLACE FUNCTION wb_potato_private.validate_stock()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare pending record; changed_dispatch uuid;
begin
 if exists(select 1 from public.wb_potato_grading_summary_v
   where status='posted' and (unallocated_kg<0 or total_pockets<=0 or season_id is null)) then
  raise exception 'Posted grading needs a season, pockets, and bulk >= graded kg + waste';
 end if;
 if exists(select 1 from public.wb_potato_dispatch d
  left join public.wb_scale_transaction w on w.transaction_id=d.wb_transaction_id
  left join public.crop c on c.crop_id=w.crop_id
  where d.status in ('issued','pending_stock') and (d.season_id is null or w.transaction_id is null
    or w.status is distinct from 'completed' or w.movement_kind is distinct from 'MARKET_OUT'
    or w.owner_type is distinct from 'own' or w.destination_type is distinct from 'customer'
    or w.customer_id is null or w.net_kg is null or not (w.net_kg>0 and w.net_kg<100000000)
    or lower(c.crop_name) is distinct from 'potatoes'
    or coalesce((select sum(pockets) from public.wb_potato_dispatch_line l where l.dispatch_id=d.dispatch_id),0)<=0)) then
  raise exception 'Issued potato D-Note requires a completed own outgoing potato customer ticket and pockets';
 end if;
 -- Physical dispatches and late grading syncs must not be rejected for shortages.
 return null;
end $function$;

CREATE OR REPLACE FUNCTION wb_potato_private.context()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
 if not wb_potato_private.allowed() then raise exception 'WB potato access is not assigned' using errcode='42501'; end if;
 return jsonb_build_object(
  'seasons',coalesce((select jsonb_agg(jsonb_build_object('id',season_id,'name',season_name) order by season_name)
   from public.season where not coalesce(season_complete,false)),'[]'::jsonb),
  'recent_grading',coalesce((
   select jsonb_agg(to_jsonb(g) || jsonb_build_object('counts',coalesce((
     select jsonb_object_agg(l.size_code,l.pockets)
     from public.wb_potato_grading_line l where l.grading_id=g.grading_id
   ),'{}'::jsonb)) order by g.grading_date desc,g.grading_id desc)
   from (
     select s.grading_id,s.grading_date,s.batch_reference,s.status,s.total_pockets
     from public.wb_potato_grading_summary_v s
     where s.status <> 'void'
     order by s.grading_date desc,s.grading_id desc limit 100
   ) g
  ),'[]'::jsonb),
  'stock',coalesce((select jsonb_agg(to_jsonb(s)||jsonb_build_object('available_pockets',s.available_pockets-coalesce((
 select sum(l.pockets) from public.wb_potato_dispatch d join public.wb_potato_dispatch_line l using(dispatch_id)
 where d.status='pending_stock' and d.season_id=s.season_id and l.size_code=s.size_code),0))) from public.wb_potato_stock_v s),'[]'::jsonb));
end $function$
;

CREATE OR REPLACE FUNCTION wb_potato_private.submit(p_request_id uuid, p_kind text, p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare old_receipt wb_potato_private.receipt; season_key bigint; code text; n integer;
 total bigint:=0; bulk numeric; waste numeric; ticket public.wb_scale_transaction;
 pocket_only boolean; grading_day date; batch_ref text; matching_seasons integer; dispatch_status text;
begin
 if not wb_potato_private.allowed() then raise exception 'WB potato access is not assigned' using errcode='42501'; end if;
 perform pg_catalog.pg_advisory_xact_lock(731104,15);
 -- Older weighbridge clients can queue a non-potato season from the same plan year.
 if p_kind='dispatch' and coalesce(p_payload->>'season_id','') ~ '^[0-9]{1,18}$' then
  season_key:=(p_payload->>'season_id')::bigint;
  if not exists(select 1 from public.tracecode t join public.crop c using(crop_id)
    where t.season_id=season_key and lower(btrim(c.crop_name))='potatoes') then
   select min(s.season_id),count(*) into season_key,matching_seasons
   from public.season s join public.season selected on selected.plan_year=s.plan_year
   where selected.season_id=(p_payload->>'season_id')::bigint
     and not coalesce(s.season_complete,false)
     and exists(select 1 from public.tracecode t join public.crop c using(crop_id)
       where t.season_id=s.season_id and lower(btrim(c.crop_name))='potatoes');
   if matching_seasons=1 then
    p_payload:=jsonb_set(p_payload,'{season_id}',to_jsonb(season_key));
   else
    raise exception 'Select the potato stock season';
   end if;
  end if;
 end if;
 select * into old_receipt from wb_potato_private.receipt where request_id=p_request_id;
 if found then
  if old_receipt.user_id is distinct from auth.uid() or old_receipt.kind is distinct from p_kind or old_receipt.payload is distinct from p_payload then
   raise exception 'Request ID already belongs to a different request';
  end if;
  -- Never replay writes. Backend corrections/voids remain authoritative.
  return jsonb_build_object('document_id',old_receipt.document_id,'already_received',true);
 end if;
 if p_request_id is null or p_kind is null or p_kind not in ('grading','dispatch') or jsonb_typeof(p_payload) is distinct from 'object' then
  raise exception 'Invalid potato request';
 end if;
 pocket_only := p_kind='grading' AND (p_payload - 'date' - 'counts' - 'tracecode_id')='{}'::jsonb;
 IF pocket_only THEN
  grading_day := (p_payload->>'date')::date;
  IF grading_day IS NULL THEN RAISE EXCEPTION 'Grading date required'; END IF;
  SELECT min(s.season_id),count(*) INTO season_key,matching_seasons
  FROM public.season s
  WHERE NOT coalesce(s.season_complete,false)
    AND s.plan_year=extract(year FROM grading_day)
    AND EXISTS (
      SELECT 1 FROM public.tracecode t JOIN public.crop c USING(crop_id)
      WHERE t.season_id=s.season_id AND lower(btrim(c.crop_name))='potatoes'
        AND t.start_date<=grading_day
    );
  IF matching_seasons<>1 THEN
   RAISE EXCEPTION 'The grading date must match one open potato season in FarmingMain';
  END IF;
 ELSE
  season_key:=(p_payload->>'season_id')::bigint;
 END IF;
 if season_key is null or not exists(select 1 from public.season where season_id=season_key and not coalesce(season_complete,false)) then
  raise exception 'Select an open season';
 end if;
 if jsonb_typeof(p_payload->'counts') is distinct from 'object' or (select count(*) from jsonb_object_keys(p_payload->'counts'))<>8 then
  raise exception 'All eight pocket counts are required';
 end if;
 for code in select unnest(array['LARGE','MEDIUM','SMEDIUM','SMALL','CHATS','CUTS','GREENS','BULLETS']) loop
  if coalesce(p_payload->'counts'->>code,'') !~ '^[0-9]+$' then raise exception 'Pockets must be nonnegative integers'; end if;
  n:=(p_payload->'counts'->>code)::integer;
  if n>1000000 then raise exception 'Pocket count too large'; end if;
  if not exists(select 1 from public.wb_potato_size where size_code=code and active and pocket_weight_kg=15) then
   raise exception 'Potato size configuration is invalid';
  end if;
  total:=total+n;
 end loop;
 if total<=0 then raise exception 'At least one pocket is required'; end if;
 if p_kind='grading' then
  IF pocket_only THEN
   batch_ref:='PG-'||p_request_id::text;
  ELSE
  bulk:=(p_payload->>'bulk_input_kg')::numeric; waste:=(p_payload->>'waste_kg')::numeric;
  if bulk is null or waste is null or not(bulk between .001 and 100000000 and waste between 0 and 100000000)
    or bulk<>round(bulk,3) or waste<>round(waste,3) or total*15+waste>bulk then
   raise exception 'Grading kilograms invalid or outputs exceed bulk input';
  end if;
  if length(btrim(coalesce(p_payload->>'reference',''))) not between 1 and 80 then raise exception 'Grading reference required (max 80 characters)'; end if;
  if p_payload->>'date' is null then raise exception 'Grading date required'; end if;
   grading_day := (p_payload->>'date')::date;
   batch_ref := btrim(p_payload->>'reference');
  END IF;
  insert into public.wb_potato_grading_batch(grading_id,grading_date,season_id,batch_reference,bulk_input_kg,status,tracecode_id)
   values(p_request_id,grading_day,season_key,batch_ref,bulk,'posted',nullif(p_payload->>'tracecode_id','')::bigint);
  insert into public.wb_potato_grading_line(grading_id,size_code,pockets)
   select p_request_id,key,value::text::integer from jsonb_each(p_payload->'counts');
  if waste>0 then
   if length(btrim(coalesce(p_payload->>'waste_reason','')))=0 then raise exception 'Waste reason required'; end if;
   insert into public.wb_potato_grading_waste(grading_id,waste_kg,reason) values(p_request_id,waste,p_payload->>'waste_reason');
  end if;
 else
  select * into ticket from public.wb_scale_transaction where transaction_id=(p_payload->>'ticket_id')::uuid for update;
  if not found then raise exception 'Sync the completed WB ticket first'; end if;
  if not exists(select 1 from wb_potato_private.operator_installation where user_id=auth.uid() and installation_id=ticket.installation_id) then
   raise exception 'WB installation access denied' using errcode='42501';
  end if;
  if length(btrim(coalesce(p_payload->>'dnote_number',''))) not between 1 and 32 then raise exception 'D-Note number required (max 32 characters)'; end if;
  dispatch_status:='issued';
  if exists(select 1 from public.wb_potato_stock_v s
    where s.season_id=season_key and s.available_pockets<(p_payload->'counts'->>s.size_code)::integer) then
   dispatch_status:='pending_stock';
  end if;
  insert into public.wb_potato_dispatch(dispatch_id,wb_transaction_id,season_id,dnote_number,status)
   values(p_request_id,ticket.transaction_id,season_key,btrim(p_payload->>'dnote_number'),dispatch_status);
  insert into public.wb_potato_dispatch_line(dispatch_id,size_code,pockets)
   select p_request_id,key,value::text::integer from jsonb_each(p_payload->'counts');
 end if;
 -- Immediate validation before returning, with deferred triggers also protecting SQL corrections.
 -- Record actual departure even if the season has an unresolved stock deficit.
 insert into wb_potato_private.receipt values(p_request_id,auth.uid(),p_kind,p_payload,p_request_id);
 return jsonb_build_object('document_id',p_request_id,'already_received',false);
end $function$
;

CREATE OR REPLACE FUNCTION potato_market_private.reconcile_departure_trigger()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare season_key bigint;
begin
 if tg_table_name='wb_potato_dispatch_line' then
  select season_id into season_key from public.wb_potato_dispatch where dispatch_id=new.dispatch_id;
 elsif tg_table_name='wb_potato_grading_line' then
  select season_id into season_key from public.wb_potato_grading_batch where grading_id=new.grading_id;
 else season_key:=new.season_id;
 end if;
 if season_key is not null then
  perform potato_market_private.reconcile_departures(season_key);
  with target as (
   select d.dispatch_id,case when exists(select 1 from public.wb_potato_dispatch_line dl
    where dl.dispatch_id=d.dispatch_id and dl.pockets>coalesce((select sum(sa.pockets)
    from public.potato_stock_allocation sa where sa.dispatch_id=d.dispatch_id and sa.size_code=dl.size_code
      and sa.kind in ('normal_dispatch','presale_dispatch')),0)) then 'pending_stock' else 'issued' end new_status
    from public.wb_potato_dispatch d where d.season_id=season_key and d.status in ('issued','pending_stock')
  )
  update public.wb_potato_dispatch d set status=t.new_status,updated_at=pg_catalog.now()
   from target t where t.dispatch_id=d.dispatch_id and d.status is distinct from t.new_status;
 end if;
 return null;
end $function$
;

with target as (
 select d.dispatch_id,case when exists(select 1 from public.wb_potato_dispatch_line dl
  where dl.dispatch_id=d.dispatch_id and dl.pockets>coalesce((select sum(sa.pockets)
   from public.potato_stock_allocation sa where sa.dispatch_id=d.dispatch_id and sa.size_code=dl.size_code
     and sa.kind in ('normal_dispatch','presale_dispatch')),0)) then 'pending_stock' else 'issued' end new_status
 from public.wb_potato_dispatch d join public.season se using(season_id)
 where se.season_name='Veg26' and d.status in ('issued','pending_stock')
)
update public.wb_potato_dispatch d set status=t.new_status,updated_at=pg_catalog.now()
from target t where t.dispatch_id=d.dispatch_id and d.status is distinct from t.new_status;