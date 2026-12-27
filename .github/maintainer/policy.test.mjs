// Public event metadata only. Discussion text and reporter identities are intentionally omitted.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { desired } from './board.mjs';
import { acceptedJob, codexReview, jobReference, latestChecks } from './checks.mjs';
import { confirm, isOwner, owner, ownerId, path, repo, repoId, serverRelease } from './github.mjs';
import { conversation, labelChanges } from './issues.mjs';
import { changeClass, sameRevision } from './pulls.mjs';
import { checkServer, versionOf, waitForNpmArchive } from './release.mjs';

test('v3.6.1 appeared in npm before its tarball was available', async () => {
  // Release 52186595350 saw a cached 404 (max-age 300) before the 142520-byte response.
  const missing = () => new Response(null, { status: 404, headers: { 'cache-control': 'public, max-age=300' } });
  const live = new Response(null, { status: 200, headers: { 'content-length': '142520' } });
  const responses = [missing(), live];
  const delays = [];
  assert.equal(await waitForNpmArchive(() => responses.shift(), ms => delays.push(ms)), live);
  assert.deepEqual(delays, [30000]);
  // A persistent miss must stop distribution. Returning false could authorize a second stage.
  delays.length = 0;
  await assert.rejects(waitForNpmArchive(missing, ms => delays.push(ms)), /npm archive unavailable/);
  assert.equal(delays.length, 12);
});

const reporter = { id: 'reporter', type: 'User' };
const bot = { id: 41898282, type: 'Bot', login: 'github-actions[bot]' };
const prior = id => ({ id, user: bot, performed_via_github_app: { id: 15368 } });

test('official ownership distinguishes the private lab from the historical bot', () => {
  assert.equal(isOwner({ id: ownerId, login: owner, type: 'User' }), true);
  assert.equal(isOwner(bot), false);
});

test('#97 has an existing answer to its opening event', () => {
  const thread = conversation({ id: 7160174432, state: 'open', user: reporter }, [prior(7917715626)]);
  assert.equal(thread.handled, true);
});

test('#98 resumes on the reporter reply, once per event, without re-requesting the setup', () => {
  const issue = { id: 7194214768, state: 'open', user: reporter };
  const botAnswer = prior(7963599961);
  const messages = [botAnswer, { id: 7965415826, user: reporter }];
  const first = conversation(issue, [botAnswer]);
  const next = conversation(issue, messages);
  assert.equal(first.handled, true);
  assert.equal(next.handled, false);
  assert.equal(next.last, 7965415826);
  assert.notEqual(first.marker, next.marker);
  assert.deepEqual(conversation(issue, messages), next);
  assert.deepEqual(labelChanges(['enhancement', 'priority:low', 'needs-info'],
    { type: 'enhancement', priority: 'low', status: 'investigate' }, true), { add: [], remove: true });
});

test('the recorded #98 reply is read back without repeating a write', async () => {
  const id = 7963599961;
  let attempts = 0;
  const receipt = await confirm(() => { attempts++; }, () => id, value => value === id);
  assert.equal(receipt, id);
  assert.equal(attempts, 1);
});

test('project distinguishes #28, #29, #97 and #100', () => {
  assert.equal(desired({ __typename: 'Issue', state: 'CLOSED', stateReason: 'COMPLETED' }), 'Hecho');
  assert.equal(desired({ __typename: 'Issue', state: 'CLOSED', stateReason: 'NOT_PLANNED' }), 'Aparcado');
  assert.equal(desired({ __typename: 'Issue', state: 'OPEN' }), 'Pendiente');
  assert.equal(desired({ __typename: 'PullRequest', state: 'OPEN', isDraft: false }), 'En revisión');
});

