import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { matchesProposal, proposalBody, render, updateRuntime, validateLinks, validateCounts } from './readme.mjs';
import { owner, ownerId, propose, recoverable, repo, repoId, trusted } from './github.mjs';
import { changeClass, onlyReviewRunning, readyToMerge } from './pulls.mjs';

const readme = readFileSync('README.md', 'utf8');

test('#110 cannot wait for its own review check to finish', async () => {
  // At 23:08:30 UTC only claude-review was still running. It finished three seconds later.
  const head = 'f73d55ea4f09c7e37149f574936de584c3316314';
  const run = 52185502185;
  const job = 'claude-review';
  const active = {
    name: job, id: 161372717970, app: { id: 15368 }, head_sha: head, status: 'in_progress',
    details_url: 'https://github.com/MrGo2/icloud-mcp/actions/runs/52185502185/job/161372717970'
  };
  const done = [
    ['test', 161372721718], ['inspector', 161372721247], ['catalogs', 161372721434],
    ['board', 161372718353], ['readme', 161373845770]
  ].map(([name, id]) => ({
    name, id, app: { id: 15368 }, head_sha: head, status: 'completed',
    conclusion: name === 'readme' ? 'skipped' : 'success'
  }));
  const status = { total_count: 0, state: 'pending' };
  const checks = [active, ...done];
  assert.ok(onlyReviewRunning(checks, status, head, run, job));
  assert.ok(!onlyReviewRunning(done, status, head, run, job));
  assert.ok(!onlyReviewRunning(checks, status, head, 52185973997, job));
  assert.ok(!onlyReviewRunning(checks, status, head, run, 'decision'));
  // Before the test job completed, the same review was not enough.
  const runningTest = { ...done[0], status: 'in_progress', conclusion: null };
  assert.ok(!onlyReviewRunning([active, runningTest, ...done.slice(1)], status, head, run, job));

  const base = '8af8047f1591baa2ecb33ed9d6a9edfa106c6ab6';
  const expected = { base, head, combined: '9766722584a45d8d01ad27a00a07886990fac5ae' };
  const user = { login: owner, id: ownerId, type: 'User' };
  const pr = {
    state: 'open', draft: false, mergeable: true, mergeable_state: 'unstable', user, commits: 1, changed_files: 1,
    base: { ref: 'main', repo: { id: repoId }, sha: base },
    head: { ref: 'maintainer/readme-' + base, repo: { id: repoId }, sha: head },
    title: 'Sync README with the tested packages', body: proposalBody(base, head), merge_commit_sha: expected.combined
  };
  const env = {
    GITHUB_EVENT_NAME: 'pull_request_target', GITHUB_ACTOR_ID: String(ownerId), GITHUB_TRIGGERING_ACTOR: owner,
    GITHUB_JOB: job, GITHUB_RUN_ID: String(run)
  };
  const source = {
    sha: head, author: user, parents: [{ sha: base }],
    commit: { message: 'Refresh README from the tested server and plugin catalogs' },
    files: [{ filename: 'README.md', status: 'modified' }]
  };
  const api = async url => url.endsWith('/status') ? status : source;
  api.list = async () => checks;
  assert.ok(await readyToMerge(api, pr, expected, env));
  assert.ok(!await readyToMerge(api, pr, expected, { ...env, GITHUB_RUN_ID: '52185973997' }));
  assert.ok(!await readyToMerge(api, pr, { ...expected, head: base }, env));

  // The actual owner decision from the resume ran against main, not the PR head.
  const decision = {
    ...active, name: 'decision', id: 161374605594, head_sha: base,
    details_url: 'https://github.com/MrGo2/icloud-mcp/actions/runs/52185973997/job/161374605594'
  };
  assert.ok(onlyReviewRunning([decision], status, base, 52185973997, 'decision'));
  assert.ok(!onlyReviewRunning([decision], status, head, 52185973997, 'decision'));
});
// Recorded from the 3.6.0 package and the Daybook 1.3.0 installation on macOS.
// Newer counts are measured in the isolated CI job, including the installed plugin.
const counts = {
  auth: 3, email: 13, calendar: 20, contacts: 9, reminders: 7, notes: 5, messages: 5, safari: 4,
  photos: 3, drive: 5, total: 66, readOnly: 37, plugin: 66, daybook: 37
};

