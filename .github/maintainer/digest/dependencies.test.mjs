import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dependencies, digest } from './main.mjs';

const file = data => ({ type: 'file', encoding: 'base64', size: data.length, content: data.toString('base64') });
const lock = await readFile(new URL('../../../pnpm-lock.yaml', import.meta.url));
const python = process.platform === 'linux' &&
  spawnSync('/usr/bin/python3', ['-IB', '-c', 'import yaml']).status === 0;
const ruby = spawnSync('ruby', ['--disable-gems', '-ryaml', '-rjson', '-e', 'exit']).status === 0;
const release = spawnSync('git', ['show', 'v3.6.2:pnpm-lock.yaml'], { cwd: import.meta.dirname });

test('v3.6.2 · entities 4.5.0 and 7.0.1, peer context counted once', {
  skip: (!python && !ruby) || release.status !== 0,
}, async () => {
  const missing = [];
  const [alerts, duplicates] = await dependencies(path => {
    if (path === 'contents/pnpm-lock.yaml?ref=main') return file(release.stdout);
    throw Error('private');
  }, missing);
  assert.deepEqual(missing, ['Dependabot (repositorio)']);
  assert.match(alerts, /sin datos confirmados$/);
  assert.match(duplicates, /versiones · 1 de 48$/);
});

test('current production lock traverses all reachable snapshots', { skip: !python && !ruby }, async () => {
  const [, duplicates] = await dependencies(() => file(lock));
  assert.match(duplicates, /versiones · \d+ de [1-9]\d*$/);
});

test('reject aliases and explicit class tags even outside the dependency graph', { skip: !python && !ruby }, async () => {
  for (const suffix of ['metadata: [&ref {}, *ref]', 'metadata: !ruby/object:Object {}',
    'metadata: !!python/object:builtins.object {}']) {
    const input = Buffer.concat([lock, Buffer.from('\n' + suffix + '\n')]);
    const [, duplicates] = await dependencies(() => file(input));
    assert.match(duplicates, /sin datos confirmados$/);
  }
});

test('Tuesday catch-up before 09:00 Madrid keeps Monday and suppresses incomplete counts', async () => {
  const report = await digest(new Date('2026-12-29T07:59:00Z'), path => {
    if (path.startsWith('actions/runs?')) return { total_count: 0, workflow_runs: [] };
    if (path.startsWith('contents/')) return file(lock.subarray(0, lock.indexOf('snapshots:')));
    if (path.startsWith('dependabot/')) throw Error('private');
    return [];
  }, 100, { scheduled: true });
  assert.equal(report.date, '2026-12-28');
  assert.match(report.markdown, /Informe incompleto/);
  assert.match(report.markdown, /Dependabot \(repositorio\) · sin datos confirmados/);
  assert.match(report.markdown, /Duplicados \(producción, main\) · sin datos confirmados/);
  assert.doesNotMatch(report.markdown, /private|0 abiertas|versiones · 0/);
});

test('live GitHub GETs with cursor pagination, no stored alerts', {
  skip: process.env.DIGEST_LIVE !== '1',
}, async () => {
  const missing = [];
  const [alerts, duplicates] = await dependencies(undefined, missing, 5);
  assert.deepEqual(missing, []);
  const [total, ...counts] = alerts.match(/\d+/g).map(Number);
  assert.equal(counts.length, 4);
  assert.equal(total, counts.reduce((a, b) => a + b));
  assert.match(duplicates, /versiones · \d+ de [1-9]\d*$/);
});
