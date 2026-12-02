import {readFile} from "node:fs/promises";
import assert from "node:assert/strict";

// The base fuel schema predates this repo's migrations. Use matching disposable
// tables for the fuel dependencies and apply the real Jobs App and tractor migrations.
const {PGlite}=await import(process.env.JSPL_PGLITE_MODULE ?? "@electric-sql/pglite");
const db=new PGlite();
const query=(sql,params)=>db.query(sql,params);
const one=async(sql,params)=>(await query(sql,params)).rows[0];
const id={
  admin:"00000000-0000-4000-8000-000000000001",
  shoes:"00000000-0000-4000-8000-000000000002",
  fuel:"00000000-0000-4000-8000-000000000003",
  other:"00000000-0000-4000-8000-000000000004",
};
const token=n=>"10000000-0000-4000-8000-"+String(n).padStart(12,"0");
const role=async name=>{
  await db.exec("reset role; set role authenticated");
  await query("select set_config('request.jwt.claim.sub',$1,false)",[id[name]]);
};

try {
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as
      'select nullif(current_setting(''request.jwt.claim.sub'',true),'''')::uuid';
    create table auth.users(id uuid primary key,email text);
    create table app_user_role(user_id uuid,role_name text);
    create table tractor_class(tractor_class_id int,class_name text);
    create table vehicle(vehicle_id bigint primary key, vehicle_name text, vehicle_type_id int,
      tractor_class_id int, has_meter boolean, vehicle_discontinued boolean, is_other boolean,fuel_type text);
    create table fuel_issue(fuel_issue_id bigint generated always as identity primary key,
      vehicle_id bigint references vehicle, fuel_issue_date date, fuel_issued numeric, meter_reading int, notes text);
    create table fuel_allocation(fuel_issue_id bigint references fuel_issue, fuel_allocated numeric);
    create table crop(crop_id int primary key,crop_name text);
    create table tracecode(tracecode_id bigint primary key,crop_id int);
    create table fuel_tracecode_budget_summary_v(tracecode_id bigint,tracecode_name text,tracecode_size numeric);
    create table fuel_weekly_selected_job(week_start date,tracecode_id bigint,vehicle_job_id bigint,target_dap int,sequence_no int);
    create table fuel_weekly_approval(week_start date,tracecode_id bigint,vehicle_job_id bigint,target_dap int,sequence_no int,
      approved_hectares numeric,approved_ha_per_day numeric,approved_work_litres numeric,
      approved_trips int,trip_litres numeric,include_trip_fuel bool);
    create table fuel_budget_activity_v(tracecode_id bigint,vehicle_job_id bigint,target_dap int,sequence_no int,tractor_class_id int,
      tracecode_name text,vehicle_job_name text,effective_hectares numeric,
      standard_ha_per_day numeric,budget_work_litres numeric,trip_litres_per_trip numeric,total_budget_litres numeric);
    create table fuel_dip(fuel_dip_date date,fuel_dip_type_id int,dip_reading numeric,created_at timestamptz default now());
    create table fuel_received(fuel_received_date date,fuel_received numeric);
    insert into fuel_dip(fuel_dip_date,fuel_dip_type_id,dip_reading)
      values((now() at time zone 'Africa/Harare')::date-1,2,30);
    insert into vehicle values
      (1,'Tractor 1',1,1,true,false,false,'DIESEL'),(2,'Tractor 2',1,1,false,false,false,'DIESEL'),
      (3,'Truck',2,1,true,false,false,'DIESEL'),(4,'Tractor 3',1,2,false,false,false,'DIESEL'),
      (5,'Combine',1,10,false,false,false,'DIESEL'),(6,'Other',4,null,false,false,true,'DIESEL');
    insert into crop values (1,'Seed Maize');
    insert into tracecode values (1,1),(2,1);
    insert into fuel_tracecode_budget_summary_v values (1,'HSCP1',30),(2,'HSCP2',20);
    insert into fuel_budget_activity_v values
      (1,38,0,1,1,'HSCP1','Ripping',30,30,60,8,68),
      (2,38,0,1,2,'HSCP2','Ripping',20,20,40,5,45),
      (2,39,0,2,1,'HSCP2','Harrowing',20,20,40,5,45);
    alter table fuel_budget_activity_v add column tractor_class_valid boolean default true;
    insert into fuel_issue(vehicle_id,fuel_issue_date,fuel_issued,meter_reading,notes)
      values(1,(now() at time zone 'Africa/Harare')::date-1,10,200,'Legacy fuel');
    insert into fuel_allocation values(1,10);
  `);
  for(const [name,uid] of Object.entries(id)) await query("insert into auth.users values($1,$2)",[uid,name+"@example.test"]);
  await query("insert into app_user_role values($1,'admin'),($2,'fuel')",[id.admin,id.fuel]);
  for (const filename of ["20261013073000_fuel_historical_completion.sql","20261130041201_jobs_app_progress.sql","20261130160000_tractor_programme.sql","20261201140000_tractor_daily_planning.sql","20261202060000_tractor_calculated_close.sql"]) {
    await db.exec(await readFile(new URL("../supabase/migrations/"+filename,import.meta.url),"utf8"));
  }
  await query("insert into jobs_app.staff_role(user_id) values($1)",[id.shoes]);
  const {today,week,next,nextweek}=await one(`
    select today::text, date_trunc('week',today::timestamp)::date::text week,
      (today+1)::text next, date_trunc('week',(today+1)::timestamp)::date::text nextweek
    from (select (now() at time zone 'Africa/Harare')::date today) d`);
  await query("insert into fuel_weekly_selected_job values($1,1,38,0,1),($1,2,38,0,1),($1,2,39,0,2)",[week]);
  if(nextweek!==week) await query("insert into fuel_weekly_selected_job values($1,1,38,0,1)",[nextweek]);
  await db.exec(`insert into fuel_weekly_approval
    select s.week_start,s.tracecode_id,s.vehicle_job_id,s.target_dap,s.sequence_no,
      v.effective_hectares,v.standard_ha_per_day,v.budget_work_litres,
      1,v.trip_litres_per_trip,true
    from fuel_weekly_selected_job s join fuel_budget_activity_v v using(tracecode_id,vehicle_job_id,target_dap,sequence_no)`);
  const key=week+"|1|38|0|1";
  const plan=(n,vehicle,day,lines,working=30,travel=8,opening=10)=>one(
    "select tractor_programme_plan($1,$2,$3,$4,$5,$6,$7) id",[token(n),vehicle,day,JSON.stringify(lines),working,travel,opening]);
  const lines=[{id:key,hectares:20,trips:1}];
  const issues=(n,day,qty,meter)=>one("select tractor_programme_issue($1,$2,$3,$4,'test') issue",[token(n),day,qty,meter]);
  const close=(n,day,actual,closing,travel,hours,note="",classification=null,previous=null)=>one(
    "select tractor_programme_close($1,$2,$3,$4,$5,$6,$7,$8,$9) id",
    [token(n),day,JSON.stringify(actual),closing,travel,hours,note,classification,previous]);
  const load=(w=week)=>one("select tractor_programme_week($1) data",[w]).then(row=>row.data);
  const actual=[{id:key,actualHa:12,actualTrips:1,location:"North gate"}];

  await role("other");
  await assert.rejects(load(),/access required/);
  await role("shoes");
  await assert.rejects(plan(1,1,today,lines),/opening fuel/);
  await role("admin");
  assert.deepEqual((await load()).vehicles.map(v=>v.vehicle_id),[1,2,4]);
  await assert.rejects(plan(1,3,today,lines),/active tractor/);
  await assert.rejects(plan(1,4,today,lines),/invalid/);
  const {id:day}=await plan(1,1,today,lines);
  assert.equal((await plan(1,1,today,lines)).id,day);
  await assert.rejects(plan(3,2,today,lines),/invalid/);
  assert.equal((await load()).jobs.find(job=>job.id===key).available,10);
  await role("shoes");
  await assert.rejects(issues(2,day,20,201),/Fuel Issue access/);
  await role("fuel");
  await assert.rejects(plan(1,1,today,lines),/Planning access/);
  await assert.rejects(issues(2,day,29,201),/exceeds/);
  await assert.rejects(issues(2,day,20,199),/meter/);
  const {issue}=await issues(2,day,20,201);
  assert.equal((await issues(2,day,20,201)).issue,issue);
  await issues(3,day,8,203);
  await assert.rejects(issues(6,day,1,205),/exceeds/);
  await assert.rejects(close(4,day,actual,9,7,6),/Reporting access/);
  await role("shoes");
  await assert.rejects(one("select tractor_programme_cancel($1,'test')",[day]),/without issues/);
  await assert.rejects(close(4,day,actual,9,35,6),/reconciliation/);
  await assert.rejects(close(4,day,actual,9,7,6,"","Mechanical issue"),/Management/);
  const {id:report}=await close(4,day,actual,9,7,6);
  assert.equal((await close(4,day,actual,9,7,6)).id,report);
  const partial=await load();
  assert.equal(partial.jobs.find(job=>job.id===key).available,18);
  assert.equal(partial.days[0].issued,28);
  assert.equal(partial.days[0].report.closing,9);
  assert.equal(partial.days[0].report.lines[0].actualHa,12);
  assert.equal(partial.targets.find(job=>job.id===key).hectares,30);
  await assert.rejects(close(6,day,actual,9,7,6,"Correction",null,report),/Management/);
  const following=[{id:nextweek+"|1|38|0|1",hectares:18,trips:1}];
  const second=await plan(5,1,next,following,15,8,null);
  assert.equal((await load(nextweek)).days.find(d=>String(d.id)===String(second.id)).opening,9);
  await role("admin");
  await assert.rejects(close(6,day,actual,8,7,6,"Correction",null,report),/carried forward/);
  const alternate={id:week+"|2|39|0|2",actualHa:2,actualTrips:1,location:"HSCP2"};
  const correction=await close(6,day,[...actual,alternate],9,7,6,"Wet headland","External factors",report);
  const revised=await load();
  assert.equal(revised.jobs.find(job=>job.id===alternate.id).available,18);
  const revisedLines=revised.days[0].report.lines;
  assert.equal(revisedLines[1].additionalJob.trace,"HSCP2");
  assert.ok(Math.abs(revisedLines.reduce((sum,line)=>sum+line.workingUsed+line.travelUsed,0)-29)<1e-7);
  assert.notEqual(correction.id,report);
  await assert.rejects(close(7,day,actual,9,7,6,"Stale",null,report),/changed/);
  await one("select tractor_programme_cancel($1,'Rain')",[second.id]);
  assert.equal((await load(nextweek)).days.find(d=>String(d.id)===String(second.id)).cancellation_reason,"Rain");

  const change=(n,action,job,current)=>one("select tractor_change_assignment($1,2,$2,$3,$4,1,1,2,1,0,$5) id",
    [token(n),today,action,job,JSON.stringify(current)]);
  const added=await change(30,"add",key,[]);
  assert.equal((await change(30,"add",key,[])).id,added.id);
  const state=async()=>(await load()).days.find(d=>d.id===added.id);
  await assert.rejects(change(31,"add",alternate.id,[]),/changed/);
  await change(31,"add",alternate.id,(await state()).lines);
  assert.equal((await state()).working_requested,4);
  await change(32,"remove",key,(await state()).lines);
  assert.equal((await state()).lines.length,1);
  assert.equal((await state()).travel_requested,1);
  await change(33,"remove",alternate.id,(await state()).lines);
  assert.ok((await state()).cancelled_at);
  const overview=await one("select tractor_daily_planning($1) overview",[today]);
  assert.equal(overview.overview.stock,2);

  await db.exec("reset role");
  const history=await query("select id,note from tractor_programme.report order by id");
  assert.equal(history.rows.length,2);
  assert.equal(history.rows[0].note,"");
  assert.equal(history.rows[1].note,"Wet headland");
  assert.equal((await one("select notes from fuel_issue where fuel_issue_id=1")).notes,"Legacy fuel");
  assert.equal(Number((await one("select sum(fuel_allocated) litres from fuel_allocation")).litres),10);
  await assert.rejects(query("insert into fuel_allocation values($1,10)",[issue]),/end-of-day report/);
  await assert.rejects(query("delete from fuel_issue where fuel_issue_id=$1",[issue]),/belongs to a tractor programme/);
  await assert.rejects(query("insert into fuel_issue(vehicle_id,fuel_issue_date,fuel_issued) values(1,$1,1)",[today]),/through the tractor programme/);
  await query("insert into fuel_issue(vehicle_id,fuel_issue_date,fuel_issued) values(3,$1,1),(5,$1,1),(6,$1,1)",[today]);
  assert.equal(Number((await one("select sum(fuel_issued) litres from fuel_issue")).litres),41);
  await role("admin");
  const calculated=(n,lines,closing,travel)=>one("select tractor_calculated_close($1,$2,$3,$4,$5,6,'Correction',null,$6) id",[token(n),day,JSON.stringify(lines),closing,travel,correction.id]);
  const line={...actual[0],workingUsed:18,travelUsed:7,workReason:"Weather",calculated:true};
  await assert.rejects(calculated(61,[{...line,workReason:""}],13,7),/incomplete work reason/);
  await assert.rejects(calculated(61,[{...line,actualHa:31}],13,7),/exceeds/);
  await assert.rejects(calculated(61,[line],14,7),/balance changed/);
  const saved=await calculated(61,[line],13,7);
  assert.equal((await calculated(61,[line],13,7)).id,saved.id);
  const checked=(await load()).days.find(d=>d.id===day).report;
  assert.equal(checked.closing,13);
  assert.equal(checked.lines[0].workReason,"Weather");
  assert.equal(checked.lines[0].location,"HSCP1");
  // The revised actuals earn the added job's allowance, while a second trip on
  // the original assignment consumes fuel without earning another travel allowance.
  const withExtraTrip={...line,actualTrips:2,travelUsed:10};
  const addedActual={...alternate,actualHa:2,actualTrips:1,workingUsed:3,travelUsed:4};
  const totals=await one("select tractor_calculated_close($1,$2,$3,3,14,6,'Travel and added work',null,$4) id",
    [token(62),day,JSON.stringify([withExtraTrip,addedActual]),saved.id]);
  const finalReport=(await load()).days.find(d=>d.id===day).report;
  assert.equal(finalReport.id,totals.id);
  assert.equal(finalReport.lines[0].earnedTravel,8);
  assert.equal(finalReport.lines[1].earnedWork,4);
  assert.equal(finalReport.lines[1].earnedTravel,5);
  assert.equal(finalReport.lines[1].travelUsed,4);
  console.log("Tractor database workflow passed with authenticated roles, stock, carry-forward, corrections and legacy records.");
} finally {await db.close();}
