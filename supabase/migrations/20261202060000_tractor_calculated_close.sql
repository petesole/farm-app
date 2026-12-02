begin;
create or replace view tractor_programme.pool as
  with committed as (
    select split_part(line->>'id','|',1)::date week_start, split_part(line->>'id','|',2)||'|'||split_part(line->>'id','|',3)||'|'||
      split_part(line->>'id','|',4)||'|'||split_part(line->>'id','|',5) as activity_key,
      sum((line->>'area')::numeric) as hectares
    from tractor_programme.day d
    left join tractor_programme.current_report r on r.day_id=d.id
    cross join lateral jsonb_array_elements(
      case when r.id is null then (
        select jsonb_agg(jsonb_build_object('id',value->>'id','area',value->'plannedHa'))
        from jsonb_array_elements(d.lines)
      ) else (
        select jsonb_agg(jsonb_build_object('id',value->>'id','area',value->'actualHa'))
        from jsonb_array_elements(r.lines)
      ) end
    ) line
    where d.cancelled_at is null group by week_start,activity_key
  ), jobs as (
    select s.week_start, s.tracecode_id, s.vehicle_job_id, s.target_dap, s.sequence_no,
      concat_ws('|',s.week_start,s.tracecode_id,s.vehicle_job_id,s.target_dap,s.sequence_no) id,
      v.tractor_class_id, v.tracecode_name trace, v.vehicle_job_name job,
      coalesce(c.crop_name,'Unassigned') crop,
      coalesce(a.approved_hectares,v.effective_hectares,0)::numeric hectares,
      greatest(coalesce(a.approved_hectares,0),coalesce(v.effective_hectares,0))::numeric activity_hectares,
      coalesce(a.approved_ha_per_day,v.standard_ha_per_day,0)::numeric ha_per_day,
      coalesce(a.approved_work_litres,v.budget_work_litres,0)::numeric working_litres,
      case when a.include_trip_fuel then coalesce(a.approved_trips,0) else 0 end approved_trips,
      case when a.week_start is not null then
        case when a.include_trip_fuel then coalesce(a.trip_litres,0) else 0 end
        else coalesce(v.trip_litres_per_trip,0) end::numeric trip_litres
    from public.fuel_weekly_selected_job s
    join public.fuel_budget_activity_v v using(tracecode_id,vehicle_job_id,target_dap,sequence_no)
    left join public.fuel_weekly_approval a using(week_start,tracecode_id,vehicle_job_id,target_dap,sequence_no)
    left join public.tracecode t on t.tracecode_id=s.tracecode_id
    left join public.crop c on c.crop_id=t.crop_id
    where v.tractor_class_id in (1,2,3) and v.tractor_class_valid is not false and a.week_start is not null
      and not exists(select 1 from public.fuel_historical_completion h
        where (h.tracecode_id,h.vehicle_job_id,h.target_dap,h.sequence_no)=
          (s.tracecode_id,s.vehicle_job_id,s.target_dap,s.sequence_no))
  )
  select j.*, coalesce(legacy.week_hectares,0) legacy_done,
    case when j.ha_per_day>0 then j.hectares/j.ha_per_day*12 else 0 end hours,
    greatest(0,least(
      j.hectares-coalesce(used.week_hectares,0)-coalesce(legacy.week_hectares,0),
      j.activity_hectares-coalesce(used.all_hectares,0)-coalesce(legacy.all_hectares,0)
    )) available
    ,coalesce((select v.trip_litres_per_trip from public.fuel_budget_activity_v v where (v.tracecode_id,v.vehicle_job_id,v.target_dap,v.sequence_no)=(j.tracecode_id,j.vehicle_job_id,j.target_dap,j.sequence_no)),0) route_litres
  from jobs j
  left join lateral (
    select sum(u.hectares) all_hectares,sum(u.hectares) filter(where u.week_start=j.week_start) week_hectares
    from committed u where u.activity_key=concat_ws('|',j.tracecode_id,j.vehicle_job_id,j.target_dap,j.sequence_no)
  ) used on true
  left join lateral (
    select sum(p.hectares) all_hectares,sum(p.hectares) filter(where p.week_start=j.week_start) week_hectares
    from jobs_app.job_progress p
    where (p.tracecode_id,p.vehicle_job_id,p.target_dap,p.sequence_no)=
          (j.tracecode_id,j.vehicle_job_id,j.target_dap,j.sequence_no)
  ) legacy on true
  where j.hectares>0;

