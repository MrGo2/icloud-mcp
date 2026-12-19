'use strict';

// Archive the committed plugin trees, excluding local credentials and untracked files.
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { mkdirSync, readdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const [, , tag, out] = process.argv;
if (!tag || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(tag) || !out) {
  throw new Error('Usage: node .antigravity-plugin/package.cjs <release-tag> <empty-output-dir>');
}
mkdirSync(out, { recursive: true });
if (readdirSync(out).length) throw new Error('Output directory must be empty');

const base = 'https://github.com/MrGo2/icloud-mcp/releases/download/' + tag;
const git = (...args) => execFileSync('git', args, { env: { ...process.env, TZ: 'UTC' } });
const commit = git('rev-parse', 'HEAD').toString().trim();
const plugins = ['daybook', 'daybook-skills', 'icloud-mcp'].map(name => {
  const tree = commit + ':plugins/antigravity-' + name;
  const manifest = JSON.parse(git('show', tree + '/plugin.json'));
  if (manifest.name !== name) throw new Error('Unexpected plugin name in ' + tree);
  const { displayName, version, description, author } = manifest;
  const file = 'antigravity-' + name + '.zip';
  const zip = git('archive', '--format=zip', '-0', '--mtime=2000-01-01T00:00:00Z', tree);
  const sha256 = createHash('sha256').update(zip).digest('hex');
  writeFileSync(join(out, file), zip, { flag: 'wx' });
  return { name, displayName, version, description, author, category: 'productivity',
    source: { url: base + '/' + file, sha256 } };
});
const catalog = { name: 'icloud-mcp', plugins };
writeFileSync(join(out, 'marketplace.json'), JSON.stringify(catalog, null, 2) + '\n', { flag: 'wx' });
