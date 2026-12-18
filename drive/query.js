// A short-lived process bounds filesystem work even when a cloud provider stalls.
const fs = require('node:fs');
const path = require('node:path');
const { snapshot } = require('./identity');
const { execFileSync } = require('node:child_process');
const { visible, checkParents } = require('./scope');
const { availability } = require('./availability');

const maximum = 10000;
const fail = code => { throw new Error(code); };

function checkRoot(identity) {
  const here = fs.statSync('.', { bigint: true });
  if (String(here.dev) !== identity.dev || String(here.ino) !== identity.ino) fail('DENIED');
}

function list(directory, scope) {
  const entry = scope.inspect(directory);
  if (!entry.stat.isDirectory()) fail('DENIED');
  const dir = fs.opendirSync(entry.ref);
  const items = [];
  try {
    for (let entry; (entry = dir.readSync());) {
      if (!visible(entry.name) || !(entry.isFile() || entry.isDirectory())) continue;
      items.push(path.join(directory, entry.name));
      if (items.length > maximum) fail('TOO_MANY');
    }
  } finally { dir.closeSync(); }
  return items;
}

function search(root, { query, field }) {
  // Literal text only. No caller-supplied predicates, wildcards or escapes.
  if (!/^[\p{L}\p{M}\p{N} _.,()@+-]+$/u.test(query) || !query.trim()) fail('QUERY');
  const predicate = field === 'content' ? 'kMDItemTextContent == "' + query + '"cd'
    : 'kMDItemFSName == "*' + query + '*"cd';
  let output;
  try {
    output = execFileSync('/usr/bin/mdfind', ['-0', '-onlyin', root, predicate],
      { encoding: 'utf8', timeout: 6000, maxBuffer: 4 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (error) {
    if (error.code === 'ETIMEDOUT') fail('TIMEOUT');
    fail(error.code === 'ENOBUFS' ? 'TOO_MANY' : 'INDEX');
  }
  const items = new Set();
  for (const absolute of output.split('\0')) {
    if (!absolute.startsWith(root + '/')) continue;
    const name = absolute.slice(root.length + 1);
    if (!name.split('/').every(visible)) continue;
    items.add(name);
    if (items.size > maximum) fail('TOO_MANY');
  }
  return [...items];
}

async function query({ root, identity, op, args, offset }, scope) {
  checkRoot(identity);
  checkParents(root);
  scope.inspect('');
  const names = op === 'info' ? [args.path] : op === 'list' ? list(args.directory, scope) : search(root, args);
  names.sort();
  const items = [];
  const paths = [];
  let next = offset;
  while (next < names.length && items.length < (args.limit ?? 1)) {
    const name = names[next++];
    let stat;
    try {
      const entry = scope.inspect(name);
      stat = entry.stat;
      if (stat.isFile()) paths.push(entry.ref);
    }
    catch {
      if (op !== 'info') continue; // Stale index entries, links and inaccessible paths.
      fail('DENIED');
    }
    const entry = { path: name, type: stat.isDirectory() ? 'directory' : 'file',
      modified: stat.mtime.toISOString() };
    if (stat.isFile()) entry.size = Number(stat.size);
    items.push(entry);
  }
  const files = items.filter(item => item.type === 'file');
  const states = await availability(paths).catch(() => paths.map(() => 'unknown'));
  files.forEach((item, i) => { item.availability = states[i]; });
  checkParents(root);
  scope.verify();
  checkRoot(identity);
  return { items, next: next < names.length ? next : null };
}

async function main() {
  const scope = snapshot();
  try {
    const request = JSON.parse(fs.readFileSync(0, 'utf8'));
    process.stdout.write(JSON.stringify(await query(request, scope)));
  } catch (error) {
    const known = ['TIMEOUT', 'INDEX', 'TOO_MANY', 'QUERY'];
    process.stdout.write(JSON.stringify({ error: known.includes(error.message) ? error.message : 'DENIED' }));
  } finally { scope.close(); }
}
main();
