import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  client, confirm, isOwner, number, output, path, publisher, repo, report, requireThat, sha, trusted
} from './github.mjs';
import { mainChecks } from './checks.mjs';

const pkg = 'mcp-icloud';
const server = 'io.github.MrGo2/icloud-mcp';
const asset = 'icloud-mcp.mcpb';
const hash = (bytes, algorithm = 'sha256', encoding = 'hex') =>
  createHash(algorithm).update(bytes).digest(encoding);
const json = file => JSON.parse(readFileSync(file, 'utf8'));

export function versionOf(tag) {
  requireThat(/^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(tag), 'Invalid release tag');
  return tag.slice(1);
}

export function checkServer(item, version) {
  const dist = item?.packages?.[0];
  requireThat(item?.name === server && item.version === version && item.packages.length === 1 &&
    dist?.identifier === pkg && dist.version === version && dist.registryType === 'npm' &&
    dist.registryBaseUrl === 'https://registry.npmjs.org', 'MCP record does not match the release');
}

export function checkFiles(version) {
  const p = json('package.json');
  const manifest = json('manifest.json');
  requireThat(p.name === pkg && p.mcpName === server && p.version === version &&
    p.contentPolicy?.class === 'dual-use' && manifest.name === pkg && manifest.version === version &&
    manifest.server.entry_point === p.main, 'Package and bundle descriptors disagree');
  checkServer(json('server.json'), version);
  const changelog = readFileSync('CHANGELOG.md', 'utf8');
  requireThat(changelog.includes('## [' + version + '](https://github.com/' + repo +
    '/releases/tag/v' + version + ')'), 'Missing versioned changelog');
  const [pack] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--ignore-scripts', '--json'],
    { encoding: 'utf8' }));
  const files = pack.files.map(f => f.path);
  requireThat(files.includes('index.js') && files.includes('package.json') && files.includes('CHANGELOG.md') &&
    files.every(f => !/(^|\/)(?:\.|test\/|docs\/|node_modules\/)|\.(?:tgz|mcpb|pem|key)$/i.test(f)),
  'Unexpected npm contents');
  report('Validated manifests, changelog and ' + files.length + ' npm files for v' + version + '.');
}

async function metadata(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(20000), redirect: 'error' });
  if (response.status === 404) return null;
  requireThat(response.ok, 'Registry read failed. HTTP ' + response.status);
  return response.json();
}

// Only retry the archive GET after the registry lists the exact version.
// A cached 404 for a published tarball must never authorize another submission.
export async function waitForNpmArchive(request, pause = delay) {
  for (let attempt = 0; ; attempt++) {
    const response = await request();
    if (response.status !== 404) return response;
    await response.body?.cancel();
    requireThat(attempt < 12, 'Published npm archive unavailable after six minutes');
    await pause(30000);
  }
}

async function download(url, limit, { npm = false } = {}) {
  const request = () => fetch(url, { signal: AbortSignal.timeout(60000) });
  const response = npm ? await waitForNpmArchive(request) : await request();
  requireThat(response.ok && Number(response.headers.get('content-length')) <= limit, 'Download failed');
  const bytes = Buffer.from(await response.arrayBuffer());
  requireThat(bytes.length > 0 && bytes.length <= limit, 'Unexpected artifact size');
  return bytes;
}

export function verifyPackage(record, version, commit, bytes) {
  requireThat(record.name === pkg && record.version === version && sha.test(commit) &&
    record.gitHead === commit && record.contentPolicy?.class === 'dual-use',
  'npm version or gitHead mismatch');
  requireThat('sha512-' + hash(bytes, 'sha512', 'base64') === record.dist.integrity, 'npm integrity mismatch');
}

