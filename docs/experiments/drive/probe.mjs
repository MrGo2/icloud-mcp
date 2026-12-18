// macOS experiment. No document reads or file names in the report.
import { execFileSync } from 'node:child_process';
import { readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

// CLI boundary: child-process exceptions can include the query, paths and stdout.
process.once('uncaughtException', () => {
  console.error('Drive experiment failed (probe). Check local permissions and prerequisites.');
  process.exitCode = 1;
});

const root = join(homedir(), 'Library/Mobile Documents/com~apple~CloudDocs');
if (process.platform !== 'darwin' || !process.argv[2] || realpathSync(root) !== root) {
  throw Error('Expected macOS, a compiled status helper and a local iCloud Drive root');
}
const helper = resolve(process.argv[2]);
const options = { encoding: 'utf8', timeout: 30000, maxBuffer: 32 * 1024 ** 2,
  stdio: ['pipe', 'pipe', 'ignore'] };
const times = {};
function timed(key, task) {
  const start = performance.now();
  const result = task();
  (times[key] ??= []).push(Number((performance.now() - start).toFixed(2)));
  return result;
}
function list() {
  return readdirSync(root, { withFileTypes: true })
    .filter(e => e.isFile() && !e.name.startsWith('.') && /\.pdf$/i.test(e.name))
    .map(e => join(root, e.name)).sort();
}
const files = timed('list', list);
if (!files.length) throw Error('No eligible PDFs');
function states() {
  const result = JSON.parse(execFileSync(helper, [], { ...options, input: JSON.stringify(files) }));
  if (result.length !== files.length) throw Error('Incomplete status result');
  return result;
}
function search(extra = '') {
  const query = 'kMDItemFSName == "*.pdf"cd' + extra;
  const found = new Set(execFileSync('/usr/bin/mdfind', ['-0', '-onlyin', root, query], options).split('\0'));
  const hits = files.map((file, i) => found.has(file) ? before[i] : null).filter(Boolean);
  return { total: hits.length, remote: hits.filter(x => x === "remote").length };
}
const before = timed('status', states);
const rounds = [];
for (let i = 0; i < 5; i++) {
  if (JSON.stringify(timed('list', list)) !== JSON.stringify(files)) throw Error('Sample changed');
  rounds.push({
    byName: timed('byName', () => search()),
    byText: timed('byText', () => search(' && kMDItemTextContent == "documento"cd'))
  });
}
const after = timed('status', states);
if (JSON.stringify(list()) !== JSON.stringify(files)) throw Error('Sample changed');
const counts = values => Object.fromEntries(Object.entries(Object.groupBy(values, x => x))
  .map(([key, group]) => [key, group.length]));
console.log(JSON.stringify({ pdfs: files.length, before: counts(before), after: counts(after),
  changed: before.filter((v, i) => v !== after[i]).length, rounds, ms: times }, null, 2));