test('the board uses the trusted default checkout after a fork merges (#99)', () => {
  const workflow = readFileSync(new URL('../workflows/claude-code-review.yml', import.meta.url), 'utf8');
  const board = workflow.match(/^  board:\n((?:    .*\n|\n)+)/m)?.[1];
  assert.ok(board);
  assert.match(board, /github\.ref == 'refs\/heads\/main'/);
  assert.match(board, /uses: actions\/checkout@/);
  // On the closed event GITHUB_SHA was also the merge commit of the fork PR.
  assert.doesNotMatch(board, /^\s*(?:ref|repository|allow-unsafe-pr-checkout):/m);
  assert.match(board, /persist-credentials: false/);
  const check = board.indexOf('test "$(git rev-parse HEAD)" = "$GITHUB_SHA"');
  assert.ok(check > board.indexOf('uses: actions/checkout@') && check < board.indexOf('PROJECTS_TOKEN:'));
  assert.equal(desired({ __typename: 'PullRequest', state: 'MERGED' }, 'En revisión'), 'Hecho');
});

const head100 = '3cd2ff74f5c602f34d83da98e39f4be882405efc';
const completed = commit_sha => ({
  user: { id: 199175422, type: 'Bot' }, performed_via_github_app: { id: 1144995 },
  body: '<!-- codex-review-state:v1 ' + JSON.stringify({
    code_review: { commit_sha, has_any_findings: false, has_unresolved_findings: false, status: 'completed' }
  }) + ' -->'
});

test('Codex summaries match #100 but predate the final commits of #86 and #94', () => {
  assert.equal(codexReview([completed(head100)], head100), 'clean');
  for (const [reviewed, head] of [
    ['b3864e2381055e30191888ee7bb1c5d18bd796f6', 'd0ff4f6b10e7f87fbf7c662ed38f47193a20492c'],
    ['5109f8f52828a9663343601d97d31e8620298b47', '573a1646e537e0956a0126c54ceffe417fa31077']
  ]) assert.equal(codexReview([completed(reviewed)], head), 'different revision');
});

test('the most recent check for each job wins on #100', () => {
  const checks = [
    [159633563155, 'test', 'cancelled'], [159651687425, 'test', 'success'],
    [159651687985, 'inspector', 'success'], [159651686967, 'catalogs', 'success']
  ].map(([id, name, conclusion]) => ({ id, name, conclusion, app: { id: 15368 }, head_sha: head100 }));
  const selected = latestChecks(checks, head100);
  assert.equal(selected.length, 3);
  assert.ok(selected.every(c => c.conclusion === 'success'));
  assert.equal(selected[0].id, 159651687425);
});

test('the v3.6.0 tag must not shadow the main CI test at the same commit', () => {
  const head = '70a9b7f305d73442506a3452ac1c5fb413aa1216';
  const release = readFileSync(new URL('../workflows/release.yml', import.meta.url), 'utf8');
  const job = release.match(/^  test:\n((?:    .*\n|\n)+)/m)?.[1];
  assert.ok(job);
  const title = job.match(/^    name: (.+)$/m)?.[1] ?? 'test';
  assert.equal(title, 'Test release package');
  const checks = [
    [161358532947, 'test'], [161358532619, 'inspector'], [161358533145, 'catalogs'], [161359948368, title]
  ].map(([id, name]) => ({ id, name, app: { id: 15368 }, head_sha: head }));
  assert.deepEqual(latestChecks(checks, head).map(item => item.id),
    [161358532947, 161358532619, 161358533145]);
});

test('Daybook 1.3.0 packaging must not replace the required main catalogs check', () => {
  const head = '585e46b097c80c91677da89ccaef3dc9ba83f575';
  const workflow = readFileSync(new URL('../workflows/marketplaces.yml', import.meta.url), 'utf8');
  const names = workflow.match(/  catalogs:\n    name: .*github\.event_name == 'workflow_dispatch' && '([^']+)' \|\| '([^']+)'/);
  const [, dispatch, push] = names || [null, 'catalogs', 'catalogs'];
  // The manual packaging run 50628465912 followed push run 50628405680 on the same SHA.
  const checks = [
    [156221456254, 'test'], [156221456509, 'inspector'], [156221456081, push], [156221645884, dispatch]
  ].map(([id, name]) => ({ id, name, app: { id: 15368 }, head_sha: head }));
  assert.deepEqual(latestChecks(checks, head).map(item => item.id),
    [156221456254, 156221456509, 156221456081]);
  assert.deepEqual([dispatch, push], ['Build release catalogs', 'catalogs']);
});

