// Run only in the macOS test job, without a publishing token.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { output, report, requireThat } from './github.mjs';
import { render, services, validateCounts } from './readme.mjs';

const require = createRequire(resolve('index.js'));
const plugin = 'plugins/daybook-by-mrgo2/';
const runtime = require('./' + plugin + 'package.json').dependencies['mcp-icloud'];
const version = require('./package.json').version;
const input = [
  { id: 1, method: 'initialize', params: {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'readme', version: '1' }
  } },
  { method: 'notifications/initialized' },
  { id: 2, method: 'tools/list', params: {} }
].map(call => JSON.stringify({ jsonrpc: '2.0', ...call }) + '\n').join('');

// No calls to tools, account credentials, configured folders or personal libraries.
function list(entry, expected, { readOnly = false, photos = false } = {}) {
  const result = execFileSync(process.execPath, [entry], {
    input, encoding: 'utf8', timeout: 30000,
    env: { PATH: process.env.PATH, HOME: process.env.HOME, USE_LOCAL_MODE: 'true',
      READ_ONLY: String(readOnly), ICLOUD_PHOTOS_ENABLED: String(photos), ICLOUD_DRIVE_ENABLED: 'false' }
  }).trim().split('\n').map(line => JSON.parse(line));
  const tools = result.find(item => item.id === 2)?.result;
  requireThat(result.find(item => item.id === 1)?.result?.serverInfo.version === expected &&
    Array.isArray(tools?.tools) && !tools.nextCursor, 'Unexpected MCP version or incomplete tool list');
  return tools.tools;
}

const names = tools => tools.map(tool => tool.name).sort().join('\n');
const safe = tools => tools.filter(tool => tool.name === 'set-mode' || tool.annotations?.readOnlyHint === true);
const all = list('index.js', version);
const filtered = list('index.js', version, { readOnly: true });
const optional = list('index.js', version, { photos: true });
const full = list(plugin + 'node_modules/mcp-icloud/index.js', runtime);
// Start with READ_ONLY=false so the test verifies the wrapper enforces its own policy.
const daybook = list(plugin + 'server.cjs', runtime);
for (const [source, limited] of [[all, filtered], [full, daybook]]) {
  requireThat(names(safe(source)) === names(limited) && safe(limited).length === limited.length,
    'Read-only tools differ from the annotated catalog');
}
requireThat(daybook.some(tool => tool.name === 'search-messages'), 'Missing Daybook search');
process.env.ICLOUD_PHOTOS_ENABLED = 'true';
process.env.ICLOUD_DRIVE_ENABLED = 'false';
const counts = {};
const registered = Object.keys(services).flatMap(name => {
  const tools = require('./' + name)[name + 'Tools'];
  counts[name] = tools.length;
  return tools;
});
const { photosTools } = require('./photos');
counts.photos = photosTools.length;
requireThat(names(registered) === names(all) && names([...registered, ...photosTools]) === names(optional) &&
  safe(photosTools).length === counts.photos, 'Unexpected service catalog');
// Count declared Drive tools, including the conditional Swift reader, without granting Drive access.
const drive = readFileSync('drive/index.js', 'utf8');
counts.drive = [...drive.matchAll(/\btool\('[a-z]+', '([a-z-]+)'/g)].length;
Object.assign(counts, { total: all.length, readOnly: filtered.length, plugin: full.length, daybook: daybook.length });
validateCounts(counts);
const before = readFileSync('README.md', 'utf8');
const after = render(before, counts);
requireThat(after === render(after, counts), 'Unstable README generation');
const changed = before !== after;
if (process.env.GITHUB_OUTPUT) {
  output('counts', JSON.stringify(counts));
  output('changed', changed);
}
report(changed ? 'README updates available for this revision.' : 'README agrees with the measured catalogs and manifests.');
if (changed && process.argv[2] === '--write') writeFileSync('README.md', after);
