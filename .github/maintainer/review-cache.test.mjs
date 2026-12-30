import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { key, lookup, marker, restore } from './review-cache.mjs';
import { analysis } from './handoff.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// #115 merge parents from git, #119 from GitHub run 52460296063 and lab/main.test.mjs.
const photos = { number: 115, head: '1210784fb3689d14535439430bcd70b5964bcabf',
  base: '8d7d6f2fb41d52689ccabcc41ee467b19c35b626', combined: '087dae16cf7c6ef9850b391a82fdb4c193c1de98' };
const draft = { number: 119, head: 'b12c444e161d7424e84b46200ff4f0042e5c493c',
  base: 'eabedc338422c72cf367bb33dbc9381030287475', combined: '7394de6428352f9b499a0ff578c375fb787caa01' };
const inputs = { repo: 'MrGo2/icloud-mcp', model: 'claude-sonnet-5-5', policy: 'v1',
  instructions: 'Consult the current code, CLAUDE.md and regression tests.', context: draft };
const run = { id: 52460296063, run_attempt: 1, repository: { id: 1133758283 },
  workflow_id: 406405739, path: '.github/workflows/claude-code-review.yml',
  event: 'pull_request_target', head_sha: draft.head, status: 'completed', conclusion: 'success',
  created_at: '2026-12-29T05:56:20Z' };
const now = Date.parse(run.created_at) + 60000;
const secret = randomBytes(32).toString('base64');
const clear = { verdict: 'clear', device: true, comment: '' };

test('both revisions bind base, merge, head, pull and complete context', () => {
  for (const context of [photos, draft]) {
    const previous = { ...inputs, context };
    const other = context === photos ? draft : photos;
    for (const field of Object.keys(context)) {
      const updated = { ...previous, context: { ...context, [field]: other[field] } };
      assert.notEqual(key(previous), key(updated));
    }
    assert.notEqual(key(previous), key({ ...previous, context: { ...context, body: '' } }));
    for (const field of ['repo', 'model', 'policy', 'instructions'])
      assert.notEqual(key(previous), key({ ...previous, [field]: previous[field] + '2' }));
    assert.throws(() => key({ ...previous, context: { ...context, combined: null } }));
  }
});

function replay({ source = run, review = 'success', name = marker(inputs, run, clear, secret),
  time = now, credentials = secret, query = inputs, recorded = true, ai = 'success',
  signing = 'success', result = 'success', duplicate = false, reuse = false } = {}) {
  const job = { run_id: run.id, run_attempt: 1, head_sha: run.head_sha, status: 'completed', conclusion: 'success' };
  const steps = [
    { number: 5, name: 'Run Claude review', status: 'completed', conclusion: ai },
    { number: 6, name: 'Sign Claude review', status: 'completed', conclusion: signing },
  ];
  if (recorded) steps.push({ number: 7, name, status: 'completed', conclusion: result });
  if (duplicate) steps.push(steps[0]);
  const jobs = [{ ...job, name: 'claude-review', conclusion: review, steps }];
  const retry = { ...run, id: 52436458636, event: 'workflow_dispatch', head_sha: draft.base,
    head_branch: 'main', display_title: 'Review PR #119' };
  return lookup(query, credentials, async endpoint => {
    if (endpoint.includes('/workflows/')) return { workflow_runs: reuse ? [retry, source] : [source] };
    if (endpoint.endsWith('/runs/' + retry.id + '/attempts/1/jobs?per_page=100'))
      return { total_count: 1, jobs: [{ ...jobs[0], run_id: retry.id, head_sha: retry.head_sha,
        steps: steps.map(s => s.number === 7 ? { ...s, name: 'review-cache-reused' } : { ...s, conclusion: 'skipped' }) }] };
    assert.ok(endpoint.endsWith('/runs/52460296063/attempts/1/jobs?per_page=100'));
    return { total_count: jobs.length, jobs };
  }, time);
}

test('only a successful Claude step can originate a signed review', async () => {
  for (const options of [{ ai: 'skipped' }, { ai: 'failure' }, { signing: 'skipped' },
    { result: 'failure' }, { duplicate: true }, { recorded: false }, { name: 'review-cache-miss' }])
    assert.equal(await replay(options), null);
  assert.deepEqual(await replay({ reuse: true }), clear);
  assert.equal(await replay({ reuse: true, ai: 'skipped' }), null);
});

test('#119 successful workflow with skipped review is a miss, including a simulated marker', async () => {
  assert.equal(await replay({ review: 'skipped', recorded: false }), null);
  assert.equal(await replay({ review: 'skipped' }), null);
});

test('simulated trusted fresh result preserves device and feeds the actual action reader', async t => {
  const hit = await replay();
  assert.deepEqual(hit, clear);
  const dir = mkdtempSync(join(tmpdir(), 'review-cache-'));
  const env = process.env;
  t.after(() => { process.env = env; rmSync(dir, { recursive: true, force: true }); });
  process.env = { ...env, RUNNER_TEMP: dir, ANALYSIS_FILE: join(dir, 'claude-execution-output.json') };
  restore(hit);
  assert.deepEqual(analysis(), clear);
  assert.throws(() => restore(hit));
});

