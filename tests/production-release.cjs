const assert = require("node:assert/strict");
const {verify,checkRoutes,routes}=require("../scripts/verified-main-web.cjs");
const sha="a".repeat(40);
const output={branch:"main",remote:"https://github.com/petesole/farm-app.git",status:"","rev-parse":sha,"ls-remote":sha+"\trefs/heads/main"};
function run(overrides={}){return verify(key=>({...output,...overrides})[key])}
assert.equal(run(),sha);
assert.throws(()=>run({branch:"development"}),/Not on main/);
assert.throws(()=>run({status:" M app/login.tsx"}),/Uncommitted/);
assert.throws(()=>run({remote:"backup.bundle"}),/Unexpected remote/);
assert.throws(()=>run({"rev-parse":"b".repeat(40)}),/does not match/);
assert.throws(()=>run({"ls-remote":""}),/does not match/);
assert.throws(()=>checkRoutes("no-such-export"),/Missing exported screens/);
checkRoutes("dist");
console.log("Release validation passed all six rejection cases and found "+routes.length+" required web screens.");
