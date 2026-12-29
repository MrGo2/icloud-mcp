// Runs only from main. Do not fetch a fork's contents, install dependencies, or run its code here.
import {
  client, digest, event, main, number, output, path, privateLab, publisher, repo, repoId, report, requireThat, sha, trusted
} from './github.mjs';
import { conversation } from './issues.mjs';
import { acceptsReport, changeClass, reviewState, sameRevision } from './pulls.mjs';
import { codexReview, latestChecks, mainChecks, workflows } from './checks.mjs';

const checkWorkflows = new Map(Object.values(workflows).map(([id, file]) => [id, '.github/workflows/' + file]));
const targets = { issue: 'issue-triage.yml', pull: 'claude-code-review.yml' };
const maxActions = 4;
const day = 86400000;
const minAge = 12 * 60000; // The initial review already waits ten minutes for CI.

export function eligibleFiles(pr, files) {
  return files.length > 0 && files.length <= 10 && files.length === pr.changed_files &&
    pr.additions + pr.deletions <= 450 && files.every(f =>
      !f.previous_filename && ['modified', 'added'].includes(f.status) &&
      /^(?:(?:calendar|contacts|drive|email|messages|notes|photos|reminders|safari)\/[\w-]+\.js|test\/[\w-]+\.test\.js|docs\/[\w-]+\.md|README\.md)$/.test(f.filename));
}

function matchingCheck(run, pr, base) {
  return checkWorkflows.has(run.workflow_id) && run.path === checkWorkflows.get(run.workflow_id) &&
    run.repository?.id === repoId && run.event === 'pull_request' && run.status === 'completed' &&
    pr.state === 'open' && !pr.draft && !pr.merged && pr.mergeable === true && pr.mergeable_state !== 'behind' &&
    pr.base.repo.id === repoId && pr.base.ref === 'main' && pr.base.sha === base && sha.test(base) &&
    sha.test(pr.head.sha) && sha.test(pr.merge_commit_sha) && run.head_sha === pr.head.sha &&
    run.head_repository?.id === pr.head.repo?.id && run.head_branch === pr.head.ref &&
    Date.parse(run.created_at) >= Date.parse(pr.created_at);
}

export function approvalCandidate(run, pr, base) {
  return matchingCheck(run, pr, base) && run.conclusion === 'action_required' && run.run_attempt === 1 &&
    pr.author_association === 'FIRST_TIME_CONTRIBUTOR' && pr.user.type === 'User' &&
    pr.head.repo?.fork === true && pr.head.repo.private === false && pr.head.repo.id !== repoId &&
    run.actor?.id === pr.user.id;
}

export function retryableRun(run, pr, base) {
  return matchingCheck(run, pr, base) && run.run_attempt < 3 &&
    ['timed_out', 'startup_failure'].includes(run.conclusion);
}

// Never replay a publication, user cancellation or assertion failure. The push
// checks run the same suite as PRs and sometimes lose their hosted macOS runner.
export function interruptedMainCheck(run, base) {
  return run.repository?.id === repoId && run.head_repository?.id === repoId &&
    run.event === 'push' && run.head_branch === 'main' && sha.test(base) && run.head_sha === base &&
    checkWorkflows.has(run.workflow_id) && run.path === checkWorkflows.get(run.workflow_id) &&
    run.status === 'completed' && run.run_attempt === 1 &&
    ['timed_out', 'startup_failure'].includes(run.conclusion);
}

export function recoveryKey(kind, n, state) {
  return 'Recovery ' + kind + ' #' + number(n) + ' ' + digest(state).slice(0, 32);
}

export function needsResume(key, runs) {
  const attempts = runs.filter(r => r.display_title === key);
  return attempts.length < 2 && attempts.every(r => r.status === 'completed' &&
    ['timed_out', 'failure', 'startup_failure'].includes(r.conclusion));
}

// Keep the private token and report contents out of the Actions-write job. A number is
// only a hint. The protected publisher reads and verifies the actual report again.
export async function collectReports() {
  const writer = await publisher({ recovery: true });
  const prs = await writer.list(path + '/pulls?state=open&base=main');
  if (!prs.length) return;
  const lab = await privateLab(writer);
  const proofs = await writer.list(lab + '/issues?state=closed&creator=MrGo2');
  const hints = {};
  for (const pr of prs) {
    if (pr.draft || !sha.test(pr.head.sha)) continue;
    const current = await writer(path + '/pulls/' + number(pr.number));
    const revision = { head: current.head.sha, base: current.base.sha, combined: current.merge_commit_sha };
    if (!sameRevision(current, revision) || !sha.test(revision.combined)) continue;
    const proof = proofs.find(p => acceptsReport(p, pr.number, revision, 'device')) ||
      proofs.find(p => acceptsReport(p, pr.number, revision, 'functional'));
    if (proof) hints[revision.combined] = number(proof.number);
  }
  output('hints', JSON.stringify(hints));
}

