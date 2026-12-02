const {readFileSync}=require("node:fs");
const path=require("node:path");
const ts=require("typescript");
const assert=require("node:assert/strict");

function load(filename,imports={}) {
  const source=ts.transpileModule(readFileSync(path.resolve(__dirname,"../lib",filename),"utf8"),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,esModuleInterop:true},
  }).outputText;
  const module={exports:{}};
  new Function("module","exports","require",source)(module,module.exports,name=>{
    if (!(name in imports)) throw new Error("Unexpected import "+name);
    return imports[name];
  });
  return module.exports;
}

const storage=new Map();
const writes=[];
const week="2026-11-30";
const fixture={canWork:true,canIssue:false,canManage:false,jobs:[],days:[],vehicles:[],targets:[]};
let network={type:"CELLULAR",isConnected:true,isInternetReachable:true};
let rejection;
const jobs=load("jobs-progress.ts");
const store=load("tractor-programme-store.ts",{
  "@/lib/jobs-progress":jobs,
  "expo-network":{getNetworkStateAsync:async()=>network},
  "react-native":{Platform:{OS:"android"}},
  "@react-native-async-storage/async-storage":{
    getAllKeys:async()=>Array.from(storage.keys()),
    multiGet:async keys=>keys.map(key=>[key,storage.get(key)]),
    setItem:async(key,value)=>{storage.set(key,value);},
    getItem:async key=>storage.get(key)??null,
    removeItem:async key=>{storage.delete(key);},
  },
  "@/supabase":{supabase:{
    auth:{getSession:async()=>({data:{session:{user:{id:"Shoes"}}}})},
    rpc:async(name,payload)=>{
      if(name==="tractor_programme_week") return {data:fixture};
      assert.equal(name,payload.p_day===2?"tractor_calculated_close":"tractor_programme_close");
      writes.push(payload);
      return rejection ? {error:{message:rejection}} : {data:1};
    },
  }},
});

(async()=>{
  const user=await store.tractorUserId();
  const first={p_request:"first",p_day:1,p_lines:[],p_closing:12};
  const second={p_request:"second",p_day:2,p_lines:[{calculated:true}],p_closing:18};
  await store.queueTractorClose(user,first);
  await store.queueTractorClose(user,second);
  assert.deepEqual(await store.pendingTractorCloses(user),[first,second]);
  assert.deepEqual(await store.pendingTractorCloses("Other"),[]);
  assert.equal(await store.tractorOnline(),false);
  await assert.rejects(store.refreshTractorWeek(user,week),/Wi-Fi/);
  assert.deepEqual(writes,[]);
  network={...network,type:"WIFI"};
  rejection="The report changed. Reload the programme before saving.";
  const rejected=await store.refreshTractorWeek(user,week);
  assert.equal(rejected.errors.length,2);
  assert.deepEqual(await store.pendingTractorCloses(user),[first,second]);
  assert.deepEqual(await store.cachedTractorWeek(user,week),fixture);
  rejection=undefined;
  await Promise.all([store.refreshTractorWeek(user,week),store.refreshTractorWeek(user,week)]);
  assert.deepEqual(writes,[first,second,first,second]);
  assert.deepEqual(await store.pendingTractorCloses(user),[]);
  console.log("Android storage and Wi-Fi queue passed with cellular blocked, conflicts retained and retries deduplicated.");
})().catch(error=>{console.error(error);process.exitCode=1;});
