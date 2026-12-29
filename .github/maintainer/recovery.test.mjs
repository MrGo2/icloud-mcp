import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conversation, currentAnalysis } from './issues.mjs';
import { owner, ownerId, repo, repoId, retryRead, trusted } from './github.mjs';
import { codexReview } from './checks.mjs';
import { acceptsReport } from './pulls.mjs';
import {
  approvalCandidate, recoveryKey, needsResume, eligibleFiles, retryableRun, interruptedMainCheck, reconcile,
  reviewTarget, approveReviewedChecks
} from './recovery.mjs';

// Public event metadata. Omit the reporter's identity, note identifiers and discussion bodies.
const issue = { id: 7323314997, number: 116, state: 'open', user: { id: 'reporter', type: 'User' } };
const head = '8b991d14a99b603b73018493ed36479d91d8ecc7';
const base = '3b4a5035cc630fd195d7fbbd529e40dd7e482ec9';
const combined = '6a4e9f6aeb3c0cbe36549ea07cdd111eae701412';
const pr = {
  number: 117, state: 'open', merged: false, draft: false, mergeable: true, merge_commit_sha: combined,
  author_association: 'FIRST_TIME_CONTRIBUTOR', user: { id: 154548000, type: 'User' },
  head: { sha: head, ref: 'fix/read-note-return', repo: { id: 1514660527, fork: true, private: false } },
  base: { sha: base, repo: { id: repoId }, ref: 'main' }, created_at: '2026-12-28T05:26:13Z',
  changed_files: 2, additions: 51, deletions: 26
};
const files = ['notes/local-client.js', 'test/notes-local.test.js'].map(filename => ({ filename, status: 'modified' }));
const run = {
  id: 52231524018, workflow_id: 330053397, path: '.github/workflows/ci.yml', status: 'completed',
  event: 'pull_request', run_attempt: 1, conclusion: 'action_required', created_at: '2026-12-28T05:26:16Z',
  head_sha: head, head_branch: pr.head.ref, head_repository: pr.head.repo, repository: pr.base.repo,
  actor: { id: pr.user.id }
};
const catalog = { ...run, id: 52231523994, workflow_id: 460621341, path: '.github/workflows/marketplaces.yml' };

test('#116 an edit supersedes an unfinished reply and the confirmed owner receipt stops recovery', () => {
  const before = conversation(issue, []);
  const edited = { ...issue, title: 'read-note fails with AppleScript syntax error (-2700)' };
  const updated = conversation(edited, []);
  assert.equal(currentAnalysis(updated, before.revision), false);
  assert.equal(currentAnalysis(updated, updated.revision), true);
  assert.equal(updated.marker, before.marker);
  const receipt = { id: 8166850042, user: { id: ownerId, login: owner, type: 'User' }, body: updated.marker };
  const answered = conversation(edited, [receipt]);
  assert.equal(currentAnalysis(answered, answered.revision), false);
  assert.equal(currentAnalysis(conversation({ ...edited, state: 'closed' }, []), undefined), false);
});

test('#117 only the two isolated checks for this exact public fork are eligible', () => {
  assert.equal(eligibleFiles(pr, files), true);
  for (const candidate of [run, catalog]) assert.equal(approvalCandidate(candidate, pr, base), true);
  for (const change of [{ head_sha: base }, { workflow_id: 406405739 }, { head_repository: { id: repoId } },
    { event: 'pull_request_target' }, { path: catalog.path }, { conclusion: 'success' }, { actor: { id: ownerId } },
    { run_attempt: 2 }, { head_branch: 'main' }]) {
    assert.equal(approvalCandidate({ ...run, ...change }, pr, base), false);
  }
  assert.equal(approvalCandidate(run, pr, head), false);
  assert.equal(approvalCandidate(run, { ...pr, draft: true }, base), false);
  assert.equal(eligibleFiles(pr, files.slice(1)), false);
  for (const filename of ['.github/workflows/ci.yml', 'package.json', 'scripts/build.js', 'auth/index.js']) {
    assert.equal(eligibleFiles(pr, [files[0], { filename, status: 'modified' }]), false);
  }
  assert.equal(eligibleFiles(pr, [files[0], { ...files[1], previous_filename: 'package.json' }]), false);
});

