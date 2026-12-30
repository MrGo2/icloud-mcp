import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { scope, fromDiff } from './ci-scope.mjs';

const readme = { filename: 'README.md', status: 'modified' };

test('PR #117 requires full CI, README refresh ce669e4 qualifies for focused checks', () => {
  assert.equal(scope(['notes/local-client.js', 'test/notes-local.test.js']).full, true);
  assert.equal(scope([readme]).full, false);
  assert.equal(scope(['docs/calendar.md']).full, false);
  for (const path of ['index.js', 'package.json', 'pnpm-lock.yaml', '.github/workflows/ci.yml',
    '.github/maintainer/ci-scope.mjs', 'plugins/daybook-by-mrgo2/README.md', 'docs/../README.md']) {
    assert.equal(scope([readme, path]).full, true, path);
  }
});

test('missing, renamed, incomplete and ambiguous input stays full', () => {
  assert.equal(scope([]).full, true);
  for (const files of [null, [null], [{ ...readme, status: 'renamed', previous_filename: 'docs/calendar.md' }],
    [{ ...readme, status: 'removed' }], { files: [readme], truncated: true },
    Object.assign([readme], { truncated: true }), Object.assign([readme], { complete: false }),
    Array(3000).fill(readme)]) {
    assert.equal(scope(files).full, true);
  }
  const raw = ':100644 100644 18a45cc f3f5af9 M\0README.md\0';
  assert.equal(fromDiff(raw).full, false);
  for (const diff of ['', raw.slice(0, -1), raw + ':100644', raw.replace(' M', ' D'),
    raw.replace('100644', '120000'), raw.replace(' M', ' R100')]) assert.equal(fromDiff(diff).full, true);
});

test('the CI test checkout includes both parents of historical changes #117 and #18', () => {
  const yaml = readFileSync(new URL('../workflows/ci.yml', import.meta.url), 'utf8');
  const checkout = yaml.split('\n  test:\n')[1].split('      - uses: pnpm/')[0];
  assert.match(checkout, /uses: actions\/checkout@[^\n]+\n        with:\n(?:          .*\n)*?          fetch-depth: 0\n/);
});

for (const workflow of ['ci', 'marketplaces']) {
  const yaml = readFileSync(new URL('../workflows/' + workflow + '.yml', import.meta.url), 'utf8');
  test(workflow + ' isolates retries of old revisions from the current PR run', () => {
    const first = "github.event_name == 'pull_request' && github.run_attempt == '1'";
    const group = "github.workflow }}-${{ " + first +
      " && format('pr-{0}', github.event.pull_request.number) || github.run_id";
    assert.equal(yaml.match(/^  group: (.+)$/m)?.[1], '${{ ' + group + ' }}');
    assert.equal(yaml.match(/^  cancel-in-progress: (.+)$/m)?.[1], '${{ ' + first + ' }}');
  });

  test(workflow + ' limits reduced work to PRs, using the base selector', () => {
    assert.match(yaml, /git show "\$BASE:.github\/maintainer\/ci-scope.mjs"/);
    assert.match(yaml, /if: github.event_name == 'pull_request'/);
    assert.match(yaml, /if: steps.scope.outputs.docs != 'true'/);
    assert.match(yaml, /Verified checkout \$\{\{ github.sha \}\}/);
    if (workflow === 'ci') {
      assert.match(yaml, /node --test .github\/maintainer\/\*.test.mjs .github\/maintainer\/\*\/\*.test.mjs/);
      assert.match(yaml, /Inspector smoke \(tools\/list\)\n        run:/);
      assert.match(yaml, /id: readme\n        run:/);
    } else {
      assert.match(yaml, /runtime pins\n        run: node --test test\/marketplaces.test.js/);
      assert.match(yaml, /if: github.event_name == 'workflow_dispatch'/);
    }
  });
}
