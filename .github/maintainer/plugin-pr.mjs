import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
  client, digest, event, isOwner, main, output, owner, ownerId, path, repo, repoId, report, requireThat, sha
} from './github.mjs';
import { auditRelease, versionOf } from './release.mjs';

const daybookRoot = 'plugins/daybook-by-mrgo2/';
const pin = daybookRoot + 'package.json';
const manifest = daybookRoot + '.claude-plugin/plugin.json';
const childEnv = { ...process.env };
delete childEnv.GH_TOKEN;
delete childEnv.MAINTAINER_TOKEN;
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', env: childEnv }).trimEnd();
const original = file => JSON.parse(git('show', 'HEAD:' + file));
function parts(version) {
  requireThat(typeof version === 'string', 'Expected a version string');
  return versionOf('v' + version).split('.').map(BigInt);
}

export function nextDaybook(current, target, daybook) {
  const before = parts(current);
  const after = parts(target);
  const [major, minor, patch] = parts(daybook);
  const change = before.findIndex((value, i) => value !== after[i]);
  if (change === -1) return daybook;
  requireThat(after[change] > before[change], 'Refusing a server downgrade');
  return [major, change < 2 ? minor + 1n : minor, change < 2 ? 0n : patch + 1n].join('.');
}

export function trustedRun(env, payload, publish) {
  requireThat(env.GITHUB_ACTIONS === 'true' && env.GITHUB_REPOSITORY === repo &&
    env.GITHUB_REPOSITORY_ID === String(repoId) && env.GITHUB_REF === main &&
    env.GITHUB_WORKFLOW_REF === repo + '/.github/workflows/plugin-sync.yml@' + main &&
    env.GITHUB_ACTOR_ID === String(ownerId) && env.GITHUB_TRIGGERING_ACTOR === owner &&
    isOwner(payload.repository.owner) && payload.repository.default_branch === 'main',
  'Expected the owner workflow on main');
  if (env.GITHUB_EVENT_NAME === 'workflow_dispatch') {
    requireThat(!publish || payload.inputs?.publish === 'true', 'Preview cannot publish');
    return;
  }
  const run = payload.workflow_run;
  requireThat(env.GITHUB_EVENT_NAME === 'workflow_run' && run?.name === 'Release' &&
    run.path === '.github/workflows/release.yml' && run.event === 'push' && run.conclusion === 'success' &&
    run.head_repository.id === repoId && run.head_repository.full_name === repo &&
    isOwner(run.actor) && isOwner(run.triggering_actor) && sha.test(run.head_sha),
  'Untrusted release run');
  versionOf(run.head_branch);
  return run;
}

async function source(api, run) {
  const base = git('rev-parse', 'HEAD');
  const [latest, branch] = await Promise.all([api(path + '/releases/latest'), api(path + '/git/ref/heads/main')]);
  const tag = latest.tag_name;
  const server = versionOf(tag);
  requireThat(branch.object.sha === base && isOwner(latest.author) && latest.published_at &&
    !latest.draft && !latest.prerelease && latest.assets.some(a =>
      a.name === 'icloud-mcp.mcpb' && a.state === 'uploaded' && a.size > 0) &&
    original('package.json').version === server, 'Expected latest owner release and current main');
  const ref = (await api(path + '/git/ref/tags/' + tag)).object;
  const commit = ref.type === 'tag' ? (await api(path + '/git/tags/' + ref.sha)).object : ref;
  requireThat(commit.type === 'commit' && sha.test(commit.sha) && latest.target_commitish === commit.sha &&
    (!run || (run.head_branch === tag && run.head_sha === commit.sha)), 'Release tag or SHA mismatch');
  if (base !== commit.sha) {
    const comparison = await api(path + '/compare/' + commit.sha + '...' + base);
    requireThat(comparison.status === 'ahead' && comparison.merge_base_commit.sha === commit.sha,
      'Release is not on main');
  }
  const current = original(pin).dependencies['mcp-icloud'];
  const daybook = nextDaybook(current, server, original(manifest).version);
  return { base, tag, server, current, daybook, commit: commit.sha, branch: 'automation/plugins-' + tag };
}

const allowed = new Set([
  'README.md', 'CHANGELOG.md', 'docs/daybook-status.md', 'docs/raycast-icloud.json',
  ...['antigravity', 'claude', 'codex', 'cursor', 'docker', 'raycast'].map(name => 'docs/marketplace-' + name + '.md'),
  ...['daybook-by-mrgo2', 'claude-icloud-mcp', 'codex-daybook', 'codex-icloud-mcp',
    'antigravity-daybook', 'antigravity-icloud-mcp'].flatMap(name =>
    ['README.md', 'plugin.json', '.claude-plugin/plugin.json', '.cursor-plugin/plugin.json',
      'mcp.json', '.mcp.json', 'mcp_config.json'].map(file => 'plugins/' + name + '/' + file)),
  pin, daybookRoot + 'package-lock.json'
]);

