import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { pinFiles, validateLock } from './plugin-sync.mjs';

const daybook = 'plugins/daybook-by-mrgo2';
const read = path => readFileSync(path, 'utf8');
const server = JSON.parse(read(daybook + '/package.json')).dependencies['mcp-icloud'];
const edition = JSON.parse(read(daybook + '/.claude-plugin/plugin.json')).version;

test('only two exact stable versions are accepted', () => {
  for (const args of [[server], [server, edition, server], ['^' + server, edition],
    [server, 'v' + edition], [server + '-rc.1', edition], ['0' + server, edition]]) {
    assert.throws(() => pinFiles(args), /Usage/);
  }
});

test('the checked-in pins are already synchronized byte for byte', () => {
  const files = pinFiles([server, edition]);
  assert.equal(files.size, 15);
  for (const [path, content] of files) assert.equal(content, read(path), path);
});

test('switching between published releases preserves formatting and unrelated settings', () => {
  const target = server === '3.7.0' ? ['3.6.1', '1.4.0'] : ['3.7.0', '1.5.0'];
  for (const [path, content] of pinFiles(target)) {
    const isEdition = path.includes('daybook') && path.endsWith('plugin.json');
    assert.equal(content, read(path).replace(isEdition ? edition : server, target[Number(isEdition)]), path);
  }
});

test('reject a lock whose digest differs from the published runtime', () => {
  const lock = JSON.parse(read(daybook + '/package-lock.json'));
  const digest = lock.packages['node_modules/mcp-icloud'].integrity;
  validateLock(lock, server, digest);
  assert.throws(() => validateLock(lock, server, lock.packages['node_modules/zod'].integrity));
});