async function recheck(api, n, pr, run, base, approve) {
  const [fresh, current, main] = await Promise.all([
    api(path + '/pulls/' + n), api(path + '/actions/runs/' + number(run.id)), api(path + '/git/ref/heads/main')
  ]);
  return main.object.sha === base && fresh.head.sha === pr.head.sha &&
    fresh.merge_commit_sha === pr.merge_commit_sha && current.id === run.id &&
    current.run_attempt === run.run_attempt &&
    (approve ? approvalCandidate(current, fresh, base) : retryableRun(current, fresh, base));
}

async function* pendingChecks(api, pr, base, { forks, retry }) {
  const runs = await api.list(path + '/actions/runs?event=pull_request&head_sha=' + pr.head.sha, 'workflow_runs');
  for (const id of checkWorkflows.keys()) {
    const run = runs.find(r => r.workflow_id === id);
    if (!run) continue;
    const approve = forks && approvalCandidate(run, pr, base);
    if (!approve && !(retry && retryableRun(run, pr, base))) continue;
    const n = number(pr.number);
    if (!await recheck(api, n, pr, run, base, approve)) continue;
    if (approve) {
      const [comments, review] = await Promise.all([api.list(path + '/issues/' + n + '/comments'), reviewState(api, n)]);
      if (review.blocked || codexReview(comments, pr.head.sha) !== 'clean') return;
    }
    yield { run, approve };
  }
}

// A Codex notification identifies one PR and one comment. Only a fresh API read
// can establish the review verdict, the app identity and the current revision.
export function reviewTarget(payload, env = process.env) {
  const bot = 'chatgpt-codex-connector[bot]';
  const isCodex = user => user?.id === 199175422 && user.login === bot && user.type === 'Bot';
  requireThat(env.GITHUB_REF === main && env.GITHUB_EVENT_NAME === 'issue_comment' &&
    env.GITHUB_WORKFLOW_REF === repo + '/.github/workflows/issue-triage.yml@' + main &&
    env.APPROVE_ISOLATED === 'true' && env.GITHUB_ACTOR_ID === '199175422' &&
    env.GITHUB_ACTOR === bot && env.GITHUB_TRIGGERING_ACTOR === bot &&
    ['created', 'edited'].includes(payload.action) && isCodex(payload.sender) && isCodex(payload.comment?.user) &&
    payload.issue?.pull_request && number(payload.issue.number) === number(env.SUBJECT),
  'Expected a Codex review on this pull request');
  return { pull: number(env.SUBJECT), comment: number(payload.comment.id) };
}

// This path has no lab token, dispatch, retry or publication operation.
export async function approveReviewedChecks(api, base, { pull, comment }) {
  const n = number(pull);
  const pr = await api(path + '/pulls/' + n);
  if (pr.number !== n || pr.state !== 'open' || pr.draft || pr.base.sha !== base || !pr.mergeable ||
      pr.author_association !== 'FIRST_TIME_CONTRIBUTOR' || !pr.head.repo?.fork) return;
  const comments = await api.list(path + '/issues/' + n + '/comments');
  if (codexReview(comments.filter(c => c.id === comment), pr.head.sha) !== 'clean' ||
      codexReview(comments, pr.head.sha) !== 'clean') return;
  const [review, files] = await Promise.all([reviewState(api, n), api.list(path + '/pulls/' + n + '/files')]);
  if (review.blocked || !eligibleFiles(pr, files) || changeClass(files) === 'protected') return;
  for await (const { run } of pendingChecks(api, pr, base, { forks: true, retry: false })) {
    await api(path + '/actions/runs/' + number(run.id) + '/approve', 'POST');
    report('Approved isolated check ' + run.id + ' for PR #' + n + '.');
  }
}