export function changes({ server, daybook }) {
  const status = git('status', '--porcelain=v1', '-z', '--untracked-files=all').split('\0').filter(Boolean);
  requireThat(status.every(line => line.startsWith(' M ') && allowed.has(line.slice(3))) &&
    !git('diff', '--summary') && JSON.parse(readFileSync(pin)).dependencies['mcp-icloud'] === server &&
    JSON.parse(readFileSync(manifest)).version === daybook, 'Unexpected generated changes or pins');
  git('diff', '--check');
  return status.map(line => {
    const file = line.slice(3);
    return { path: file, mode: '100644', type: 'blob', content: readFileSync(file, 'utf8') };
  });
}

async function available(api, branch) {
  const active = await api.list(path + '/pulls?state=open&base=main');
  if (active.some(pr => pr.head.repo?.id === repoId && pr.head.ref.startsWith('automation/plugins-v'))) {
    report('An open plugin proposal needs review first.');
    return false;
  }
  const pulls = await api.list(path + '/pulls?state=all&head=' + owner + ':' + branch);
  if (pulls.some(pr => pr.head.repo?.id === repoId && pr.head.ref === branch)) {
    report('Proposal already exists for ' + branch + '.');
    return false;
  }
  const refs = await api(path + '/git/matching-refs/heads/' + branch);
  requireThat(!refs.some(ref => ref.ref === 'refs/heads/' + branch), 'Existing branch. Inspect before retrying.');
  return true;
}

async function publish(api, plan, tree) {
  const writer = client(process.env.MAINTAINER_TOKEN);
  requireThat(isOwner(await writer('/user')), 'Expected MrGo2 publishing identity');
  const { base, branch, tag, daybook } = plan;
  const title = 'Sync plugins with iCloud MCP ' + tag + ' and Daybook ' + daybook;
  const parent = await api(path + '/git/commits/' + base);
  const snapshot = await writer(path + '/git/trees', 'POST', { base_tree: parent.tree.sha, tree });
  const commit = await writer(path + '/git/commits', 'POST', {
    message: title, tree: snapshot.sha, parents: [base]
  });
  requireThat((await api(path + '/git/ref/heads/main')).object.sha === base &&
    (await api(path + '/releases/latest')).tag_name === tag, 'Main or latest changed');
  await writer(path + '/git/refs', 'POST', { ref: 'refs/heads/' + branch, sha: commit.sha });
  const pr = await writer(path + '/pulls', 'POST', {
    base: 'main', head: branch, title,
    body: 'Generated from https://github.com/' + repo + '/releases/tag/' + tag +
      '. Review the pins, lockfile, documentation and marketplace checks before merging.'
  });
  requireThat(isOwner(pr.user) && pr.head.sha === commit.sha && pr.base.sha === base, 'Inspect the created PR');
  report('Opened ' + pr.html_url);
}

async function run(mode) {
  requireThat(['preview', 'publish'].includes(mode), 'Expected preview or publish');
  const writing = mode === 'publish';
  const trigger = process.env.GITHUB_ACTIONS || writing ? trustedRun(process.env, event(), writing) : undefined;
  const api = client(process.env.GH_TOKEN);
  const plan = await source(api, trigger);
  const { tag, current, server, daybook, branch } = plan;
  if (!writing) {
    requireThat(!process.env.MAINTAINER_TOKEN && !git('status', '--porcelain'), 'Expected a clean preview');
    await auditRelease(tag);
    if (server === current) return report('Already synchronized with ' + tag + '.');
    if (!await available(api, branch)) return;
    for (const script of ['plugin-sync', 'plugin-docs']) {
      execFileSync(process.execPath, ['.github/maintainer/' + script + '.mjs', server, daybook],
        { stdio: 'inherit', env: childEnv });
    }
  }
  const tree = changes(plan);
  requireThat(tree.length && current !== server, 'Missing release changes');
  const proposal = digest([plan, tree]);
  if (!writing) {
    report('Preview ' + tag + ' · Daybook ' + daybook + ' · ' + tree.length + ' files.');
    console.log(git('diff', '--stat'));
    if (process.env.EXPECTED_PROPOSAL) {
      requireThat(proposal === process.env.EXPECTED_PROPOSAL, 'Preview changed. Run again from main.');
    }
    if (process.env.GITHUB_OUTPUT) output('proposal', proposal);
    return;
  }
  requireThat(proposal === process.env.EXPECTED_PROPOSAL, 'Proposal changed since preview');
  if (await available(api, branch)) await publish(api, plan, tree);
}

if (import.meta.main) await run(process.argv[2] ?? 'preview');
