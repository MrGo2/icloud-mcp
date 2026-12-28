import { execFileSync, spawnSync } from 'node:child_process';
import { lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { conversation, linkedPulls } from './issues.mjs';
import { analysis, received, relay } from './handoff.mjs';
import {
  client, propose, digest, event, isOwner, number, output, owner, path, publisher,
  report, requireThat, trusted
} from './github.mjs';

const allowed = /^(?:calendar|contacts|drive|email|messages|notes|reminders|safari|utils)\/[a-z0-9-]+\.js$/;
const suite = /^test\/[a-z0-9-]+\.test\.js$/;
const fixedBranch = n => 'maintainer/issue-' + number(n);
const history = (api, n) => api.list(path + '/pulls?state=all&head=' + owner + ':' + fixedBranch(n));
const fingerprint = issue => digest([issue.id, issue.body, issue.title, issue.state, issue.comments, issue.updated_at]);

export async function prepareFix() {
  trusted();
  const api = client(process.env.GH_TOKEN);
  const n = number(process.env.SUBJECT);
  const payload = event();
  if (process.env.GITHUB_EVENT_NAME === 'issue_comment' && !process.env.FROM_TRIAGE) {
    requireThat(isOwner(payload.comment.user) && /^@claude fix\s*$/i.test(payload.comment.body), 'Owner command only');
  }
  const issue = await api(path + '/issues/' + n);
  if (issue.pull_request || issue.state !== 'open' || issue.locked || (await history(api, n)).length ||
      (await linkedPulls(api, n)).length) {
    report('Issue #' + n + ' is ineligible or already has a proposal.');
    return;
  }
  const comments = await api.list(path + '/issues/' + n + '/comments');
  const state = conversation(issue, comments);
  if (process.env.FROM_TRIAGE) {
    requireThat(state.receipt && state.revision === process.env.ANSWERED_REVISION,
      'Reporter conversation changed after triage');
  }
  const text = JSON.stringify({ title: issue.title, body: issue.body, comments: comments.map(c => c.body) });
  requireThat(text.length <= 50000, 'Review long conversation separately');
  writeFileSync('fix-context.json', text, { flag: 'wx' });
  output('revision', fingerprint(issue));
}

export function plan(proposal) {
  requireThat(proposal.action === 'fix' && Array.isArray(proposal.edits) &&
    proposal.edits.length >= 2 && proposal.edits.length <= 4 && JSON.stringify(proposal.edits).length <= 22000,
  'No bounded fix available');
  const updates = new Map();
  for (const { file, before, after } of proposal.edits) {
    requireThat(typeof file === 'string' && (allowed.test(file) || suite.test(file)) &&
      typeof before === 'string' && before.trim().length >= 12 && typeof after === 'string' &&
      after.trim() && after !== before && !after.includes('\0'), 'Unsupported edit');
    requireThat(lstatSync(file).isFile() && lstatSync(file.split('/')[0]).isDirectory(), 'Expected regular file');
    const original = updates.get(file) ?? readFileSync(file, 'utf8');
    requireThat(original.split(before).length === 2, 'Edit must match exactly once');
    if (suite.test(file)) requireThat(after.startsWith(before), 'Regression test must be additive');
    updates.set(file, original.replace(before, () => after));
  }
  const tests = [...updates.keys()].filter(file => suite.test(file));
  requireThat(tests.length === 1 && updates.size > 1, 'Expected one regression suite and a source edit');
  const command = JSON.parse(readFileSync('package.json', 'utf8')).scripts.test.split('node --test ')[1];
  requireThat(command.split(/\s+/).includes(tests[0]), 'Regression suite must run in CI');
  return { updates, test: tests[0] };
}

export function inspectFix() {
  const proposal = analysis();
  if (proposal.action === 'defer') return report('No safe reproduction. Keep the issue open.');
  plan(proposal);
  relay('fix', proposal);
  output('reproduce', 'true');
}

const proposalFile = () => join(process.env.RUNNER_TEMP, 'candidate.json');

export function unpackFix() {
  trusted();
  const proposal = received('fix');
  plan(proposal);
  writeFileSync(proposalFile(), JSON.stringify(proposal), { mode: 0o600, flag: 'wx' });
}

// Runs only in the isolated test job. Do not pass repo, OAuth or environment credentials to child processes.
export function reproduce() {
  requireThat(!process.env.MAINTAINER_TOKEN && !process.env.CLAUDE_CODE_OAUTH_TOKEN &&
    !process.env.HANDOFF_KEY && !process.env.GH_TOKEN && !process.env.PROJECTS_TOKEN, 'Test runner must have no credentials');
  const { updates, test } = plan(JSON.parse(readFileSync(proposalFile(), 'utf8')));
  const options = {
    timeout: 180000, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8',
    env: { PATH: process.env.PATH, CI: 'true', USE_TEST_MODE: 'true',
      HOME: process.env.RUNNER_TEMP || tmpdir(), TMPDIR: tmpdir() }
  };
  const run = () => spawnSync(process.execPath, ['--test', '--test-reporter=tap', test], options);
  requireThat(run().status === 0, 'Baseline failed');
  writeFileSync(test, updates.get(test));
  const red = run();
  requireThat(red.status === 1 && /^not ok \d+/m.test(red.stdout) && /failureType: 'testCodeFailure'/.test(red.stdout) &&
    /ERR_ASSERTION/.test(red.stdout), 'No reproduced assertion failure');
  for (const [file, content] of updates) if (file !== test) writeFileSync(file, content);
  requireThat(run().status === 0, 'Targeted regression persists');
  execFileSync('pnpm', ['test'], { ...options, timeout: 600000, stdio: 'ignore' });
  report('Baseline passed. New assertion failed before the change and passed afterwards. Full suite passed.');
}

export async function draft() {
  const api = await publisher();
  const n = number(process.env.SUBJECT);
  const head = fixedBranch(n);
  const base = process.env.GITHUB_SHA;
  const { updates } = plan(received('fix'));
  const fresh = async () => {
    const issue = await api(path + '/issues/' + n);
    requireThat(issue.state === 'open' && !(await linkedPulls(api, n)).length &&
      fingerprint(issue) === process.env.ISSUE_REVISION &&
      (await api(path + '/git/ref/heads/main')).object.sha === base, 'Issue or main advanced. Reproduce again.');
  };
  await propose(api, {
    base, head, updates, fresh, message: 'Cover and fix the regression in #' + n,
    draft: true, title: 'Regression test and proposed fix for #' + n,
    body: 'Refs #' + n + '.\n\nThe regression assertion failed before the change and passed afterwards on a hosted runner. ' +
      'The full automated suite passed. Device behavior still needs separate confirmation where applicable.'
  });
}
