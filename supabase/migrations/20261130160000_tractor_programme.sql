begin;

create schema tractor_programme;
revoke all on schema tractor_programme from public, anon, authenticated;

create table tractor_programme.day (
  id bigint generated always as identity primary key,
  request_id uuid not null unique,
  vehicle_id bigint not null references public.vehicle(vehicle_id),
  vehicle_name text not null,
  work_date date not null,
  lines jsonb not null,
  working_requested numeric(12,3) not null check (working_requested >= 0),
  travel_requested numeric(12,3) not null check (travel_requested >= 0),
  opening numeric(12,3) not null check (opening >= 0),
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  cancelled_by uuid references auth.users(id),
  cancelled_at timestamptz,
  cancellation_reason text
);
create unique index tractor_programme_vehicle_date
  on tractor_programme.day(vehicle_id, work_date) where cancelled_at is null;

create table tractor_programme.weekly_target (
  id text primary key,
  week_start date not null,
  snapshot jsonb not null
);
create index tractor_programme_targets_week on tractor_programme.weekly_target(week_start);
alter table tractor_programme.weekly_target enable row level security;

create table tractor_programme.draw (
  request_id uuid primary key,
  day_id bigint not null references tractor_programme.day(id),
  issue_id bigint not null unique references public.fuel_issue(fuel_issue_id),
  litres numeric(12,3) not null check (litres > 0),
  actor uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);

create table tractor_programme.report (
  id bigint generated always as identity primary key,
  request_id uuid not null unique,
  day_id bigint not null references tractor_programme.day(id),
  lines jsonb not null,
  closing numeric(12,3) not null check (closing >= 0),
  travel numeric(12,3) not null check (travel >= 0),
  actual_hours numeric(12,3) not null check (actual_hours >= 0),
  note text not null,
  classification text check (classification in (
    'Planning inefficiency','Operational inefficiency','Mechanical issue','External factors',
    'Management decision','Justified additional work'
  )),
  actor uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);
create index tractor_programme_report_day on tractor_programme.report(day_id, id desc);
alter table tractor_programme.day enable row level security;
alter table tractor_programme.draw enable row level security;
alter table tractor_programme.report enable row level security;

create view tractor_programme.current_report as
  select distinct on (day_id) * from tractor_programme.report order by day_id, id desc;

create function tractor_programme.is_manager() returns boolean
language sql stable set search_path='' as $$
  select exists(select 1 from public.app_user_role where user_id=auth.uid()
    and lower(trim(role_name)) in ('admin','manager'))
$$;

create function tractor_programme.is_fuel() returns boolean
language sql stable set search_path='' as $$
  select tractor_programme.is_manager() or exists(select 1 from public.app_user_role
    where user_id=auth.uid() and lower(trim(role_name))='fuel')
$$;

create view tractor_programme.vehicles as
  select vehicle_id, vehicle_name, tractor_class_id, has_meter
  from public.vehicle
  where vehicle_type_id=1 and tractor_class_id in (1,2,3)
    and not coalesce(vehicle_discontinued,false) and not coalesce(is_other,false)
    and fuel_type='DIESEL' and lower(vehicle_name) !~ 'harvest|combine|case 2388';

create view tractor_programme.pool as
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

create view tractor_programme.live_targets as
  select j.id,j.week_start,jsonb_build_object(
    'id',j.id,'crop',j.crop,'trace',j.trace,'job',j.job,'hectares',j.hectares,'hours',j.hours,
    'workingLitres',j.working_litres,'travelLitres',j.approved_trips*j.trip_litres,'trips',j.approved_trips,
    'legacyDone',j.legacy_done
  ) snapshot
  from tractor_programme.pool j;

