import { writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import {
  client, confirm, digest, event, isOwner, number, output, path, privateLab, publisher,
  owner, ownerId, repo, repoId, report, requireThat, sha, trusted
} from './github.mjs';
import { checksFor, codexReview, jobReference, mainChecks, waitForMain } from './checks.mjs';
import { matchesProposal, matchesReadmeCommit } from './readme.mjs';
import { plainText } from './issues.mjs';
import { analysis, received, relay } from './handoff.mjs';
import { matchesReview, recordPolicy } from './maintenance-policy.mjs';

export function changeClass(files) {
  const paths = files.flatMap(f => [f.filename, f.previous_filename].filter(Boolean));
  if (!paths.length || paths.some(p => p.startsWith('.') || p.includes('/.') ||
    /^(?:auth|plugins|scripts|node_modules)\/|^(?:package|manifest|server)\.json|lock\.|^SECURITY\.md/.test(p))) {
    return 'protected';
  }
  if (paths.every(p => /^(?:README|docs\/[a-zA-Z0-9_/-]+)\.md$/.test(p))) return 'docs';
  if (paths.some(p => /^(?:email|messages|photos|calendar|contacts|notes|reminders|safari|drive)\//.test(p))) {
    return 'device';
  }
  return 'code';
}

export function sameRevision(p, expected) {
  return p.state === 'open' && !p.draft && !p.merged && p.base.ref === 'main' &&
    p.base.repo.id === repoId && p.head.sha === expected.head &&
    p.base.sha === expected.base && p.merge_commit_sha === expected.combined;
}

async function current(api, n) {
  const endpoint = path + '/pulls/' + number(n);
  let pr = await api(endpoint);
  for (let i = 0; pr.state === 'open' && pr.mergeable === null && i < 3; i++) {
    await delay(2000);
    pr = await api(endpoint);
  }
  return pr;
}

function revision(p) {
  return { head: p.head.sha, base: p.base.sha, combined: p.merge_commit_sha };
}

export async function preparePull() {
  trusted();
  const api = client(process.env.GH_TOKEN);
  const n = number(process.env.SUBJECT);
  const pr = await current(api, n);
  if (pr.state !== 'open' || pr.draft || pr.base.ref !== 'main' ||
      (event().pull_request && event().pull_request.head.sha !== pr.head.sha)) {
    report('PR #' + n + ' ignored. Closed, draft or superseded.');
    return;
  }
  const files = await api.list(path + '/pulls/' + n + '/files');
  const context = JSON.stringify({
    number: n, title: pr.title, body: pr.body, ...revision(pr),
    files: files.map(({ filename, previous_filename, status, patch }) =>
      ({ filename, previous_filename, status, patch }))
  });
  requireThat(context.length <= 110000 && files.length === pr.changed_files &&
    files.every(f => f.patch && f.patch.split('\n').filter(l => /^[+-]/.test(l)).length === f.changes),
  'Oversize, incomplete or binary diff requires manual review');
  requireThat(sameRevision(await current(api, n), revision(pr)), 'Pull request advanced');
  writeFileSync('review-context.json', context, { flag: 'wx' });
  output('revision', JSON.stringify(revision(pr)));
  report('PR #' + n + ' · ' + pr.head.sha + ' · ' + changeClass(files) + '. Diff read as text only.');
}

function verdict() {
  const data = process.env.ANALYSIS_FILE ? analysis() : received('review');
  requireThat(['clear', 'changes', 'uncertain'].includes(data.verdict) &&
    typeof data.device === 'boolean', 'Invalid review');
  if (data.verdict === 'changes') plainText(data.comment);
  return data;
}

export async function reviewState(api, n) {
  const result = await api.query('query($n:Int!){repository(owner:"MrGo2",name:"icloud-mcp"){' +
    'pullRequest(number:$n){reviewDecision reviewThreads(first:100){pageInfo{hasNextPage} nodes{id isResolved}}' +
    'latestReviews(first:100){pageInfo{hasNextPage} nodes{state}}}}}', { n });
  const pr = result.repository.pullRequest;
  const blocked = ['CHANGES_REQUESTED', 'REVIEW_REQUIRED'].includes(pr.reviewDecision) ||
    pr.reviewThreads.pageInfo.hasNextPage ||
    pr.latestReviews.pageInfo.hasNextPage || pr.reviewThreads.nodes.some(t => !t.isResolved) ||
    pr.latestReviews.nodes.some(r => r.state === 'CHANGES_REQUESTED');
  return { blocked, threads: pr.reviewThreads.nodes };
}

export function acceptsReport(proof, n, expected, kind) {
  if (proof.pull_request || proof.state !== 'closed' || proof.state_reason !== 'completed' ||
      !isOwner(proof.user) || proof.performed_via_github_app) return false;
  let record;
  try { record = JSON.parse(proof.body); } catch { return false; }
  return record?.repository === repo && record.pull === n &&
    record.head === expected.head && record.base === expected.base && record.merge === expected.combined &&
    record.kind === kind && record.result === 'passed' &&
    [record.test, record.environment, record.observed].every(s => typeof s === 'string' && s.trim().length >= 5);
}

async function functionalEvidence(writer, pr, expected, kind) {
  const lab = await privateLab(writer);
  const proof = await writer(lab + '/issues/' + number(process.env.VERIFICATION_ISSUE));
  requireThat(acceptsReport(proof, pr.number, expected, kind), 'No matching functional test evidence for this merge');
}

async function requestTest(writer, n, expected, kind) {
  const endpoint = await privateLab(writer) + '/issues';
  const title = 'Verify ' + kind + ' change #' + n + ' at ' + expected.combined;
  const list = async () => (await writer.list(endpoint + '?state=all&creator=MrGo2')).filter(i =>
    isOwner(i.user) && !i.pull_request && !i.performed_via_github_app &&
    (i.title === title || acceptsReport(i, n, expected, kind)));
  if ((await list()).length) return report('Existing lab request or report for PR #' + n + '.');
  const body = JSON.stringify({ repository: repo, pull: n, head: expected.head,
    base: expected.base, merge: expected.combined, kind, result: 'pending', test: '', environment: '', observed: '' }, null, 2);
  await confirm(() => writer(endpoint, 'POST', { title, body }), list, items => items.length === 1);
  report('Private ' + kind + ' test requested for PR #' + n + '. Integration held.');
}

// A pull_request_target job is itself a pending check on the PR head (#110).
// The three required jobs, their checkout and their workflows are verified by checksFor.
export function onlyReviewRunning(checks, status, head, run, job) {
  if (status.state !== 'success' && !(status.total_count === 0 && status.state === 'pending')) return false;
  const pending = checks.filter(c => c.status !== 'completed');
  if (pending.length !== 1 || !['claude-review', 'decision'].includes(job)) return false;
  const [self] = pending;
  if (self.status !== 'in_progress' || self.name !== job || self.app?.id !== 15368) return false;
  const ref = jobReference(self);
  return ref.run === run && ref.job === self.id && checks.every(c => c.head_sha === head &&
    (c === self || c.conclusion === 'success' ||
      (c.app?.id === 15368 && c.name === 'readme' && c.conclusion === 'skipped')));
}

export async function readyToMerge(api, pr, expected, env = process.env) {
  if (!sameRevision(pr, expected) || pr.mergeable !== true) return false;
  if (pr.mergeable_state === 'clean') return true;
  if (pr.mergeable_state !== 'unstable' ||
      env.GITHUB_EVENT_NAME !== 'pull_request_target' || env.GITHUB_ACTOR_ID !== String(ownerId) ||
      env.GITHUB_TRIGGERING_ACTOR !== owner || !matchesProposal(pr, expected.base) ||
      pr.changed_files !== 1 || pr.commits !== 1) return false;
  const commit = path + '/commits/' + expected.head;
  const [checks, status, source] = await Promise.all([
    api.list(commit + '/check-runs?filter=latest', 'check_runs'), api(commit + '/status'), api(commit)
  ]);
  return matchesReadmeCommit(source, expected.base, expected.head) &&
    onlyReviewRunning(checks, status, expected.head, number(env.GITHUB_RUN_ID), env.GITHUB_JOB);
}

async function evidence(api, pr, expected, result, writer) {
  if (!sameRevision(pr, expected) || expected.base !== process.env.GITHUB_SHA) return 'revision changed';
  if (pr.mergeable !== true || !sha.test(expected.combined)) return 'no clean merge tree';
  const n = number(pr.number);
  const [base, combined, comments, files, review] = await Promise.all([
    api(path + '/git/ref/heads/main'), api(path + '/git/commits/' + expected.combined),
    api.list(path + '/issues/' + n + '/comments'), api.list(path + '/pulls/' + n + '/files'),
    reviewState(api, n)
  ]);
  if (base.object.sha !== expected.base || combined.parents.length !== 2 ||
      combined.parents[0].sha !== expected.base || combined.parents[1].sha !== expected.head ||
      files.length !== pr.changed_files) return 'merge parents changed';
  if (review.blocked) return 'unresolved review';
  const codex = codexReview(comments, expected.head);
  if (codex !== 'clean') return 'Codex ' + codex;
  const ci = await checksFor(api, {
    ...expected, branch: pr.head.ref, source: pr.head.repo.id, event: 'pull_request'
  });
  if (ci !== 'passed') return 'CI ' + ci;
  if (!await readyToMerge(api, pr, expected)) return 'branch protection or stale base';
  if (await mainChecks(api, expected.base) !== 'passed') return 'main not validated';
  const kind = changeClass(files);
  if (kind === 'protected') return 'maintainer review of sensitive paths';
  const manual = process.env.GITHUB_EVENT_NAME === 'workflow_dispatch';
  if (kind !== 'docs' || result.device) {
    const test = kind === 'device' || result.device ? 'device' : 'functional';
    if (!manual || !process.env.VERIFICATION_ISSUE) return 'missing ' + test + ' verification';
    if (!writer) return 'pending private test report validation';
    await functionalEvidence(writer, pr, expected, test);
  }
  return 'passed';
}

export async function evaluatePull() {
  trusted();
  const api = client(process.env.GH_TOKEN);
  const n = number(process.env.SUBJECT);
  const expected = JSON.parse(process.env.REVISION);
  const result = verdict();
  const handoff = () => relay('review', { ...result, revision: expected });
  const observeReview = evidence => recordPolicy(n, expected, {
    phase: 'review', claude: result.verdict, evidence
  });
  report('PR #' + n + ' · Claude ' + result.verdict + (result.device ? ' · device test required' : '') + '.');
  if (result.verdict !== 'clear') {
    observeReview('not evaluated');
    if (result.verdict === 'changes' && process.env.PREVIEW !== 'true') {
      handoff();
      output('operation', 'feedback');
    }
    return;
  }
  const preview = process.env.PREVIEW === 'true';
  let reason;
  for (let i = 0; i < (preview ? 1 : 25); i++) {
    if (i) await delay(25000);
    reason = await evidence(api, await current(api, n), expected, result);
    if (!['CI pending', 'Codex missing', 'Codex pending', 'Codex different revision'].includes(reason)) break;
  }
  report('PR #' + n + ' · ' + reason + '.');
  observeReview(reason);
  if (!preview && ['missing device verification', 'missing functional verification'].includes(reason)) {
    handoff();
    output('operation', 'lab');
  }
  if (['passed', 'pending private test report validation'].includes(reason) && !preview) {
    handoff();
    output('operation', 'merge');
  }
}

export async function publishPull() {
  const writer = await publisher();
  const read = client(process.env.GH_TOKEN);
  const n = number(process.env.SUBJECT);
  const expected = JSON.parse(process.env.REVISION);
  const pr = await current(read, n);
  const result = verdict();
  requireThat(matchesReview(result, expected), 'Review revision mismatch');
  if (!sameRevision(pr, expected) || expected.base !== process.env.GITHUB_SHA) {
    report('PR #' + n + ' already closed, changed or superseded.');
    return;
  }
  if (result.verdict === 'changes' && process.env.OPERATION === 'feedback') {
    const endpoint = path + '/issues/' + n + '/comments';
    const marker = '<!-- icloud-mcp:review:' + expected.head + ' -->';
    const posted = comments => comments.some(c => isOwner(c.user) && c.body?.endsWith(marker));
    const list = () => read.list(endpoint);
    if (posted(await list())) return;
    await confirm(() => writer(endpoint, 'POST', { body: plainText(result.comment) + '\n\n' + marker }), list, posted);
    report('Confirmed feedback on PR #' + n + '.');
    return;
  }
  if (result.verdict === 'clear' && process.env.OPERATION === 'lab') {
    const reason = await evidence(read, pr, expected, result);
    if (reason === 'missing device verification') return requestTest(writer, n, expected, 'device');
    if (reason === 'missing functional verification') return requestTest(writer, n, expected, 'functional');
    return report('PR #' + n + ' no longer needs this lab request.');
  }
  requireThat(result.verdict === 'clear' && process.env.OPERATION === 'merge', 'No integration decision');
  const reason = await evidence(read, pr, expected, result, writer);
  const latest = reason === 'passed' ? await current(read, n) : pr;
  const ready = reason === 'passed' && latest.number === n && latest.draft === false &&
    await readyToMerge(read, latest, expected);
  recordPolicy(n, expected, { phase: 'decision', owner: ownerId, claude: result.verdict,
    draft: latest.draft, evidence: reason, ready });
  requireThat(reason === 'passed', 'Evidence changed. Integration held.');
  requireThat(ready, 'Pull request changed');
  const merged = await confirm(() => writer(path + '/pulls/' + n + '/merge', 'PUT',
    { sha: expected.head, merge_method: 'merge' }), () => current(read, n),
  p => p.merged && isOwner(p.merged_by) && p.head.sha === expected.head);
  const [before, after] = await Promise.all([expected.combined, merged.merge_commit_sha]
    .map(id => read(path + '/git/commits/' + id)));
  requireThat(before.tree.sha === after.tree.sha && digest(before.parents.map(p => p.sha)) ===
    digest(after.parents.map(p => p.sha)), 'Merged tree differs. Hold distribution and review main.');
  await waitForMain(read, merged.merge_commit_sha);
  report('PR #' + n + ' integrated. Main verified at ' + merged.merge_commit_sha + '.');
}
