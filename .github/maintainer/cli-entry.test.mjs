import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

for (const script of ['ci-scope.mjs', 'digest/main.mjs']) {
  test(`${script} runs through a symlinked directory`, t => {
    const dir = mkdtempSync(join(tmpdir(), 'maintainer-cli-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const link = join(dir, 'linked');
    symlinkSync(import.meta.dirname, link, 'junction');
    const args = script === 'ci-scope.mjs' ? [] : ['--invalid'];
    const result = spawnSync(process.execPath, [join(link, script), ...args], {
      encoding: 'utf8', env: { ...process.env, GITHUB_EVENT_NAME: 'push' }
    });
    assert.equal(result.status, args.length ? 2 : 0);
    if (args.length) assert.match(result.stderr, /--dry-run/);
    else assert.equal(result.stdout.trim(), 'docs=false');
  });
}
