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
 const consumed=available-nonnegative(closing);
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
