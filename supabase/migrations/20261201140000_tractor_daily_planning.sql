begin;
create table tractor_programme.assignment_change(
  request_id uuid primary key,
  actor uuid not null references auth.users(id),
  day_id bigint not null references tractor_programme.day(id),
  payload jsonb not null,
  previous_state jsonb,
  saved_at timestamptz not null default now()
);
alter table tractor_programme.assignment_change enable row level security;

create function public.tractor_daily_planning(p_date date) returns jsonb
language sql stable security definer set search_path='' as $$
  select public.tractor_programme_week(p_date-(extract(isodow from p_date)::int-1))
    || jsonb_build_object('stock',tractor_programme.diesel_stock((now() at time zone 'Africa/Harare')::date))
$$;

create function public.tractor_change_assignment(p_request uuid,p_vehicle bigint,p_date date,p_action text,
  p_job text,p_ha numeric,p_trips integer,p_work numeric,p_travel numeric,p_opening numeric,p_expected_lines jsonb)
returns bigint language plpgsql security definer set search_path='' as $$
declare
  d tractor_programme.day%rowtype;
  j tractor_programme.pool%rowtype;
  prior tractor_programme.assignment_change%rowtype;
  payload jsonb:=jsonb_build_array(p_vehicle,p_date,p_action,p_job,p_ha,p_trips,p_work,p_travel,p_opening,p_expected_lines);
  before_state jsonb;
  item jsonb;
  updated jsonb;
  work numeric:=p_work;
  travel numeric:=p_travel;
begin
  if not (jobs_app.can_access(auth.uid()) or tractor_programme.is_manager()) then raise exception 'Planning access required'; end if;
  perform pg_advisory_xact_lock(18943,1);
  select * into prior from tractor_programme.assignment_change where request_id=p_request;
  if found then
    if prior.actor<>auth.uid() or prior.payload<>payload then raise exception 'Conflicting request'; end if;
    return prior.day_id;
  end if;
  if p_date is null or p_date<(now() at time zone 'Africa/Harare')::date then raise exception 'Choose today or a future date'; end if;
  select * into d from tractor_programme.day where vehicle_id=p_vehicle and work_date=p_date and cancelled_at is null;
  if coalesce(d.lines,'[]') is distinct from p_expected_lines then raise exception 'The assignments changed. Refresh and try again.'; end if;
  if exists(select 1 from tractor_programme.report where day_id=d.id) then raise exception 'Programme already reported'; end if;
  before_state:=to_jsonb(d);
  if p_action='add' then
    if p_ha is null or p_ha<>round(p_ha,3) or p_ha<=0 or p_trips is null or p_trips not between 0 and 100
      or work is null or work not between 0 and 100000 or travel is null or travel not between 0 and 100000
      or work<>round(work,3) or travel<>round(travel,3) then raise exception 'Check hectares, trips and fuel'; end if;
    if d.id is null then
      select public.tractor_programme_plan(p_request,p_vehicle,p_date,
        jsonb_build_array(jsonb_build_object('id',p_job,'hectares',p_ha,'trips',p_trips)),work,travel,p_opening) into d.id;
      update tractor_programme.day set lines=jsonb_build_array((lines->0)||jsonb_build_object('workRequest',work,'travelRequest',travel))
        where id=d.id;
    else
      select pool.* into j from tractor_programme.pool pool join tractor_programme.vehicles v on v.tractor_class_id=pool.tractor_class_id
        where v.vehicle_id=p_vehicle and pool.id=p_job and pool.week_start=p_date-(extract(isodow from p_date)::int-1);
      if not found or p_ha>j.available or d.lines @> jsonb_build_array(jsonb_build_object('id',p_job)) then raise exception 'Job or hectares unavailable'; end if;
      item:=jsonb_build_object('id',j.id,'crop',j.crop,'trace',j.trace,'job',j.job,'tractorClassId',j.tractor_class_id,
        'hectares',j.hectares,'plannedHa',p_ha,'hours',j.hours,'workingLitres',j.working_litres,'tripLitres',j.trip_litres,
        'trips',p_trips,'workRequest',work,'travelRequest',travel);
      insert into tractor_programme.weekly_target select id,week_start,snapshot from tractor_programme.live_targets where id=p_job on conflict do nothing;
      update tractor_programme.day set lines=d.lines||jsonb_build_array(item),working_requested=d.working_requested+work,
        travel_requested=d.travel_requested+travel where id=d.id;
    end if;
  elsif p_action='remove' then
    select value into item from jsonb_array_elements(d.lines) where value->>'id'=p_job;
    if not found then raise exception 'Assignment no longer exists'; end if;
    select coalesce(jsonb_agg(value order by ord),'[]') into updated from jsonb_array_elements(d.lines) with ordinality t(value,ord) where value->>'id'<>p_job;
    if jsonb_array_length(updated)=0 then work:=d.working_requested; travel:=d.travel_requested;
    elsif item->>'workRequest' is not null then work:=(item->>'workRequest')::numeric; travel:=(item->>'travelRequest')::numeric;
    elsif work is null or travel is null or work not between 0 and d.working_requested or travel not between 0 and d.travel_requested then
      raise exception 'Confirm the litres to release from the older programme'; end if;
    if updated='[]' and not exists(select 1 from tractor_programme.draw where day_id=d.id) then
      perform public.tractor_programme_cancel(d.id,'Last assignment removed');
    elsif updated='[]' then raise exception 'Fuel has been issued. Retain the final job for end-of-day reconciliation.';
    else
      update tractor_programme.day set lines=updated,working_requested=d.working_requested-work,travel_requested=d.travel_requested-travel where id=d.id;
    end if;
  else raise exception 'Invalid assignment action'; end if;
  insert into tractor_programme.assignment_change(request_id,actor,day_id,payload,previous_state) values(p_request,auth.uid(),d.id,payload,before_state);
  return d.id;
end $$;
revoke all on function public.tractor_daily_planning(date),public.tractor_change_assignment(uuid,bigint,date,text,text,numeric,integer,numeric,numeric,numeric,jsonb) from public,anon;
grant execute on function public.tractor_daily_planning(date),public.tractor_change_assignment(uuid,bigint,date,text,text,numeric,integer,numeric,numeric,numeric,jsonb) to authenticated;
commit;
notify pgrst,'reload schema';
