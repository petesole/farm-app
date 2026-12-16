// Run from a reviewed production checkout. Default is read-only.
const fs = require("node:fs");
const path = require("node:path");
const {execFileSync} = require("node:child_process");
const root = path.resolve(__dirname, "..");
const routes = [
  "tractor-operations", "tractor-task", "jobs-app", "jobs-app-update",
  "home/irrigation/irrigation-entry", "home/irrigation/pan-entry",
  "home/labour_v2", "cashbook-v1", "sprayer", "stock-v2-sprayer-completions",
  "buying", "cashbook", "job-cards", "stock-dashboard", "home/fuel_issue",
  "diesel-costs", "stock-direct-order", "weighbridge-market-accounts", "potato-market"
];
function git(...args) {
  return execFileSync("git", args, {cwd:root,encoding:"utf8",timeout:30000}).trim();
}
function verify(read=git) {
  if (read("branch","--show-current") !== "main") throw Error("Not on main");
  if (!/^https:\/\/github\.com\/petesole\/farm-app(?:\.git)?\/?$/i.test(read("remote","get-url","origin"))) throw Error("Unexpected remote");
  if (read("status","--porcelain","--untracked-files=all")) throw Error("Uncommitted files present");
  const head=read("rev-parse","HEAD");
  if (!/^[a-f0-9]{40}$/.test(head) || read("ls-remote","--exit-code","origin","refs/heads/main")!==head+"\trefs/heads/main")
    throw Error("Local commit does not match GitHub main");
  if (process.env.EXPO_PUBLIC_APP_VARIANT === "sprayer") throw Error("Wrong app variant");
  if (process.env.EXPO_PUBLIC_STOCK_V2_ENDPOINT && process.env.EXPO_PUBLIC_STOCK_V2_ENDPOINT!=="https://azxaymxnicrsezeoxiau.supabase.co/functions/v1/stock-v2-demo-workflow") throw Error("Unexpected Stock endpoint");
  return head;
}
function checkRoutes(dir) {
  const missing=routes.filter(r=>!fs.existsSync(path.join(dir,r+".html")));
  if (missing.length) throw Error("Missing exported screens: "+missing.join(", "));
  const js=path.join(dir,"_expo","static","js","web");
  let production=false;
  for (const name of fs.readdirSync(js).filter(n=>n.endsWith(".js"))) {
    const source=fs.readFileSync(path.join(js,name),"utf8");
    if(source.includes("stock-buying-development")) throw Error("Development Stock service in export");
    if(source.includes("https://azxaymxnicrsezeoxiau.supabase.co/functions/v1/stock-v2-demo-workflow")) production=true;
  }
  if (!production) throw Error("Production Stock service missing");
}
if (require.main===module) {
  const head=verify();
  console.log("Verified GitHub main",head);
  if (process.argv.includes("--build")) {
    fs.mkdirSync(path.join(root,".expo"),{recursive:true});
    const out=fs.mkdtempSync(path.join(root,".expo","verified-web-"));
    execFileSync(process.execPath,[require.resolve("expo/bin/cli"),"export","--platform","web","--clear","--output-dir",out],
      {cwd:root,stdio:"inherit",env:{...process.env,CI:"1"}});
    checkRoutes(out);
    if (verify()!==head) throw Error("Main changed during export");
    console.log("Verified export only. No deployment performed.",out);
  }
}
module.exports={verify,checkRoutes,routes};
