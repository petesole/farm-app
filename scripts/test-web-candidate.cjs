// Run against an immutable candidate with a dedicated test Supabase project.
const {chromium} = require('@playwright/test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const readline = require('node:readline/promises');
async function run() {
  const [deployment, output] = process.argv.slice(2);
  assert.match(deployment || '', /^[a-z0-9-]+$/);
  assert.ok(output && !fs.existsSync(output), 'Choose a new evidence filename');
  const test = new URL(process.env.JSPL_TEST_SUPABASE_URL);
  const production = 'azxaymxnicrsezeoxiau.supabase.co';
  assert.match(test.hostname,/^[a-z0-9]+\.supabase\.co$/);
  assert.ok(test.protocol === 'https:' && test.hostname !== production);
  const key = process.env.JSPL_TEST_PUBLISHABLE_KEY;
  assert.ok(key?.startsWith('sb_publishable_'), 'Test project publishable key required');
  const host = 'https://jspl-farmingmain--' + deployment + '.expo.app';
  const manifest = await (await fetch(host + '/jspl-release.json')).json();
  assert.match(manifest.commit,/^[a-f0-9]{40}$/);
  const browser = await chromium.launch({headless:false});
  const terminal = readline.createInterface({input:process.stdin,output:process.stdout});
  try {
    const context = await browser.newContext({serviceWorkers:'block'});
    let submitted, verifiedRows = [], reloaded = false;
    await context.route('**/*',async route=>{
      const req = route.request(), u = new URL(req.url());
      if (u.origin === host) return route.continue();
      if (u.hostname !== production) return route.abort();
      const headers = {...req.headers(),apikey:key};
      delete headers.host;
      if (headers.authorization && headers.authorization === 'Bearer ' + req.headers().apikey) headers.authorization = 'Bearer ' + key;
      const response = await route.fetch({url:test.origin + u.pathname + u.search,headers,maxRedirects:0});
      if (response.ok() && u.pathname === '/rest/v1/rpc/labour_v2_submit_day' && req.method()==='POST') {
        submitted=req.postDataJSON(); verifiedRows=[]; reloaded=false;
      }
      if (submitted && reloaded && response.ok() && u.pathname==='/rest/v1/labour_v2_costs' &&
          u.searchParams.get('labour_date')==='eq.' + submitted.p_date) verifiedRows=await response.json();
      return route.fulfill({response});
    });
    // No realtime connections to production from this isolated browser.
    await context.routeWebSocket('**/*',socket=>socket.close());
    const page=await context.newPage();
    await page.goto(host);
    await terminal.question('Sign in with the test Labour role, open Labour Input, enter and Final Save a new test day. Press Enter after it shows Saved. ');
    assert.ok(submitted?.p_lines?.length,'No successful test submission observed');
    reloaded=true;
    await page.reload();
    // Re-select the submitted date when testing a day other than today.
    await terminal.question('Reopen the submitted date and verify the saved rows on screen. Press Enter. ');
    assert.equal(verifiedRows.length,submitted.p_lines.length);
    const signature = row => JSON.stringify(['tracecode_id','activity_id','labour_qty','kgs','unit_cost'].map(k=>row[k]==null?null:Number(row[k])));
    assert.deepEqual(verifiedRows.map(signature).sort(),submitted.p_lines.map(signature).sort());
    const evidence={deployment,commit:manifest.commit,testProject:test.hostname,labourSaveAndReopen:{passed:true,observation:verifiedRows.length+' persisted rows matched on '+submitted.p_date}};
    for (const [check,screen] of [['tractorTask','open a tractor task and verify its programme'],['potatoMarketDropdown','open the potato allocation market dropdown and verify the market names']]) {
      const observation=await terminal.question('Using the appropriate test role, '+screen+'. Enter the actual values observed (blank fails): ');
      assert.ok(observation.trim(),check);
      evidence[check]={passed:true,observation};
    }
    fs.writeFileSync(output,JSON.stringify(evidence,null,2),{flag:'wx'});
  } finally {terminal.close();await browser.close();}
}
run().catch(err=>{console.error(err.message);process.exitCode=1});
