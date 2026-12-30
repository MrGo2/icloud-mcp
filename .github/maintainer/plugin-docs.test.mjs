import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';

const plugin = 'plugins/daybook-by-mrgo2/';
const files = [
  'README.md', 'CHANGELOG.md', 'docs/daybook-status.md',
  ...['antigravity', 'claude', 'codex', 'cursor', 'raycast'].map(name => 'docs/marketplace-' + name + '.md'),
  'plugins/codex-daybook/README.md', 'plugins/codex-icloud-mcp/README.md', plugin + 'README.md',
  plugin + 'package.json', plugin + '.claude-plugin/plugin.json'
];
const read = file => readFileSync(file, 'utf8');
const server = JSON.parse(read(plugin + 'package.json')).dependencies['mcp-icloud'];
const daybook = JSON.parse(read(plugin + '.claude-plugin/plugin.json')).version;

function checkout(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'plugin-docs-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const write = (file, text) => writeFileSync(join(cwd, file), text);
  for (const file of files) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    write(file, read(file));
  }
  const run = (...args) => execFileSync(process.execPath,
    [resolve('.github/maintainer/plugin-docs.mjs'), ...args], { cwd, stdio: 'pipe' });
  return { write, run, snapshot: () => files.map(file => read(join(cwd, file))) };
}

test('the checked-in documentation is already synchronized', t => {
  const { snapshot, run } = checkout(t);
  run(server, daybook);
  assert.deepEqual(snapshot(), files.map(read));
});

for (const refreshed of [false, true]) {
  test('upgrade from Daybook 1.4.0 with ' + (refreshed ? 'a refreshed' : 'an old') + ' README', t => {
    const { write, run, snapshot } = checkout(t);
    const history = read('CHANGELOG.md').split('## [Daybook 1.4.0]')[1];
    assert.ok(history);
    const previous = '# Changelog\n\n## [Daybook 1.4.0]' + history;
    write('CHANGELOG.md', previous);
    for (const file of files) {
      if (!file.endsWith('.md') || file === 'CHANGELOG.md' || (refreshed && file === 'README.md')) continue;
      const previousPin = line => line.replaceAll(server, '3.6.1').replace('Daybook ' + daybook, 'Daybook 1.4.0');
      write(file, file === 'README.md' ? read(file).replace(/^Daybook .+$/m, previousPin) : previousPin(read(file)));
    }
    run(server, daybook);
    const first = snapshot();
    assert.ok(first[1].endsWith(previous.slice('# Changelog\n\n'.length)));
    assert.ok(first[1].includes('## [Daybook ' + daybook + ']'));
    assert.ok(first[1].includes('[iCloud MCP ' + server + ']'));
    for (const [i, file] of files.entries()) {
      if (file !== 'CHANGELOG.md') assert.equal(first[i], read(file), file);
    }
    run(server, daybook);
    assert.deepEqual(snapshot(), first);
  });
}

test('invalid input, mismatched pins and missing anchors fail before writes', t => {
  const { write, run, snapshot } = checkout(t);
  assert.throws(() => run('v' + server, daybook), /Usage/);
  assert.throws(() => run(server, daybook, daybook), /Usage/);
  assert.throws(() => run('3.6.1', '1.4.0'), /plugin-sync/);
  write('README.md', read('README.md').replace('Daybook ' + daybook, 'Daybook 1.4.0'));
  write('docs/marketplace-raycast.md', read('docs/marketplace-raycast.md').replace('Check for', 'Verify'));
  const before = snapshot();
  assert.throws(() => run(server, daybook), /marketplace-raycast/);
  assert.deepEqual(snapshot(), before);
});
