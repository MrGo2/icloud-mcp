// Opt-in macOS experiment. Never report paths, PDF bodies or extracted text.
import { execFileSync } from 'node:child_process';
import { lstatSync, opendirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';
import assert from 'node:assert/strict';

// CLI boundary: child-process exceptions can include the query, paths and stdout.
process.once('uncaughtException', () => {
  console.error('Drive experiment failed (coverage). Check local permissions and prerequisites.');
  process.exitCode = 1;
});

const base = join(homedir(), 'Library/Mobile Documents/com~apple~CloudDocs');
const helper = resolve(process.argv[2]);
const folder = process.env.DRIVE_SUBDIR ?? '';
const root = join(base, folder);
const options = { timeout: 15000, maxBuffer: 10 * 1024 ** 2, stdio: ['pipe', 'pipe', 'ignore'] };
if (process.platform !== 'darwin' || (folder && folder.split('/').some(p => !p || p.startsWith('.')))
    || realpathSync(root) !== root) throw Error('Invalid Drive scope');
function invoke(files, read = false) {
  return execFileSync(helper, [], { ...options, input: JSON.stringify({ folder, files, read }) });
}
const survey = files => JSON.parse(invoke(files));
const count = a => Object.fromEntries(Object.entries(Object.groupBy(a, x => x)).map(([k,v]) => [k, v.length]));
const elapsed = start => Math.round(performance.now() - start);
function inventory() {
  const files = [], dirs = [''];
  let seen = 0, skipped = 0, links = 0;
  const start = performance.now();
  for (let i = 0; i < dirs.length && i < 400 && seen < 12000 && files.length < 2500; i++) {
    const path = join(root, dirs[i]);
    let dir;
    try {
      if (realpathSync(path) !== path || !lstatSync(path).isDirectory()) continue;
      dir = opendirSync(path);
      while (seen < 12000 && files.length < 2500) {
        const e = dir.readSync();
        if (!e) break;
        seen++;
        if (e.name.startsWith('.')) continue;
        const name = join(dirs[i], e.name);
        if (e.isSymbolicLink()) links++;
        else if (e.isDirectory() && dirs.length < 400 && !/\.(app|bundle|photoslibrary|pkg)$/i.test(e.name)) dirs.push(name);
        else if (e.isFile() && /\.pdf$/i.test(name)) files.push(name);
      }
    } catch { skipped++; }
    finally { dir?.closeSync(); }
  }
  return { files, seen, skipped, links, ms: elapsed(start) };
}
const { files, ...listing } = inventory();
assert(files.length > 0);
const started = performance.now();
const before = survey(files);
assert.equal(before.length, files.length);
const report = { listing, pdfs: files.length, initial: count(before), stateMs: elapsed(started) };
const current = files.filter((_, i) => before[i] === 'current').sort().slice(0, 60);
const remote = files.find((_, i) => before[i] === 'remote');
const outside = relative(root, process.cwd());
function denied(name) {
  try { invoke([name], true); return false; }
  catch (err) { return err.status === 2 && err.stdout?.length === 0; }
}
assert(!isAbsolute(outside) && outside.startsWith('../'));
assert(denied(join(root, files[0])));
assert(denied(relative(root, join(process.cwd(), 'coverage.mjs'))));
report.denied = { absolute: true, outside: true };
if (remote && process.argv.includes('--measure')) {
  assert(denied(remote));
  report.denied.remote = true;
}
const nested = files.find(f => f.includes('/'));
const sibling = files.find(f => !f.includes('/'));
if (nested && sibling) {
  const scope = join(folder, nested.split('/')[0]);
  const request = { folder: scope, files: ['../' + sibling, nested.slice(nested.indexOf('/') + 1)], read: false };
  const [escape, inside] = JSON.parse(execFileSync(helper, [], { ...options, input: JSON.stringify(request) }));
  assert.equal(escape, 'denied');
  assert.equal(inside, before[files.indexOf(nested)]);
  report.denied.sibling = true;
}
function spotlight(predicate) {
  const start = performance.now();
  const query = 'kMDItemFSName == "*.pdf"cd' + predicate;
  const matches = execFileSync('/usr/bin/mdfind', ['-0', '-onlyin', root, query],
    { ...options, maxBuffer: 32 * 1024 ** 2 }).toString().split('\0');
  const set = new Set(matches);
  return { set, ms: elapsed(start) };
}
function firstPageWords(input) {
  const png = execFileSync('pdftoppm', ['-singlefile', '-scale-to', '1800', '-png', '-'],
    { ...options, input });
  const text = execFileSync('tesseract', ['stdin', 'stdout', '-l', 'spa'],
    { ...options, input: png }).toString();
  return new Set(text.toLowerCase().match(/\p{L}+/gu) ?? []);
}
function measure() {
  const terms = ['documento', 'fecha', 'total', 'nombre', 'importe'];
  const labels = new Map();
  const sample = [];
  const scans = [];
  const start = performance.now();
  for (const file of current) {
    let step = 'readFailed';
    try {
      const input = invoke([file], true);
      step = 'extractFailed';
      const text = execFileSync('pdftotext', ['-enc', 'UTF-8', '-', '-'], { ...options, input }).toString();
      const words = new Set(text.toLowerCase().match(/\p{L}+/gu) ?? []);
      if (!words.size) {
        const images = execFileSync('pdfimages', ['-list', '-'], { ...options, input }).toString();
        if (/\bimage\b/.test(images)) {
          labels.set(file, 'imageWithoutText');
          step = 'ocrFailed';
          scans.push({ file, words: firstPageWords(input) });
        } else labels.set(file, 'noWords');
      } else {
        labels.set(file, 'text');
        sample.push({ file, words });
      }
    } catch (error) {
      if (step === 'readFailed' && error.status === 3) step = 'invalidHeader';
      if (step === 'readFailed' && error.status === 4) step = 'changed';
      labels.set(file, step);
    }
  }
  report.sample = { selected: current.length, outcomes: count([...labels.values()]), ms: elapsed(start) };
  const names = spotlight('');
  const normalized = new Set([...names.set].map(p => p.normalize('NFC')));
  report.names = { found: files.filter(f => names.set.has(join(root, f))).length,
    normalized: files.filter(f => normalized.has(join(root, f).normalize('NFC'))).length, ms: names.ms };
  report.ocrWithWords = scans.filter(s => s.words.size).length;
  report.terms = {};
  for (const term of terms) {
    const { set, ms } = spotlight(' && kMDItemTextContent == "' + term + '"cd');
    const paths = new Set([...set].map(p => p.normalize('NFC')));
    let both = 0, localOnly = 0, indexOnly = 0, imageHits = 0;
    for (const { file, words } of sample) {
      const hit = paths.has(join(root, file).normalize('NFC'));
      if (words.has(term)) { if (hit) both++; else localOnly++; }
      else if (hit) indexOnly++;
    }
    let ocrOnly = 0;
    for (const {file, words} of scans) {
      if (!words.has(term)) continue;
      if (paths.has(join(root, file).normalize('NFC'))) imageHits++;
      else ocrOnly++;
    }
    report.terms[term] = { both, localOnly, indexOnly, imageHits, ocrOnly, ms };
  }
}
if (process.argv.includes('--measure')) measure();
const after = survey(files);
assert.equal(after.length, before.length);
report.changed = before.filter((s, i) => s !== after[i]).length;
report.maxRssKiB = process.resourceUsage().maxRSS;
console.log(JSON.stringify(report));
