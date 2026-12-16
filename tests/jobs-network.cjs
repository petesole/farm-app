const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");
const React = require("react");
const {jsx, jsxs} = require("react/jsx-runtime");

function loadFile(relative, modules = {}) {
  const source = fs.readFileSync(path.join(__dirname, "..", relative), "utf8");
  const code = ts.transpileModule(source, {compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX,
  }}).outputText;
  const output = {};
  const requireDependency = name => {
    if (Object.hasOwn(modules, name)) return modules[name];
    if (name === "./zimDate") return loadFile("lib/zimDate.ts");
    if (name === "react/jsx-runtime") return {jsx, jsxs, Fragment:React.Fragment};
    throw new Error("Unknown test dependency " + name);
  };
  new Function("require", "exports", code)(requireDependency, output);
  return output;
}

function descendants(element) {
  if (!React.isValidElement(element)) return [];
  return [element, ...React.Children.toArray(element.props.children).flatMap(descendants)];
}


function checkBrowserLayout(props, combos) {
  const {AppRegistry} = require("react-native-web");
  const {renderToStaticMarkup} = require("react-dom/server");
  const {execFileSync} = require("node:child_process");
  const {tmpdir} = require("node:os");
  const {pathToFileURL} = require("node:url");
  const design = loadFile("constants/jspl-design.ts");
  const realCombo = loadFile("components/jspl/JsplSearchCombo.tsx", {
    "react":React, "react-native":require("react-native-web"),
    "../../constants/jspl-design":design, "../../utils/jspl-input":loadFile("utils/jspl-input.ts"),
  }).JsplSearchCombo;
  const reportComponent = loadFile("components/jobs/WeeklyOperationsWeb.tsx", {
    "@/constants/jspl-design":design, "@/utils/jspl-input":loadFile("utils/jspl-input.ts"),
  }).WeeklyOperationsWeb;
  const fields = combos.map(combo => jsx(realCombo,{...combo.props},combo.props.label));
  AppRegistry.registerComponent("OperationsLayout", () => () => jsx(reportComponent,{...props,filters:fields}));
  const {element,getStyleElement} = AppRegistry.getApplication("OperationsLayout");
  const directory = fs.mkdtempSync(path.join(tmpdir(),"operations-layout-"));
  const file = path.join(directory,"report.html");
  const measure = `<script>
    addEventListener("load", () => {
      const fields = [...document.querySelectorAll(".ops-filters input")];
      const rows = [...document.querySelectorAll("tbody tr")];
      document.querySelector("summary").click();
      const result = {
        filterLines:new Set(fields.map(field=>Math.round(field.getBoundingClientRect().top))).size,
        filterHeight:document.querySelector(".ops-filters").getBoundingClientRect().height,
        rows:rows.length, allActionsOnRight:rows.every(row=>row.lastElementChild.querySelector("button")),
        width:innerWidth, pageWidth:document.documentElement.scrollWidth,
        detailsOpen:document.querySelector("details").open
      };
      document.querySelector("output").textContent=JSON.stringify(result);
    });
  </script>`;
  try {
    const markup = renderToStaticMarkup(element);
    fs.writeFileSync(file,"<!doctype html><meta charset=utf-8>"+renderToStaticMarkup(getStyleElement())+
      markup+"<output></output>"+measure);
    for (const width of [1280,800,390]) {
      const dom = execFileSync(process.env.OPS_LAYOUT_CHROME,["--headless","--no-sandbox","--disable-gpu",
        "--disable-background-networking","--user-data-dir="+path.join(directory,"profile"),"--window-size="+width+",800",
        "--dump-dom",pathToFileURL(file).href],{encoding:"utf8",timeout:30000,stdio:["ignore","pipe","pipe"]});
      const result = JSON.parse(dom.match(/<output>([^<]+)<\/output>/)[1]);
      console.log("Operations browser layout", result);
      assert.equal(result.rows,props.report.rows.length);
      assert(result.allActionsOnRight && result.detailsOpen);
      assert(result.pageWidth<=result.width,"horizontal scrolling stays inside the table");
      if (width>=800) {
        assert.equal(result.filterLines,1,"desktop filters fit on one line");
        assert(result.filterHeight<=40,"filters use a single compact row");
      }
    }
  } finally {
    fs.rmSync(directory,{recursive:true,force:true});
  }
  console.log("Chromium verified the weekly table and compact filters at desktop, tablet and narrow widths.");
}

