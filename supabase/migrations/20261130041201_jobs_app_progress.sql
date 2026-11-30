-- Jobs App progress capture is separate from fuel planning and is linked to the selected weekly operation.
begin;
create schema if not exists jobs_app;
create table if not exists jobs_app.staff_role(
  user_id uuid primary key references auth.users(id) on delete cascade,
  active boolean not null default true,
  assigned_by uuid references auth.users(id),
  assigned_at timestamptz not null default now()
);
create table if not exists jobs_app.staff_audit(
  audit_id bigint generated always as identity primary key,
  actor uuid not null references auth.users(id),
  user_id uuid not null references auth.users(id),
  active boolean not null,
  created_at timestamptz not null default now()
);
create table if not exists jobs_app.job_progress(
  progress_id text primary key check(length(progress_id) between 8 and 100),
  week_start date not null,
  tracecode_id bigint not null,
  vehicle_job_id bigint not null,
  target_dap integer not null,
  sequence_no integer not null,
  report_date date not null,
  hectares numeric(12,3) not null check(hectares > 0 and hectares <= 1000000),
  is_complete boolean not null default false,
  note text not null default '' check(length(note) <= 1000),
  crop_name text not null default 'Unassigned',
  trace_name text not null,
  job_name text not null,
  planned_hectares numeric(12,3) not null,
  planned_hours numeric(12,3),
  fuel_planned numeric(12,3) not null default 0,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  check(week_start=date_trunc('week',week_start::timestamp)::date)
);
create index if not exists jobs_app_progress_week_idx on jobs_app.job_progress(week_start,tracecode_id,vehicle_job_id,target_dap,sequence_no,report_date);
alter table jobs_app.staff_role enable row level security;
alter table jobs_app.staff_audit enable row level security;
alter table jobs_app.job_progress enable row level security;
revoke all on schema jobs_app from public,anon,authenticated;
revoke all on all tables in schema jobs_app from public,anon,authenticated;

