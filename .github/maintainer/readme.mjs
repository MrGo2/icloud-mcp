import { lstatSync, readFileSync } from 'node:fs';
import { path, propose, publisher, repo, report, requireThat } from './github.mjs';
import { checkServer, versionOf } from './release.mjs';

const read = file => readFileSync(file, 'utf8');
const json = file => JSON.parse(read(file));
const project = 'https://github.com/' + repo;
export const services = {
  auth: 'Authentication', email: 'Mail', calendar: 'Calendar', contacts: 'Contacts',
  reminders: 'Reminders', notes: 'Notes', messages: 'Messages', safari: 'Safari'
};
const names = [...Object.keys(services), 'photos', 'drive', 'total', 'readOnly', 'plugin', 'daybook'];

// Only bounded integers cross from the macOS job to the publisher. Never accept a patch or prose.
export function validateCounts(counts) {
  requireThat(Object.keys(counts).length === names.length && names.every(key =>
    Number.isSafeInteger(counts[key]) && counts[key] > 0 && counts[key] <= 1000) &&
    Object.keys(services).reduce((sum, key) => sum + counts[key], 0) === counts.total &&
    counts.readOnly <= counts.total && counts.daybook <= counts.plugin, 'Incomplete tool measurements');
  return counts;
}

function versions() {
  const pkg = json('package.json');
  const source = versionOf('v' + pkg.version);
  const manifest = json('manifest.json');
  const node = pkg.engines.node.match(/^>=(\d+)$/)?.[1];
  requireThat(node && pkg.engines.node === manifest.compatibility.runtimes.node &&
    manifest.version === source, 'Source and extension differ');
  checkServer(json('server.json'), source);
  const root = 'plugins/daybook-by-mrgo2/';
  const server = versionOf('v' + json(root + 'package.json').dependencies['mcp-icloud']);
  const daybook = versionOf('v' + json(root + '.claude-plugin/plugin.json').version);
  requireThat(server === json(root + 'package-lock.json').packages['node_modules/mcp-icloud'].version &&
    server === json('plugins/claude-icloud-mcp/.claude-plugin/plugin.json').version, 'Plugin versions differ');
  const skills = versionOf('v' + json('plugins/claude-daybook-skills/.claude-plugin/plugin.json').version);
  const chatgpt = versionOf('v' + json('plugins/daybook-chatgpt/plugin.json').version);
  return { source, server, daybook, skills, chatgpt, node };
}

function section(text, key, value) {
  const start = '<!-- sync:' + key + ' -->';
  const end = '<!-- /sync:' + key + ' -->';
  const parts = text.split(start);
  const tail = parts[1]?.split(end);
  requireThat(parts.length === 2 && tail?.length === 2 && !parts[0].includes(end) &&
    !tail[0].includes('<!--') && !tail[0].includes('\n##'), 'Invalid README section ' + key);
  return parts[0] + start + '\n' + value + '\n' + end + tail[1];
}

function anchors(text) {
  return new Set([...text.matchAll(/^#{1,6} (.+)$/gm)].map(([, heading]) =>
    heading.trim().toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replaceAll(' ', '-')));
}

// npm ships the README without docs/. Resolve local links against the checked-out
// repository only. Never fetch a URL supplied by a contributor.
export function validateLinks(text) {
  const targets = new Map([['', anchors(text)]]);
  return text.replace(/\]\(([^)\s]+)\)/g, (link, href) => {
    const blob = project + '/blob/main/';
    const tree = project + '/tree/main/';
    const local = href.startsWith(blob) || href.startsWith(tree);
    if (!local && /^[a-z]+:/i.test(href)) return link;
    const value = local ? href.slice((href.startsWith(tree) ? tree : blob).length) : href.replace(/^\.\//, '');
    const [file, hash, extra] = value.split('#');
    requireThat(!extra && (!file || file.split('/').every(part =>
      /^[\w.-]+$/.test(part) && !part.startsWith('.'))), 'Invalid local README link');
    if (!file) {
      requireThat(targets.get('').has(hash), 'Missing README section');
      return link;
    }
    const stat = lstatSync(file);
    requireThat(stat.isFile() || stat.isDirectory(), 'Unsupported README target');
    if (hash) {
      requireThat(file.endsWith('.md') && stat.isFile(), 'Invalid README anchor');
      if (!targets.has(file)) targets.set(file, anchors(read(file)));
      requireThat(targets.get(file).has(hash), 'Missing section in ' + file + ' for #' + hash);
    }
    return '](' + (stat.isDirectory() ? tree : blob) + value + ')';
  });
}

