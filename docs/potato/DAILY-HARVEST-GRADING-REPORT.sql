-- DRAFT: apply only after database deployment approval. This document is not an automatic migration.
-- Read-only daily potato harvest and grading report. No table, policy, transaction, or allocation changes.
-- The private helper uses the existing admin role check and the non-exposed schema whose authenticated USAGE already exists.
create or replace function wb_potato_private.daily_harvest_grading(p_date date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  if auth.uid() is null or not potato_market_private.is_admin() then
    raise exception 'Admin access required' using errcode='42501';
  end if;
  if p_date is null then raise exception 'A report date is required' using errcode='22004'; end if;
  return (
with receipts as (
  select w.transaction_id,w.net_kg
  from public.wb_scale_transaction w join public.crop c using(crop_id)
  where lower(btrim(c.crop_name))='potatoes'
    and w.status='completed' and w.owner_type='own' and w.movement_kind='HARVEST_IN'
    and w.second_at >= (p_date::timestamp at time zone 'Africa/Harare')
    and w.second_at < ((p_date+1)::timestamp at time zone 'Africa/Harare')
), allocations as (
  select a.transaction_id,a.tracecode_id,a.allocated_kg
  from public.wb_scale_field_allocation a join receipts r using(transaction_id)
), discrepancies as (
  select r.transaction_id,r.net_kg-coalesce(sum(a.allocated_kg),0) as difference_kg
  from receipts r left join allocations a using(transaction_id)
  group by r.transaction_id,r.net_kg
  having r.net_kg<>coalesce(sum(a.allocated_kg),0)
), harvested as (
  select field_key,sum(kg) as harvested_kg
  from (
    select coalesce(tracecode_id::text,'unallocated') field_key,allocated_kg kg from allocations
    union all
    select 'unallocated',difference_kg from discrepancies
  ) h
  group by field_key
), graded_by_size as (
  select coalesce(b.tracecode_id::text,'unallocated') field_key,l.size_code,
    sum(l.pockets) pockets,sum(l.pockets*s.pocket_weight_kg) kg
  from public.wb_potato_grading_batch b join public.wb_potato_grading_line l using(grading_id)
  join public.wb_potato_size s using(size_code)
  where b.status='posted' and b.grading_date=p_date
  group by 1,2
), graded as (
  select field_key,sum(pockets) graded_pockets,sum(kg) graded_kg,
    jsonb_object_agg(size_code,pockets) size_counts,
    jsonb_object_agg(size_code,kg) size_kg from graded_by_size group by field_key
), report_rows as (
  select coalesce(h.field_key,g.field_key) field_key,t.tracecode_id,
    coalesce(t.tracecode_name,'Unallocated field / receipt variance') tracecode_name,
    coalesce(h.harvested_kg,0) harvested_kg,
    coalesce(g.graded_pockets,0) graded_pockets,coalesce(g.graded_kg,0) graded_kg,
    coalesce(g.size_counts,'{}'::jsonb) size_counts,
    coalesce(g.size_kg,'{}'::jsonb) size_kg
  from harvested h full join graded g using(field_key)
  left join public.tracecode t on t.tracecode_id=nullif(coalesce(h.field_key,g.field_key),'unallocated')::bigint
)
select jsonb_build_object(
  'report_date',p_date,
  'unbalanced_receipts',(select count(*) from discrepancies),
  'rows',coalesce((select jsonb_agg(to_jsonb(r) order by r.tracecode_name,r.field_key) from report_rows r),'[]'::jsonb)
)
  );
end;
$function$;
revoke all on function wb_potato_private.daily_harvest_grading(date) from public, anon;
grant execute on function wb_potato_private.daily_harvest_grading(date) to authenticated;

create or replace function public.potato_daily_harvest_grading(p_date date)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $function$
  select wb_potato_private.daily_harvest_grading(p_date)
$function$;
revoke all on function public.potato_daily_harvest_grading(date) from public, anon;
grant execute on function public.potato_daily_harvest_grading(date) to authenticated;
