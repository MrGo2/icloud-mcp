import { spawnSync } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { monitor } from './main.mjs';

// Public Issue triage metadata, UTC. Replay also covers the interval before completion.
const scheduled = {
  id: 52655937149, event: 'schedule', display_title: 'Scheduled maintenance',
  created_at: '2026-12-30T01:36:41Z', updated_at: '2026-12-30T01:37:17Z',
  status: 'completed', conclusion: 'success',
};
const later = { ...scheduled, id: 52713580923,
  created_at: '2026-12-30T08:38:58Z', updated_at: '2026-12-30T08:39:34Z' };
const inspect = { ...scheduled, id: 52505873983, event: 'workflow_dispatch',
  display_title: 'Inspect stalled work', created_at: '2026-12-29T10:58:01Z',
  updated_at: '2026-12-29T10:58:33Z' };
const sweep = { ...inspect, id: 52407609142, display_title: 'Check stalled work',
  created_at: '2026-12-28T23:22:31Z', updated_at: '2026-12-28T23:24:04Z' };
const beforeNext = Date.parse(later.created_at) - 1000;
const api = {
  runs: () => [scheduled], recovered: () => true, enabled: () => true,
  owner: () => true, dispatch: () => assert.fail('unexpected dispatch'),
};

test('7h02m17s between scheduled runs, 45 minute grace from completion', () => {
  assert.equal(Date.parse(later.created_at) - Date.parse(scheduled.created_at), 25337000);
  assert.equal(monitor(api, { now: beforeNext }).status, 'would-sweep');
  const threshold = Date.parse(scheduled.updated_at) + 45 * 60000;
  assert.equal(monitor(api, { now: threshold - 1 }).status, 'recent');
  assert.equal(monitor(api, { now: threshold }).status, 'would-sweep');
  assert.equal(monitor({ ...api, runs: () => [later, scheduled] },
    { now: Date.parse(later.updated_at) }).status, 'recent');
});

test('only the maintenance schedule counts toward recovery', () => {
  const workflow = readFileSync(new URL('../../workflows/issue-triage.yml', import.meta.url), 'utf8');
  assert.match(workflow, /github\.event\.schedule == '27 3 \* \* \*' && 'Daily board reconciliation'/);
  assert.equal(monitor({ ...api, runs: () => [later, scheduled].map(run => ({
    ...run, display_title: 'Daily board reconciliation'
  })) }, { now: Date.parse(later.updated_at) }).status, 'would-sweep');
});

test('ignore inspect, protect active sweep, verify actual recover job', () => {
  const check = (run, recovered = true) => monitor({ ...api, runs: () => [run],
    recovered: () => recovered }, { now: Date.parse(run.updated_at) }).status;
  assert.equal(check(inspect), 'would-sweep');
  assert.equal(check({ ...sweep, status: 'in_progress', conclusion: null }), 'active');
  assert.equal(check(sweep), 'recent');
  assert.equal(check(sweep, false), 'would-sweep');
});

for (const failure of ['owner', 'enabled', 'dispatch', 'none']) {
  test('exclusive execution and persistent cooldown: ' + failure, t => {
    const dir = mkdtempSync(join(tmpdir(), 'watchdog-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const options = { dir, apply: true, now: beforeNext };
    let calls = 0;
    const client = { ...api, dispatch() {
      calls++;
      assert.equal(monitor(api, options).status, 'locked');
      if (failure === 'dispatch') throw Error('timeout');
    } };
    if (failure === 'owner') client.owner = () => false;
    if (failure === 'enabled') client.enabled = () => { throw Error('403'); };
    const result = monitor(client, options);
    assert.equal(result.status, { owner: 'wrong-owner', enabled: 'unavailable',
      dispatch: 'uncertain', none: 'requested' }[failure]);
    assert.equal(calls, ['dispatch', 'none'].includes(failure) ? 1 : 0);
    assert.equal(monitor(client, { ...options, now: beforeNext + 900000 }).status, 'cooldown');
  });
}

test('disabled switch and incomplete reads never dispatch', () => {
  assert.equal(monitor({ ...api, enabled: () => false }, { now: beforeNext }).status, 'disabled');
  assert.equal(monitor({ ...api, runs: () => { throw Error('incomplete history'); } },
    { now: beforeNext }).status, 'unavailable');
});

for (const stage of ['runs', 'dispatch']) {
  test('SIGKILL during ' + stage + ' releases ownership without clearing a reservation', t => {
    const dir = mkdtempSync(join(tmpdir(), 'watchdog-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const options = { dir, apply: true, now: beforeNext };
    const moduleUrl = new URL('./main.mjs', import.meta.url).href;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { monitor } from ${JSON.stringify(moduleUrl)};
      monitor({
        runs: () => [${JSON.stringify(scheduled)}],
        recovered: () => true, enabled: () => true, owner: () => true,
        ${stage}: () => process.kill(process.pid, 'SIGKILL'),
      }, ${JSON.stringify(options)});
    `], { timeout: 5000 });
    assert.equal(child.signal, 'SIGKILL', child.stderr?.toString());
    const client = { ...api, dispatch() {} };
    if (stage === 'dispatch') {
      assert.equal(monitor(client, options).status, 'cooldown');
      options.now += 45 * 60000;
    }
    assert.equal(monitor(client, options).status, 'requested');
  });
}

test('a concurrent manual process cannot enter while the holder reads GitHub', t => {
  const dir = mkdtempSync(join(tmpdir(), 'watchdog-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const options = { dir, apply: true, now: beforeNext };
  const moduleUrl = new URL('./main.mjs', import.meta.url).href;
  let contender;
  const holder = monitor({ ...api, runs() {
    contender = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { monitor } from ${JSON.stringify(moduleUrl)};
      console.log(monitor({}, ${JSON.stringify(options)}).status);
    `], { encoding: 'utf8', timeout: 5000 });
    return [scheduled];
  }, enabled: () => false }, options);
  assert.equal(holder.status, 'disabled');
  assert.equal(contender.status, 0, contender.stderr);
  assert.equal(contender.stdout.trim(), 'locked');
});

