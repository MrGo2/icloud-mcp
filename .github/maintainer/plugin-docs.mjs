import { readFileSync, writeFileSync } from 'node:fs';

const [server, daybook, ...extra] = process.argv.slice(2);
const stable = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
if (extra.length || !stable.test(server) || !stable.test(daybook)) {
  throw new Error('Usage: node .github/maintainer/plugin-docs.mjs SERVER DAYBOOK');
}

const read = file => readFileSync(file, 'utf8');
const plugin = 'plugins/daybook-by-mrgo2/';
const json = file => JSON.parse(read(plugin + file));
if (json('package.json').dependencies['mcp-icloud'] !== server ||
    json('.claude-plugin/plugin.json').version !== daybook) {
  throw new Error('Run plugin-sync.mjs with the same versions first');
}

// Validate every anchor before writing. CI may already have updated the README.
const changes = new Map();
function edit(file, ...rules) {
  const original = read(file);
  let next = original;
  for (const [pattern, replacement] of rules) {
    if (next.match(pattern)?.length !== 1) throw new Error(`Expected one ${pattern} in ${file}`);
    next = next.replace(pattern, () => replacement);
  }
  if (next !== original) changes.set(file, next);
}

const release = 'https://github.com/MrGo2/icloud-mcp/releases/tag/v' + server;
const link = `[iCloud MCP ${server}](${release})`;
const title = [/^Daybook \d+\.\d+\.\d+ and the full server plugin/gm,
  `Daybook ${daybook} and the full server plugin`];
const runtime = [/\[iCloud MCP \d+\.\d+\.\d+\]\(https:\/\/github\.com\/MrGo2\/icloud-mcp\/releases\/tag\/v\d+\.\d+\.\d+\)(?=\.($| Daybook exposes))/gm, link];
const pin = [/`mcp-icloud@\d+\.\d+\.\d+`/g, '`mcp-icloud@' + server + '`'];
edit('README.md', title, runtime);
edit('docs/daybook-status.md', title, runtime);
edit('docs/marketplace-claude.md', [/Both server options use iCloud MCP \d+\.\d+\.\d+/g,
  'Both server options use iCloud MCP ' + server]);
edit('docs/marketplace-codex.md', pin);
edit('docs/marketplace-cursor.md', pin, [/check for version `[\d.]+`/g, 'check for version `' + server + '`']);
edit('docs/marketplace-raycast.md', pin,
  [/Check for `[\d.]+` and `LOCAL`/g, 'Check for `' + server + '` and `LOCAL`'],
  [/"mcp-icloud@[\d.]+"/g, '"mcp-icloud@' + server + '"']);
edit('plugins/codex-daybook/README.md', pin);
edit('plugins/codex-icloud-mcp/README.md', pin);
edit(plugin + 'README.md',
  [/registry for mcp-icloud \d+\.\d+\.\d+/g, 'registry for mcp-icloud ' + server],
  [/Daybook [\d.]+ registers/g, 'Daybook ' + daybook + ' registers']);

// The public catalog refers to previously uploaded assets, independent of the checkout.
edit('docs/marketplace-antigravity.md',
  [/The bundled server configurations (?:pin `mcp-icloud@[\d.]+` and )?start/g,
    'The bundled server configurations pin `mcp-icloud@' + server + '` and start']);

const changelog = read('CHANGELOG.md');
const heading = '## [Daybook ' + daybook + ']';
const entry = changelog.split(/^## /m).find(section => section.startsWith(heading.slice(3)));
if (entry) {
  if (!entry.includes(link)) throw new Error('Existing Daybook release uses a different server');
} else {
  edit('CHANGELOG.md', [/^# Changelog\n\n/gm, `# Changelog

${heading} — Update the bundled server

- Daybook and the full plugins for Claude Code, Codex, Cursor and Antigravity now use ${link}. The Raycast import uses the same version.
- [Update your installation](docs/daybook-status.md#updating-an-existing-installation) and confirm the server version with \`about\`.

`]);
}

for (const [file, contents] of changes) writeFileSync(file, contents);