create function public.tractor_calculated_close(p_request uuid,p_day bigint,p_lines jsonb,
  p_closing numeric,p_travel numeric,p_hours numeric,p_note text,p_classification text,
  p_previous_report bigint) returns bigint
language plpgsql security definer set search_path='' as $$
declare
  d tractor_programme.day%rowtype;
  previous tractor_programme.report%rowtype;
  alternate tractor_programme.pool%rowtype;
  tractor tractor_programme.vehicles%rowtype;
  item jsonb;
  planned jsonb;
  result jsonb := '[]';
  actual numeric(12,3);
  trips integer;
  issued numeric;
  used numeric;
  work numeric;
  travel numeric;
  work_total numeric:=0;
  travel_total numeric:=0;
  added boolean;
  current_limit numeric;
  saved bigint;
begin
  if not (jobs_app.can_access(auth.uid()) or tractor_programme.is_manager()) then
    raise exception 'Reporting access required' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(18943,1);
  select id into saved from tractor_programme.report where request_id=p_request and actor=auth.uid();
  if found then return saved; end if;
  select * into d from tractor_programme.day where id=p_day and cancelled_at is null;
  if not found or d.work_date>(now() at time zone 'Africa/Harare')::date then
    raise exception 'Choose a current or past tractor programme';
  end if;
  select * into previous from tractor_programme.current_report where day_id=p_day;
  if previous.id is distinct from p_previous_report then
    raise exception 'The report changed. Reload the programme before saving.';
  end if;
  if previous.id is not null and (not tractor_programme.is_manager() or coalesce(length(trim(p_note)),0)=0) then
    raise exception 'Management access and a correction reason are required';
  end if;
  if p_classification is not null and not tractor_programme.is_manager() then
    raise exception 'Management classifies exceptions' using errcode='42501';
  end if;
  if previous.id is not null and p_closing is distinct from previous.closing and exists(
    select 1 from tractor_programme.day where vehicle_id=d.vehicle_id and cancelled_at is null and work_date>d.work_date
  ) then raise exception 'Closing fuel has already carried forward'; end if;
  if p_closing is null or p_closing not between 0 and 100000 or p_travel is null
    or p_hours is null or p_hours not between 0 and 24 or length(coalesce(p_note,''))>1000
    or jsonb_typeof(p_lines) is distinct from 'array'
    or jsonb_array_length(p_lines) not between jsonb_array_length(d.lines) and 100 then
    raise exception 'Enter actual work and fuel readings for the programme';
  end if;
  select coalesce(sum(litres),0) into issued from tractor_programme.draw where day_id=p_day;
  used := d.opening+issued-round(p_closing,3);
  if used<0 or p_travel not between 0 and used then raise exception 'Fuel balance requires reconciliation'; end if;
  select * into tractor from tractor_programme.vehicles where vehicle_id=d.vehicle_id;
  for item in select value from jsonb_array_elements(p_lines) loop
    select value into planned from jsonb_array_elements(d.lines) where value->>'id'=item->>'id';
    added:=planned is null;
    if added then
      select value->'additionalJob' into planned from jsonb_array_elements(previous.lines) where value->>'id'=item->>'id';
      if planned is null then
        select * into alternate from tractor_programme.pool where id=item->>'id'
          and week_start=d.work_date-(extract(isodow from d.work_date)::integer-1)
          and tractor_class_id=tractor.tractor_class_id;
        if not found then
          raise exception 'Choose a compatible additional job and explain the change';
        end if;
        planned := jsonb_build_object('id',alternate.id,'crop',alternate.crop,'trace',alternate.trace,'job',alternate.job,
          'tractorClassId',alternate.tractor_class_id,'hectares',alternate.hectares,'plannedHa',0,
          'hours',alternate.hours,'workingLitres',alternate.working_litres,'tripLitres',coalesce(nullif(alternate.trip_litres,0),alternate.route_litres),'trips',0);
      end if;
    end if;
    actual := (item->>'actualHa')::numeric;
    trips := (item->>'actualTrips')::integer;
    if planned is null or actual is null or actual<0 or trips is null or trips not between 0 and 100
      or result @> jsonb_build_array(jsonb_build_object('id',item->>'id'))
      or length(coalesce(item->>'location',''))>250 then raise exception 'Invalid completed job, hectares or trips'; end if;
    if not added and actual>(planned->>'plannedHa')::numeric then raise exception 'Actual area exceeds this assignment'; end if;
    if actual<(planned->>'plannedHa')::numeric and coalesce(item->>'workReason','') not in
      ('Breakdown','Weather','Field not ready','Late start','Change of operation','Poor organisation','Operator performance') then raise exception 'Select the incomplete work reason'; end if;
    if trips<(planned->>'trips')::int and coalesce(item->>'tripReason','') not in
      ('Breakdown','Weather','Field not ready','Late start','Change of operation','Poor organisation','Operator performance','Tractor stayed in the field','Trip combined with another job') then raise exception 'Select the missed trip reason'; end if;
    work:=(item->>'workingUsed')::numeric;
    travel:=(item->>'travelUsed')::numeric;
    if work is null or travel is null or work not between 0 and 100000 or travel not between 0 and 100000
      or (actual=0 and work<>0) or (trips=0 and travel<>0) then raise exception 'Invalid working or travel fuel'; end if;
    if not added and (planned->>'workRequest' is not null or jsonb_array_length(d.lines)=1) and work<>round(coalesce((planned->>'workRequest')::numeric,d.working_requested)*actual/(planned->>'plannedHa')::numeric,3)
      then raise exception 'Committed working rate changed. Reload the programme'; end if;
    work_total:=work_total+work;
    travel_total:=travel_total+travel;
    select greatest(0,j.hectares-j.legacy_done-coalesce((select sum((a->>'actualHa')::numeric) from tractor_programme.current_report r
      cross join lateral jsonb_array_elements(r.lines) a where r.day_id<>p_day and a->>'id'=j.id),0))
      into current_limit from tractor_programme.pool j where j.id=item->>'id';
    if actual>coalesce(current_limit,0) then raise exception 'Weekly area exceeded. Remaining: % ha for %',coalesce(current_limit,0),planned->>'trace'; end if;
    if actual>(planned->>'hectares')::numeric or actual>coalesce(
      (select available from tractor_programme.pool where id=item->>'id'),0
    )+coalesce(
      (select (a->>'actualHa')::numeric from jsonb_array_elements(previous.lines) a where a->>'id'=item->>'id'),
      (planned->>'plannedHa')::numeric
    ) then raise exception 'Completed hectares exceed the area still available'; end if;
    result := result || jsonb_build_array(jsonb_build_object('id',item->>'id','actualHa',actual,
      'actualTrips',trips,'location',planned->>'trace',
      'workingUsed',work,'travelUsed',travel,'workReason',item->>'workReason','tripReason',item->>'tripReason','calculated',true,
      'earnedWork',actual/(planned->>'hectares')::numeric*(planned->>'workingLitres')::numeric,
      'earnedTravel',(case when added then trips else least(trips,(planned->>'trips')::integer) end)*(planned->>'tripLitres')::numeric,
      'additionalJob',case when not (d.lines @> jsonb_build_array(jsonb_build_object('id',item->>'id'))) then planned end));
  end loop;
  if exists(select 1 from jsonb_array_elements(d.lines) planned_line
    where not (result @> jsonb_build_array(jsonb_build_object('id',planned_line->>'id')))) then
    raise exception 'Enter actual hectares for every planned job';
  end if;
  if p_closing is distinct from round(d.opening+issued-work_total-travel_total,3) or p_travel is distinct from travel_total then
    raise exception 'Calculated fuel balance changed. Reload the programme';
  end if;
  insert into tractor_programme.weekly_target(id,week_start,snapshot)
  select live.id,live.week_start,live.snapshot from tractor_programme.live_targets live
    where live.week_start=d.work_date-(extract(isodow from d.work_date)::integer-1)
  on conflict(id) do nothing;
  insert into tractor_programme.report(request_id,day_id,lines,closing,travel,actual_hours,note,classification,actor)
  values(p_request,p_day,result,p_closing,p_travel,p_hours,coalesce(trim(p_note),''),p_classification,auth.uid())
  returning id into saved;
  return saved;