// Public run and push metadata. Isolate the empty queue and inject failures into that replay.
const ryzen = { ...sweep, id: 52746674328,
  created_at: '2026-12-30T12:07:39Z', updated_at: '2026-12-30T12:08:08Z' };
const head = 'eabedc338422c72cf367bb33dbc9381030287475';
const checks = [[52459934266, 330053397], [52459934299, 460621341]].map(([id, workflow_id]) => ({
  id, workflow_id, event: 'push', head_branch: 'main', head_sha: head, status: 'completed', conclusion: 'success',
}));
const queue = (issues, pulls) => ({ data: { repository: {
  issues: { totalCount: issues }, pullRequests: { totalCount: pulls }, ref: { target: { oid: head } },
} } });
const quiet = { ...api, runs: () => [later], activity: () => queue(0, 0), pushes: () => checks };
const overdue = { now: Date.parse(ryzen.created_at), skipIdle: true };

test('Ryzen sweep after 208 minutes, no second dispatch during the hold', t => {
  const dir = mkdtempSync(join(tmpdir(), 'watchdog-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const options = { ...overdue, dir, apply: true };
  let dispatches = 0;
  const client = { ...quiet, activity: () => queue(2, 1), dispatch() { dispatches++; } };
  assert.deepEqual(monitor(client, options), { status: 'requested', ageMinutes: 208, activity: 'open' });
  assert.equal(dispatches, 1);
  dispatches = 0;
  assert.equal(monitor({ ...client, runs: () => [ryzen, later] },
    { ...options, now: options.now + 900000 }).status, 'cooldown');
  assert.equal(dispatches, 0);
  assert.equal(monitor({ ...client, runs: () => [ryzen, later] },
    { now: Date.parse(ryzen.updated_at) }).status, 'recent');
});

test('idle suppression requires explicit opt-in and both successful main validations', () => {
  assert.equal(monitor(quiet, { now: overdue.now }).status, 'would-sweep');
  assert.equal(monitor(quiet, overdue).status, 'idle');
  for (const change of [{ conclusion: 'timed_out' }, { conclusion: 'startup_failure' },
    { head_sha: '8d7d6f2fb41d52689ccabcc41ee467b19c35b626' }]) {
    assert.equal(monitor({ ...quiet, pushes: () => [{ ...checks[0], ...change }, checks[1]] }, overdue).status, 'would-sweep');
  }
});

test('even one old PR awaiting lab evidence or one open issue keeps recovery eligible', () => {
  for (const state of [queue(0, 1), queue(1, 0)]) {
    const result = monitor({ ...quiet, activity: () => state }, overdue);
    assert.equal(result.activity, 'open');
    assert.equal(result.status, 'would-sweep');
  }
});

test('partial optional reads fall back to normal sweep, mandatory reads still fail closed', () => {
  for (const delta of [{ activity: () => ({ ...queue(0, 0), errors: [{}] }) },
    { activity: () => queue(0, undefined) }, { pushes: () => checks.slice(1) },
    { activity: () => { throw Error('403'); } }, { pushes: () => { throw Error('incomplete history'); } }]) {
    const result = monitor({ ...quiet, ...delta }, overdue);
    assert.equal(result.status, 'would-sweep');
    assert.equal(result.activity, 'unknown');
  }
  assert.equal(monitor({ ...quiet, runs: () => { throw Error('403'); } }, overdue).status, 'unavailable');
});

test('journal coverage counts each quarter once and exposes gaps, failed and degraded checks', async () => {
  const { coverage } = await import('./coverage.mjs');
  const slot = 900000;
  const start = Math.floor(overdue.now / slot) * slot;
  const entry = (offset, result) => JSON.stringify({
    __REALTIME_TIMESTAMP: String((start + offset) * 1000), MESSAGE: JSON.stringify(result),
  });
  const rows = [entry(-1, { status: 'recent' }), entry(0, { status: 'requested', activity: 'unknown' }),
    entry(1, { status: 'requested' }), entry(slot, { status: 'cooldown' }),
    entry(3 * slot, { status: 'unavailable' }), entry(4 * slot, { status: 'idle' })];
  assert.deepEqual(coverage(rows, start, start + 4 * slot), {
    expected: 4, observed: 3, missing: 1, failures: 1, degraded: 1,
    statuses: { requested: 2, cooldown: 1, unavailable: 1 },
  });
});

test('idle apply neither dispatches nor reserves a hold against newly open work', t => {
  const dir = mkdtempSync(join(tmpdir(), 'watchdog-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const options = { ...overdue, dir, apply: true };
  let dispatches = 0;
  const client = { ...quiet, dispatch() { dispatches++; } };
  assert.equal(monitor(client, options).status, 'idle');
  assert.equal(dispatches, 0);
  assert.equal(monitor({ ...client, activity: () => queue(2, 1) },
    { ...options, now: options.now + 900000 }).status, 'requested');
  assert.equal(dispatches, 1);
});
