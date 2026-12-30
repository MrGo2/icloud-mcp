import { number, ownerId, output, repoId, report, sha } from './github.mjs';

const fields = ['pull', 'head', 'base', 'combined', 'run', 'attempt'];
export function matchesReview(review, expected) {
  return ['head', 'base', 'combined'].every(k => review?.revision?.[k] === expected[k]) &&
    typeof expected.head === 'string' && sha.test(expected.head) &&
    typeof expected.base === 'string' && sha.test(expected.base);
}

const valid = s => ['head', 'base', 'combined'].every(k => typeof s[k] === 'string' && sha.test(s[k])) &&
  ['pull', 'run', 'attempt'].every(k => Number.isSafeInteger(s[k]) && s[k] > 0);

function passed(r) {
  return valid(r) && r.phase === 'decision' && r.owner === ownerId && r.draft === false &&
    r.claude === 'clear' && r.evidence === 'passed' && r.ready === true;
}

// Only the existing owner path can supply a final decision. Never consume a
// previous observation as authorization or copy arbitrary review payloads.
export function observe(scope, { phase, owner, draft, claude, evidence, ready }) {
  const { pull, head, base, combined, run, attempt } = scope;
  const record = { policy: 'maintenance-policy/v1', repository: repoId, pull, head, base, combined,
    run, attempt, phase, owner, draft, claude, evidence, ready };
  return { ...record, verdict: passed(record) ? 'passed' : 'held' };
}

// Compare the decision records of ONE attempt against independent metadata.
// The caller must establish workflow provenance; this is not authentication.
export function verify(records, scope) {
  if (!Array.isArray(records) || records.length !== 1 || !scope) return false;
  const [r] = records;
  return r?.policy === 'maintenance-policy/v1' && r.repository === repoId &&
    fields.every(k => r[k] === scope[k]) && r.verdict === 'passed' && passed(r);
}

export function recordPolicy(pull, revision, facts) {
  const scope = { pull, head: revision.head, base: revision.base, combined: revision.combined,
    run: number(process.env.GITHUB_RUN_ID), attempt: number(process.env.GITHUB_RUN_ATTEMPT) };
  const json = JSON.stringify(observe(scope, facts));
  output('maintenance_policy', json);
  report('maintenance-policy `' + json + '`');
}
