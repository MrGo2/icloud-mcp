// Run from the repository root with Node 24. Only the bundled runtime needs npm.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const daybook = 'plugins/daybook-by-mrgo2';
const pkg = daybook + '/package.json';
const lock = daybook + '/package-lock.json';
const read = path => readFileSync(path, 'utf8');
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function pinFiles(args) {
  if (args.length !== 2 || !args.every(v => stable.test(v) && v.split('.').every(n => Number.isSafeInteger(+n)))) {
    throw new Error('Usage: node .github/maintainer/plugin-sync.mjs SERVER DAYBOOK (exact stable versions)');
  }
  const [server, edition] = args;
  const files = new Map();

  // Replace only the selected JSON string and verify the resulting structure.
  function pin(path, key, version) {
    const source = read(path);
    const data = JSON.parse(source);
    const match = key === 'args' ? /"mcp-icloud@\d+\.\d+\.\d+"/g
      : new RegExp('"' + key + '"\\s*:\\s*"\\d+\\.\\d+\\.\\d+"', 'g');
    assert.equal(source.match(match)?.length, 1, path);
    if (key === 'args') {
      const servers = Object.values(data.mcpServers);
      assert.equal(servers.length, 1, path);
      assert.equal(servers[0].command, 'npx', path);
      servers[0].args = ['-y', 'mcp-icloud@' + version];
    } else if (key === 'version') data.version = version;
    else data.dependencies[key] = version;
    const updated = source.replace(match, part => part.replace(/\d+\.\d+\.\d+/, version));
    assert.deepEqual(JSON.parse(updated), data, path);
    files.set(path, updated);
  }

  pin(pkg, 'mcp-icloud', server);
  pin(daybook + '/.claude-plugin/plugin.json', 'version', edition);
  pin('plugins/claude-icloud-mcp/.claude-plugin/plugin.json', 'version', server);
  pin('plugins/claude-icloud-mcp/.mcp.json', 'args', server);
  for (const [name, version] of [['icloud-mcp', server], ['daybook', edition]]) {
    pin('plugins/antigravity-' + name + '/plugin.json', 'version', version);
    pin('plugins/antigravity-' + name + '/mcp_config.json', 'args', server);
    const codex = 'plugins/codex-' + name;
    pin(codex + '/plugin.json', 'version', version);
    pin(codex + '/.cursor-plugin/plugin.json', 'version', version);
    pin(codex + '/mcp.json', 'args', server);
  }
  pin('docs/raycast-icloud.json', 'args', server);
  return files;
}

export function validateLock({ packages }, server, digest) {
  const runtime = packages['node_modules/mcp-icloud'];
  assert.equal(packages[''].dependencies['mcp-icloud'], server);
  assert.equal(runtime.version, server);
  assert.equal(runtime.resolved, 'https://registry.npmjs.org/mcp-icloud/-/mcp-icloud-' + server + '.tgz');
  assert.match(digest, /^sha512-[A-Za-z0-9+/]{86}==$/);
  assert.equal(runtime.integrity, digest);
}

function sync(args) {
  const files = pinFiles(args);
  const [server] = args;
  // Resolve against the existing lock in isolation before changing any tracked file.
  const cwd = mkdtempSync(join(tmpdir(), 'daybook-lock-'));
  try {
    const npm = (...params) => execFileSync('npm', [...params, '--ignore-scripts',
      '--registry=https://registry.npmjs.org'], { cwd, encoding: 'utf8' });
    writeFileSync(join(cwd, 'package.json'), files.get(pkg));
    writeFileSync(join(cwd, 'package-lock.json'), read(lock));
    if (JSON.parse(read(lock)).packages['node_modules/mcp-icloud'].version !== server) {
      npm('install', '--package-lock-only', '--no-audit', '--no-fund');
    }
    const updated = read(join(cwd, 'package-lock.json'));
    const digest = npm('view', 'mcp-icloud@' + server, 'dist.integrity').trim();
    validateLock(JSON.parse(updated), server, digest);
    files.set(lock, updated);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
  for (const [path, content] of files) {
    if (read(path) !== content) writeFileSync(path, content);
  }
}

if (import.meta.main) sync(process.argv.slice(2));