create or replace function jobs_app.is_admin(p_actor uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select p_actor is not null and exists(select 1 from public.app_user_role r where r.user_id=p_actor and lower(r.role_name)='admin')
$$;
create or replace function jobs_app.can_access(p_actor uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select jobs_app.is_admin(p_actor) or (p_actor is not null and exists(select 1 from jobs_app.staff_role s where s.user_id=p_actor and s.active))
$$;
create or replace function public.jobs_app_can_access() returns boolean
language sql stable security definer set search_path='' as $$ select jobs_app.can_access(auth.uid()) $$;

create or replace function public.jobs_app_staff_list()
returns table(user_id uuid,email text,active boolean,assigned_at timestamptz)
language plpgsql security definer set search_path='' as $$
begin
 if not jobs_app.is_admin(auth.uid()) then raise exception 'Admin access required' using errcode='42501'; end if;
 return query select u.id,u.email::text,coalesce(s.active,false),s.assigned_at
 from auth.users u left join jobs_app.staff_role s on s.user_id=u.id
 order by u.email;
end $$;
create or replace function public.jobs_app_assign_staff(p_user_id uuid,p_active boolean)
returns void language plpgsql security definer set search_path='' as $$
begin
 if not jobs_app.is_admin(auth.uid()) then raise exception 'Admin access required' using errcode='42501'; end if;
 if p_user_id is null or p_active is null or not exists(select 1 from auth.users u where u.id=p_user_id) then
   raise exception 'Choose a valid user and active status';
 end if;
 if p_active then
   insert into jobs_app.staff_role(user_id,active,assigned_by,assigned_at) values(p_user_id,true,auth.uid(),now())
   on conflict(user_id) do update set active=true,assigned_by=auth.uid(),assigned_at=now();
 else
   update jobs_app.staff_role set active=false,assigned_by=auth.uid(),assigned_at=now() where user_id=p_user_id;
 end if;
 insert into jobs_app.staff_audit(actor,user_id,active) values(auth.uid(),p_user_id,p_active);
end $$;

create or replace function public.jobs_app_week_index()
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if not jobs_app.can_access(auth.uid()) then raise exception 'Jobs App access required' using errcode='42501'; end if;
 return coalesce((with all_jobs as (
   select s.week_start,s.tracecode_id,s.vehicle_job_id,s.target_dap,s.sequence_no from public.fuel_weekly_selected_job s
   union select p.week_start,p.tracecode_id,p.vehicle_job_id,p.target_dap,p.sequence_no from jobs_app.job_progress p
 ), counts as (
   select j.week_start,count(*) jobs,coalesce(r.reports,0) reports
   from all_jobs j left join (select week_start,count(*) reports from jobs_app.job_progress group by week_start) r on r.week_start=j.week_start
   group by j.week_start,r.reports
 ) select jsonb_agg(jsonb_build_object('week',week_start,'jobs',jobs,'reports',reports) order by week_start desc) from counts),'[]'::jsonb);
end $$;

create or replace function public.jobs_app_week_data(p_week_start date)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
 if not jobs_app.can_access(auth.uid()) then raise exception 'Jobs App access required' using errcode='42501'; end if;
 if p_week_start is null or p_week_start<>date_trunc('week',p_week_start::timestamp)::date then raise exception 'Select a Monday week start'; end if;
 with selected_jobs as (
   select s.week_start,s.tracecode_id,s.vehicle_job_id,s.target_dap,s.sequence_no,
     v.vehicle_job_name,b.tracecode_name,coalesce(c.crop_name,'Unassigned') crop_name,
     coalesce(a.approved_hectares,nullif(v.effective_hectares,0),b.tracecode_size,0)::numeric hectares,
     case when coalesce(a.approved_ha_per_day,v.standard_ha_per_day,0)>0
       then coalesce(a.approved_hectares,nullif(v.effective_hectares,0),b.tracecode_size,0)/coalesce(a.approved_ha_per_day,v.standard_ha_per_day)*12 else null end::numeric hours,
     case when a.week_start is not null
       then coalesce(a.approved_work_litres,0)+case when a.include_trip_fuel then coalesce(a.approved_trips,0)*coalesce(a.trip_litres,0) else 0 end
       else coalesce(v.total_budget_litres,0) end::numeric fuel_planned
   from public.fuel_weekly_selected_job s
   join public.fuel_budget_activity_v v on v.tracecode_id=s.tracecode_id and v.vehicle_job_id=s.vehicle_job_id and v.target_dap=s.target_dap and v.sequence_no=s.sequence_no
   join public.fuel_tracecode_budget_summary_v b on b.tracecode_id=s.tracecode_id
   left join public.tracecode t on t.tracecode_id=s.tracecode_id
   left join public.crop c on c.crop_id=t.crop_id
   left join public.fuel_weekly_approval a on a.week_start=s.week_start and a.tracecode_id=s.tracecode_id and a.vehicle_job_id=s.vehicle_job_id and a.target_dap=s.target_dap and a.sequence_no=s.sequence_no
   where s.week_start=p_week_start
 ), job_rows as (
   select * from selected_jobs
   union all
   select p.week_start,p.tracecode_id,p.vehicle_job_id,p.target_dap,p.sequence_no,
     max(p.job_name),max(p.trace_name),max(p.crop_name),max(p.planned_hectares),max(p.planned_hours),max(p.fuel_planned)
   from jobs_app.job_progress p
   where p.week_start=p_week_start
     and not exists(select 1 from public.fuel_weekly_selected_job s where s.week_start=p.week_start and s.tracecode_id=p.tracecode_id and s.vehicle_job_id=p.vehicle_job_id and s.target_dap=p.target_dap and s.sequence_no=p.sequence_no)
   group by p.week_start,p.tracecode_id,p.vehicle_job_id,p.target_dap,p.sequence_no
 )
 select jsonb_build_object(
   'jobs',coalesce((select jsonb_agg(jsonb_build_object(
      'id',week_start::text||'|'||tracecode_id::text||'|'||vehicle_job_id::text||'|'||target_dap::text||'|'||sequence_no::text,
      'week',week_start,'traceId',tracecode_id,'jobId',vehicle_job_id,'targetDap',target_dap,'sequence',sequence_no,
      'crop',crop_name,'trace',tracecode_name,'job',vehicle_job_name,'hectares',hectares,
      'hours',hours,
      'fuelPlanned',fuel_planned
   ) order by crop_name,tracecode_name,vehicle_job_name,sequence_no) from job_rows),'[]'::jsonb),
   'progress',coalesce((select jsonb_agg(jsonb_build_object(
      'id',p.progress_id,'jobId',p.week_start::text||'|'||p.tracecode_id::text||'|'||p.vehicle_job_id::text||'|'||p.target_dap::text||'|'||p.sequence_no::text,
      'date',p.report_date,'hectares',p.hectares,'complete',p.is_complete,'note',p.note
   ) order by p.report_date,p.created_at) from jobs_app.job_progress p where p.week_start=p_week_start),'[]'::jsonb)
 ) into result;
 return result;
end $$;

create or replace function public.jobs_app_sync_progress(p_rows jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare item jsonb; actor uuid:=auth.uid(); inserted integer:=0; existing jobs_app.job_progress%rowtype; planned_area numeric; completed_area numeric; snap_crop text; snap_trace text; snap_job text; snap_hours numeric; snap_fuel numeric;
begin
 if not jobs_app.can_access(actor) then raise exception 'Jobs App access required' using errcode='42501'; end if;
 if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows)>200 then raise exception 'Invalid progress batch'; end if;
 for item in select value from jsonb_array_elements(p_rows) loop
   if nullif(item->>'id','') is null or length(item->>'id') not between 8 and 100
      or nullif(item->>'week','') is null or nullif(item->>'date','') is null
      or coalesce((item->>'hectares')::numeric,0)<=0
      or coalesce(length(item->>'note'),0)>1000 then raise exception 'Invalid progress report'; end if;
   perform (item->>'week')::date; perform (item->>'date')::date;
   if ((item->>'week')::date)<>date_trunc('week',(item->>'week')::date::timestamp)::date then raise exception 'Week must start on Monday'; end if;
   if not exists(select 1 from public.fuel_weekly_selected_job s
      where s.week_start=(item->>'week')::date and s.tracecode_id=(item->>'traceId')::bigint and s.vehicle_job_id=(item->>'jobId')::bigint and s.target_dap=(item->>'targetDap')::integer and s.sequence_no=(item->>'sequence')::integer) then
      raise exception 'The weekly job is no longer selected. Refresh the job list before syncing.';
   end if;
   select * into existing from jobs_app.job_progress where progress_id=item->>'id';
   if found then
     if existing.week_start<>(item->>'week')::date or existing.tracecode_id<>(item->>'traceId')::bigint or existing.vehicle_job_id<>(item->>'jobId')::bigint
        or existing.target_dap<>(item->>'targetDap')::integer or existing.sequence_no<>(item->>'sequence')::integer
        or existing.report_date<>(item->>'date')::date or existing.hectares<>(item->>'hectares')::numeric
        or existing.is_complete<>coalesce((item->>'complete')::boolean,false) or existing.note<>coalesce(item->>'note','') then
        raise exception 'A progress ID was reused with different values';
     end if;
   else
     perform pg_advisory_xact_lock(hashtext((item->>'week')||'|'||(item->>'traceId')||'|'||(item->>'jobId')||'|'||(item->>'targetDap')||'|'||(item->>'sequence'))::bigint);
     select coalesce(a.approved_hectares,nullif(v.effective_hectares,0),b.tracecode_size,0)::numeric,
       coalesce(c.crop_name,'Unassigned'),b.tracecode_name,v.vehicle_job_name,
       case when coalesce(a.approved_ha_per_day,v.standard_ha_per_day,0)>0 then coalesce(a.approved_hectares,nullif(v.effective_hectares,0),b.tracecode_size,0)/coalesce(a.approved_ha_per_day,v.standard_ha_per_day)*12 else null end::numeric,
       case when a.week_start is not null then coalesce(a.approved_work_litres,0)+case when a.include_trip_fuel then coalesce(a.approved_trips,0)*coalesce(a.trip_litres,0) else 0 end else coalesce(v.total_budget_litres,0) end::numeric
       into planned_area,snap_crop,snap_trace,snap_job,snap_hours,snap_fuel
       from public.fuel_weekly_selected_job s
       join public.fuel_budget_activity_v v on v.tracecode_id=s.tracecode_id and v.vehicle_job_id=s.vehicle_job_id and v.target_dap=s.target_dap and v.sequence_no=s.sequence_no
       join public.fuel_tracecode_budget_summary_v b on b.tracecode_id=s.tracecode_id
       left join public.tracecode t on t.tracecode_id=s.tracecode_id
       left join public.crop c on c.crop_id=t.crop_id
       left join public.fuel_weekly_approval a on a.week_start=s.week_start and a.tracecode_id=s.tracecode_id and a.vehicle_job_id=s.vehicle_job_id and a.target_dap=s.target_dap and a.sequence_no=s.sequence_no
       where s.week_start=(item->>'week')::date and s.tracecode_id=(item->>'traceId')::bigint and s.vehicle_job_id=(item->>'jobId')::bigint and s.target_dap=(item->>'targetDap')::integer and s.sequence_no=(item->>'sequence')::integer;
     select coalesce(sum(p.hectares),0) into completed_area from jobs_app.job_progress p
       where p.week_start=(item->>'week')::date and p.tracecode_id=(item->>'traceId')::bigint and p.vehicle_job_id=(item->>'jobId')::bigint and p.target_dap=(item->>'targetDap')::integer and p.sequence_no=(item->>'sequence')::integer;
     if coalesce(planned_area,0)<=0 or completed_area+(item->>'hectares')::numeric>planned_area+0.001 then
       raise exception 'Reported hectares exceed the planned area for this job';
     end if;
     insert into jobs_app.job_progress(progress_id,week_start,tracecode_id,vehicle_job_id,target_dap,sequence_no,report_date,hectares,is_complete,note,crop_name,trace_name,job_name,planned_hectares,planned_hours,fuel_planned,created_by)
     values(item->>'id',(item->>'week')::date,(item->>'traceId')::bigint,(item->>'jobId')::bigint,(item->>'targetDap')::integer,(item->>'sequence')::integer,
       (item->>'date')::date,(item->>'hectares')::numeric,coalesce((item->>'complete')::boolean,false),coalesce(item->>'note',''),snap_crop,snap_trace,snap_job,planned_area,snap_hours,snap_fuel,actor);
     inserted:=inserted+1;
   end if;
 end loop;
 return jsonb_build_object('inserted',inserted,'accepted',jsonb_array_length(p_rows));
end $$;

revoke all on function jobs_app.is_admin(uuid),jobs_app.can_access(uuid),public.jobs_app_can_access(),public.jobs_app_staff_list(),public.jobs_app_assign_staff(uuid,boolean),public.jobs_app_week_index(),public.jobs_app_week_data(date),public.jobs_app_sync_progress(jsonb) from public,anon;
grant usage on schema jobs_app to authenticated;
grant execute on function public.jobs_app_can_access(),public.jobs_app_week_index(),public.jobs_app_week_data(date),public.jobs_app_sync_progress(jsonb) to authenticated;
grant execute on function public.jobs_app_staff_list(),public.jobs_app_assign_staff(uuid,boolean) to authenticated;
commit;
notify pgrst,'reload schema';
