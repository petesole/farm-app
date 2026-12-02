const {chromium}=require("playwright");
const assert=require("node:assert/strict");
const http=require("node:http");
const fs=require("node:fs/promises");
const path=require("node:path");
const root=path.resolve(__dirname,"../dist");
const types={".html":"text/html",".js":"text/javascript",".css":"text/css",".png":"image/png",".ico":"image/x-icon",".ttf":"font/ttf"};
const server=http.createServer(async(req,res)=>{
  try {
    const relative=new URL(req.url,"http://localhost").pathname.replace(/^\//,"")||"index";
    const url=path.join(root,path.extname(relative)?relative:relative+".html");
    const body=await fs.readFile(url);
    res.writeHead(200,{"Content-Type":types[path.extname(url)]||"application/octet-stream"}).end(body);
  } catch {res.writeHead(404).end();}
});
const parts=new Intl.DateTimeFormat("en-GB",{timeZone:"Africa/Harare",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts();
const iso=["year","month","day"].map(type=>parts.find(p=>p.type===type).value).join("-");
const date=new Date(iso+"T12:00:00Z");
date.setUTCDate(date.getUTCDate()-(date.getUTCDay()+6)%7);
const week=date.toISOString().slice(0,10);
const key=week+"|1|1|0|1";
const uid="00000000-0000-4000-8000-000000000001";
const user={id:uid,email:"test@example.test",aud:"authenticated",role:"authenticated",app_metadata:{},user_metadata:{}};
const jwt=Buffer.from(JSON.stringify({sub:uid,iat:Math.floor(Date.now()/1000),exp:Math.floor(Date.now()/1000)+7200})).toString("base64url");
const view={
  canWork:true,canIssue:true,canManage:true,
  vehicles:[{vehicle_id:1,vehicle_name:"Test Tractor",tractor_class_id:1,opening:null,openDay:null,enrolled:false,has_meter:true}],
  jobs:[{id:key,crop:"Seed Maize",trace:"HSCP1",job:"Ripping",hectares:30,available:30,hours:12,tractor_class_id:1,working_litres:60,trip_litres:8}],
  targets:[{id:key,crop:"Seed Maize",trace:"HSCP1",job:"Ripping",hectares:30,hours:12,workingLitres:60,travelLitres:8,trips:1,legacyDone:0}],
  days:[],
};
const calls=[];
let browser;
(async()=>{
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const origin="http://127.0.0.1:"+server.address().port;
  browser=await chromium.launch({executablePath:process.env.JSPL_CHROMIUM,args:["--no-sandbox"]});
  const page=await browser.newPage({viewport:{width:Number(process.env.OPS_VIEWPORT_WIDTH??390),height:844}});
  page.setDefaultTimeout(15000);
  await page.addInitScript(({user,token})=>{
    window.localStorage.setItem("sb-azxaymxnicrsezeoxiau-auth-token",JSON.stringify({
      access_token:token,refresh_token:"fixture",expires_at:Math.floor(Date.now()/1000)+7200,user,
    }));
  },{user,token:"e30."+jwt+".fixture"});
  await page.route("https://azxaymxnicrsezeoxiau.supabase.co/**",async route=>{
    const req=route.request(),url=new URL(req.url()),rpc=url.pathname.split("/").at(-1);
    if(req.method()==="OPTIONS") return route.fulfill({status:204,headers:{
      "access-control-allow-origin":"*","access-control-allow-methods":"GET,POST,OPTIONS",
      "access-control-allow-headers":"*",
    }});
    let result=[];
    if(url.pathname==="/auth/v1/user") result=user;
    if(rpc==="tractor_class") result=[{tractor_class_id:1,class_name:"Large"}];
    if(rpc==="jobs_app_can_access") result=true;
    if(rpc==="my_farm_app_roles") result=["admin"];
    if(rpc==="jobs_app_week_data") result={jobs:[{id:key,week,crop:"Seed Maize",trace:"HSCP1",
      job:"Ripping",hectares:30,hours:12,fuelPlanned:68,traceId:1,jobId:1,targetDap:0,sequence:1},...["Spraying","2 row planter"].map((job,i)=>({id:"extra"+i,week,crop:"Seed Maize",trace:"HSCP2",job,hectares:5,hours:2,traceId:2,jobId:2+i,targetDap:0,sequence:1}))],progress:[]};
    if(rpc==="tractor_programme_week") result=view;
    if(rpc==="tractor_daily_planning") result={...view,stock:30};
    if(rpc==="tractor_change_assignment") {
      const body=req.postDataJSON();calls.push(body);
      assert.equal(body.p_work,39);assert.equal(body.p_travel,9);assert.equal(body.p_date,iso);assert.equal(body.p_opening,10);
      view.jobs.push({...view.jobs[0],id:key+"-2",trace:"HSCP2",job:"Discing"});
      view.vehicles[0].openDay=1;view.vehicles[0].enrolled=true;
      view.days=[{id:1,vehicle_id:1,vehicle_name:"Test Tractor",work_date:iso,lines:[{
        id:key,crop:"Seed Maize",trace:"HSCP1",job:"Ripping",hectares:30,plannedHa:20,tractorClassId:1,
        hours:12,workingLitres:60,tripLitres:8,trips:1,
      }],working_requested:40,travel_requested:8,opening:10,issued:0,report:null,cancelled_at:null}];result=1;
    }
    if(rpc==="tractor_programme_issue") {
      const body=req.postDataJSON();calls.push(body);
      assert.equal(body.p_litres,38);assert.equal(body.p_meter,250);
      view.days[0].issued=38;result=23;
    }
    if(rpc==="tractor_calculated_close") {
      const body=req.postDataJSON();calls.push(body);
      assert.equal(body.p_lines[0].actualHa,12);
      view.days[0].report={id:1,lines:body.p_lines,closing:body.p_closing,travel:body.p_travel,
        actual_hours:body.p_hours,note:body.p_note,classification:null};
      result=1;
    }
    await route.fulfill({json:result,headers:{"access-control-allow-origin":"*"}});
  });
  const button=name=>page.getByRole("button",{name,exact:true});
  const fill=(name,value)=>page.getByLabel(name,{exact:true}).fill(value);
  async function pick(label,value) {
    const input=page.getByLabel(label,{exact:true}).and(page.getByPlaceholder("Search...",{exact:true}));
    if(await input.count()) await input.click();
    else await page.getByText(label,{exact:true}).last().click();
    await page.getByRole("button",{name:value,exact:true}).click();
  }
  await page.goto(origin+"/jobs-app");
  const assign=page.getByRole("button",{name:/^Assign tractor/});
  await assign.waitFor();
  assert.equal(await button("Update progress").count(),0);
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth));
  await button("Job").click();
  for(const job of ["Spraying","2 row planter"]) await page.getByRole("checkbox",{name:job,exact:true}).click();
  assert.equal(await page.getByLabel("Weekly jobs").locator("tbody tr").count(),2);
  await page.getByText("10.0 ha · 4.0 h",{exact:false}).first().waitFor();
  await button("Clear filters").click();
  await button("Tractor class").click();
  await page.getByRole("checkbox",{name:"Large"}).click();
  assert.equal(await page.getByLabel("Weekly jobs").locator("tbody tr").count(),1);
  await button("Assigned").click();
  await assign.waitFor({state:"hidden"});
  await button("Not assigned").click();
  await assign.click();
  await page.getByRole("button",{name:/Test Tractor.*0 jobs/}).click();
  await fill("Measured opening fuel (L)","10");
  await fill("Planned hectares","20");
  await fill("Return trips","1");
  await page.getByText("40 L",{exact:true}).first().waitFor();
  await page.getByText("8 L",{exact:true}).first().waitFor();
  await fill("Working fuel requested (L)","39");
  await fill("Travel fuel requested (L)","9");
  await page.getByText("1 L",{exact:true}).waitFor();
  await button("Confirm tractor programme").click();
  await button("Remove job").waitFor();
  const allocationTotal=page.getByText("Total",{exact:true}).last().locator("..");
  assert.deepEqual(await allocationTotal.locator(":scope > div").allTextContents(),["Total","","20 ha","8 h","40 L","0 L"]);
  await button("Add job").click();
  await button("Field · All ▾").click();
  await page.getByRole("checkbox",{name:"HSCP2"}).click();
  await page.getByRole("button",{name:/HSCP2.*Discing/}).click();
  await page.waitForURL("**/tractor-task?**");
  await page.getByText("Ripping",{exact:true}).last().waitFor();
  await page.getByText("HSCP2 · Discing",{exact:true}).waitFor();
  assert.equal(await button("Add job").count(),0);
  await button("Tractor Job Planning").click();
  const plannedTractor=page.getByRole("button",{name:/Test Tractor.*1 jobs/});
  await button("Previous day").click();
  assert(await button("Previous day").isDisabled());
  await page.getByRole("button",{name:/Test Tractor.*0 jobs/}).waitFor();
  await button("Next day").click();
  await plannedTractor.click();
  await button("Next day").click();
  await page.getByText("No jobs allocated yet.",{exact:true}).last().waitFor();
  await button("Previous day").click();
  await button("Remove job").waitFor();
  await button("Previous day").click();
  assert(await button("Previous day").isDisabled());
  await page.getByText("No jobs allocated yet.",{exact:true}).last().waitFor();
  await button("Next day").click();
  await button("Remove job").waitFor();
  await button("Cancel").click();
  await plannedTractor.waitFor();
  await page.getByText("Still to issue 38 L · Shortfall 8 L").waitFor();
  await button("Tractor Operations").click();
  await button("Next week ›").click();
  await button("‹ Previous week").click();
  await button("Date · All ▾").click();
  const dateOption=page.getByRole("checkbox",{name:new RegExp(iso.split("-").reverse().join("/"))});
  await dateOption.click();
  await button("Reset filters").click();
  await button("Issue fuel").click();
  await fill("Tractor hour meter","250");
  await button("Save fuel issue").click();
  await button("End-of-day report").click();
  await button("Complete").click();
  await button("Redo").click();
  await fill("Actual hectares (0 if none)","12");
  await pick("Incomplete work","Weather");
  await fill("Actual return trips","0");
  await pick("Missed trip","Tractor stayed in the field");
  await fill("Actual return trips","1");
  await fill("Actual hours","6");
  await fill("Travel fuel estimate","7");
  await page.getByText(/Calculated fuel left 17 L/).waitFor();
  await button("Save end-of-day report").click();
  await button("Correct report / classify").waitFor();
  await button("Weekly efficiency").click();
  await page.getByText("30 ha planned · 12 ha completed · 18 ha outstanding · 40% completed").waitFor();
  await pick("Trace","HSCP1");
  const download=page.waitForEvent("download");
  await button("Export to Excel").click();
  assert.match((await download).suggestedFilename(),/Weekly_Tractor_Efficiency_.*\.xlsx$/);
  await button("Print").click();
  await page.getByRole("region",{name:"Tractor print preview"}).waitFor();
  await page.getByRole("button",{name:"Close",exact:true}).click();
  await button("Clear filters").waitFor();
  await button("Tractor Operations").click();
  await button("Operations").click();
  await page.getByRole("region",{name:"Weekly operations"}).getByText("Estimated tractor fuel saving",{exact:true}).waitFor();
  assert.equal(calls.length,3);
  console.log("Tractor web flow passed in the browser, including filters, print preview and Excel download.");
})().catch(error=>{console.error(error);process.exitCode=1;})
  .finally(async()=>{await browser?.close();server.close();});
