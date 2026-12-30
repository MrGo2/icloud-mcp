import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { path, repo, sha } from '../github.mjs';

const execute = promisify(execFile);
const count = n => Number.isSafeInteger(n) && n >= 0;
const id = n => count(n) && n > 0;

async function get(url) {
  const { stdout } = await execute('gh', ['api', '--hostname', 'github.com', '--method', 'GET', path + url],
    { timeout: 20000, maxBuffer: 16 * 1024 * 1024 });
  return JSON.parse(stdout);
}

// Keep verified rows when a page fails, repeats or changes its advertised total.
async function pages(read, route, key, limit, maxPages) {
  const rows = new Map();
  let total;
  let incomplete = false;
  for (let page = 1; page <= maxPages; page++) {
    try {
      const data = await read(route + (route.includes('?') ? '&' : '?') + 'per_page=100&page=' + page);
      const items = key ? data[key] : data;
      if (!Array.isArray(items)) break;
      if (key) {
        if (!count(data.total_count)) break;
        total ??= data.total_count;
        if (total !== data.total_count) incomplete = true;
      }
      const previous = rows.size;
      for (const item of items) {
        const identity = item?.id ?? item?.number ?? item?.name;
        if (!identity || rows.has(identity)) incomplete = true;
        else rows.set(identity, item);
      }
      if (key && rows.size > total) incomplete = true;
      if (key ? rows.size >= Math.min(total, limit) : items.length < 100) {
        return { items: [...rows.values()].slice(0, limit), incomplete };
      }
      if (previous === rows.size) break;
    } catch { break; }
  }
  return { items: [...rows.values()].slice(0, limit), incomplete: true };
}

async function pool(items, fn) {
  const iterator = items.entries();
  const results = [];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (const [index, item] of iterator) results[index] = await fn(item);
  }));
  return results;
}

export function classifyRun(jobs) {
  let aiSteps = 0;
  let incomplete = false;
  const active = jobs.filter(job => job.conclusion !== 'skipped');
  for (const job of active) {
    if (!job.conclusion || !job.name || !Array.isArray(job.steps)) incomplete = true;
    if (!Array.isArray(job.steps)) continue;
    if (job.conclusion === 'success' && !job.steps.length) incomplete = true;
    for (const step of job.steps) {
      if (!step?.name) incomplete = true;
      const namedReview = job.name === 'claude-review' && step?.name === 'Run Claude review';
      if (!namedReview && !/^Run anthropics\/claude-code-action@\S+$/.test(step?.name)) continue;
      if (step.conclusion === 'skipped') continue;
      if (step.started_at) aiSteps++;
      else incomplete = true;
    }
  }
  return { aiSteps, incomplete, boardOnly: !incomplete && active.length === 1 && active[0].name === 'board' && !aiSteps };
}

function counters() {
  return { runs: 0, success: 0, skipped: 0, failed: 0, other: 0, aiSteps: 0, boardOnly: 0, incomplete: false };
}

export async function collectMetrics(read = get) {
  const list = await pages(read, '/actions/runs', 'workflow_runs', 100, 3);
  const totals = { ...counters(), incomplete: list.incomplete, cost: null };
  const groups = new Map();
  await pool(list.items, async run => {
    const workflow = run.path ?? null;
    const event = run.event ?? null;
    const key = JSON.stringify([workflow, event]);
    if (!groups.has(key)) groups.set(key, { workflow, event, ...counters() });
    const category = run.conclusion === 'failure' ? 'failed' :
      ['success', 'skipped'].includes(run.conclusion) ? run.conclusion : 'other';
    const jobs = id(run.id) && id(run.run_attempt)
      ? await pages(read, `/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`, 'jobs', Infinity, 3)
      : { incomplete: true, items: [] };
    const activity = classifyRun(jobs.items);
    const partial = jobs.incomplete || activity.incomplete || !workflow || !event ||
      run.status !== 'completed' || !run.conclusion || (!jobs.items.length && category !== 'skipped');
    for (const row of [totals, groups.get(key)]) {
      row.runs++;
      row[category]++;
      row.aiSteps += activity.aiSteps;
      if (!partial && activity.boardOnly) row.boardOnly++;
      if (partial) row.incomplete = true;
    }
  });
  return { ...totals, groups: [...groups.values()] };
}

function unrelatedHistory(error, base, head) {
  try {
    const response = JSON.parse(error.stdout);
    return response.status === '404' && response.message === `No common ancestor between ${base} and ${head}.`;
  } catch { return false; }
}

export async function inventoryBranches(read = get) {
  const [refs, pulls] = await Promise.all([
    pages(read, '/branches', null, 200, 2),
    pages(read, '/pulls?state=all', null, 500, 5),
  ]);
  const main = refs.items.find(b => b.name === 'main')?.commit?.sha;
  let incomplete = refs.incomplete || pulls.incomplete || !sha.test(main) ||
    pulls.items.some(p => !p.head?.ref || !sha.test(p.head.sha) || !p.base?.ref || !id(p.number) ||
      !['closed', 'open'].includes(p.state) || (p.state === 'open' && !p.head.repo?.full_name));
  const branches = await pool(refs.items, async branch => {
    const head = branch.commit?.sha;
    const related = pulls.items.filter(p => p.head?.ref === branch.name &&
      p.head.repo?.full_name?.toLowerCase() === repo.toLowerCase());
    const open = pulls.items.filter(p => p.state === 'open' &&
      (p.base?.ref === branch.name || related.includes(p))).map(p => p.number);
    const merged = related.filter(p => p.head.sha === head && p.base?.ref === 'main' &&
      p.state === 'closed' && p.merged_at).map(p => p.number);
    const row = { name: branch.name, sha: head, protected: branch.protected, open, merged,
      ahead: null, behind: null, unrelated: false, candidate: false };
    if (!sha.test(main) || !sha.test(head) || typeof branch.protected !== 'boolean' || !branch.name) {
      incomplete = true;
      return row;
    }
    try {
      const diff = main === head ? { ahead_by: 0, behind_by: 0 } :
        await read(`/compare/${main}...${head}?per_page=1`);
      if (!count(diff.ahead_by) || !count(diff.behind_by)) throw Error('Missing comparison');
      row.ahead = diff.ahead_by;
      row.behind = diff.behind_by;
      row.candidate = branch.name !== 'main' && !branch.protected && !row.ahead && !open.length && merged.length > 0;
    } catch (error) {
      if (unrelatedHistory(error, main, head)) row.unrelated = true;
      else incomplete = true;
    }
    return row;
  });
  if (incomplete) for (const branch of branches) branch.candidate = false;
  return { main, incomplete, branches };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length !== 1 || !['--json', '--branches'].includes(args[0])) {
    console.error('Usage: node .github/maintainer/metrics/main.mjs --json | --branches');
    process.exitCode = 1;
  } else {
    const report = await (args[0] === '--json' ? collectMetrics() : inventoryBranches());
    console.log(JSON.stringify(report, null, 2));
    if (report.incomplete) process.exitCode = 2;
  }
}