create function public.tractor_programme_week(p_week date) returns jsonb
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
    'vehicles',coalesce((select jsonb_agg(to_jsonb(v) || jsonb_build_object(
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

create function public.tractor_programme_plan(p_request uuid,p_vehicle bigint,p_date date,
  p_lines jsonb,p_working numeric,p_travel numeric,p_opening numeric) returns bigint
language plpgsql security definer set search_path='' as $$
declare
  tractor tractor_programme.vehicles%rowtype;
  job tractor_programme.pool%rowtype;
  previous tractor_programme.day%rowtype;
  item jsonb;
  snapshot jsonb := '[]';
  ha numeric(12,3);
  trips integer;
  opening numeric(12,3);
  saved bigint;
  today date := (now() at time zone 'Africa/Harare')::date;
begin
  if not (jobs_app.can_access(auth.uid()) or tractor_programme.is_manager()) then
    raise exception 'Planning access required' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(18943,1);
  select id into saved from tractor_programme.day where request_id=p_request and created_by=auth.uid();
  if found then return saved; end if;
  select * into tractor from tractor_programme.vehicles where vehicle_id=p_vehicle;
  if not found then raise exception 'Choose an active tractor'; end if;
  if p_date is null or p_date<today or p_working is null or p_working not between 0 and 100000
    or p_travel is null or p_travel not between 0 and 100000
    or jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 1 and 100 then
    raise exception 'Enter a programme date, jobs and requested litres';
  end if;
  select * into previous from tractor_programme.day where vehicle_id=p_vehicle and cancelled_at is null
    order by work_date desc limit 1;
  if found then
    select closing into opening from tractor_programme.current_report where day_id=previous.id;
    if not found then raise exception 'Close the previous tractor programme first'; end if;
    if p_date<=previous.work_date then raise exception 'Choose a date after the latest programme'; end if;
  else
    if not tractor_programme.is_manager() then
      raise exception 'Management must confirm the opening fuel for the first programme';
    end if;
    if p_opening is null or p_opening not between 0 and 100000 then raise exception 'Enter measured opening fuel'; end if;
    opening := p_opening;
  end if;

  for item in select value from jsonb_array_elements(p_lines) loop
    select * into job from tractor_programme.pool
      where id=item->>'id' and week_start=p_date-(extract(isodow from p_date)::integer-1)
        and tractor_class_id=tractor.tractor_class_id;
    ha := (item->>'hectares')::numeric;
    trips := (item->>'trips')::integer;
    if not found or ha is null or ha<=0 or ha>job.available or trips is null or trips not between 0 and 100
      or snapshot @> jsonb_build_array(jsonb_build_object('id',item->>'id')) then
      raise exception 'Job, area or return trips are invalid. Refresh the tractor planning pool.';
    end if;
    snapshot := snapshot || jsonb_build_array(jsonb_build_object(
      'id',job.id,'crop',job.crop,'trace',job.trace,'job',job.job,
      'tractorClassId',job.tractor_class_id,'hectares',job.hectares,'plannedHa',ha,
      'hours',job.hours,'workingLitres',job.working_litres,'tripLitres',job.trip_litres,'trips',trips
    ));
  end loop;
  insert into tractor_programme.weekly_target(id,week_start,snapshot)
  select live.id,live.week_start,live.snapshot from tractor_programme.live_targets live
    where live.week_start=p_date-(extract(isodow from p_date)::integer-1)
  on conflict(id) do nothing;
  insert into tractor_programme.day(request_id,vehicle_id,vehicle_name,work_date,lines,
    working_requested,travel_requested,opening,created_by)
  values(p_request,p_vehicle,tractor.vehicle_name,p_date,snapshot,p_working,p_travel,opening,auth.uid())
  returning id into saved;
  return saved;
end $$;

create function public.tractor_programme_cancel(p_day bigint,p_reason text) returns void
language plpgsql security definer set search_path='' as $$
begin
  if not (jobs_app.can_access(auth.uid()) or tractor_programme.is_manager()) then
    raise exception 'Planning access required' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(18943,1);
  if coalesce(length(trim(p_reason)),0) not between 1 and 1000 then raise exception 'Enter the cancellation reason'; end if;
  update tractor_programme.day set cancelled_at=now(),cancelled_by=auth.uid(),cancellation_reason=trim(p_reason)
  where id=p_day and cancelled_at is null
    and not exists(select 1 from tractor_programme.draw where day_id=p_day)
    and not exists(select 1 from tractor_programme.report where day_id=p_day);
  if not found and not exists(select 1 from tractor_programme.day where id=p_day and cancelled_at is not null) then
    raise exception 'Only an open programme without issues can be cancelled';
  end if;
end $$;

-- Start from the latest available opening or closing dip. A closing dip already
-- includes its day's movements, while an opening dip precedes them.
create function tractor_programme.diesel_stock(p_date date) returns numeric
language sql stable set search_path='' as $$
  with dip as (
    select d.fuel_dip_date + case when d.fuel_dip_type_id=2 then 1 else 0 end since,
      coalesce(d.dip_reading,0) litres
    from public.fuel_dip d
    where (d.fuel_dip_date=p_date and d.fuel_dip_type_id=1)
       or (d.fuel_dip_date=p_date-1 and d.fuel_dip_type_id in (1,2))
    order by d.fuel_dip_date desc,d.fuel_dip_type_id desc,d.created_at desc limit 1
  ), basis as (
    select * from dip union all select p_date,0 where not exists(select 1 from dip)
  )
  select litres +
    coalesce((select sum(r.fuel_received) from public.fuel_received r where r.fuel_received_date between since and p_date),0) -
    coalesce((select sum(i.fuel_issued) from public.fuel_issue i where i.fuel_issue_date between since and p_date),0)
  from basis
$$;

create function public.tractor_programme_issue(p_request uuid,p_day bigint,p_litres numeric,
  p_meter integer,p_notes text) returns bigint
language plpgsql security definer set search_path='' as $$
declare
  d tractor_programme.day%rowtype;
  tractor tractor_programme.vehicles%rowtype;
  saved bigint;
  drawn numeric;
  today date := (now() at time zone 'Africa/Harare')::date;
begin
  if not tractor_programme.is_fuel() then raise exception 'Fuel Issue access required' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(18943,1);
  select issue_id into saved from tractor_programme.draw where request_id=p_request and actor=auth.uid();
  if found then return saved; end if;
  select * into d from tractor_programme.day where id=p_day and work_date=today and cancelled_at is null;
  if not found or exists(select 1 from tractor_programme.report where day_id=p_day) then
    raise exception 'Choose an open tractor programme for today';
  end if;
  select * into tractor from tractor_programme.vehicles where vehicle_id=d.vehicle_id;
  if not found then raise exception 'Tractor is unavailable'; end if;
  select coalesce(sum(litres),0) into drawn from tractor_programme.draw where day_id=p_day;
  if p_litres is null or p_litres<>round(p_litres,3)
    or p_litres<=0 or p_litres>greatest(0,d.working_requested+d.travel_requested-d.opening-drawn) then
    raise exception 'Issue exceeds the programme fuel required after carry-forward';
  end if;
  if tractor.has_meter then
    if p_meter is null or p_meter<0 or p_meter<(select max(meter_reading) from public.fuel_issue
      where vehicle_id=d.vehicle_id and fuel_issue_date<=today) then raise exception 'Check the tractor meter reading'; end if;
  elsif p_meter is not null then raise exception 'This tractor has no meter'; end if;
  lock table public.fuel_issue in share row exclusive mode;
  if p_litres>tractor_programme.diesel_stock(today) then
    raise exception 'Insufficient diesel stock';
  end if;
  perform set_config('tractor_programme.internal_draw',d.id::text,true);
  insert into public.fuel_issue(fuel_issue_date,vehicle_id,fuel_issued,meter_reading,notes)
  values(today,d.vehicle_id,p_litres,p_meter,'[TRACTOR PROGRAMME #'||d.id||'] '||left(coalesce(trim(p_notes),''),1000))
  returning fuel_issue_id into saved;
  perform set_config('tractor_programme.internal_draw','',true);
  insert into tractor_programme.draw values(p_request,p_day,saved,p_litres,auth.uid(),now());
  return saved;
end $$;

create function public.tractor_programme_close(p_request uuid,p_day bigint,p_lines jsonb,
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
  work_budget numeric;
  travel_budget numeric;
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
    if planned is null then
      select value->'additionalJob' into planned from jsonb_array_elements(previous.lines) where value->>'id'=item->>'id';
      if planned is null then
        select * into alternate from tractor_programme.pool where id=item->>'id'
          and week_start=d.work_date-(extract(isodow from d.work_date)::integer-1)
          and tractor_class_id=tractor.tractor_class_id;
        if not found or coalesce(length(trim(p_note)),0)=0 then
          raise exception 'Choose a compatible additional job and explain the change';
        end if;
        planned := jsonb_build_object('id',alternate.id,'crop',alternate.crop,'trace',alternate.trace,'job',alternate.job,
          'tractorClassId',alternate.tractor_class_id,'hectares',alternate.hectares,'plannedHa',0,
          'hours',alternate.hours,'workingLitres',alternate.working_litres,'tripLitres',alternate.trip_litres,'trips',0);
      end if;
    end if;
    actual := (item->>'actualHa')::numeric;
    trips := (item->>'actualTrips')::integer;
    if planned is null or actual is null or actual<0 or trips is null or trips not between 0 and 100
      or result @> jsonb_build_array(jsonb_build_object('id',item->>'id'))
      or length(coalesce(item->>'location',''))>250 then raise exception 'Invalid completed job, hectares or trips'; end if;
    if actual>(planned->>'plannedHa')::numeric and coalesce(length(trim(p_note)),0)=0 then
      raise exception 'Explain additional work in the report';
    end if;
    if actual>(planned->>'hectares')::numeric or actual>coalesce(
      (select available from tractor_programme.pool where id=item->>'id'),0
    )+coalesce(
      (select (a->>'actualHa')::numeric from jsonb_array_elements(previous.lines) a where a->>'id'=item->>'id'),
      (planned->>'plannedHa')::numeric
    ) then raise exception 'Completed hectares exceed the area still available'; end if;
    result := result || jsonb_build_array(jsonb_build_object('id',item->>'id','actualHa',actual,
      'actualTrips',trips,'location',coalesce(trim(item->>'location'),''),
      'earnedWork',actual/(planned->>'hectares')::numeric*(planned->>'workingLitres')::numeric,
      'earnedTravel',least(trips,(planned->>'trips')::integer)*(planned->>'tripLitres')::numeric,
      'additionalJob',case when not (d.lines @> jsonb_build_array(jsonb_build_object('id',item->>'id'))) then planned end));
  end loop;
  if exists(select 1 from jsonb_array_elements(d.lines) planned_line
    where not (result @> jsonb_build_array(jsonb_build_object('id',planned_line->>'id')))) then
    raise exception 'Enter actual hectares for every planned job';
  end if;
  select sum((value->>'earnedWork')::numeric),sum((value->>'earnedTravel')::numeric)
    into work_budget,travel_budget from jsonb_array_elements(result);
  select jsonb_agg(value || jsonb_build_object(
      'workingUsed',(used-p_travel)*case when work_budget>0 then (value->>'earnedWork')::numeric/work_budget
        else (position=1)::int end,
      'travelUsed',p_travel*case when travel_budget>0 then (value->>'earnedTravel')::numeric/travel_budget
        else (position=1)::int end
    ) order by position) into result
  from jsonb_array_elements(result) with ordinality as amounts(value,position);
  insert into tractor_programme.weekly_target(id,week_start,snapshot)
  select live.id,live.week_start,live.snapshot from tractor_programme.live_targets live
    where live.week_start=d.work_date-(extract(isodow from d.work_date)::integer-1)
  on conflict(id) do nothing;
  insert into tractor_programme.report(request_id,day_id,lines,closing,travel,actual_hours,note,classification,actor)
  values(p_request,p_day,result,p_closing,p_travel,p_hours,coalesce(trim(p_note),''),p_classification,auth.uid())
  returning id into saved;
  return saved;
end $$;

create function public.tractor_programme_managed_issues(p_issues bigint[]) returns bigint[]
language sql stable security definer set search_path='' as $$
  select coalesce(array_agg(issue_id),'{}'::bigint[]) from tractor_programme.draw
  where tractor_programme.is_fuel() and issue_id=any(p_issues)
$$;

create function tractor_programme.check_issue_entry() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if (tg_op='INSERT' or (new.vehicle_id,new.fuel_issue_date) is distinct from (old.vehicle_id,old.fuel_issue_date))
    and exists(select 1 from tractor_programme.day
    where vehicle_id=new.vehicle_id and cancelled_at is null and work_date<=new.fuel_issue_date)
    and coalesce(current_setting('tractor_programme.internal_draw',true),'')='' then
    raise exception 'Issue fuel through the tractor programme';
  end if;
  return new;
end $$;
create trigger tractor_programme_check_issue_entry before insert or update of vehicle_id,fuel_issue_date on public.fuel_issue
  for each row execute function tractor_programme.check_issue_entry();

-- A programme draw stays in the stock ledger. Its consumption belongs to the tractor report.
create function tractor_programme.protect_draw() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from tractor_programme.draw where issue_id=old.fuel_issue_id) then
    raise exception 'This fuel draw belongs to a tractor programme';
  end if;
  if tg_op='DELETE' then return old; end if;
  return new;
end $$;
create trigger tractor_programme_protect_draw before update or delete on public.fuel_issue
  for each row execute function tractor_programme.protect_draw();

create function tractor_programme.protect_allocation() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if exists(select 1 from tractor_programme.draw where issue_id=new.fuel_issue_id) then
    raise exception 'Allocate consumption through the tractor end-of-day report';
  end if;
  return new;
end $$;
create trigger tractor_programme_protect_allocation before insert or update of fuel_issue_id on public.fuel_allocation
  for each row execute function tractor_programme.protect_allocation();

create function tractor_programme.check_legacy_progress() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  key text := concat_ws('|',new.week_start,new.tracecode_id,new.vehicle_job_id,new.target_dap,new.sequence_no);
begin
  if exists(select 1 from tractor_programme.day d
    left join tractor_programme.current_report r on r.day_id=d.id
    where d.cancelled_at is null and d.work_date<=new.report_date
      and (d.lines @> jsonb_build_array(jsonb_build_object('id',key))
        or r.lines @> jsonb_build_array(jsonb_build_object('id',key)))) then
    raise exception 'Report this job through Tractor Operations';
  end if;
  return new;
end $$;
create trigger tractor_programme_check_legacy_progress before insert on jobs_app.job_progress
  for each row execute function tractor_programme.check_legacy_progress();

revoke all on function public.tractor_programme_managed_issues(bigint[]),public.tractor_programme_week(date),
  public.tractor_programme_plan(uuid,bigint,date,jsonb,numeric,numeric,numeric),
  public.tractor_programme_cancel(bigint,text),
  public.tractor_programme_issue(uuid,bigint,numeric,integer,text),
  public.tractor_programme_close(uuid,bigint,jsonb,numeric,numeric,numeric,text,text,bigint)
  from public,anon;
grant execute on function public.tractor_programme_managed_issues(bigint[]),public.tractor_programme_week(date),
  public.tractor_programme_plan(uuid,bigint,date,jsonb,numeric,numeric,numeric),
  public.tractor_programme_cancel(bigint,text),
  public.tractor_programme_issue(uuid,bigint,numeric,integer,text),
  public.tractor_programme_close(uuid,bigint,jsonb,numeric,numeric,numeric,text,text,bigint)
  to authenticated;
commit;
notify pgrst,'reload schema';
