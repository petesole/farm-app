// Tractor programme calculations. No stock transactions or historical records are modified here.
export type TractorJob = { id:string; tractorClassId:number; hectares:number; hours:number; workingLitres:number; tripLitres:number };
export type ProgrammeLine = { job:TractorJob; hectares:number; trips:number };
function nonnegative(n:number){if(!Number.isFinite(n)||n<0)throw new Error("Expected a non-negative finite quantity");return n;}
export function programmeTotals(lines:ProgrammeLine[], tractorClassId:number, workingRequested:number, travelRequested:number, openingFuel:number){
 const seen=new Set<string>();
 let hectares=0,hours=0,workingBudget=0,travelAllowance=0;
 for(const line of lines){
  const j=line.job;
  if(seen.has(j.id))throw new Error("Duplicate programme job");seen.add(j.id);
  if(j.tractorClassId!==tractorClassId)throw new Error("Wrong tractor class");
  nonnegative(line.hectares);nonnegative(line.trips);
  if(!Number.isInteger(line.trips)||line.hectares<=0||line.hectares>j.hectares)throw new Error("Invalid planned area or trips");
  const fraction=line.hectares/j.hectares;
  hectares+=line.hectares;hours+=nonnegative(j.hours)*fraction;
  workingBudget+=nonnegative(j.workingLitres)*fraction;
  travelAllowance+=nonnegative(j.tripLitres)*line.trips;
 }
 const requested=nonnegative(workingRequested)+nonnegative(travelRequested);
 return {hectares,hours,workingBudget,travelAllowance,requested,workingSaving:workingBudget-workingRequested,travelSaving:travelAllowance-travelRequested,proposedSaving:workingBudget+travelAllowance-requested,recommendedIssue:Math.max(0,requested-nonnegative(openingFuel))};
}
export function availableArea(target:number,completed:number,reserved:number){
 return Math.max(0,nonnegative(target)-nonnegative(completed)-nonnegative(reserved));
}
export const managementClassifications=["Planning inefficiency","Operational inefficiency","Mechanical issue","External factors","Management decision","Justified additional work"] as const;
export function reconcileTractorFuel(opening:number,issued:number,closing:number,travelEstimate:number){
 const available=nonnegative(opening)+nonnegative(issued);
 const consumed=Math.round((available-nonnegative(closing))*1000)/1000;
 if(consumed<0||nonnegative(travelEstimate)>consumed)throw new Error("Fuel balance requires reconciliation");
 return {available,consumed,workingEstimated:consumed-travelEstimate,travelEstimated:travelEstimate,closing};
}
export function achievedWork(lines:{job:TractorJob;actualHa:number}[]){
 return lines.reduce((s,{job,actualHa})=>{
  if(job.hectares<=0||nonnegative(actualHa)>job.hectares)throw new Error("Invalid completed area");
  const fraction=actualHa/job.hectares;
  return {hectares:s.hectares+actualHa,hours:s.hours+job.hours*fraction,workingBudget:s.workingBudget+job.workingLitres*fraction};
 },{hectares:0,hours:0,workingBudget:0});
}