test('synchronizing the repository twice preserves the hand-written guide', () => {
  const result = render(readme, counts);
  assert.equal(render(result, counts), result);
  assert.ok(result.includes(readme.slice(readme.indexOf('### Try these prompts'), readme.indexOf('## Installation'))));
  assert.equal(changeClass([{ filename: 'README.md' }]), 'docs');
  assert.match(result, /66 tools by default/);
  assert.match(result, /37 in read-only mode/);
  assert.match(result, /3 optional Photos tools/);
  assert.match(result, /mcp-icloud@latest/);
  assert.match(result, /mcp-icloud@2\.5\.0/);
});

test('the plugin guide uses the published dependency independently of the source version', () => {
  const result = render(readme, counts);
  const pkg = JSON.parse(readFileSync('plugins/daybook-by-mrgo2/package.json'));
  const server = pkg.dependencies['mcp-icloud'];
  const daybook = JSON.parse(readFileSync('plugins/daybook-by-mrgo2/.claude-plugin/plugin.json')).version;
  assert.ok(result.includes('Daybook ' + daybook + ' and the full server plugin pin [iCloud MCP ' + server + ']'));
  assert.ok(result.includes('/releases/tag/v' + server + ')'));
  const chatgpt = JSON.parse(readFileSync('plugins/daybook-chatgpt/plugin.json')).version;
  assert.ok(result.includes('/releases/download/daybook-v' + chatgpt + '/daybook-chatgpt-' + chatgpt + '.zip'));
});

test('the relative Photos link from the release review works outside the checkout', () => {
  const before = '[three read-only tools](docs/tools.md#photos-optional-local-only)';
  assert.equal(validateLinks(before),
    '[three read-only tools](https://github.com/MrGo2/icloud-mcp/blob/main/docs/tools.md#photos-optional-local-only)');
  assert.equal(validateLinks(validateLinks(readme)), validateLinks(readme));
});

test('incomplete measurements and missing sections never replace the guide', () => {
  const { photos, ...beforePhotos } = counts;
  assert.throws(() => validateCounts(beforePhotos));
  assert.throws(() => render(readme.slice(readme.indexOf('## Installation')), counts));
});

test('the 3.4.0 plugins before #93 had different totals from the current source', () => {
  const previous = render(readme, { ...counts, plugin: 65, daybook: 36 });
  assert.match(previous, /Five planning skills and 36 tools/);
  assert.match(previous, /The full server with 65 tools/);
  assert.match(previous, /66 tools by default/);
  assert.equal(render(previous, counts), render(readme, counts));
});

test('the 2.5.0 runtime never changes the plugin requirement or the 3.0 upgrade notes', () => {
  const earlier = updateRuntime(readme, { node: '20', pluginNode: '24' });
  assert.match(earlier, /On a Mac with Node\.js 20 or newer/);
  assert.match(earlier, /The server editions require Node\.js 24 or newer/);
  assert.match(earlier, /Node\.js 24 or newer is required.*as in version 3\.0/);
});

test('the macOS job can pass numbers to the main publisher but no PR job gets its credential', () => {
  const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
  const [unprivileged, publish] = workflow.split('\n  readme:\n');
  assert.doesNotMatch(unprivileged, /MAINTAINER_TOKEN|icloud-publisher/);
  assert.match(publish, /needs: \[test, inspector\]/);
  assert.match(publish, /github\.event_name == 'push'/);
  assert.match(publish, /github\.ref == 'refs\/heads\/main'/);
  assert.match(publish, /github\.actor_id == '145497268'/);
  assert.match(publish, /github\.triggering_actor == 'MrGo2'/);
  assert.match(publish, /needs\.test\.outputs\.changed == 'true'/);
  assert.match(publish, /name: icloud-publisher/);
  assert.match(publish, /deployment: false/);
  assert.doesNotMatch(publish, /npm install|npm ci|readme-measure|github\.event\.pull_request/);
});