test('expiry, invalid provenance, changed context, tampering and API errors force Claude', async () => {
  for (const patch of [{ event: 'pull_request' }, { workflow_id: 0 }, { path: '' }, { run_attempt: 2 },
    { repository: null }, { head_sha: photos.head }, { conclusion: 'failure' }, { created_at: '' }])
    assert.equal(await replay({ source: { ...run, ...patch } }), null);
  for (const options of [{ time: now + 86400000 }, { time: now - 120000 }, { credentials: '' },
    { name: marker(inputs, run, clear, secret).replace('device', 'local') },
    { query: { ...inputs, context: { ...draft, body: '' } } }])
    assert.equal(await replay(options), null);
  assert.equal(await lookup(inputs, secret, async () => { throw Error(); }, now), null);
  for (const verdict of ['changes', 'uncertain'])
    assert.equal(marker(inputs, run, { ...clear, verdict }, secret), '');
});

test('offline CLI simulation with #115 metadata and the checked-in workflow', async t => {
  const { execFileSync } = await import('node:child_process');
  const { readFileSync, writeFileSync, mkdirSync, copyFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const dir = mkdtempSync(join(tmpdir(), 'review-cache-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = new URL('../../', import.meta.url);
  for (const file of [run.path, 'CLAUDE.md', '.github/maintainer/pulls.mjs']) {
    mkdirSync(join(dir, file, '..'), { recursive: true });
    copyFileSync(new URL(file, root), join(dir, file));
  }
  const { number, ...revision } = photos;
  const context = { ...photos, files: [{ filename: 'photos/index.js' }] };
  const save = () => writeFileSync(join(dir, 'review-context.json'), JSON.stringify(context));
  save();
  const env = { GITHUB_ACTIONS: 'true', GITHUB_EVENT_NAME: run.event, GITHUB_REPOSITORY: inputs.repo,
    GITHUB_REPOSITORY_ID: String(run.repository.id), GITHUB_REF: 'refs/heads/main', GITHUB_SHA: photos.base,
    GITHUB_WORKFLOW_REF: inputs.repo + '/' + run.path + '@refs/heads/main', SUBJECT: String(number),
    REVISION: JSON.stringify(revision), GITHUB_RUN_ID: String(run.id), GITHUB_RUN_ATTEMPT: '1',
    HANDOFF_KEY: secret, RUNNER_TEMP: dir, ANALYSIS_FILE: join(dir, 'claude-execution-output.json'),
    GITHUB_OUTPUT: join(dir, 'outputs') };
  function invoke(command) {
    writeFileSync(env.GITHUB_OUTPUT, '');
    execFileSync(process.execPath, [fileURLToPath(new URL('./review-cache.mjs', import.meta.url)), command],
      { cwd: dir, env });
    return readFileSync(env.GITHUB_OUTPUT, 'utf8').trim();
  }
  const miss = invoke('lookup');
  assert.match(miss, /^key=[a-f0-9]{64}$/);
  env.CACHE_KEY = miss.slice(4);
  writeFileSync(env.ANALYSIS_FILE, JSON.stringify([{ type: 'result', subtype: 'success', structured_output: clear }]));
  assert.match(invoke('record'), /^name=review-cache-device-[a-f0-9]{64}$/);
  context.body = '';
  save();
  assert.equal(invoke('record'), 'name=review-cache-miss');
});

test("workflow refreshes live policy on cache hits and never signs a skipped AI step", async () => {
  const { readFileSync } = await import("node:fs");
  const yaml = readFileSync(new URL("../workflows/claude-code-review.yml", import.meta.url), "utf8");
  const ids = ["preparePull", "review-cache.mjs lookup", "id: ai", "review-cache.mjs record", "evaluatePull", "publishPull"];
  const offsets = ids.map(id => yaml.indexOf(id));
  assert.ok(offsets.every((o, i) => o >= 0 && (!i || o > offsets[i - 1])));
  assert.ok(yaml.includes("steps.cache.outputs.analysis || steps.ai.outputs.execution_file"));
  assert.ok(yaml.includes("steps.ai.outcome == \x27success\x27 && steps.cache.outputs.key"));
  assert.ok(!yaml.slice(offsets[2], yaml.indexOf("id: record")).includes("HANDOFF_KEY"));
});

test('#110 keeps claude-review as the only running check even with cache enabled', async () => {
  const { onlyReviewRunning } = await import('./pulls.mjs');
  const { readFileSync } = await import('node:fs');
  const yaml = readFileSync(new URL('../workflows/claude-code-review.yml', import.meta.url), 'utf8');
  const jobs = [...yaml.split('\njobs:\n')[1].matchAll(/^  ([\w-]+):$/gm)].map(m => m[1]);
  const head = 'f73d55ea4f09c7e37149f574936de584c3316314';
  const self = { name: 'claude-review', id: 161372717970, app: { id: 15368 }, head_sha: head,
    status: 'in_progress', details_url: 'https://github.com/MrGo2/icloud-mcp/actions/runs/52185502185/job/161372717970' };
  const done = ['test', 'inspector', 'catalogs', 'board', 'readme'].map(name => ({
    name, app: self.app, head_sha: head, status: 'completed', conclusion: name === 'readme' ? 'skipped' : 'success'
  }));
  const accepts = extras => onlyReviewRunning([self, ...done, ...extras],
    { total_count: 0, state: 'pending' }, head, 52185502185, self.name);
  for (const status of ['queued', 'completed']) {
    const extra = name => ({ name, app: self.app, head_sha: head, status, conclusion: 'skipped' });
    assert.equal(accepts([extra('review-record')]), false);
    assert.equal(accepts(jobs.filter(name => !['claude-review', 'decision', 'board'].includes(name)).map(extra)), true);
  }
  assert.doesNotMatch(yaml, /cache_name|review-record/);
  assert.match(yaml, /name: .*steps.record.outputs.name/);
  assert.match(yaml, /vars.MAINTAINER_REVIEW_CACHE == 'true'/);
});