test('#65 has no qualifying checks and #76 lacks catalogs', () => {
  const head = 'a0b7e59e640f8982066b675c82d3fba2eb409717';
  const checks = [[155470363586, 'inspector'], [155470363328, 'test']].map(([id, name]) =>
    ({ id, name, app: { id: 15368 }, head_sha: head, conclusion: 'success' }));
  assert.equal(latestChecks([], '0ebdf7245a1b4751e09496b5b0bb93419131f9c7').filter(Boolean).length, 0);
  assert.equal(latestChecks(checks, head).filter(Boolean).length, 2);
});

test('closed #101 is ineligible even with a clean review', () => {
  const head = '12f3ee5a786e97e30d57298775eb9c4aca8de6ff';
  assert.equal(codexReview([completed(head)], head), 'clean');
  assert.equal(sameRevision({ state: 'closed' }, { head }), false);
});

test('the four external contributions need checks beyond ordinary CI', () => {
  for (const paths of [
    ['email/compose.js', 'email/local-actions.js', 'docs/tools.md'],
    ['messages/index.js', 'test/messages.test.js'],
    ['messages/index.js', 'messages/local-client.js', 'docs/troubleshooting.md']
  ]) assert.equal(changeClass(paths.map(filename => ({ filename }))), 'device');
  assert.equal(changeClass([{ filename: 'photos/library.js' }, { filename: 'auth/index.js' },
    { filename: 'package.json' }]), 'protected');
});

test('#103 records the actual checkout and follows the job’s check-run link', () => {
  const head = 'ec0c6334ab180a8c18b3c3c3a264938fbba7d146';
  const combined = 'd1ae3a0bcde2359dcfb78a4a6354089b27525684';
  const ok = { status: 'completed', conclusion: 'success' };
  const branch = 'maintainer/cloud-controls';
  const check = {
    ...ok, id: 161110141233, name: 'catalogs', app: { id: 15368 }, head_sha: head,
    url: 'https://api.github.com' + path + '/check-runs/161110141233',
    details_url: 'https://github.com/' + repo + '/actions/runs/52103640889/job/161110141233'
  };
  const job = { ...ok, id: 161110141233, name: 'catalogs', check_run_url: check.url, head_sha: head,
    run_id: 52103640889, run_attempt: 1, steps: [{ ...ok, name: 'Verified checkout ' + combined }] };
  const run = { ...ok, id: 52103640889, run_attempt: 1, head_sha: head, head_branch: branch,
    head_repository: { id: repoId }, repository: { id: repoId }, event: 'pull_request',
    workflow_id: 460621341, path: '.github/workflows/marketplaces.yml' };
  assert.deepEqual(jobReference(check), { run: run.id, job: job.id });
  assert.equal(acceptedJob(check, job, run, { head, combined, source: repoId, branch, event: 'pull_request' }), true);
});

test('server version discovery ignores the Daybook and plugin release channels', async () => {
  const list = async () => ['daybook-v1.3.0', 'plugins-v1.0.0', 'v3.4.0', 'v3.5.0'].map(tag_name => ({ tag_name }));
  assert.equal((await serverRelease({ list })).tag_name, 'v3.5.0');
});

test('the server, package, and desktop releases describe the same version', () => {
  const read = file => JSON.parse(readFileSync(file, 'utf8'));
  const version = read('package.json').version;
  checkServer(read('server.json'), version);
  assert.equal(read('manifest.json').version, version);
  assert.equal(versionOf('v3.5.0'), '3.5.0');
  assert.throws(() => versionOf('daybook-v1.3.0'), /Invalid release tag/);
});