test('#115 a resolved conversation gets a fresh decision but cannot erase a Codex finding', () => {
  const sha = '2361903050320142c68de96fa602343a5cb751df';
  const thread = { id: 'PRRT_kwDOQ5PHS87Ja9rP', isResolved: false };
  const before = recoveryKey('pull', 115, [sha, thread]);
  const after = recoveryKey('pull', 115, [sha, { ...thread, isResolved: true }]);
  assert.notEqual(before, after);
  const finished = { display_title: after, status: 'completed', conclusion: 'success' };
  assert.equal(needsResume(after, [{ ...finished, display_title: before }]), true);
  assert.equal(needsResume(after, [finished]), false);
  assert.equal(needsResume(after, [{ ...finished, status: 'queued', conclusion: null }]), false);
  const failed = { ...finished, conclusion: 'failure' };
  assert.equal(needsResume(after, [failed]), true);
  assert.equal(needsResume(after, [failed, failed]), false);
  const review = { commit_sha: sha, status: 'completed', has_any_findings: true, has_unresolved_findings: true };
  const comment = { user: { id: 199175422, type: 'Bot' }, performed_via_github_app: { id: 1144995 },
    body: '<!-- codex-review-state:v1 ' + JSON.stringify({ code_review: review }) + ' -->' };
  assert.equal(codexReview([comment], sha), 'findings');
});

test('Intel report #10 applies only to the exact tested PR #117, base and merge', () => {
  const report = { repository: repo, pull: 117, head, base, merge: combined, kind: 'device', result: 'passed',
    test: 'Compare readNote with Notes.app', environment: 'Intel macOS 15.8.4', observed: 'Seven fields matched' };
  const proof = { state: 'closed', state_reason: 'completed', user: { id: ownerId, login: owner, type: 'User' },
    body: JSON.stringify(report) };
  const matches = data => acceptsReport(data, 117, { head, base, combined }, 'device');
  assert.equal(matches(proof), true);
  for (const change of [{ state: 'open' }, { performed_via_github_app: { id: 15368 } }, { body: 'invalid' },
    { user: pr.user }, { state_reason: 'not_planned' }]) assert.equal(matches({ ...proof, ...change }), false);
  for (const change of [{ head: base }, { base: head }, { merge: base }, { result: 'pending' }, { kind: 'functional' }]) {
    assert.equal(matches({ ...proof, body: JSON.stringify({ ...report, ...change }) }), false);
  }
});

test('transient GitHub reads retry within a bound, unrelated failures and writes stay stopped', async () => {
  let calls = 0;
  const delays = [];
  const error = Object.assign(new Error('GitHub API'), { status: 503 });
  assert.equal(await retryRead(async () => { if (!calls++) throw error; return 117; }, ms => delays.push(ms)), 117);
  assert.equal(delays.length, 1);
  calls = 0;
  await assert.rejects(retryRead(async () => { calls++; throw error; }, () => {}));
  assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(retryRead(async () => { calls++; throw Object.assign(new Error(), { status: 403 }); }));
  assert.equal(calls, 1);
  assert.equal(retryableRun(run, pr, base), false);
  assert.equal(retryableRun({ ...run, conclusion: 'timed_out', run_attempt: 3 }, pr, base), false);
  assert.equal(retryableRun({ ...run, conclusion: 'failure' }, pr, base), false);
});

test('edited issue and reporter comments enter the existing workflow with no write token in analysis', () => {
  const yaml = readFileSync(new URL('../workflows/issue-triage.yml', import.meta.url), 'utf8');
  assert.match(yaml, /issues:\s+types: \[[^\]]*edited/);
  assert.match(yaml, /issue_comment:\s+types: \[[^\]]*edited/);
  assert.doesNotMatch(yaml.split('\n  respond:')[0], /MAINTAINER_TOKEN|actions: write/);
});

test('only a stopped main validation can retry, never a release, a cancellation or a failed assertion', () => {
  const push = { ...run, id: 52403098780, event: 'push', head_branch: 'main',
    head_sha: '8d7d6f2fb41d52689ccabcc41ee467b19c35b626', head_repository: run.repository,
    conclusion: 'cancelled' };
  assert.equal(interruptedMainCheck(push, push.head_sha), false);
  const timeout = { ...push, conclusion: 'timed_out' };
  assert.equal(interruptedMainCheck(timeout, push.head_sha), true);
  for (const change of [{ run_attempt: 2 }, { conclusion: 'failure' }, { path: '.github/workflows/release.yml' },
    { event: 'pull_request' }, { head_sha: base }]) {
    assert.equal(interruptedMainCheck({ ...timeout, ...change }, push.head_sha), false);
  }
});

