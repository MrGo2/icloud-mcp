// Build from a reviewed checkout or an extracted source archive, including pending pin updates.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';

const [, , out] = process.argv;
if (process.argv.length !== 3 || !isAbsolute(out)) {
  throw new Error('Usage: node .github/maintainer/daybook-dist.mjs ABSOLUTE_OUTPUT_DIRECTORY');
}
mkdirSync(out, { recursive: true });
assert.deepEqual(readdirSync(out), [], 'Output directory must be empty');

const skills = ['daily-briefing', 'inbox-triage', 'meeting-prep', 'review-reminders', 'waiting-for']
  .map(name => 'skills/' + name + '/SKILL.md');
const claude = 'plugins/daybook-by-mrgo2';
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const sha = data => createHash('sha256').update(data).digest('hex');
const version = json(claude + '/.claude-plugin/plugin.json').version;
// The npm release may lead the plugin release while the sync PR is pending.
const runtime = json('plugins/antigravity-icloud-mcp/plugin.json').version;
const exact = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
assert.match(version, exact);
assert.match(runtime, exact);
assert.deepEqual(json(claude + '/package.json').dependencies, { 'mcp-icloud': runtime });
const { packages } = json(claude + '/package-lock.json');
assert.deepEqual(packages[''].dependencies, { 'mcp-icloud': runtime });
const server = packages['node_modules/mcp-icloud'];
assert.equal(server.version, runtime);
assert.equal(server.resolved, `https://registry.npmjs.org/mcp-icloud/-/mcp-icloud-${runtime}.tgz`);
for (const [path, entry] of Object.entries(packages)) {
  if (!path) continue;
  assert.match(entry.resolved, /^https:\/\/registry\.npmjs\.org\//, path);
  assert.match(entry.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/, path);
}

// Share the catalog, permissions and cross-client checks with CI.
execFileSync(process.execPath, ['--test', 'test/marketplaces.test.js'], { stdio: 'inherit', env: { PATH: process.env.PATH } });

const stage = mkdtempSync(join(tmpdir(), 'daybook-dist-'));
const env = { PATH: process.env.PATH, TZ: 'UTC', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
const run = (cmd, ...args) => execFileSync(cmd, args, { cwd: stage, env });
const assets = new Map();

function archive(name, source, files, prefix = '') {
  // Stage only regular files from the release inventory, never an entire working directory.
  for (const file of files) {
    const path = join(source, file);
    for (let part = path; part !== '.'; part = dirname(part)) {
      assert(!lstatSync(part).isSymbolicLink(), 'Unexpected symlink: ' + part);
    }
    assert(lstatSync(path).isFile(), path);
    const data = readFileSync(path);
    assert(data.length, path);
    if (!file.endsWith('.png')) assert.doesNotMatch(data.toString(), /\/(Users|home)\/|file:\/\//, path);
    const target = join(stage, name, file);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data);
  }
  run('git', 'add', '-f', '--', name);
  const tree = run('git', 'write-tree').toString().trim() + ':' + name;
  const file = name + '.zip';
  const zip = run('git', 'archive', '--format=zip', '--mtime=2000-01-01T00:00:00Z',
    ...(prefix ? ['--prefix=' + prefix] : ['-0']), tree);
  writeFileSync(join(stage, file), zip);
  const entries = run('unzip', '-Z1', file).toString().trimEnd().split('\n');
  const expected = new Set();
  for (const path of files) {
    expected.add(prefix + path);
    for (let dir = dirname(prefix + path); dir !== '.'; dir = dirname(dir)) expected.add(dir + '/');
    assert.equal(sha(run('unzip', '-p', file, prefix + path)), sha(readFileSync(join(source, path))), path);
  }
  assert.deepEqual(entries.sort(), [...expected].sort());
  assets.set(file, zip);
  return { url: `https://github.com/MrGo2/icloud-mcp/releases/download/daybook-v${version}/${file}`, sha256: sha(zip) };
}

try {
  run('git', 'init', '-q', '--template=');
  const bundle = 'daybook-' + version;
  archive(bundle, claude, ['.claude-plugin/icon.png', '.claude-plugin/plugin.json', '.mcp.json',
    'LICENSE', 'README.md', 'package.json', 'package-lock.json', 'server.cjs', ...skills], bundle + '/');

  // Match .antigravity-plugin/package.cjs without requiring HEAD or a source .git directory.
  const plugins = ['daybook', 'daybook-skills', 'icloud-mcp'].map(name => {
    const id = 'antigravity-' + name;
    const source = 'plugins/' + id;
    const manifest = json(source + '/plugin.json');
    assert.equal(manifest.name, name);
    const { displayName, version, description, author } = manifest;
    const files = ['LICENSE', 'logo.svg', 'plugin.json'];
    if (name !== 'daybook-skills') files.push('mcp_config.json');
    if (name !== 'icloud-mcp') files.push(...skills);
    return { name, displayName, version, description, author, category: 'productivity',
      source: archive(id, source, files) };
  });
  const catalog = { name: 'icloud-mcp', plugins };
  assets.set('marketplace.json', Buffer.from(JSON.stringify(catalog, null, 2) + '\n'));
  const sums = [...assets.keys()].sort().map(file => sha(assets.get(file)) + '  ' + file + '\n').join('');
  assets.set('SHA256SUMS', Buffer.from(sums));
  for (const [file, data] of assets) writeFileSync(join(out, file), data, { flag: 'wx' });
} finally {
  rmSync(stage, { recursive: true, force: true });
}
