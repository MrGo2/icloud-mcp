import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkReport } from './dependency-audit.mjs';

// Production audit metadata captured with pnpm 10.34.10 and Node 24.
test('v3.6.2 blocks staging and the refreshed root and Daybook locks pass', () => {
  const clean = { info: 0, low: 0, moderate: 0, high: 0, critical: 0 };
  assert.throws(() => checkReport({ metadata: {
    dependencies: 50, vulnerabilities: { ...clean, moderate: 4, high: 2 },
  } }, 'pnpm'), /High or critical/);
  checkReport({ metadata: { dependencies: 37, vulnerabilities: clean } }, 'pnpm');
  checkReport({ metadata: { dependencies: { prod: 38 }, vulnerabilities: clean } }, 'npm');
});

test('missing audit results cannot pass as a clean audit', () => {
  assert.throws(() => checkReport(undefined, 'pnpm'), /invalid production audit/);
  assert.throws(() => checkReport({}, 'npm'), /invalid production audit/);
});

test('release audits before staging and checks the hoisted tree before packing', () => {
  const yaml = readFileSync(new URL('../workflows/release.yml', import.meta.url), 'utf8');
  const job = name => yaml.split('\n  ' + name + ':\n')[1].split(/\n  \w+:/)[0];
  assert.match(job('test'), /pnpm install --frozen-lockfile[^\n]*\n[^]*node \.github\/maintainer\/dependency-audit\.mjs/);
  assert.match(job('identity'), /needs: test/);
  assert.match(job('release'), /needs: identity/);
  assert.match(job('bundle'), /--frozen-lockfile --prod --ignore-scripts --node-linker=hoisted\s+npm ls --omit=dev --all\s+node \.github\/maintainer\/dependency-audit\.mjs\s+npx .*mcpb pack/);
});