// Replay GitHub's initial run records and Codex response for the Notes report without network writes.
const recorded = {
  now: Date.parse('2026-12-28T15:52:00Z'), base, preview: false, forks: true
};
function playback({ changed = false, clean = true, history = [], answered = false, runs = [run] } = {}) {
  const writes = [];
  let reads = 0;
  const api = async (endpoint, method, data) => {
    if (method === 'POST') { writes.push({ endpoint, data }); return; }
    if (endpoint.endsWith('/pulls/117')) return ++reads > 1 && changed ? { ...pr, merge_commit_sha: base } : pr;
    if (endpoint.endsWith('/git/ref/heads/main')) return { object: { sha: base } };
    for (const candidate of runs) if (endpoint.endsWith('/actions/runs/' + candidate.id)) return candidate;
    assert.fail(endpoint);
  };
  api.query = async () => ({ repository: { pullRequest: {
    reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] },
    latestReviews: { pageInfo: { hasNextPage: false }, nodes: [] }
  } } });
  api.list = async endpoint => {
    if (endpoint.includes('/issues?state=open')) return [
      { ...issue, updated_at: '2026-12-28T04:08:17Z' },
      { number: 117, pull_request: {}, updated_at: '2026-12-28T05:27:28Z' }
    ];
    if (endpoint.includes('event=push')) return [];
    if (endpoint.includes('event=workflow_dispatch')) return history;
    if (endpoint.includes('event=pull_request')) return runs;
    if (endpoint.endsWith('/issues/116/comments')) return answered ? [{
      id: 8166850042, user: { id: ownerId, login: owner, type: 'User' }, body: conversation(issue, []).marker
    }] : [];
    if (endpoint.endsWith('/issues/117/comments')) {
      const code_review = { commit_sha: head, status: 'completed', has_any_findings: false, has_unresolved_findings: false };
      return clean ? [{ id: 8140238657, user: { id: 199175422, type: 'Bot' }, performed_via_github_app: { id: 1144995 },
        body: '<!-- codex-review-state:v1 ' + JSON.stringify({ code_review }) + ' -->' }] : [];
    }
    if (endpoint.endsWith('/pulls/117/files')) return files;
    if (endpoint.includes('/check-runs?')) return [];
    assert.fail(endpoint);
  };
  return { api, writes };
}

test('only the Codex review event on trusted main can target the corresponding PR', () => {
  const bot = { id: 199175422, login: 'chatgpt-codex-connector[bot]', type: 'Bot' };
  const env = { GITHUB_ACTOR: bot.login, GITHUB_TRIGGERING_ACTOR: bot.login, GITHUB_ACTOR_ID: String(bot.id),
    GITHUB_EVENT_NAME: 'issue_comment', GITHUB_WORKFLOW_REF: repo + '/.github/workflows/issue-triage.yml@refs/heads/main',
    GITHUB_REF: 'refs/heads/main', SUBJECT: '117', APPROVE_ISOLATED: 'true' };
  const payload = { action: 'edited', sender: bot, issue: { number: 117, pull_request: {} },
    comment: { id: 8140238657, user: bot } };
  assert.deepEqual(reviewTarget(payload, env), { pull: 117, comment: 8140238657 });
  for (const change of [{ GITHUB_REF: 'refs/pull/117/merge' }, { GITHUB_ACTOR_ID: String(ownerId) },
    { GITHUB_TRIGGERING_ACTOR: owner }, { GITHUB_EVENT_NAME: 'workflow_dispatch' },
    { SUBJECT: '116' }, { APPROVE_ISOLATED: 'false' }, { GITHUB_WORKFLOW_REF: '' }]) {
    assert.throws(() => reviewTarget(payload, { ...env, ...change }));
  }
  for (const change of [{ sender: pr.user }, { action: 'deleted' }, { issue },
    { comment: { ...payload.comment, user: pr.user } }]) {
    assert.throws(() => reviewTarget({ ...payload, ...change }, env));
  }
});

test('#117 review completion can release just the two held checks without a scheduled pass', async () => {
  const target = { pull: 117, comment: 8140238657 };
  const replay = playback({ runs: [run, catalog] });
  await approveReviewedChecks(replay.api, base, target);
  assert.deepEqual(replay.writes.map(w => w.endpoint), [run, catalog].map(r =>
    '/repos/' + repo + '/actions/runs/' + r.id + '/approve'));
  for (const options of [{ changed: true }, { clean: false }, { runs: [{ ...run, conclusion: 'timed_out' }] },
    { runs: [{ ...catalog, conclusion: 'success', run_attempt: 2 }] }]) {
    const again = playback(options);
    await approveReviewedChecks(again.api, base, target);
    assert.deepEqual(again.writes, []);
  }
  const other = playback();
  await approveReviewedChecks(other.api, base, { ...target, comment: 8172123735 });
  assert.deepEqual(other.writes, []);
  const withdrawn = playback({ runs: [run, catalog] });
  const list = withdrawn.api.list;
  withdrawn.api.list = endpoint => endpoint.endsWith('/comments') && withdrawn.writes.length ? [] : list(endpoint);
  await approveReviewedChecks(withdrawn.api, base, target);
  assert.deepEqual(withdrawn.writes.map(w => w.endpoint), ['/repos/' + repo + '/actions/runs/52231524018/approve']);
});

