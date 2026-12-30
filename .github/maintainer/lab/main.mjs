import { execFileSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { lstatSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isOwner, path, privateLab, repo, sha } from '../github.mjs';
import { acceptsReport, sameRevision } from '../pulls.mjs';

const directory = join(homedir(), '.config', 'icloud-mcp-lab');
const calendarBlob = 'd0924e69a43bb686c1569d3a56f86f81d3134a93';
const expected = a => ({ head: a.head, base: a.base, combined: a.merge });

export function flags(args) {
  if (args.length > 1 || (args.length && !['--diagnose', '--dry-run', '--run', '--smoke', '--deliver'].includes(args[0]))) {
    throw Error('Invalid mode');
  }
  return args[0] ?? '--dry-run';
}

function identity(a) {
  return { repository: repo, pull: a.pull, head: a.head, base: a.base, merge: a.merge, kind: 'device' };
}

export function pending(i, a) {
  if (!a || a.repository !== repo || a.kind !== 'device' || a.test !== 'calendar-list' ||
      !Number.isSafeInteger(a.pull) || a.pull <= 0 || !Number.isSafeInteger(a.issue) || a.issue <= 0 ||
      ![a.head, a.base, a.merge].every(s => typeof s === 'string' && sha.test(s)) ||
      !/^\d+\.\d+(\.\d+)?$/.test(a.macOS) || !Number.isFinite(Date.parse(a.updated)) ||
      i.number !== a.issue || i.updated_at !== a.updated || i.state !== 'open' || i.pull_request ||
      !isOwner(i.user) || i.performed_via_github_app ||
      i.title !== 'Verify device change #' + a.pull + ' at ' + a.merge) return false;
  try {
    return isDeepStrictEqual(JSON.parse(i.body), {
      ...identity(a), result: 'pending', test: '', environment: '', observed: ''
    });
  } catch { return false; }
}

export function revisionOK(a, pr, main, commit, files, changes) {
  return pr.number === a.pull && pr.draft === false && pr.merged === false && pr.mergeable === true &&
    sameRevision(pr, expected(a)) && main === a.base && commit.sha === a.merge &&
    commit.parents.length === 2 && commit.parents[0].sha === a.base && commit.parents[1].sha === a.head &&
    Array.isArray(changes) && changes.length === pr.changed_files && changes.length === 1 &&
    changes[0]?.filename === 'calendar/local-client.js' && changes[0].status === 'modified' &&
    !changes[0].previous_filename && changes[0].sha === calendarBlob &&
    files.some(f => f.type === 'file' && f.name === 'local-client.js' && f.sha === calendarBlob);
}

export function deviceOK(a, platform, arch, brand, version) {
  return platform === 'darwin' && arch === 'x64' && brand.startsWith('Intel') && version === a.macOS;
}

// A device connectivity observation cannot satisfy acceptsReport, even if copied by hand.
export function reportFor(a) {
  return { scope: 'local-smoke', test: 'calendar-list', environment: 'macOS ' + a.macOS + ' Intel',
    observed: 'Calendar JXA returned nonempty names and matching boolean writable flags.',
    result: 'observed' };
}

export function execute(command, args, timeout = 45000) {
  return execFileSync(command, args, { encoding: 'utf8', timeout, killSignal: 'SIGKILL',
    maxBuffer: 8 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}

export function hold(error) {
  if (error.code === 'ETIMEDOUT') return 'Held: timeout.';
  if (/\bHTTP 401\b/.test(error.stderr)) return 'Held: GitHub HTTP 401.';
  if (/\(-1712\)/.test(error.stderr)) return 'Held: Calendar -1712.';
  return 'Held: check failed.';
}

// Three bounded reads. Never load approvals, issues, event data or PR contents.
async function diagnose() {
  if (process.platform !== 'darwin' || process.arch !== 'x64') return 'Held: Intel Mac required.';
  const read = (command, args) => execute(command, args, 5000);
  try {
    if (!read('/usr/sbin/sysctl', ['-n', 'machdep.cpu.brand_string']).startsWith('Intel')) {
      return 'Held: Intel Mac required.';
    }
    await privateLab(endpoint => {
      const lab = JSON.parse(read('gh', ['api', '--hostname', 'github.com', endpoint]));
      if (lab.has_issues !== true) throw Error('Issues disabled');
      return lab;
    });
    const script = `
      const app = Application('Calendar');
      app.running() && app.calendars.length > 0 ? 'READY' : 'HELD';
    `;
    if (read('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script]) !== 'READY') {
      return 'Held: Calendar unavailable.';
    }
    return 'Local availability observed only. No authorization or PR evidence.';
  } catch (error) {
    return hold(error);
  }
}

// Only this literal is executable. Return a boolean, never Calendar records.
function calendarList() {
  const script = `
    const cals = Application('Calendar').calendars;
    const names = cals.name();
    const flags = cals.writable();
    names.length > 0 && names.length === flags.length &&
      names.every(n => typeof n === 'string' && n.trim().length > 0) &&
      flags.every(w => typeof w === 'boolean') ? 'PASS' : 'FAIL';
  `;
  return execute('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script]) === 'PASS';
}

function api(endpoint, options = []) {
  return JSON.parse(execute('gh', ['api', '--hostname', 'github.com', ...options, endpoint]));
}

function list(endpoint) {
  const pages = api(endpoint, ['--paginate', '--slurp']);
  if (!Array.isArray(pages) || !pages.length || !pages.every(Array.isArray)) throw Error('Incomplete');
  return pages.flat();
}

function requests(lab) {
  return list(lab + '/issues?state=all&creator=MrGo2&per_page=100').filter(i => !i.pull_request && !i.performed_via_github_app && isOwner(i.user));
}

function current(lab, a, issues) {
  const matches = issues.filter(i => i.title === 'Verify device change #' + a.pull + ' at ' + a.merge ||
    acceptsReport(i, a.pull, expected(a), 'device'));
  if (matches.length !== 1 || !pending(matches[0], a)) return false;
  const pull = path + '/pulls/' + a.pull;
  const before = api(pull);
  if (!sameRevision(before, expected(a)) || before.changed_files !== 1) return false;
  const changes = list(pull + '/files?per_page=100');
  const commit = api(path + '/git/commits/' + a.merge);
  const files = api(path + '/contents/calendar?ref=' + a.merge);
  return revisionOK(a, api(pull), api(path + '/git/ref/heads/main').object.sha, commit, files, changes);
}

function readPrivate(file) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077)) throw Error('Not private');
  return JSON.parse(readFileSync(file, 'utf8'));
}

export function reserve(file, value = {}) {
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
}

function intel(a) {
  return process.platform === 'darwin' && process.arch === 'x64' &&
    deviceOK(a, process.platform, process.arch, execute('/usr/sbin/sysctl', ['-n', 'machdep.cpu.brand_string']),
      execute('/usr/bin/sw_vers', ['-productVersion']));
}

export async function main(mode) {
  if (mode === '--diagnose') return diagnose();
  // No catalog entry exercises the proposed server. Reject even legacy passed reports.
  if (mode === '--deliver') return 'Held: local smoke tests cannot certify a PR.';
  if (mode === '--smoke') {
    const macOS = execute('/usr/bin/sw_vers', ['-productVersion']);
    if (!intel({ macOS }) || !calendarList()) return 'Held: Intel Calendar smoke check failed.';
    return 'Calendar access observed locally. No PR evidence generated.';
  }
  if (!['--run', '--dry-run'].includes(mode)) throw Error('Invalid mode');
  const endpoint = await privateLab(api);
  const issues = requests(endpoint);
  const summary = 'Open owner issues: ' + issues.filter(i => i.state === 'open').length;
  const file = join(directory, 'approval.json');
  if (!existsSync(file)) return summary + '. No local approval.';
  const dir = lstatSync(directory);
  if (!dir.isDirectory() || dir.uid !== process.getuid() || (dir.mode & 0o077)) throw Error('Directory');
  const a = readPrivate(file);
  if (!current(endpoint, a, issues)) return 'Held: missing, duplicate, unsupported or stale request.';
  if (!intel(a)) return 'Held: Intel Mac and approved macOS version required.';
  const prefix = join(directory, a.merge);
  const report = prefix + '.smoke.json';
  if (mode === '--dry-run') return 'Eligible for local smoke only. No PR certification.';
  const recheck = async () => (await privateLab(api)) === endpoint && isDeepStrictEqual(readPrivate(file), a) &&
    intel(a) && current(endpoint, a, requests(endpoint)) && pending(api(endpoint + '/issues/' + a.issue), a);
  if (existsSync(prefix + '.attempt')) return 'Already attempted. Inspect the private report or reservation.';
  reserve(prefix + '.attempt', { endpoint, approval: a });
  if (!calendarList() || !await recheck()) return 'Held: device check failed or approval changed.';
  reserve(report, reportFor(a));
  return 'Private smoke observation saved. PR remains unverified.';
}

if (import.meta.main) {
  try {
    const status = await main(flags(process.argv.slice(2)));
    console.log(status);
    if (status.startsWith('Held:')) process.exitCode = 1;
  } catch {
    console.error('Lab stopped. Check mode, private files, reservations, permissions and source completeness.');
    process.exitCode = 1;
  }
}
