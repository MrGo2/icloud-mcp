import { setTimeout as delay } from 'node:timers/promises';
import { number, path, repo, repoId, requireThat, sha } from './github.mjs';

export const workflows = {
  test: [330053397, 'ci.yml'], inspector: [330053397, 'ci.yml'], catalogs: [460621341, 'marketplaces.yml']
};

export function codexReview(comments, head) {
  // A review summary is independent evidence, not a GitHub approval.
  const comment = comments.findLast(c => c.user?.id === 199175422 && c.user.type === 'Bot' &&
    c.performed_via_github_app?.id === 1144995 && c.body?.includes('codex-review-state:'));
  const match = comment?.body.match(/<!-- codex-review-state:v1 (\{[^\n]+\}) -->/);
  if (!match) return 'missing';
  let result;
  try { result = JSON.parse(match[1]); } catch { return 'unknown'; }
  const review = result?.code_review;
  if (!sha.test(head) || review?.commit_sha !== head) return 'different revision';
  if (review.status !== 'completed') return 'pending';
  const extra = result.security_review;
  if (extra?.commit_sha === head && extra.status && extra.status !== 'completed') return 'pending';
  if (review.has_any_findings !== false || review.has_unresolved_findings !== false ||
      extra?.has_unresolved_findings === true) return 'findings';
  return 'clean';
}

export function latestChecks(checks, head) {
  return Object.keys(workflows).map(name => checks.filter(c =>
    c.app?.id === 15368 && c.name === name && c.head_sha === head)
    .sort((a, b) => b.id - a.id)[0]);
}

export function jobReference(check) {
  const prefix = 'https://github.com/' + repo + '/actions/runs/';
  requireThat(check.details_url?.startsWith(prefix), 'Unexpected check provenance');
  const match = check.details_url.slice(prefix.length).match(/^(\d+)\/job\/(\d+)(?:\?.*)?$/);
  requireThat(match, 'Missing job reference');
  return { run: number(match[1]), job: number(match[2]) };
}

const succeeded = x => x?.status === 'completed' && x.conclusion === 'success';

export function acceptedJob(check, job, run, { head, combined, source, branch, event }) {
  const workflow = workflows[check.name];
  const ref = jobReference(check);
  return Boolean(workflow && sha.test(head) && sha.test(combined) &&
    check.app.id === 15368 && check.head_sha === head && succeeded(check) &&
    job.id === ref.job && job.run_id === ref.run && job.run_id === run.id && job.name === check.name &&
    check.url === 'https://api.github.com' + path + '/check-runs/' + check.id &&
    job.check_run_url === check.url &&
    // A rerun of failed jobs keeps the successful jobs from the previous attempt.
    job.run_attempt >= 1 && job.run_attempt <= run.run_attempt && job.head_sha === head && succeeded(job) &&
    run.repository.id === repoId && run.head_repository?.id === source && run.head_branch === branch &&
    run.head_sha === head && run.event === event && run.workflow_id === workflow[0] &&
    run.path === '.github/workflows/' + workflow[1] && succeeded(run) &&
    job.steps?.some(step => step.name === 'Verified checkout ' + combined && succeeded(step)));
}

export async function checksFor(api, expected) {
  const checks = await api.list(path + '/commits/' + expected.head + '/check-runs?filter=latest', 'check_runs');
  const required = latestChecks(checks, expected.head);
  if (required.some(c => !c || c.status !== 'completed')) return 'pending';
  if (!required.every(succeeded)) return 'failed or skipped';
  const runs = new Map();
  const results = await Promise.all(required.map(async c => {
    const job = await api(path + '/actions/jobs/' + jobReference(c).job);
    if (!runs.has(job.run_id)) runs.set(job.run_id, api(path + '/actions/runs/' + number(job.run_id)));
    const run = await runs.get(job.run_id);
    if (run.status !== 'completed') return 'pending';
    return acceptedJob(c, job, run, expected) ? 'passed' : 'different workflow or checkout';
  }));
  return results.find(r => r !== 'passed') || 'passed';
}

export async function mainChecks(api, commit) {
  requireThat(sha.test(commit), 'Invalid main revision');
  return checksFor(api, { head: commit, combined: commit, source: repoId, branch: 'main', event: 'push' });
}

export async function waitForMain(api, commit) {
  for (let attempt = 0; attempt < 36; attempt++) {
    if (attempt) await delay(20000);
    const branch = await api(path + '/git/ref/heads/main');
    requireThat(branch.object.sha === commit, 'Main advanced. Recheck the new revision.');
    const result = await mainChecks(api, commit);
    if (result === 'passed') return;
    if (result !== 'pending') throw new Error('Main checks failed. Hold integrations and distribution.');
  }
  throw new Error('Main checks incomplete. Review ' + repo + ' before continuing.');
}
