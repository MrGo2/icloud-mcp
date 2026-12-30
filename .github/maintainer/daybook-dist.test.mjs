import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const build = out => execFileSync(process.execPath, ['.github/maintainer/daybook-dist.mjs', out],
  { stdio: 'pipe' });
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const version = json('plugins/daybook-by-mrgo2/.claude-plugin/plugin.json').version;
const bundle = 'daybook-' + version;
const editions = ['daybook', 'daybook-skills', 'icloud-mcp'];
const skills = ['daily-briefing', 'inbox-triage', 'meeting-prep', 'review-reminders', 'waiting-for'];
const hash = data => createHash('sha256').update(data).digest('hex');

function temporary(t) {
  const dir = mkdtempSync(join(tmpdir(), 'daybook-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('builds the six release assets reproducibly and refuses to overwrite them', t => {
  const out = temporary(t);
  const other = temporary(t);
  assert.throws(() => build('.'), /ABSOLUTE_OUTPUT_DIRECTORY/);
  build(out);
  assert.throws(() => build(out), /must be empty/);
  build(other);
  const files = [...editions.map(name => 'antigravity-' + name + '.zip'), bundle + '.zip', 'marketplace.json'].sort();
  assert.deepEqual(readdirSync(out).sort(), ['SHA256SUMS', ...files]);
  const read = file => readFileSync(join(out, file));
  const sums = files.map(file => hash(read(file)) + '  ' + file + '\n').join('');
  assert.equal(read('SHA256SUMS').toString(), sums);
  assert.equal(readFileSync(join(other, 'SHA256SUMS'), 'utf8'), sums);
  const catalog = json(join(out, 'marketplace.json'));
  assert.equal(catalog.name, 'icloud-mcp');
  assert.deepEqual(catalog.plugins.map(plugin => plugin.name), editions);
  for (const { name, source } of catalog.plugins) {
    const file = 'antigravity-' + name + '.zip';
    assert.equal(source.url, `https://github.com/MrGo2/icloud-mcp/releases/download/daybook-v${version}/${file}`);
    assert.equal(source.sha256, hash(read(file)));
  }

  for (const file of files.filter(file => file.endsWith('.zip'))) {
    const paths = execFileSync('unzip', ['-Z1', join(out, file)], { encoding: 'utf8' })
      .trimEnd().split('\n').filter(path => !path.endsWith('/'));
    const claude = file === bundle + '.zip';
    const expected = claude ? ['.claude-plugin/icon.png', '.claude-plugin/plugin.json', '.mcp.json',
      'LICENSE', 'README.md', 'package.json', 'package-lock.json', 'server.cjs'] : ['LICENSE', 'logo.svg', 'plugin.json'];
    if (!claude && file !== 'antigravity-daybook-skills.zip') expected.push('mcp_config.json');
    if (file !== 'antigravity-icloud-mcp.zip') expected.push(...skills.map(name => 'skills/' + name + '/SKILL.md'));
    assert.deepEqual(paths.sort(), expected.map(path => claude ? bundle + '/' + path : path).sort());
  }
});

test('extracted macOS bundle enforces read-only mode against inherited settings', {
  skip: process.env.DAYBOOK_DIST_RUNTIME !== '1' || process.platform !== 'darwin'
}, t => {
  const out = temporary(t);
  build(out);
  execFileSync('unzip', ['-q', bundle + '.zip'], { cwd: out });
  const cwd = join(out, bundle);
  const runtime = json(join(cwd, 'package.json')).dependencies['mcp-icloud'];
  const digest = execFileSync('npm', ['view', 'mcp-icloud@' + runtime, 'dist.integrity',
    '--registry=https://registry.npmjs.org'], { cwd, encoding: 'utf8' }).trim();
  assert.equal(json(join(cwd, 'package-lock.json')).packages['node_modules/mcp-icloud'].integrity, digest);
  execFileSync('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd });
  const input = [
    { id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {},
      clientInfo: { name: 'daybook-dist', version: '1' } } },
    { method: 'notifications/initialized' },
    { id: 2, method: 'tools/list', params: {} }
  ].map(call => JSON.stringify({ jsonrpc: '2.0', ...call }) + '\n').join('');

  function list(entry, overrides) {
    const env = { PATH: process.env.PATH, HOME: out, USE_LOCAL_MODE: 'false', READ_ONLY: 'false',
      ICLOUD_PHOTOS_ENABLED: 'true', ICLOUD_DRIVE_ENABLED: 'true', ICLOUD_DRIVE_READ_TEXT: 'true', ...overrides };
    const replies = execFileSync(process.execPath, [entry], { cwd, env, input, timeout: 30000, encoding: 'utf8' })
      .trim().split('\n').map(line => JSON.parse(line));
    assert.equal(replies.find(reply => reply.id === 1).result.serverInfo.version, runtime);
    const { tools, nextCursor } = replies.find(reply => reply.id === 2).result;
    assert(!nextCursor);
    return tools;
  }
  const names = tools => tools.map(tool => tool.name).sort();
  const entry = 'node_modules/mcp-icloud/index.js';
  const config = file => JSON.parse(execFileSync('unzip', ['-p', join(out, 'antigravity-' + file + '.zip'),
    'mcp_config.json'])).mcpServers;
  const full = list(entry, config('icloud-mcp').icloud.env);
  const limited = list('server.cjs');
  assert.equal(full.length, 66);
  assert.equal(limited.length, 37);
  assert.deepEqual(names(limited), names(full.filter(tool => tool.name === 'set-mode' || tool.annotations?.readOnlyHint === true)));
  assert.deepEqual(names(list(entry, config('daybook').daybook.env)), names(limited));
});