test('replay #116 + #117 once, recheck the exact approval and suppress an already handled conversation', async () => {
  const replay = playback();
  await reconcile(replay.api, recorded);
  assert.deepEqual(replay.writes.map(w => w.endpoint), [
    '/repos/' + repo + '/actions/workflows/issue-triage.yml/dispatches',
    '/repos/' + repo + '/actions/runs/52231524018/approve'
  ]);
  const { ref, inputs } = replay.writes[0].data;
  assert.deepEqual([ref, inputs.issue, inputs.mode], ['main', '116', 'recover']);
  const history = [{ display_title: 'Recovery issue #116 ' + inputs.recovery_key, status: 'queued' }];
  for (const options of [{ changed: true, history }, { clean: false, answered: true }]) {
    const again = playback(options);
    await reconcile(again.api, recorded);
    assert.deepEqual(again.writes, []);
  }
  const dryRun = playback();
  await reconcile(dryRun.api, { ...recorded, preview: true });
  assert.deepEqual(dryRun.writes, []);
});

test('a repository-token recovery cannot run owner commands or use another ref', t => {
  const dir = mkdtempSync(join(tmpdir(), 'icloud-recovery-'));
  const path = join(dir, 'event.json');
  const prior = process.env;
  t.after(() => { process.env = prior; rmSync(dir, { recursive: true, force: true }); });
  const key = recoveryKey('issue', 116, conversation(issue, []).revision).slice(-32);
  const workflow = name => repo + '/.github/workflows/' + name + '.yml@refs/heads/main';
  const setEvent = mode => writeFileSync(path, JSON.stringify({ inputs: { issue: '116', mode, recovery_key: key } }));
  setEvent('recover');
  process.env = { ...prior, GITHUB_ACTIONS: 'true', GITHUB_EVENT_PATH: path, GITHUB_EVENT_NAME: 'workflow_dispatch',
    GITHUB_REPOSITORY: repo, GITHUB_REPOSITORY_ID: String(repoId), GITHUB_SHA: base, GITHUB_ACTOR_ID: '41898282',
    GITHUB_ACTOR: 'github-actions[bot]', GITHUB_TRIGGERING_ACTOR: 'github-actions[bot]', SUBJECT: '116',
    GITHUB_REF: 'refs/heads/main', GITHUB_WORKFLOW_REF: workflow('issue-triage') };
  assert.doesNotThrow(() => trusted());
  for (const mode of ['identity', 'fix', 'resume', 'preview']) {
    setEvent(mode);
    assert.throws(() => trusted());
  }
  setEvent('recover');
  assert.throws(() => trusted({ release: true }));
  assert.throws(() => trusted({ readme: true }));
  process.env.GITHUB_WORKFLOW_REF = workflow('claude');
  assert.throws(() => trusted());
  assert.throws(() => trusted({ recovery: true }));
  process.env.GITHUB_EVENT_NAME = 'schedule';
  assert.throws(() => trusted({ recovery: true }));
  process.env.GITHUB_WORKFLOW_REF = workflow('issue-triage');
  assert.doesNotThrow(() => trusted({ recovery: true }));
  assert.throws(() => trusted());
  process.env.GITHUB_REF = 'refs/pull/117/merge';
  assert.throws(() => trusted({ recovery: true }));
});

test('the Actions writer stays on trusted main and has no protected environment or personal token', () => {
  const source = readFileSync(new URL('../workflows/issue-triage.yml', import.meta.url), 'utf8');
  const job = source.split('\n  recover:')[1];
  assert.match(job, /github\.actor_id == '199175422'/);
  assert.doesNotMatch(source.split('\n  lab-reports:')[1].split('\n  recover:')[0], /issue_comment/);
  assert.match(job, /actions: write/);
  assert.match(job, /github\.ref == 'refs\/heads\/main'/);
  assert.match(job, /ref: \$\{\{ github\.sha \}\}/);
  assert.match(job, /persist-credentials: false/);
  assert.doesNotMatch(job, /secrets\.|environment:|pull_request_target|head\.sha|npm |pnpm /);
  for (const name of ['ci', 'marketplaces']) {
    const checks = readFileSync(new URL('../workflows/' + name + '.yml', import.meta.url), 'utf8').split('\n  readme:')[0];
    assert.match(checks, /permissions:\s+contents: read/);
    assert.doesNotMatch(checks, /: write|secrets\.|self-hosted|environment:|pull_request_target|persist-credentials: true/);
  }
});