export type TractorVehicle = {
  vehicle_id: number; vehicle_name: string; tractor_class_id: number;
  class_name?:string; has_meter: boolean; opening: number | null; openDay: number | null; enrolled: boolean;
};
export type TractorPoolJob = {
  id: string; crop: string; trace: string; job: string; hours: number; hectares: number;
  route_litres?:number; available: number; tractor_class_id: number; working_litres: number; trip_litres: number;
};
export type TractorDayLine = TractorJob & {
  crop: string; trace: string; job: string; plannedHa: number; trips: number; workRequest?:number; travelRequest?:number;
};
export type TractorActual = {
  id: string; actualHa: number; actualTrips: number; location: string;
  workingUsed?:number; travelUsed?:number; calculated?:boolean; earnedTravel?:number; workReason?:string; tripReason?:string; additionalJob?:TractorDayLine|null;
};
export type TractorReport = {
  id: number; lines: TractorActual[]; closing: number; travel: number; actual_hours: number;
  note: string; classification: string | null;
};
export type TractorDay = {
  id: number; vehicle_id: number; vehicle_name: string; work_date: string; lines: TractorDayLine[];
  working_requested: number; travel_requested: number; opening: number; issued: number;
  cancelled_at: string | null; cancellation_reason: string | null; report: TractorReport | null;
};
export type TractorWeeklyTarget = {
  id:string; crop:string; trace:string; job:string; hectares:number; hours:number;
  workingLitres:number; travelLitres:number; trips:number; legacyDone:number;
};
export type TractorWeek = {
  overdue?:{work_date:string;reports:number}[];
  targets: TractorWeeklyTarget[];
  canWork: boolean; canIssue: boolean; canManage: boolean;
  vehicles: TractorVehicle[]; jobs: TractorPoolJob[]; days: TractorDay[];
};
export type TractorClose = {
  p_request: string; p_day: number; p_lines: TractorActual[]; p_closing: number;
  p_travel: number; p_hours: number; p_note: string; p_classification: string | null;
  p_previous_report: number | null;
};

export function remainingTractorDraw(day: TractorDay) {
  return Math.max(0, Math.round((day.working_requested + day.travel_requested - day.opening - day.issued) * 1000) / 1000);
}

export function tractorReportRows(day: TractorDay) {
  const report = day.report;
  const balance = report && reconcileTractorFuel(day.opening, day.issued, report.closing, report.travel);
  const allLines = [...day.lines, ...(report?.lines.flatMap(line=>line.additionalJob ? [line.additionalJob] : []) ?? [])];
  const achieved = allLines.map(line => {
    const actual = report?.lines.find(entry => entry.id === line.id);
    const work = achievedWork([{job:line, actualHa:actual?.actualHa ?? 0}]);
    return {line, actual, work, earnedTravel:actual?.calculated && actual.additionalJob ? line.tripLitres*actual.actualTrips : line.tripLitres * Math.min(line.trips,actual?.actualTrips ?? 0)};
  });
  const earnedWorkTotal = achieved.reduce((sum, row) => sum + row.work.workingBudget, 0);
  const earnedTravelTotal = achieved.reduce((sum, row) => sum + row.earnedTravel, 0);
  const achievedHoursTotal = achieved.reduce((sum, row) => sum + row.work.hours, 0);
  return achieved.map(({line, actual, work, earnedTravel}, index) => {
    const workingUsed = actual?.workingUsed ?? (balance ? balance.workingEstimated * (earnedWorkTotal ? work.workingBudget / earnedWorkTotal : Number(index === 0)) : null);
    const travelUsed = actual?.travelUsed ?? (balance ? balance.travelEstimated * (earnedTravelTotal ? earnedTravel / earnedTravelTotal : Number(index === 0)) : null);
    const hoursUsed = report ? report.actual_hours * (achievedHoursTotal ? work.hours / achievedHoursTotal : Number(index === 0)) : null;
    const planned = achievedWork([{job:line, actualHa:line.plannedHa}]);
    return {
      jobKey:line.id,date: day.work_date, tractor: day.vehicle_name, crop: line.crop, trace: line.trace, job: line.job,
      status: day.cancelled_at ? "Cancelled" : report ? "Reported" : "Open",
      plannedHa: planned.hectares, doneHa: work.hectares, remainingHa: Math.max(0, planned.hectares - work.hectares),
      plannedHours: planned.hours, earnedHours: work.hours, hoursUsed,
      plannedWork: planned.workingBudget, earnedWork: work.workingBudget, workingUsed,
      plannedTravel: line.tripLitres * line.trips, earnedTravel, travelUsed,
      plannedTrips:line.trips,actualTrips:actual?.actualTrips??0,
      workingSaving: workingUsed === null ? null : work.workingBudget - workingUsed,
      travelSaving: travelUsed === null ? null : earnedTravel - travelUsed,
      totalSaving: workingUsed === null || travelUsed === null ? null : work.workingBudget + earnedTravel - workingUsed - travelUsed,
      classification: report?.classification ?? "", location: actual?.location ?? "", note: report?.note ?? day.cancellation_reason ?? "",
    };
  });
}