export async function npmPublished(version, commit) {
  const record = await metadata('https://registry.npmjs.org/' + pkg + '/' + version);
  if (!record) return false;
  const url = 'https://registry.npmjs.org/' + pkg + '/-/' + pkg + '-' + version + '.tgz';
  requireThat(record.dist?.tarball === url, 'Unexpected package URL');
  const bytes = await download(url, 20 * 1024 * 1024, { npm: true });
  verifyPackage(record, version, commit, bytes);
  return true;
}

export async function mcpPublished(version) {
  const record = await metadata('https://registry.modelcontextprotocol.io/v0.1/servers/' +
    encodeURIComponent(server) + '/versions/' + version);
  if (!record) return false;
  checkServer(record.server, version);
  requireThat(record._meta?.['io.modelcontextprotocol.registry/official']?.status === 'active',
    'MCP listing is not active');
  return true;
}

async function tagCommit(api, tag) {
  const ref = await api(path + '/git/ref/tags/' + tag);
  const value = ref.object.type === 'tag' ? (await api(path + '/git/tags/' + ref.object.sha)).object : ref.object;
  requireThat(value.type === 'commit' && sha.test(value.sha), 'Invalid release reference');
  return value.sha;
}

async function checkSource(api, tag) {
  const commit = await tagCommit(api, tag);
  requireThat(commit === process.env.GITHUB_SHA, 'Release tag moved');
  const base = (await api(path + '/git/ref/heads/main')).object.sha;
  if (base !== commit) {
    const compare = await api(path + '/compare/' + commit + '...' + base);
    requireThat(compare.status === 'ahead' && compare.merge_base_commit.sha === commit, 'Tag is not on main');
  }
  for (const id of new Set([base, commit])) {
    requireThat(await mainChecks(api, id) === 'passed', 'Missing green main checks. Distribution held.');
  }
  return commit;
}

export async function stage() {
  trusted({ release: true });
  const api = client(process.env.GH_TOKEN);
  const tag = process.env.GITHUB_REF_NAME;
  const version = versionOf(tag);
  checkFiles(version);
  const commit = await checkSource(api, tag);
  if (await npmPublished(version, commit)) {
    report('Exact npm distribution already available. Staging skipped.');
    return;
  }
  // An unpublished version can still be awaiting 2FA. Never restage after an uncertain submission.
  for (let i = 1; i < number(process.env.GITHUB_RUN_ATTEMPT); i++) {
    const jobs = await api.list(path + '/actions/runs/' + number(process.env.GITHUB_RUN_ID) +
      '/attempts/' + i + '/jobs', 'jobs');
    requireThat(!jobs.some(job => job.steps?.some(step => step.name === 'Stage on npm' &&
      step.conclusion !== 'skipped')), 'Check Staged Packages on npm before retrying a submission.');
  }
  output('stage', 'true');
}

export async function waitForApproval() {
  trusted({ release: true });
  const tag = process.env.GITHUB_REF_NAME;
  const version = versionOf(tag);
  const api = client(process.env.GH_TOKEN);
  while (!await npmPublished(version, process.env.GITHUB_SHA)) await delay(30000);
  await checkSource(api, tag);
  report('npm download, gitHead and SHA-512 verified.');
  output('register', !await mcpPublished(version));
}

