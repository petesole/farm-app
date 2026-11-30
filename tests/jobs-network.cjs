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
    if (name === "react/jsx-runtime") return {jsx, jsxs};
    throw new Error("Unknown test dependency " + name);
  };
  new Function("require", "exports", code)(requireDependency, output);
  return output;
}

function descendants(element) {
  if (!React.isValidElement(element)) return [];
  return [element, ...React.Children.toArray(element.props.children).flatMap(descendants)];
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
      if (name === "jobs_app_week_data") return {data:{jobs,progress:[]}};
      if (name === "jobs_app_week_index") return failHistory ? {error:{message:"timeout"}} : {data:[]};
      if (name === "jobs_app_sync_progress" && failQueue) return {error:{message:"report needs review"}};
      throw new Error("Unexpected RPC " + name);
    },
  };
  const offline = loadFile("lib/jobs-app-offline.ts", {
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
  const states = [true,true,week,weekStore,{crop:"all",trace:"all",job:"all",hectares:"all"},false,"",false,true,false];
  const screen = loadFile("app/(tabs)/jobs-app.tsx", {
    react:{useState:()=>[states.shift(),()=>{}], useEffect:()=>{}, useMemo:fn=>fn(), useCallback:fn=>fn},
    "react-native":native, "expo-router":{router:route,useFocusEffect:()=>{}},
    "@expo/vector-icons/MaterialIcons":{default:"Icon"}, "@/constants/jspl-design":design,
    "@/components/jspl/JsplModuleHeader":{JsplModuleHeader:"Header"}, "@/components/jspl/JsplSearchCombo":{JsplSearchCombo:"Combo"},
    "@/utils/jspl-input":{displayJsplDate:x=>x}, "@/lib/labour-xlsx-export":{}, "@/lib/jobs-progress":calculations,
    "@/lib/jobs-app-offline":offline, "@/supabase":{supabase},
  }).default();
  const elements = descendants(screen);
  for (const [selector, search, expected] of [["trace","dlw","DLW1b"],["crop","mai","Maize"]]) {
    const combo = elements.find(node => node.type==="Combo" && node.props.selector===selector);
    assert(combo);
    const choices = filterJsplOptions(combo.props.options,selector,search,combo.props.includeInactive);
    assert.deepEqual(choices.map(option=>option.label),[expected]);
  }
  assert.equal(elements.filter(node => node.type==="Text" && node.props.children==="Update job").length,2);
  console.log("Operations web loading, Android button, Wi-Fi, cached report and dropdown checks passed.");
}
run().catch(error=>{console.error(error);process.exitCode=1;});
