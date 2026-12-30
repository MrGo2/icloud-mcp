import test from 'node:test';
import assert from 'node:assert/strict';
import { acceptsReport } from '../pulls.mjs';
import { owner, ownerId, repo, repoId } from '../github.mjs';
import { main, flags, pending, revisionOK, deviceOK, reportFor, reserve } from './main.mjs';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Public PR #119 snapshot. Exercise the publisher's envelope without private issue data.
const approval = {
  repository: repo, pull: 119, head: 'b12c444e161d7424e84b46200ff4f0042e5c493c',
  base: 'eabedc338422c72cf367bb33dbc9381030287475', merge: '7394de6428352f9b499a0ff578c375fb787caa01',
  kind: 'device', test: 'calendar-list', macOS: '27.2.1', issue: 119, updated: '2026-12-29T05:56:17Z'
};
const user = { login: owner, id: ownerId, type: 'User' };
const { issue, updated, macOS, ...request } = approval;
const body = { ...request, result: 'pending', test: '', environment: '', observed: '' };
const ticket = { number: issue, updated_at: updated, user, state: 'open',
  title: 'Verify device change #119 at ' + approval.merge, body: JSON.stringify(body) };

test('only an unchanged publisher request and local catalog entry match', () => {
  assert.ok(pending(ticket, approval));
  for (const change of [{test: 'calendar-list'}, {command: process.execPath}, {result:'passed'}, {kind:'functional'}]) {
    assert.ok(!pending({...ticket, body: JSON.stringify({...body, ...change})}, approval));
  }
  for (const change of [{user:null}, {updated_at:null}, {body:'{'}, {performed_via_github_app:{}}, {state:'closed'}]) {
    assert.ok(!pending({...ticket,...change}, approval));
  }
  assert.ok(!pending(ticket, {...approval, test:process.execPath}));
});

test('publisher rejects the local observation even in a completed owner issue', () => {
  const proof = {...ticket, state:'closed', state_reason:'completed', body:JSON.stringify(reportFor(approval))};
  const expected = {head:approval.head, base:approval.base, combined:approval.merge};
  assert.ok(!acceptsReport(proof, 119, expected, 'device'));
  assert.equal(reportFor(approval).result, 'observed');
  for (const field of Object.keys(expected)) {
    assert.ok(!acceptsReport(proof, 119, {...expected,[field]:null}, 'device'));
  }
  assert.ok(!acceptsReport(ticket, 119, expected, 'device'));
  assert.ok(!acceptsReport(proof, 119, expected, 'functional'));
});

test('draft, changed parents, stale main and unreviewed Calendar blobs cannot pass', () => {
  const {head, base, merge} = approval;
  const pr = {number:119,changed_files:1,state:'open',draft:false,merged:false,mergeable:true,head:{sha:head},
    base:{sha:base,ref:'main',repo:{id:repoId}},merge_commit_sha:merge};
  const commit = {sha:merge, parents:[{sha:base},{sha:head}]};
  const files = [{name:'local-client.js',type:'file',sha:'d0924e69a43bb686c1569d3a56f86f81d3134a93'}];
  // Isolate the reviewed Calendar file from #83 to exercise the scope gate.
  const changes = [{filename:'calendar/local-client.js',status:'modified',sha:files[0].sha}];
  assert.ok(revisionOK(approval, pr, base, commit, files, changes));
  for (const invalid of [undefined, [], [...changes, ...changes], [{...changes[0],status:'renamed'}],
    [{...changes[0],sha:head}], [{...changes[0],filename:'notes/local-client.js'}]]) {
    assert.ok(!revisionOK(approval, pr, base, commit, files, invalid));
  }
  assert.ok(!revisionOK(approval, {...pr,changed_files:2}, base, commit, files, changes));
  assert.ok(!revisionOK(approval, {...pr,draft:true}, base, commit, files, changes));
  assert.ok(!revisionOK(approval, pr, head, commit, files, changes));
  assert.ok(!revisionOK(approval, pr, base, {...commit,parents:commit.parents.toReversed()}, files, changes));
  assert.ok(!revisionOK(approval, pr, base, commit, [], changes));
  for (const field of ['head','base','merge']) {
    assert.ok(!revisionOK({...approval,[field]:field=== 'base'?head:base}, pr, base, commit, files, changes));
  }
});