export function verifyBundle(file, version) {
  const unzip = (...args) => execFileSync('unzip', args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  unzip('-tqq', file);
  const files = unzip('-Z1', file).trim().split('\n');
  requireThat(files.includes('index.js') && files.filter(f => f === 'manifest.json').length === 1 &&
    files.some(f => f.startsWith('node_modules/')) && files.every(f =>
      !/^(?:\/|\.github\/|\.git\/|\.claude\/|\.npmrc|test\/|docs\/|\.env$|\.env\.(?!example$))|(?:^|\/)\.\.\//.test(f)),
  'Unexpected MCPB content');
  for (const name of ['manifest.json', 'package.json']) {
    const item = JSON.parse(unzip('-p', file, name));
    requireThat(item.name === pkg && item.version === version, 'MCPB descriptor mismatch');
  }
  return hash(readFileSync(file));
}

export async function bundle() {
  trusted({ release: true });
  const version = versionOf(process.env.GITHUB_REF_NAME);
  const digest = verifyBundle(join(process.env.RUNNER_TEMP, asset), version);
  for (let i = 0; i < 10; i++) {
    if (await mcpPublished(version)) {
      output('bundle', digest);
      report('MCP record and bundle verified for v' + version + '.');
      return;
    }
    await delay(15000);
  }
  throw new Error('Pending MCP registry confirmation. Retry only after checking the registry.');
}

async function publicAsset(api, tag, digest) {
  const release = await api(path + '/releases/tags/' + tag);
  const attachments = release.assets.filter(a => a.name === asset && a.state === 'uploaded');
  const url = 'https://github.com/' + repo + '/releases/download/' + tag + '/' + asset;
  requireThat(!release.draft && !release.prerelease && release.tag_name === tag && attachments.length === 1 &&
    attachments[0].browser_download_url === url, 'Unconfirmed public release');
  const bytes = await download(url, 100 * 1024 * 1024);
  const actual = hash(bytes);
  requireThat(attachments[0].digest === 'sha256:' + actual && (!digest || digest === actual),
    'Public bundle integrity mismatch');
  return release;
}

export async function auditRelease(tag) {
  const api = client(process.env.GH_TOKEN);
  const version = versionOf(tag);
  const commit = await tagCommit(api, tag);
  const [npm, mcp, release] = await Promise.all([
    npmPublished(version, commit), mcpPublished(version), publicAsset(api, tag)
  ]);
  requireThat(npm && mcp, 'Incomplete distribution');
  report('Read-only audit ' + tag + ' · npm SHA-512 and gitHead, MCP and public MCPB SHA-256 confirmed. ' +
    (isOwner(release.author) ? 'Owner publication.' : 'Historical service publication preserved.'));
}

export async function publishRelease() {
  const api = await publisher({ release: true });
  const read = client(process.env.GH_TOKEN);
  const tag = process.env.GITHUB_REF_NAME;
  const version = versionOf(tag);
  const commit = await checkSource(read, tag);
  requireThat(await npmPublished(version, commit) && await mcpPublished(version), 'Distribution incomplete');
  const file = join(process.env.RUNNER_TEMP, asset);
  const digest = verifyBundle(file, version);
  requireThat(digest === process.env.BUNDLE_SHA, 'Transferred artifact mismatch');
  const find = async () => {
    const releases = (await api.list(path + '/releases')).filter(r => r.tag_name === tag);
    requireThat(releases.length <= 1, 'Multiple releases for this tag');
    return releases[0];
  };
  let release = await find();
  if (!release) {
    release = await confirm(() => api(path + '/releases', 'POST',
      { tag_name: tag, target_commitish: commit, name: tag, draft: true, generate_release_notes: true }),
    find, Boolean);
  }
  requireThat(isOwner(release.author) && !release.prerelease, 'Unexpected release identity or channel');
  const endpoint = path + '/releases/' + number(release.id);
  if (release.draft) {
    const attached = r => r.assets.some(a => a.name === asset);
    if (!attached(release)) {
      const upload = 'https://uploads.github.com' + endpoint + '/assets?name=' + asset;
      release = await confirm(() => api(upload, 'POST', readFileSync(file)), () => api(endpoint), attached);
    }
    requireThat(release.assets.some(a => a.name === asset && a.state === 'uploaded' &&
      a.digest === 'sha256:' + digest), 'Draft asset mismatch. Keep the release private.');
    await checkSource(read, tag);
    await confirm(() => api(endpoint, 'PATCH', { draft: false }), () => api(endpoint), r => !r.draft);
  }
  requireThat(isOwner((await publicAsset(read, tag, digest)).author), 'Unexpected public author');
  report('Verified https://github.com/' + repo + '/releases/tag/' + tag);
}
