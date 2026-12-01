import {JsplModuleHeader} from "@/components/jspl/JsplModuleHeader";
import type { ReactNode } from "react";
import { jsplColors as C, formatJsplNumber } from "@/constants/jspl-design";
import type { summarizeJobs, ProgressEntry } from "@/lib/jobs-progress";
import { displayJsplDate } from "@/utils/jspl-input";

type Props = {
  report: ReturnType<typeof summarizeJobs>;
  entries: ProgressEntry[];
  weekLabel: string;
  currentWeek: boolean;
  fuelPanel?: ReactNode;
  changeWeek: (offset: number) => void;
  openTractors: () => void;
  openHistory: () => void;
  updateJob: (jobId: string, assign?:boolean) => void;
  exportExcel: () => void;
  manageUsers?: () => void;
  filters: ReactNode;
  clearFilters?: () => void;
  connected: boolean;
  loading: boolean;
  message: string;
  emptyMessage: string;
  refresh: () => void;
};

const number = (value: number) => formatJsplNumber(value, 1);
const styles = `
.ops-week {font:14px/1.4 system-ui,sans-serif;color:${C.text};min-width:0}
.ops-week * {box-sizing:border-box}
.ops-week h2 {font-size:21px;margin:0}
.ops-bar,.ops-group,.ops-filters,.ops-totals,.ops-foot {display:flex;align-items:center;flex-wrap:wrap;gap:8px 12px}
.ops-bar,.ops-foot {justify-content:space-between}
.ops-group {gap:6px}
.ops-week button,.ops-week summary {cursor:pointer}
.ops-week button {font:inherit;font-size:13px;color:${C.primary};background:${C.surface};border:1px solid ${C.border};border-radius:6px;padding:5px 9px}
.ops-week button:hover,.ops-week summary:hover {color:${C.primaryDark}}
.ops-week button:focus-visible,.ops-week summary:focus-visible {outline:2px solid ${C.primary};outline-offset:2px}
.ops-week button.ops-primary {background:${C.primary};color:${C.surface};border-color:${C.primary};font-weight:600}
.ops-week button.ops-link {background:transparent;border:0}
.ops-filters {margin:12px 0;align-items:flex-start;gap:6px;position:relative;z-index:2}
.ops-filters > div:focus-within {z-index:5}
.ops-filters > div {width:100%}
.ops-week-nav {border-radius:8px;background:${C.primaryDark};color:white;padding:6px 10px}
.ops-totals > span {flex:1 1 105px;display:grid;gap:4px;border:1px solid ${C.border};border-radius:10px;background:white;padding:14px;color:${C.primaryDark};font-size:16px}
.ops-totals strong {font-size:20px}.ops-totals small {width:100%}
.ops-totals {margin:8px 0;gap:4px 22px;font-variant-numeric:tabular-nums}
.ops-totals small,.ops-foot,.ops-detail,.ops-notice {font-size:12px;color:${C.textSecondary}}
.ops-table-box {max-width:100%;overflow-x:auto;background:${C.surface};border:1px solid ${C.border};border-radius:8px}
.ops-week table {width:100%;min-width:690px;border-collapse:separate;border-spacing:0;font-size:13px}
.ops-week th,.ops-week td {text-align:left;padding:6px 9px;border-bottom:1px solid ${C.border};vertical-align:top}
.ops-week th {background:${C.primaryDark};color:${C.surface};font-weight:600;white-space:nowrap}
.ops-week tbody tr:last-child td {border-bottom:0}
.ops-week tbody tr:nth-child(even) {background:${C.background}}
.ops-week .ops-number {text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.ops-week .ops-action {text-align:right;white-space:nowrap;position:sticky;right:0}
.ops-week td.ops-action {background:${C.surface}}
.ops-week tr:nth-child(even) td.ops-action {background:${C.background}}
.ops-week td.ops-action button {padding:3px 8px}
.ops-detail {margin:5px 0 0 12px}
.ops-foot {margin-top:8px}
@media(max-width:640px){.ops-filters > div {flex:1 1 125px}.ops-week .ops-totals {gap:4px 12px}}
@media print {.ops-week .ops-controls,.ops-week .ops-filters,.ops-week .ops-action,.ops-week .ops-foot button {display:none}.ops-table-box {overflow:visible;border:0}.ops-week table {min-width:0}.ops-week th {color:black;background:white}.ops-week tr {break-inside:avoid}.ops-week thead {display:table-header-group}}
`;

