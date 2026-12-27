import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { render, validateLinks, validateCounts } from './readme.mjs';
import { propose } from './github.mjs';
import { changeClass } from './pulls.mjs';

const readme = readFileSync('README.md', 'utf8');
// Recorded from the 3.6.0 package and the Daybook 1.3.0 installation on macOS.
// Newer counts are measured in the isolated CI job, including the installed plugin.
const counts = {
  auth: 3, email: 13, calendar: 20, contacts: 9, reminders: 7, notes: 5, messages: 5, safari: 4,
  photos: 3, drive: 5, total: 66, readOnly: 37, plugin: 66, daybook: 37
};

test('synchronizing the repository twice preserves the hand-written guide', () => {
  const result = render(readme, counts);
  assert.equal(render(result, counts), result);
  assert.ok(result.includes(readme.slice(readme.indexOf('### Try these prompts'), readme.indexOf('## Installation'))));
  assert.equal(changeClass([{ filename: 'README.md' }]), 'docs');
  assert.match(result, /66 tools by default/);
  assert.match(result, /37 in read-only mode/);
  assert.match(result, /3 optional Photos tools/);
  assert.match(result, /mcp-icloud@latest/);
  assert.match(result, /mcp-icloud@2\.5\.0/);
});

test('the plugin guide uses the published dependency independently of the source version', () => {
  const result = render(readme, counts);
  const pkg = JSON.parse(readFileSync('plugins/daybook-by-mrgo2/package.json'));
  const server = pkg.dependencies['mcp-icloud'];
  const daybook = JSON.parse(readFileSync('plugins/daybook-by-mrgo2/.claude-plugin/plugin.json')).version;
  assert.ok(result.includes('Daybook ' + daybook + ' and the full server plugin pin [iCloud MCP ' + server + ']'));
  assert.ok(result.includes('/releases/tag/v' + server + ')'));
  const chatgpt = JSON.parse(readFileSync('plugins/daybook-chatgpt/plugin.json')).version;
  assert.ok(result.includes('/releases/download/daybook-v' + chatgpt + '/daybook-chatgpt-' + chatgpt + '.zip'));
});

test('the relative Photos link from the release review works outside the checkout', () => {
  const before = '[three read-only tools](docs/tools.md#photos-optional-local-only)';
  assert.equal(validateLinks(before),
    '[three read-only tools](https://github.com/MrGo2/icloud-mcp/blob/main/docs/tools.md#photos-optional-local-only)');
  assert.equal(validateLinks(validateLinks(readme)), validateLinks(readme));
});

test('incomplete measurements and missing sections never replace the guide', () => {
  const { photos, ...beforePhotos } = counts;
  assert.throws(() => validateCounts(beforePhotos));
  assert.throws(() => render(readme.slice(readme.indexOf('## Installation')), counts));
});

test('the 3.4.0 plugins before #93 had different totals from the current source', () => {
  const previous = render(readme, { ...counts, plugin: 65, daybook: 36 });
  assert.match(previous, /Five planning skills and 36 tools/);
  assert.match(previous, /The full server with 65 tools/);
  assert.match(previous, /66 tools by default/);
  assert.equal(render(previous, counts), render(readme, counts));
});

test('the macOS job can pass numbers to the main publisher but no PR job gets its credential', () => {
  const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
  const [unprivileged, publish] = workflow.split('\n  readme:\n');
  assert.doesNotMatch(unprivileged, /MAINTAINER_TOKEN|icloud-publisher/);
  assert.match(publish, /needs: \[test, inspector\]/);
  assert.match(publish, /github\.event_name == 'push'/);
  assert.match(publish, /github\.ref == 'refs\/heads\/main'/);
  assert.match(publish, /needs\.test\.outputs\.changed == 'true'/);
  assert.match(publish, /name: icloud-publisher/);
  assert.doesNotMatch(publish, /npm install|npm ci|readme-measure|github\.event\.pull_request/);
});

test('the release proposal for #106 is already present, so a replay cannot write', async () => {
  const api = Object.assign(endpoint => assert.fail('Unexpected request ' + endpoint), {
    list: async endpoint => {
      assert.equal(endpoint, '/repos/MrGo2/icloud-mcp/pulls?state=all&head=MrGo2:release/3.6.0');
      return [{ number: 106, state: 'closed', merged_at: '2026-12-27T22:27:04Z' }];
    }
  });
  await propose(api, { head: 'release/3.6.0', fresh: assert.fail });
});