export function weeklyTractorRows(targets:TractorWeeklyTarget[], days:TractorDay[]) {
  const byJob = new Map<string,ReturnType<typeof tractorReportRows>>();
  for (const row of days.filter(day=>!day.cancelled_at).flatMap(tractorReportRows)) {
    const existing=byJob.get(row.jobKey);
    if(existing) existing.push(row);
    else byJob.set(row.jobKey,[row]);
  }
  return targets.map(target=>{
    const rows=byJob.get(target.id)??[];
    const reported=rows.filter(row=>row.status==="Reported");
    const sum=(key:"doneHa"|"hoursUsed"|"workingUsed"|"travelUsed"|"actualTrips")=>
      reported.reduce((total,row)=>total+(row[key]??0),0);
    const doneHa=sum("doneHa")+target.legacyDone;
    const reconciledFraction=Math.min(1,sum("doneHa")/target.hectares);
    const earnedWork=target.workingLitres*reconciledFraction;
    const calculatedDays=days.filter(d=>!d.cancelled_at).flatMap(d=>d.report?.lines??[]).filter(l=>l.id===target.id && l.calculated);
    const historicalHa=sum("doneHa")-calculatedDays.reduce((n,l)=>n+l.actualHa,0);
    const earnedTravel=target.travelLitres*Math.min(1,historicalHa/target.hectares)+calculatedDays.reduce((n,l)=>n+(l.earnedTravel??0),0);
    const workingUsed=reported.length ? sum("workingUsed") : null;
    const travelUsed=reported.length ? sum("travelUsed") : null;
    const distinct=(key:"tractor"|"classification"|"location"|"note")=>
      [...new Set(rows.map(row=>row[key]).filter(Boolean))].join(", ");
    return {
      jobKey:target.id,date:"",tractor:distinct("tractor"),crop:target.crop,trace:target.trace,job:target.job,
      status:doneHa>=target.hectares ? "Completed" : doneHa>0 ? "Partial" : "Outstanding",
      plannedHa:target.hectares,doneHa,remainingHa:Math.max(0,target.hectares-doneHa),
      plannedHours:target.hours,earnedHours:target.hours*Math.min(1,doneHa/target.hectares),
      hoursUsed:reported.length ? sum("hoursUsed") : null,
      plannedWork:target.workingLitres,earnedWork,workingUsed,plannedTravel:target.travelLitres,earnedTravel,travelUsed,
      plannedTrips:target.trips,actualTrips:sum("actualTrips"),
      workingSaving:workingUsed===null ? null : earnedWork-workingUsed,
      travelSaving:travelUsed===null ? null : earnedTravel-travelUsed,
      totalSaving:workingUsed===null || travelUsed===null ? null : earnedWork+earnedTravel-workingUsed-travelUsed,
      classification:distinct("classification"),location:distinct("location"),note:distinct("note"),
    };
  });
}

export {zimTodayISO as tractorToday} from "./zimDate";

export function tractorWeekStart(date: string) {
  const day = new Date(date + "T12:00:00Z");
  day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
  return day.toISOString().slice(0, 10);
}

export function tractorRequestId() {
  const bytes = globalThis.crypto?.randomUUID?.();
  if (bytes) return bytes;
  // Used as an idempotency token only. Authorization uses the authenticated account.
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, character => {
    const random = Math.floor(Math.random() * 16);
    return (character === "x" ? random : (random & 3) | 8).toString(16);
  });
}
