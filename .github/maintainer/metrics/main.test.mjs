import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyRun, collectMetrics, inventoryBranches } from './main.mjs';

// Projections of public attempts 52460296063 and 52405774335.
const run = { id: 52460296063, run_attempt: 1, path: '.github/workflows/claude-code-review.yml',
  event: 'pull_request_target', status: 'completed', conclusion: 'success' };
const jobs = [
  { id: 162287296666, name: 'board', conclusion: 'success', steps: [
    { name: 'Reconcile private cards and verify the result', conclusion: 'success', started_at: '2026-12-29T05:56:29Z' },
  ] },
  { id: 162287298476, name: 'decision', conclusion: 'skipped', steps: [] },
  { id: 162287298631, name: 'claude-review', conclusion: 'skipped', steps: [] },
];
const action = 'Run anthropics/claude-code-action@bbf0250c9672175517039bce8e01e0ec1dfc7b23';
const review = { id: 162105221736, name: 'claude-review', conclusion: 'success', steps: [
  { name: action, started_at: '2026-12-28T23:11:01Z', conclusion: 'success' },
  { name: 'Post ' + action, started_at: '2026-12-28T23:12:15Z', conclusion: 'success' },
] };

test('named review action counts only on fresh execution', () => {
  const step = { ...review.steps[0], name: 'Run Claude review' };
  const count = conclusion => classifyRun([{ ...review, steps: [{ ...step, conclusion }] }]).aiSteps;
  assert.equal(count('success'), 1);
  assert.equal(count('skipped'), 0);
});

test('52460296063 ran only board despite the review job', () => {
  const { boardOnly, aiSteps } = classifyRun(jobs);
  assert.equal(boardOnly, true);
  assert.equal(aiSteps, 0);
});

test('52405774335 counts the executed action once, excluding cleanup', async () => {
  const result = await collectMetrics(async url => {
    if (url.includes('/actions/runs?')) return { total_count: 2, workflow_runs: [run, { ...run, id: 52405774335 }] };
    if (url.includes('/52460296063/attempts/1/jobs')) return { total_count: 3, jobs };
    return { total_count: 3, jobs: [review, { ...jobs[0], id: 162105222495 }, { ...jobs[1], id: 162106128802 }] };
  });
  assert.equal(result.incomplete, false);
  assert.equal(result.groups.length, 1);
  assert.equal(result.groups[0].success, 2);
  assert.equal(result.aiSteps, 1);
  assert.equal(result.boardOnly, 1);
});

test('empty steps on successful job 162105221736 leave activity unknown', async () => {
  const result = await collectMetrics(async url => url.includes('/actions/runs?')
    ? { total_count: 1, workflow_runs: [{ ...run, id: 52405774335 }] }
    : { total_count: 3, jobs: [{ ...review, steps: [] }, { ...jobs[0], id: 162105222495 },
      { ...jobs[1], id: 162106128802 }] });
  assert.equal(result.incomplete, true);
  assert.equal(result.groups[0].incomplete, true);
  assert.equal(result.boardOnly, 0);
  assert.equal(classifyRun([{ ...jobs[0], steps: [] }]).boardOnly, false);
});

test('a missing job page cannot establish board-only activity', async () => {
  const result = await collectMetrics(async url => {
    if (url.includes('/actions/runs?')) return { total_count: 1, workflow_runs: [run] };
    if (url.endsWith('&page=1')) return { total_count: 3, jobs: jobs.slice(0, 1) };
    throw Error('missing page');
  });
  assert.equal(result.incomplete, true);
  assert.equal(result.success, 1);
  assert.equal(result.boardOnly, 0);
});

test('an unavailable run list is incomplete', async () => {
  assert.equal((await collectMetrics(async () => { throw Error(); })).incomplete, true);
});

const branches = [
  ['main', 'eabedc338422c72cf367bb33dbc9381030287475', true],
  ['calendar34/integration', '28558da84daf86e233488b5a7c4f80620ed02423', false],
  ['fix/board-after-merge', '0368b4e0b0b5caba0134736017ee0fcb1facd558', false],
].map(([name, sha, protectedFlag]) => ({ name, commit: { sha }, protected: protectedFlag }));
const pulls = branches.slice(1).map(({ name, commit }, i) => ({
  head: { ref: name, sha: commit.sha, repo: { full_name: 'MrGo2/icloud-mcp' } },
  base: { ref: 'main' }, number: [83, 105][i], state: 'closed',
  merged_at: ['2026-12-19T18:52:01Z', '2026-12-27T20:00:59Z'][i],
}));

test('protected main and five unique commits survive even with merged #83', async () => {
  const result = await inventoryBranches(async url => {
    if (url.includes('/branches?')) return branches;
    if (url.includes('/pulls?')) return pulls;
    if (url.includes(branches[0].commit.sha + '...' + branches[1].commit.sha)) return { ahead_by: 5, behind_by: 117 };
    if (url.includes(branches[0].commit.sha + '...' + branches[2].commit.sha)) return { ahead_by: 0, behind_by: 81 };
    throw Error();
  });
  assert.equal(result.incomplete, false);
  assert.deepEqual(result.branches.map(b => b.candidate), [false, false, true]);
});

test('retargeting open #119 to the merged branch of #105 keeps its base', async () => {
  // Replay the public PR with only its original main base changed.
  const open = { number: 119, state: 'open', base: { ref: branches[2].name },
    head: { ref: 'release/prepare-3.6.2', sha: 'b12c444e161d7424e84b46200ff4f0042e5c493c',
      repo: { full_name: 'MrGo2/icloud-mcp' } } };
  const result = await inventoryBranches(async url => {
    if (url.includes('/branches?')) return [branches[0], branches[2]];
    if (url.includes('/pulls?')) return [...pulls, open];
    return { ahead_by: 0, behind_by: 81 };
  });
  assert.equal(result.incomplete, false);
  assert.equal(result.branches[1].candidate, false);
  assert.deepEqual(result.branches[1].open, [119]);
});

test('missing PR history prevents any candidates', async () => {
  const result = await inventoryBranches(async url => {
    if (url.includes('/branches?')) return branches;
    if (url.includes('/pulls?')) throw Error();
    return { ahead_by: 0, behind_by: 81 };
  });
  assert.equal(result.incomplete, true);
  assert.ok(result.branches.every(b => !b.candidate));
});

test('daybook has unrelated history, not a missing comparison', async () => {
  const head = '023faa7885f4a0bd83f287a6add4e6a73e1c20ba';
  const base = branches[0].commit.sha;
  const result = await inventoryBranches(async url => {
    if (url.includes('/branches?')) return [...branches, { name: 'daybook', protected: false, commit: { sha: head } }];
    if (url.includes('/pulls?')) return pulls;
    if (url.includes(head)) throw Object.assign(Error(), { stdout: JSON.stringify({
      status: '404', message: `No common ancestor between ${base} and ${head}.`,
    }) });
    return url.includes(branches[1].commit.sha) ? { ahead_by: 5, behind_by: 117 } : { ahead_by: 0, behind_by: 81 };
  });
  assert.equal(result.incomplete, false);
  assert.equal(result.branches.at(-1).unrelated, true);
  assert.deepEqual(result.branches.map(b => b.candidate), [false, false, true, false]);
});
