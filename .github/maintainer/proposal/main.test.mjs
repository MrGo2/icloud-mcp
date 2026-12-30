import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decide, prepare, save } from './main.mjs';

const draft = {
  number: 119, draft: true, head: { ref: 'release/prepare-3.6.2' },
  title: 'Prepare iCloud MCP 3.6.2 with local Notes and Photos search fixes',
};
const notes = {
  message: 'Merge pull request #117 from DonFazen/fix/read-note-return\n\nfix: return the note from read-note instead of a syntax error',
  files: ['notes/local-client.js', 'test/notes-local.test.js'],
};
const photos = {
  message: "Merge pull request #115 from sirfergy/feat/photos-index-search\n\nalso match search-photos queries against Photos' own search index",
  files: ['CLAUDE.md', 'PRIVACY.md', 'docs/tools.md', 'photos/index.js', 'photos/library.js', 'test/photos.test.js'],
};

test('v3.6.1 and open draft #119 block another 3.6.2', () => {
  const result = decide('v3.6.1', [draft], [notes, photos]);
  assert.equal(result.version, '3.6.2');
  assert.match(result.block, /#119/);
});

test('only clear server fixes qualify, mixed features need review', t => {
  const notes = historicalChange(t, '8d7d6f2fb41d52689ccabcc41ee467b19c35b626');
  if (!notes) return;
  assert.deepEqual(decide('v3.6.1', [], [notes]).fixes, [117]);
  assert.match(decide('v3.6.1', [], [notes, photos]).block, /#115/);
  assert.ok(decide('v3.6.1', [], []).block);
});


test('historical main after #117 produces an isolated, repeatable patch', t => {
  const sha = '8d7d6f2fb41d52689ccabcc41ee467b19c35b626';
  const notes = historicalChange(t, sha);
  if (!notes) return;
  const names = ['package.json', 'manifest.json', 'server.json', 'README.md', 'CHANGELOG.md'];
  const source = Object.fromEntries(names.map(name => [name, execFileSync('git', ['show', sha + ':' + name], { encoding: 'utf8' })]));
  const result = decide('v3.6.1', [], [notes]);
  const output = prepare(source, 'v3.6.1', sha, result);
  for (const name of names.slice(0, 3)) {
    assert.equal(output[name].replaceAll('"3.6.2"', '"3.6.1"'), source[name]);
    assert.equal(JSON.parse(output[name]).version, '3.6.2');
  }
  assert.equal(JSON.parse(output['server.json']).packages[0].version, '3.6.2');
  assert.match(output['README.md'], /Source 3\.6\.2/);
  assert.match(output['README.md'], /Changes in 3\.6\.2/);
  const plugins = text => text.split('<!-- sync:plugins -->')[1].split('<!-- \/sync:plugins -->')[0];
  assert.equal(plugins(output['README.md']), plugins(source['README.md']));
  assert.ok(output['CHANGELOG.md'].includes('/pull/117'));
  assert.ok(output['PROPOSAL.md'].includes(sha));
  assert.throws(() => prepare(output, 'v3.6.1', sha, result), /Versión/);

  const home = mkdtempSync(join(tmpdir(), 'proposal-'));
  const original = process.env.HOME;
  try {
    process.env.HOME = home;
    assert.match(save(output, result.version, sha), /Preparada/);
    assert.match(save(output, result.version, sha), /Ya existe/);
    const root = join(home, '.local/state/icloud-mcp/proposal');
    const id = '3.6.2-' + sha;
    assert.deepEqual(readdirSync(root), [id]);
    for (const [name, text] of Object.entries(output)) {
      const file = join(root, id, name);
      assert.equal(readFileSync(file, 'utf8'), text);
      assert.equal(statSync(file).mode & 0o077, 0);
    }
  } finally {
    if (original === undefined) delete process.env.HOME;
    else process.env.HOME = original;
    rmSync(home, { recursive: true, force: true });
  }
});

function historicalChange(t, sha) {
  const git = (...args) => execFileSync('git', args, {
    cwd: join(import.meta.dirname, '../../..'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    git('cat-file', '-e', sha + '^1');
  } catch (error) {
    if (git('rev-parse', '--is-shallow-repository').trim() !== 'true') throw error;
    t.skip('Requires full merge history');
    return;
  }
  const range = [sha + '^1', sha];
  const diffs = git('diff', '--numstat', ...range).trim().split('\n').map(row => {
    const [added, deleted, filename] = row.split('\t');
    const diff = git('diff', '--no-color', ...range, '--', filename);
    return { filename, status: diff.includes('\nnew file mode ') ? 'added' : 'modified', additions: Number(added), deletions: Number(deleted),
      patch: diff.slice(diff.indexOf('@@ ')).replace(/\n$/, '') };
  });
  return { message: git('show', '-s', '--format=%B', sha), files: diffs.map(f => f.filename), diffs };
}

test('#18 adds since to the public schema despite its fix prefix', t => {
  const change = historicalChange(t, '8ba97510d61f3e734216cc9bc5bb1edc77494ec1');
  if (!change) return;
  const schema = change.diffs.find(f => f.filename === 'messages/index.js');
  assert.match(schema.patch, /^\+\s+since: z\.string/m);
  const result = decide('v2.1.4', [], [change]);
  assert.equal(result.fixes, undefined);
  assert.match(result.block, /API.*#18/);
});

test('#117 needs the full diff even with an unambiguous title', t => {
  const change = historicalChange(t, '8d7d6f2fb41d52689ccabcc41ee467b19c35b626');
  if (!change) return;
  const [file] = change.diffs;
  for (const patch of [undefined, file.patch.slice(0, file.patch.indexOf('+    JSON.stringify'))]) {
    const diffs = [{ ...file, patch }, ...change.diffs.slice(1)];
    assert.match(decide('v3.6.1', [], [{ ...change, diffs }]).block, /incompleto.*#117/);
  }
  assert.deepEqual(decide('v3.6.1', [], [change]).fixes, [117]);
});