test('the README publisher requires the owner on the original push and every rerun', () => {
  const env = process.env;
  try {
    process.env = {
      GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: repo, GITHUB_REPOSITORY_ID: String(repoId),
      GITHUB_SHA: '70a9b7f305d73442506a3452ac1c5fb413aa1216', GITHUB_EVENT_NAME: 'push',
      GITHUB_REF: 'refs/heads/main', GITHUB_WORKFLOW_REF: repo + '/.github/workflows/ci.yml@refs/heads/main',
      GITHUB_ACTOR_ID: '41898282', GITHUB_TRIGGERING_ACTOR: owner
    };
    assert.throws(() => trusted({ readme: true }), /Owner access required/);
    process.env.GITHUB_ACTOR_ID = String(ownerId);
    process.env.GITHUB_TRIGGERING_ACTOR = 'github-actions[bot]';
    assert.throws(() => trusted({ readme: true }), /Owner access required/);
  } finally {
    process.env = env;
  }
});

test('the release proposal for #106 is already present, so a replay cannot write', async () => {
  const api = Object.assign(endpoint => assert.fail('Unexpected request ' + endpoint), {
    list: async endpoint => {
      assert.equal(endpoint, '/repos/MrGo2/icloud-mcp/pulls?state=all&head=MrGo2:release/3.6.0');
      return [{ number: 106, state: 'closed', merged_at: '2026-12-27T22:27:04Z' }];
    }
  });
  await propose(api, { head: 'release/3.6.0', fresh: assert.fail });
});

test('only an exact owner tree can be recovered after creating a branch (#106)', () => {
  const parent = '9c5805bc6671749685fc03dd22aa46ad04a7a151';
  const merge = '70a9b7f305d73442506a3452ac1c5fb413aa1216';
  const tree = 'db890f5c4f4b6c951168ce3e6db910a85c3d653b';
  const user = { login: owner, id: ownerId, type: 'User' };
  const commit = { author: user, commit: { tree: { sha: tree } }, parents: [{ sha: parent }] };
  assert.ok(recoverable(commit, parent, tree));
  assert.equal(recoverable(commit, merge, tree), false);
  assert.equal(recoverable(commit, parent, '5ce044ab13a0fba1736fb37f3705f578d3417c73'), false);
  const repo = { id: repoId };
  const release = {
    state: 'open', draft: false, user, title: 'Prepare iCloud MCP 3.6.0',
    base: { ref: 'main', repo }, head: { ref: 'release/3.6.0', repo }
  };
  assert.equal(matchesProposal(release, parent), false);
  assert.equal(matchesProposal(release, merge), false);
});

test('a later owner commit on #107 cannot stand in for the original generated revision', () => {
  const base = '70a9b7f305d73442506a3452ac1c5fb413aa1216';
  const original = '69bfd416e1ada76e9f4c2367e3fee0c26a8056f1';
  const updated = 'a827603d93f1f95c15d1130ab828dfaf83c4854f';
  const repo = { id: repoId };
  // Replay the two observed heads through the README proposal format.
  const pr = {
    state: 'open', draft: false, user: { login: owner, id: ownerId, type: 'User' },
    base: { ref: 'main', repo }, head: { ref: 'maintainer/readme-' + base, repo, sha: original },
    title: 'Sync README with the tested packages', body: proposalBody(base, original)
  };
  assert.ok(matchesProposal(pr, base));
  assert.equal(matchesProposal({ ...pr, head: { ...pr.head, sha: updated } }, base), false);
  assert.equal(matchesProposal(pr, updated), false);
});