export async function reconcile(api, { base, hints = {}, preview = true, forks = false, now = Date.now() }) {
  const since = new Date(now - 14 * day).toISOString();
  const [open, pushChecks] = await Promise.all([
    api.list(path + '/issues?state=open&sort=updated&direction=asc'),
    api.list(path + '/actions/runs?event=push&head_sha=' + base, 'workflow_runs')
  ]);
  const hasProofs = Object.keys(hints).length > 0;
  const recent = open.filter(i => Date.parse(i.updated_at) >= Date.parse(since) || (i.pull_request && hasProofs));
  const runs = recent.length ? await api.list(path + '/actions/runs?event=workflow_dispatch&branch=main&created=' +
    encodeURIComponent('>=' + since), 'workflow_runs') : [];
  let baseStatus;
  let actions = 0;
  let errors = 0;
  async function send(description, endpoint, data) {
    if (actions >= maxActions) return;
    actions++;
    report((preview ? 'Preview · ' : '') + description);
    if (!preview) await api(path + '/actions/' + endpoint, 'POST', data);
  }
  async function resume(kind, n, state, proof) {
    const key = recoveryKey(kind, n, state);
    if (!needsResume(key, runs)) return;
    const inputs = { mode: 'recover', [kind]: String(n), recovery_key: key.slice(-32) };
    if (proof) inputs.verification_issue = String(number(proof));
    await send('Reassess ' + kind + ' #' + n, 'workflows/' + targets[kind] + '/dispatches', { ref: 'main', inputs });
  }
  for (const id of checkWorkflows.keys()) {
    const run = pushChecks.find(r => r.workflow_id === id);
    if (run && interruptedMainCheck(run, base)) {
      try {
        await send('Retry interrupted main checks', 'runs/' + number(run.id) + '/rerun-failed-jobs');
      } catch {
        errors++;
        report('Could not confirm the requested main check retry.');
      }
    }
  }
  for (const item of recent) {
    if (actions >= maxActions) break;
    const n = number(item.number);
    try {
      const comments = await api.list(path + '/issues/' + n + '/comments');
      if (!item.pull_request) {
        const state = conversation(item, comments);
        if (!state.skip && !state.handled && !state.receipt && now - Date.parse(item.updated_at) >= minAge) {
          await resume('issue', n, state.revision);
        }
        continue;
      }
      const pr = await api(path + '/pulls/' + n);
      if (pr.state !== 'open' || pr.draft || !pr.head.repo || pr.base.ref !== 'main' ||
          pr.base.sha !== base || !pr.mergeable || pr.mergeable_state === 'behind' ||
          !sha.test(pr.merge_commit_sha) || !sha.test(pr.head.sha)) continue;
      const proof = hints[pr.merge_commit_sha];
      if (!proof && Date.parse(item.updated_at) < Date.parse(since)) continue;
      const [review, files, checks] = await Promise.all([
        reviewState(api, n), api.list(path + '/pulls/' + n + '/files'),
        api.list(path + '/commits/' + pr.head.sha + '/check-runs?filter=latest', 'check_runs')
      ]);
      if (review.blocked || files.length !== pr.changed_files || changeClass(files) === 'protected') continue;
      const codex = codexReview(comments, pr.head.sha);
      const required = latestChecks(checks, pr.head.sha);
      if (!required.every(c => c?.status === 'completed' && c.conclusion === 'success')) {
        if (codex !== 'clean' || !eligibleFiles(pr, files)) continue;
        for await (const { run, approve } of pendingChecks(api, pr, base, { forks, retry: true })) {
          await send((approve ? 'Approve isolated check' : 'Retry interrupted checks') + ' for PR #' + n,
            'runs/' + number(run.id) + (approve ? '/approve' : '/rerun-failed-jobs'));
          if (actions >= maxActions) break;
        }
        continue;
      }
      if (!proof && now - Date.parse(item.updated_at) < minAge) continue;
      if (codex !== 'clean' && !(codex === 'findings' && review.threads.length)) continue;
      // Avoid consuming the recovery attempt while main or the original review is pending.
      if (pr.mergeable_state !== 'clean') continue;
      baseStatus ??= await mainChecks(api, base);
      if (baseStatus !== 'passed') continue;
      // Reassessment is not approval. The existing review still requires both verdicts,
      // current checks, resolved discussions and (for code) a verified private report.
      await resume('pull', n, [pr.head.sha, base, pr.merge_commit_sha, review.threads, codex,
        required.map(c => c.id), proof], proof);
    } catch (error) {
      errors++;
      report('Could not reconcile #' + n + (error.status ? ' (HTTP ' + error.status + ')' : '') + '.');
    }
  }
  report('Recovery requests: ' + actions + '.');
  requireThat(!errors, 'Some items need another pass.');
}

export async function recover() {
  const notified = process.env.GITHUB_EVENT_NAME === 'issue_comment';
  trusted({ recovery: !notified });
  const target = notified ? reviewTarget(event()) : null;
  const api = client(process.env.GH_TOKEN);
  const base = (await api(path + '/git/ref/heads/main')).object.sha;
  if (base !== process.env.GITHUB_SHA) return report('A newer main supersedes this recovery run.');
  if (target) {
    report('PR #' + target.pull + ' · checking for held first-time contributor runs.');
    return approveReviewedChecks(api, base, target);
  }
  await reconcile(api, { base, hints: JSON.parse(process.env.REPORT_HINTS || '{}'),
    preview: process.env.APPLY_RECOVERY !== 'true', forks: process.env.APPROVE_ISOLATED === 'true' });
}