async function run() {
  const calculations = loadFile("lib/jobs-progress.ts");
  const {filterJsplOptions} = loadFile("utils/jspl-input.ts");
  const storage = new Map();
  const requests = [];
  const platform = {OS:"web"};
  let network = {type:"UNKNOWN", isConnected:true, isInternetReachable:true};
  let failHistory = false, failQueue = false;
  const week = "2026-11-30";
  const jobs = ["DLW1b", "HSCP5"].map((trace, i) => ({
    id:String(i + 1), week, trace, crop:"Maize", job:"Ripping", hectares:5, hours:4,
    traceId:i + 1, jobId:3, targetDap:0, sequence:1,
  }));
  const supabase = {
    auth:{getSession:async () => ({data:{session:{user:{id:"operator"}}}})},
    rpc:async name => {
      requests.push(name);
      if (name === "tractor_programme_week") return {data:{targets:[],days:[]}};
      if (name === "jobs_app_week_data") return {data:{jobs,progress:[]}};
      if (name === "jobs_app_week_index") return failHistory ? {error:{message:"timeout"}} : {data:[]};
      if (name === "jobs_app_sync_progress" && failQueue) return {error:{message:"report needs review"}};
      throw new Error("Unexpected RPC " + name);
    },
  };
  const offline = loadFile("lib/jobs-app-offline.ts", {
    "@/lib/tractor-programme":loadFile("lib/tractor-programme.ts"),
    "react-native":{Platform:platform}, "@/supabase":{supabase}, "@/lib/jobs-progress":calculations,
    "expo-network":{getNetworkStateAsync:async () => network},
    "@react-native-async-storage/async-storage":{default:{
      getItem:async key => storage.get(key), setItem:async (key, text) => storage.set(key,text),
    }},
  });
  const refresh = () => offline.refreshJobsWeek(week);
  assert.equal((await refresh()).store.weeks[week].jobs.length, 2, "online browser downloads its first week");
  assert(requests.includes("jobs_app_week_data"));
  platform.OS = "android";
  for (const type of ["CELLULAR","UNKNOWN","NONE"]) {
    network.type = type;
    requests.length = 0;
    const result = await refresh();
    assert.equal(result.online,false);
    assert.equal(result.store.weeks[week].jobs.length,2);
    assert.deepEqual(requests, [], "Android uses its cached week on " + type);
  }
  network.type = "WIFI";
  await offline.queueJobsProgress(jobs[0],week,1,false,"Partial");
  failHistory = failQueue = true;
  requests.length = 0;
  const result = await refresh();
  assert.equal(result.online,true);
  assert(requests.includes("jobs_app_week_data"), "Wi-Fi loads the plan even when queue and history need attention");
  assert.equal(result.store.pending.length,1);
  assert.equal(result.store.weeks[week].jobs.length,2);
  assert.match(result.notice,/queued/);

  // Render the actual components with native host controls and a verified, narrow Android viewport.
  const native = {Platform:platform, useWindowDimensions:()=>({width:360,height:640}),
    Text:"Text", View:"View", ScrollView:"ScrollView", Pressable:"Pressable", StyleSheet:{create:x=>x}};
  const design = {jsplColors:{},jsplSpacing:{},jsplRadii:{},jsplSizes:{},jsplType:{}};
  const button = loadFile("components/jspl/JsplDashboardButton.tsx", {"react-native":native,"../../constants/jspl-design":design}).JsplDashboardButton;
  let destination;
  const route = {push:value=>{destination=value;}};
  const dashboard = loadFile("app/(tabs)/main-dashboard.tsx", {
    "@expo/vector-icons/MaterialIcons":{default:"Icon"},
    react:{useState:()=>[true,()=>{}],useEffect:()=>{}}, "react-native":native,
    "expo-router":{router:route}, "@/supabase":{supabase},
    "@/components/jspl/JsplModuleHeader":{JsplModuleHeader:"Header"},
    "@/components/jspl/JsplDashboardButton":{JsplDashboardButton:button}, "@/constants/jspl-design":design,
  }).default();
  assert.equal(dashboard.type,"ScrollView");
  const operations = descendants(dashboard).filter(node => node.type===button && node.props.title==="Operations");
  assert.equal(operations.length,1);
  const control = button(operations[0].props);
  assert.equal(control.props.accessibilityRole,"button");
  control.props.onPress();
  assert.equal(destination,"/(tabs)/jobs-app");

  const weekStore = {...result.store, weekIndex:[], pending:[]};
  const all = {assignment:"all",crop:"all",trace:"all",job:"all",hectares:"all"};
  let states;
  const webReport = loadFile("components/jobs/WeeklyOperationsWeb.tsx", {
    "@/constants/jspl-design":{...design,formatJsplNumber:(value, places)=>value.toFixed(places)},
    "@/utils/jspl-input":{displayJsplDate:value=>value},
  }).WeeklyOperationsWeb;
  const Screen = loadFile("app/(tabs)/jobs-app.tsx", {
    react:{useState:()=>[states.shift(),()=>{}], useEffect:()=>{}, useMemo:fn=>fn(), useCallback:fn=>fn},
    "react-native":native, "expo-router":{router:route,useFocusEffect:()=>{}},
    "@/components/jobs/WeeklyOperationsWeb":{WeeklyOperationsWeb:webReport},
    "@expo/vector-icons/MaterialIcons":{default:"Icon"}, "@/constants/jspl-design":design,
    "@/components/jspl/JsplModuleHeader":{JsplModuleHeader:"Header"}, "@/components/jspl/JsplSearchCombo":{JsplSearchCombo:"Combo"},
    "@/utils/jspl-input":{displayJsplDate:x=>x}, "@/lib/labour-xlsx-export":{}, "@/lib/jobs-progress":calculations,
    "@/lib/jobs-app-offline":offline, "@/supabase":{supabase},
  }).default;
  function renderScreen(filters = all, data = weekStore) {
    states = [true,true,week,data,filters,false,"",false,true];
    return Screen();
  }
  const elements = descendants(renderScreen());
  for (const [selector, search, expected] of [["trace","dlw","DLW1b"],["crop","mai","Maize"]]) {
    const combo = elements.find(node => node.type==="Combo" && node.props.selector===selector);
    assert(combo);
    const choices = filterJsplOptions(combo.props.options,selector,search,combo.props.includeInactive);
    assert.deepEqual(choices.map(option=>option.label),[expected]);
  }
  assert.equal(elements.filter(node => node.type==="Text" && node.props.children==="Update job").length,2);
  platform.OS = "web";
  function renderReport(filters, data) {
    const panel = descendants(renderScreen(filters, data)).find(node => node.type === webReport);
    assert(panel, "web uses the operations table");
    return {props:panel.props, elements:descendants(webReport(panel.props))};
  }
  function cellsInRow(row) {
    return React.Children.toArray(row.props.children).filter(node => node.type === "td");
  }
  const web = renderReport(all);
  const filters = descendants(web.props.filters).filter(node => node.type === "Combo");
  assert.deepEqual(filters.map(node => node.props.label), ["Assignment","Crop","Trace code","Job"]);
  web.props.openTractors();
  assert.deepEqual(destination,{pathname:"/(tabs)/tractor-operations",params:{week,entry:"planning"}});
  assert(filters.every(node => node.props.compactWeb && node.props.hideLabel));
  assert.equal(web.props.clearFilters, undefined);
  assert.deepEqual(web.elements.filter(node => node.type === "th").map(node => node.props.children),
    ["Crop","Trace","Job","Plan (ha)","Done (ha)","Bal (ha)","Hours","Update"]);
  const body = web.elements.find(node => node.type === "tbody");
  const tableRows = React.Children.toArray(body.props.children);
  assert.equal(tableRows.length,2);
  for (const [index,row] of tableRows.entries()) {
    const cells = cellsInRow(row);
    assert.equal(cells.length,8);
    assert.equal(cells[1].props.children,jobs[index].trace);
    const action = cells[7].props.children;
    assert.equal(action.type,"button");
    assert.equal(action.props.children,"Update job");
    action.props.onClick();
    assert.deepEqual(destination,{pathname:"/(tabs)/jobs-app-update",params:{job:jobs[index].id,week}});
  }
  if (process.env.OPS_LAYOUT_CHROME) checkBrowserLayout(web.props,filters);
  const filteredWeb = renderReport({...all,trace:"HSCP5"});
  assert.equal(filteredWeb.props.report.rows.length,1);
  assert.equal(filteredWeb.props.report.plan,5);
  assert.equal(typeof filteredWeb.props.clearFilters,"function");
  const completedWeek = {...weekStore,weeks:{[week]:{jobs,progress:[{
    id:"completed",jobId:jobs[0].id,date:week,hectares:5,complete:true,note:"Done",
  }]}}};
  const completed = renderReport(all,completedWeek);
  const completedRows = React.Children.toArray(completed.elements.find(node=>node.type==="tbody").props.children);
  assert.equal(cellsInRow(completedRows[0])[7].props.children,"Completed");
  console.log("Operations web table, row actions, compact filters, Android button and Wi-Fi checks passed.");
}
run().catch(error=>{console.error(error);process.exitCode=1;});