export function render(input, measurements) {
  const c = validateCounts(measurements);
  const v = versions();
  const header = '## [' + v.source + '](' + project + '/releases/tag/v' + v.source + ')';
  const line = read('CHANGELOG.md').split('\n').find(entry => entry.startsWith(header));
  requireThat(line, 'Missing changelog for the source version');
  const title = line.slice(header.length).trim();
  requireThat(!/[<>\[\]]/.test(title), 'Unexpected changelog heading');

  let text = section(input, 'summary',
    '**Source ' + v.source + ' · ' + c.total + ' tools by default** · **' + c.readOnly +
    ' in read-only mode** · **Up to ' + c.drive + ' optional Drive tools** · **' + c.photos +
    ' optional Photos tools** · **No telemetry**');
  text = section(text, 'plugins', [
    '| Edition | What you get |',
    '| --- | --- |',
    '| **Daybook** (recommended) | Five planning skills and ' + c.daybook + ' tools in read-only mode. |',
    '| **Daybook Skills** | Five skills for your existing LOCAL connection. Your current permissions stay in effect. |',
    '| **iCloud MCP** | The full server with ' + c.plugin + ' tools, including sending and deleting. No bundled skills. |',
    '',
    'Daybook ' + v.daybook + ' and the full server plugin pin [iCloud MCP ' + v.server + '](' +
      project + '/releases/tag/v' + v.server + ').'
  ].join('\n'));
  text = section(text, 'changes', '[Changes in ' + v.source + '](' + project +
    '/blob/main/CHANGELOG.md) ' + title);
  const start = text.indexOf('## Quick start\n');
  const end = text.indexOf('## Plugin marketplaces on macOS\n');
  requireThat(start > 0 && end > start, 'Missing installation sections');
  const commands = text.slice(start, end).replace(/^((?:codex|claude|cline) mcp add .+ npx -y mcp-icloud)(?:@[\w.-]+)?$/gm,
    '$1@latest');
  text = (text.slice(0, start) + commands + text.slice(end))
    .replace(/Node\.js \d+ or newer/g, 'Node.js ' + v.node + ' or newer')
    .replace(/(\/releases\/download\/daybook-v)[\d.]+\/(daybook-chatgpt|icloud-mcp-skills)-[\d.]+\.zip/g,
      (_, prefix, name) => {
        const version = name === 'daybook-chatgpt' ? v.chatgpt : v.skills;
        return prefix + version + '/' + name + '-' + version + '.zip';
      });
  for (const [key, name] of Object.entries({ ...services, photos: 'Photos' })) {
    if (key === 'auth') continue;
    const row = new RegExp('^(\\| \\[' + name + '\\].* \\| )\\d+ \\|$', 'gm');
    requireThat(text.match(row)?.length === 1, 'Expected one README row for ' + name);
    text = text.replace(row, (_, prefix) => prefix + c[key] + ' |');
  }
  return validateLinks(text);
}

export async function publishReadme() {
  const base = process.env.GITHUB_SHA;
  const before = read('README.md');
  const content = render(before, JSON.parse(process.env.README_COUNTS));
  if (before === content) return report('README is up to date.');
  const api = await publisher({ readme: true });
  const current = async () => (await api(path + '/git/ref/heads/main')).object.sha;
  if (await current() !== base) return report('Superseded by a newer main push.');
  const fresh = async () => requireThat(await current() === base, 'Main advanced during synchronization');
  await propose(api, {
    base, head: 'maintainer/readme-' + base, updates: new Map([['README.md', content]]), fresh,
    message: 'Refresh README from the tested server and plugin catalogs',
    draft: false, title: 'Sync README with the tested packages',
    body: 'The macOS checks measured the tool lists on ' + base + '. The README uses those counts, ' +
      'the checked-in manifests and the changelog. This update changes only the installation guide.'
  });
}
