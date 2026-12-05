// Run from a clean release checkout. Git tags bind EAS deployment IDs to commits.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFileSync, writeFileSync, existsSync} from 'node:fs';
import {createHash} from 'node:crypto';

const git = (...args) => execFileSync('git', args, {encoding:'utf8'}).trim();
const prod = 'https://jspl-farmingmain.expo.app';
const [action, baseline, ...files] = process.argv.slice(2);
assert.match(baseline || '', /^[a-z0-9-]+$/);
const url = id => 'https://jspl-farmingmain--' + id + '.expo.app';
const tag = id => 'web-live/' + id;
async function assetList(host) {
  const res = await fetch(host, {cache:'no-store'});
  assert.ok(res.ok, 'Cannot inspect ' + host);
  const html = await res.text();
  const bundles = [...html.matchAll(/(?:src|href)=["']([^"']*\/_expo\/static\/js\/web\/[^"']+\.js)["']/g)].map(m=>m[1]).sort();
  assert.ok(bundles.length, 'No Expo bundles found at ' + host);
  return bundles;
}
const base = git('rev-parse', tag(baseline) + '^{commit}');
const head = git('rev-parse','HEAD');
git('merge-base','--is-ancestor',base,head);
assert.deepEqual(await assetList(prod), await assetList(url(baseline)), 'Live deployment differs from recorded baseline');
const changed = git('diff','--no-renames','--name-only',base,head).split('\n').filter(Boolean).sort();
if (action === 'prepare') {
  assert.equal(git('status','--porcelain'), '', 'Release checkout must be clean');
  assert.deepEqual(changed, files.sort(), 'Supply the exact approved paths for this release');
  assert.ok(!existsSync('dist'), 'Use a fresh release worktree');
  for (const path of ['app/tractor-task.tsx','app/(tabs)/potato-market.tsx','app/labour-entry.tsx']) assert.ok(existsSync(path),path);
  execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm',['run','build:web'],{stdio:'inherit',shell:process.platform==='win32'});
  const manifest = {commit:head, previousDeployment:baseline, previousCommit:base, changed};
  writeFileSync('dist/jspl-release.json',JSON.stringify(manifest));
  console.log('Candidate built. Upload this dist with eas deploy and test its immutable URL.');
} else if (action === 'promote') {
  const [candidate, evidencePath] = files;
  assert.match(candidate || '', /^[a-z0-9-]+$/);
  const res = await fetch(url(candidate) + '/jspl-release.json');
  assert.ok(res.ok);
  assert.deepEqual(await res.json(), {commit:head,previousDeployment:baseline,previousCommit:base,changed});
  const evidence = JSON.parse(readFileSync(evidencePath,'utf8'));
  assert.equal(evidence.deployment,candidate);
  assert.equal(evidence.commit,head);
  for (const check of ['labourSaveAndReopen','tractorTask','potatoMarketDropdown']) {
    assert.equal(evidence[check]?.passed,true,check);
    assert.ok(evidence[check]?.observation?.trim(),check + ' requires observed results');
  }
  git('ls-remote','--exit-code','--tags','origin','refs/tags/' + tag(baseline));
  assert.deepEqual(await assetList(prod), await assetList(url(baseline)));
  const audit = {deployment:candidate,commit:head,previousDeployment:baseline,previousCommit:base,evidence,
    evidenceSha256:createHash('sha256').update(readFileSync(evidencePath)).digest('hex')};
  git('tag','-a','web-approved/' + candidate,head,'-m',JSON.stringify(audit));
  git('push','origin','refs/tags/web-approved/' + candidate);
  execFileSync(process.platform === 'win32' ? 'eas.cmd' : 'eas',['deploy:alias','--prod','--id=' + candidate],{stdio:'inherit',shell:process.platform==='win32'});
  assert.deepEqual(await assetList(prod),await assetList(url(candidate)));
  git('tag','-a',tag(candidate),head,'-m',JSON.stringify(audit));
  git('push','origin','refs/tags/' + tag(candidate));
} else throw Error('Expected prepare or promote');