test('no automatic delivery, no Rosetta or OS mismatch', () => {
  assert.equal(flags([]),'--dry-run');
  assert.throws(()=>flags(['--dry-run','--deliver']));
  assert.throws(()=>flags(['--test']));
  assert.ok(deviceOK(approval,'darwin','x64','Intel(R) Core(TM)',macOS));
  assert.ok(!deviceOK(approval,'darwin','x64','Apple M5 Max',macOS));
  assert.ok(!deviceOK(approval,'darwin','arm64','Apple M5 Max',macOS));
  assert.ok(!deviceOK(approval,'darwin','x64','Intel(R) Core(TM)',null));
});

test('an interrupted observation cannot be retried automatically', t => {
  const dir = mkdtempSync(join(tmpdir(),'lab-'));
  t.after(()=>rmSync(dir,{recursive:true}));
  const file = join(dir,approval.merge);
  reserve(file);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.throws(()=>reserve(file),{code:'EEXIST'});
});

test('delivery is disabled before reading any credentials or legacy reports', async () => {
  assert.match(await main(flags(['--deliver'])), /^Held: local smoke tests cannot certify/);
  assert.equal(flags(['--smoke']), '--smoke');
});

// Replay the public merge while eligible, isolating coverage from today's closed state.
test('#117 Notes retains the reviewed Calendar blob but has no Calendar coverage', () => {
  const head = '8b991d14a99b603b73018493ed36479d91d8ecc7';
  const base = '3b4a5035cc630fd195d7fbbd529e40dd7e482ec9';
  const merge = '8d7d6f2fb41d52689ccabcc41ee467b19c35b626';
  const a = {...approval, pull:117, head, base, merge};
  const pr = {number:117,state:'open',draft:false,merged:false,mergeable:true,head:{sha:head},
    base:{sha:base,ref:'main',repo:{id:repoId}},merge_commit_sha:merge,changed_files:2};
  const commit = {sha:merge, parents:[{sha:base},{sha:head}]};
  const calendar = [{name:'local-client.js',type:'file',sha:'d0924e69a43bb686c1569d3a56f86f81d3134a93'}];
  const changes = [
    {filename:'notes/local-client.js',status:'modified',sha:'9d44f06b5d310d291e59014be3289222adc0e77d'},
    {filename:'test/notes-local.test.js',status:'modified',sha:'9810c86aa669f144bd85ecc4d1c0684e746b2e17'}
  ];
  const eligible = revisionOK(a, pr, base, commit, calendar, changes);
  assert.equal(eligible, false);
  assert.equal(revisionOK(a, pr, base, commit, calendar, changes.slice(1)), false);
});

test('Intel incident codes are safe to display and always hold', async () => {
  const { hold } = await import('./main.mjs');
  assert.equal(flags(['--diagnose']), '--diagnose');
  assert.equal(hold({stderr:'gh: Bad credentials (HTTP 401)'}), 'Held: GitHub HTTP 401.');
  assert.equal(hold({stderr:'Calendar (-1712)'}), 'Held: Calendar -1712.');
  assert.equal(hold({stderr:process.cwd()}), 'Held: check failed.');
});

test('a stalled local command is killed and its output withheld', async () => {
  const { execute, hold } = await import('./main.mjs');
  assert.throws(() => execute('/bin/sleep', ['5'], 100),
    error => error.code === 'ETIMEDOUT' && hold(error) === 'Held: timeout.');
});

test('diagnosis stops before GitHub or Calendar on unsupported hosts', async t => {
  if (process.platform === 'darwin' && process.arch === 'x64') return t.skip('requires non-Intel host');
  assert.equal(await main('--diagnose'), 'Held: Intel Mac required.');
});