export function WeeklyOperationsWeb(props: Props) {
  const { report, entries } = props;
  const fuel = report.rows.reduce((total, row) => total + (row.fuelPlanned ?? 0), 0);
  return <section className="ops-week" aria-label="Weekly operations">
    <style>{styles}</style>
    <JsplModuleHeader title="Operations" showMain={!!props.manageUsers}>
      <div className="ops-group ops-week-nav">
        <button className="ops-controls" aria-label="Previous week" onClick={() => props.changeWeek(-7)}>‹</button>
        <strong>{props.weekLabel}</strong>
        <button className="ops-controls" aria-label="Next week" onClick={() => props.changeWeek(7)}>›</button>
        {!props.currentWeek && <button className="ops-controls" onClick={() => props.changeWeek(0)}>Current week</button>}
      </div>
    </JsplModuleHeader>
    <header className="ops-bar">
      <div className="ops-group ops-controls">
        <button className="ops-primary" onClick={props.openTractors}>Plan tractor jobs</button>
        <button onClick={props.openHistory}>Week history</button>
        <button onClick={() => window.print()}>Print</button>
        <button onClick={props.exportExcel}>Export to Excel</button>
      </div>
    </header>
    <div className="ops-filters" role="group" aria-label="Filter operations">
      {props.filters}
      {props.clearFilters && <button className="ops-link" onClick={props.clearFilters}>Clear filters</button>}
    </div>
    <div className="ops-totals">
      <span><strong>Planned</strong> {number(report.plan)} ha · {number(report.hours)} h</span>
      <span><strong>Done</strong> {number(report.done)} ha · {number(report.doneHours)} h</span>
      <span><strong>Balance</strong> {number(report.balance)} ha · {number(report.remainingHours)} h</span>

      <small>{report.rows.length} jobs · {number(fuel)} L fuel · {Math.round(report.progress ?? 0)}% done{report.unknownHours > 0 && ` · ${report.unknownHours} without a machine rate`}</small>
    </div>
    {props.fuelPanel}
    <div className="ops-table-box">
      <table aria-label="Weekly jobs" aria-busy={props.loading}>
        <thead><tr>
          <th scope="col">Crop</th><th scope="col">Trace</th><th scope="col">Job</th>
          <th scope="col" className="ops-number">Plan (ha)</th><th scope="col" className="ops-number">Done (ha)</th>
          <th scope="col" className="ops-number">Bal (ha)</th><th scope="col" className="ops-number" title="Planned machine hours">Hours</th>
          <th scope="col" className="ops-action">Update</th>
        </tr></thead>
        <tbody>
          {report.rows.map(row => {
            const history = entries.filter(entry => entry.jobId === row.id).sort((a,b) => b.date.localeCompare(a.date));
            return <tr key={row.id}>
              <td>{row.crop}</td><td>{row.trace}</td>
              <td><details><summary>{row.job}</summary>
                <div className="ops-detail">Fuel plan {number(row.fuelPlanned ?? 0)} L</div>
                <div className="ops-detail">{row.plannedHours === null ? "Machine rate not set" : `Machine hours · ${number(row.doneHours ?? 0)} done · ${number(row.plannedHours - (row.doneHours ?? 0))} left`}</div>
                {history.map(entry => <div className="ops-detail" key={entry.id}>{displayJsplDate(entry.date)} · {number(entry.hectares)} ha{entry.complete && " · completed"}{entry.note && ` · ${entry.note}`}</div>)}
              </details></td>
              <td className="ops-number">{number(row.plan)}</td><td className="ops-number">{number(row.done)}</td>
              <td className="ops-number">{number(row.balance)}</td><td className="ops-number">{row.plannedHours === null ? "—" : number(row.plannedHours)}</td>
              <td className="ops-action">{row.completed ? "Completed" : row.plan <= 0 ? "No hectares left" :
                row.tractorProgramme ? <div><div>{row.assignments?.join(", ") || "Not assigned"}</div>
                  {!!row.assignments?.length && <button onClick={()=>props.updateJob(row.id)}>Update progress</button>}
                  {(row.unassignedHa??0)>0 && <button onClick={()=>props.updateJob(row.id,true)}>Assign tractor · {number(row.unassignedHa??0)} ha</button>}
                </div> :
                <button className="ops-primary" aria-label={`Update job: ${row.job}, ${row.trace}`} onClick={() => props.updateJob(row.id)}>Update job</button>}</td>
            </tr>;
          })}
          {!report.rows.length && <tr><td colSpan={8}>{props.loading ? "Loading jobs…" : props.emptyMessage}</td></tr>}
        </tbody>
      </table>
    </div>
    <footer className="ops-foot">
      <span>{props.connected ? "Online" : "Offline · cached data"} <button className="ops-link" onClick={props.refresh}>Refresh</button></span>
      {props.manageUsers && <button className="ops-link" onClick={props.manageUsers}>Manage Jobs App users</button>}
    </footer>
    {props.message && <p role="status" className="ops-notice">{props.message}</p>}
  </section>;
}