end $$;

create function public.tractor_overdue_reports() returns table(work_date date,reports bigint)
language sql stable security definer set search_path='' as $$
 select d.work_date,count(*) from tractor_programme.day d left join tractor_programme.current_report r on r.day_id=d.id
 where (jobs_app.can_access(auth.uid()) or tractor_programme.is_manager()) and d.cancelled_at is null and r.id is null
 and d.work_date<(now() at time zone 'Africa/Harare')::date group by d.work_date order by d.work_date desc
$$;
revoke all on function public.tractor_calculated_close(uuid,bigint,jsonb,numeric,numeric,numeric,text,text,bigint),public.tractor_overdue_reports() from public,anon;
grant execute on function public.tractor_calculated_close(uuid,bigint,jsonb,numeric,numeric,numeric,text,text,bigint),public.tractor_overdue_reports() to authenticated;
create or replace function public.tractor_programme_week(p_week date) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  can_work boolean := jobs_app.can_access(actor) or tractor_programme.is_manager();
begin
  if not can_work and not tractor_programme.is_fuel() then
    raise exception 'Tractor programme access required' using errcode='42501';
  end if;
  if p_week is null or extract(isodow from p_week)<>1 then raise exception 'Choose a Monday'; end if;
  return jsonb_build_object(
    'canWork',can_work,'canIssue',tractor_programme.is_fuel(),'canManage',tractor_programme.is_manager(),
    'overdue',coalesce((select jsonb_agg(to_jsonb(o)) from public.tractor_overdue_reports() o),'[]'::jsonb),
    'vehicles',coalesce((select jsonb_agg(to_jsonb(v) || jsonb_build_object(
      'class_name',(select c.class_name from public.tractor_class c where c.tractor_class_id=v.tractor_class_id),
      'opening', (select r.closing from tractor_programme.day d
        join tractor_programme.current_report r on r.day_id=d.id
        where d.vehicle_id=v.vehicle_id order by d.work_date desc limit 1),
      'openDay',(select d.id from tractor_programme.day d
        where d.vehicle_id=v.vehicle_id and d.cancelled_at is null
          and not exists(select 1 from tractor_programme.current_report r where r.day_id=d.id)),
      'enrolled',exists(select 1 from tractor_programme.day d where d.vehicle_id=v.vehicle_id and d.cancelled_at is null
        and d.work_date<=(now() at time zone 'Africa/Harare')::date)
    ) order by v.vehicle_name) from tractor_programme.vehicles v),'[]'::jsonb),
    'jobs',coalesce((select jsonb_agg(to_jsonb(j) order by crop,trace,job,sequence_no)
      from tractor_programme.pool j where j.week_start=p_week),'[]'::jsonb),
    'targets',coalesce((select jsonb_agg(t.snapshot order by t.id) from (
      select id,snapshot from tractor_programme.weekly_target where week_start=p_week
      union all
      select l.id,l.snapshot from tractor_programme.live_targets l where l.week_start=p_week
        and not exists(select 1 from tractor_programme.weekly_target t where t.id=l.id)
    ) t),'[]'::jsonb),
    'days',coalesce((select jsonb_agg(to_jsonb(d) - 'request_id' - 'created_by' - 'cancelled_by'
      || jsonb_build_object('issued',coalesce((select sum(litres) from tractor_programme.draw where day_id=d.id),0),
        'report',to_jsonb(r) - 'request_id' - 'actor')
      order by d.work_date,d.vehicle_name,d.id)
      from tractor_programme.day d left join tractor_programme.current_report r on r.day_id=d.id
      where d.work_date>=p_week and d.work_date<p_week+7),'[]'::jsonb)
  );
end $$;

commit;
notify pgrst,'reload schema';
