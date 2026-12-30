// A step in claude-review carries only a signed decision, never PR text.
import { createHmac } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { client, digest, number, output, path, repo, repoId, requireThat, sha, trusted } from './github.mjs';
import { analysis } from './handoff.mjs';

const workflow = '.github/workflows/claude-code-review.yml';
const workflowId = 406405739;
const ttl = 24 * 60 * 60 * 1000;

export function key({ repo, model, instructions, policy, context }) {
  const { number: pull, head, base, combined } = context;
  requireThat([repo, model, instructions, policy].every(v => typeof v === 'string' && v.trim()) &&
    [head, base, combined].every(v => typeof v === 'string' && sha.test(v)), 'Incomplete review identity');
  return digest(['review-v1', repo, number(pull), head, base, combined, model, instructions, policy, context]);
}

export function marker(inputs, run, decision, secret) {
  if (decision?.verdict !== 'clear' || typeof decision.device !== 'boolean' || decision.comment !== '') return '';
  const bytes = Buffer.from(secret || '', 'base64');
  requireThat(bytes.length === 32 && bytes.toString('base64') === secret, 'Missing review signing key');
  const flag = decision.device ? 'device' : 'local';
  const mac = createHmac('sha256', bytes).update(JSON.stringify([
    'icloud-review-cache-v1', repoId, workflowId, number(run.id), number(run.run_attempt), key(inputs), flag
  ])).digest('hex');
  return 'review-cache-' + flag + '-' + mac;
}

export async function lookup(inputs, secret, api, now = Date.now(), currentId) {
  try {
    const { head, base, number: pull } = inputs.context;
    const endpoint = path + '/actions/workflows/' + workflowId + '/runs?per_page=100';
    const { workflow_runs: runs } = await api(endpoint);
    let inspected = 0;
    for (const run of runs) {
      if (run.id === currentId) continue;
      const target = run.event === 'pull_request_target' && run.head_sha === head;
      const manual = run.event === 'workflow_dispatch' && run.head_branch === 'main' && run.head_sha === base &&
        (run.display_title === 'Review PR #' + pull || run.display_title?.startsWith('Recovery pull #' + pull + ' '));
      if (!target && !manual) continue;
      const age = now - Date.parse(run.created_at);
      if (++inspected > 5 || !(age >= 0 && age < ttl) || run.repository?.id !== repoId ||
          run.workflow_id !== workflowId || run.path !== workflow ||
          run.status !== 'completed' || run.conclusion !== 'success') return null;
      const { jobs, total_count: count } = await api(path + '/actions/runs/' + number(run.id) +
        '/attempts/' + number(run.run_attempt) + '/jobs?per_page=100');
      const valid = job => job.run_id === run.id && job.run_attempt === run.run_attempt &&
        job.head_sha === run.head_sha && job.status === 'completed' && job.conclusion === 'success';
      const review = jobs.filter(job => job.name === 'claude-review');
      if (jobs.length !== count || review.length !== 1 || !valid(review[0])) return null;
      const steps = review[0].steps;
      const ai = steps.filter(s => s.name === 'Run Claude review');
      const signing = steps.filter(s => s.name === 'Sign Claude review');
      const records = steps.filter(s => s.name.startsWith('review-cache-'));
      if (ai.length !== 1 || signing.length !== 1 || records.length !== 1) return null;
      const [model, signer, record] = [ai[0], signing[0], records[0]];
      if (![model, signer, record].every(s => s.status === 'completed' && Number.isSafeInteger(s.number)) ||
          !(model.number < signer.number && signer.number < record.number) || record.conclusion !== 'success') return null;
      // Never extend a previous review's lifetime by signing a cache hit.
      if (record.name === 'review-cache-reused' && model.conclusion === 'skipped' && signer.conclusion === 'skipped') continue;
      if (model.conclusion !== 'success' || signer.conclusion !== 'success') return null;
      for (const device of [true, false]) {
        const decision = { verdict: 'clear', device, comment: '' };
        if (record.name === marker(inputs, run, decision, secret)) return decision;
      }
      return null;
    }
  } catch { /* Missing evidence always falls through to a fresh review. */ }
  return null;
}

export function restore(decision) {
  const file = join(process.env.RUNNER_TEMP, 'claude-execution-output.json');
  writeFileSync(file, JSON.stringify([{ type: 'result', subtype: 'success', is_error: false,
    structured_output: decision }]), { flag: 'wx', mode: 0o600 });
  return file;
}

function identity(env) {
  trusted();
  requireThat(env.GITHUB_WORKFLOW_REF === repo + '/' + workflow + '@refs/heads/main' &&
    ['pull_request_target', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME), 'Unexpected workflow');
  const context = JSON.parse(readFileSync('review-context.json', 'utf8'));
  const revision = JSON.parse(env.REVISION);
  requireThat(context.number === number(env.SUBJECT) && context.base === env.GITHUB_SHA &&
    ['head', 'base', 'combined'].every(k => context[k] === revision[k]) &&
    Array.isArray(context.files) && context.files.length > 0, 'Unbound review context');
  const instructions = readFileSync(workflow, 'utf8');
  const models = [...instructions.matchAll(/^\s*--model ([\w.-]+)\s*$/gm)];
  requireThat(models.length === 1, 'Expected one pinned review model');
  return { repo, context, model: models[0][1], instructions: digest([instructions, readFileSync('CLAUDE.md', 'utf8')]),
    policy: digest(['v1', readFileSync('.github/maintainer/pulls.mjs', 'utf8')]) };
}

async function main(command, env) {
  if (command === 'lookup') {
    try {
      const inputs = identity(env);
      output('key', key(inputs));
      const hit = await lookup(inputs, env.HANDOFF_KEY, client(env.GH_TOKEN), Date.now(), number(env.GITHUB_RUN_ID));
      if (hit) return output('analysis', restore(hit));
    } catch { /* No output means the AI step must run. */ }
    console.log('No verified review available. Running Claude.');
  } else if (command === 'record') {
    let name = 'review-cache-miss';
    try {
      const inputs = identity(env);
      requireThat(env.CACHE_KEY === key(inputs), 'Review inputs changed');
      name = marker(inputs, { id: env.GITHUB_RUN_ID, run_attempt: env.GITHUB_RUN_ATTEMPT },
        analysis(), env.HANDOFF_KEY) || name;
    } catch { /* A non-reusable review is still evaluated by policy. */ }
    output('name', name);
  } else throw Error('Expected lookup or record');
}

if (import.meta.main) await main(process.argv[2], process.env);
