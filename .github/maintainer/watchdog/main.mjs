import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { homedir } from 'node:os';
import { join } from 'node:path';

const repo = 'repos/MrGo2/icloud-mcp';
const workflow = repo + '/actions/workflows/issue-triage.yml';
const grace = 45 * 60_000;
const ownerId = 145497268;
export const failures = ['invalid-state', 'wrong-owner', 'unavailable', 'uncertain', 'locked', 'state-error'];

function gh(...args) {
  return execFileSync('gh', ['api', '--hostname', 'github.com', ...args], {
    encoding: 'utf8', timeout: 30_000, maxBuffer: 8 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GH_PROMPT_DISABLED: '1' },
  });
}

function pages(path, key) {
  const rows = [];
  const seen = new Set();
  for (let page = 1; page <= 10; page++) {
    const data = JSON.parse(gh(path + '&per_page=100&page=' + page));
    for (const row of data[key]) {
      if (!Number.isSafeInteger(row.id) || seen.has(row.id)) throw Error('invalid page');
      seen.add(row.id);
      rows.push(row);
    }
    if (rows.length === data.total_count) return rows;
    if (data[key].length < 100) break;
  }
  throw Error('incomplete history');
}

const github = {
  activity: () => JSON.parse(gh('graphql', '-f', `query=query {
    repository(owner:"MrGo2", name:"icloud-mcp") {
      issues(states:OPEN) { totalCount }
      pullRequests(states:OPEN) { totalCount }
      ref(qualifiedName:"refs/heads/main") { target { oid } }
    }
  }`)),
  pushes: head => pages(repo + '/actions/runs?event=push&head_sha=' + head, 'workflow_runs'),
  runs(now) {
    const start = new Date(now - 86400000).toISOString();
    return pages(workflow + '/runs?branch=main&created=' + encodeURIComponent('>=' + start), 'workflow_runs');
  },
  recovered(id) {
    const jobs = pages(repo + '/actions/runs/' + id + '/jobs?filter=latest', 'jobs');
    const recover = jobs.find(job => job.name === 'recover');
    if (!recover) throw Error('missing job');
    return recover.conclusion === 'success';
  },
  enabled: () => JSON.parse(gh(repo + '/actions/variables/MAINTAINER_RECOVERY')).value === 'true',
  owner: () => JSON.parse(gh('user')).id === ownerId,
  dispatch: () => gh('--method', 'POST', workflow + '/dispatches', '-f', 'ref=main', '-f', 'inputs[mode]=sweep'),
};

// A hint can suppress an otherwise eligible sweep only with positive evidence.
// No date cutoff: an old PR can acquire a private lab report without a public update.
function activity(api) {
  try {
    const response = api.activity();
    const repository = response.data.repository;
    if (response.errors?.length) return 'unknown';
    const counts = [repository.issues.totalCount, repository.pullRequests.totalCount];
    if (!counts.every(n => Number.isSafeInteger(n) && n >= 0)) return 'unknown';
    if (counts.some(n => n > 0)) return 'open';
    const head = repository.ref.target.oid;
    if (typeof head !== 'string' || !/^[a-f0-9]{40}$/.test(head)) return 'unknown';
    const runs = api.pushes(head);
    // Same validation workflows as checks.mjs. Ryzen installs this file alone.
    for (const id of [330053397, 460621341]) {
      const run = runs.find(r => r.workflow_id === id);
      if (!run || run.head_sha !== head || run.event !== 'push' || run.head_branch !== 'main') return 'unknown';
      if (run.status !== 'completed' || run.conclusion !== 'success') return 'validation';
    }
    return 'idle';
  } catch {
    return 'unknown';
  }
}

function assess(api, now, skipIdle) {
  const candidates = api.runs(now).filter(run => (run.event === 'schedule' && run.display_title !== 'Daily board reconciliation') ||
    (run.event === 'workflow_dispatch' && run.display_title === 'Check stalled work'));
  if (candidates.some(run => run.status !== 'completed')) return { status: 'active' };
  const successes = candidates.filter(run => run.conclusion === 'success')
    .map(run => ({ id: run.id, age: now - Date.parse(run.updated_at) }))
    .sort((a, b) => a.age - b.age);
  let ageMinutes = null;
  for (const { id, age } of successes) {
    if (!Number.isFinite(age)) throw Error('invalid date');
    if (!api.recovered(id)) continue;
    ageMinutes = Math.floor(age / 60000);
    if (age < grace) return { status: 'recent', ageMinutes };
    break;
  }
  if (!api.enabled()) return { status: 'disabled', ageMinutes };
  if (!api.owner()) return { status: 'wrong-owner', ageMinutes };
  if (skipIdle) {
    const hint = activity(api);
    return { status: hint === 'idle' ? 'idle' : 'would-sweep', ageMinutes, activity: hint };
  }
  return { status: 'would-sweep', ageMinutes };
}

function reserve(dir, now) {
  const file = join(dir, 'next');
  writeFileSync(file + '.tmp', String(now + grace), { mode: 0o600 });
  renameSync(file + '.tmp', file);
}

export function monitor(api, { now = Date.now(), apply = false, dir, skipIdle = false } = {}) {
  let lock;
  try {
    if (apply) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      // Only the OS file lock is transactional. The separate cooldown must survive SIGKILL.
      lock = new DatabaseSync(join(dir, 'lock.sqlite'));
      try {
        lock.exec('BEGIN IMMEDIATE');
      } catch (error) {
        if (error.errcode === 5) return { status: 'locked' }; // SQLITE_BUSY
        throw error;
      }
    }
    if (dir) {
      try {
        const next = Number(readFileSync(join(dir, 'next'), 'utf8'));
        if (!Number.isSafeInteger(next) || next <= 0) return { status: 'invalid-state' };
        if (now < next) return { status: 'cooldown' };
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    let result;
    try {
      result = assess(api, now, skipIdle);
    } catch {
      if (apply) reserve(dir, now);
      return { status: 'unavailable' };
    }
    if (!apply) return result;
    if (result.status === 'wrong-owner') reserve(dir, now);
    if (result.status !== 'would-sweep') return result;
    reserve(dir, now);
    try {
      api.dispatch();
    } catch {
      return { status: 'uncertain' };
    }
    return { ...result, status: 'requested' };
  } finally {
    lock?.close();
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && !['--dry-run', '--apply'].includes(args[0]))) {
    console.error('Usage: node main.mjs [--dry-run | --apply]');
    process.exitCode = 2;
  } else {
    try {
      const dir = join(process.env.XDG_STATE_HOME || join(homedir(), '.local/state'), 'icloud-watchdog');
      const result = monitor(github, { apply: args[0] === '--apply', dir,
        skipIdle: process.env.ICLOUD_WATCHDOG_SKIP_IDLE === 'true' });
      console.log(JSON.stringify(result));
      if (failures.includes(result.status)) {
        process.exitCode = 1;
      }
    } catch {
      console.error('watchdog: state error');
      process.exitCode = 1;
    }
  }
}
