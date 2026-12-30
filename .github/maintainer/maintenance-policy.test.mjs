import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchesReview, observe, verify } from './maintenance-policy.mjs';
import { checksFor, codexReview } from './checks.mjs';
import { confirm, repoId, ownerId } from './github.mjs';

// Public revision tuples from readme.test and lab/main.test. Replay the decision
// boundary, not the historical contents of private reports or owner credentials.
const revision = {
  head: 'f73d55ea4f09c7e37149f574936de584c3316314', base: '8af8047f1591baa2ecb33ed9d6a9edfa106c6ab6',
  combined: '9766722584a45d8d01ad27a00a07886990fac5ae'
};
const scope = { pull: 110, ...revision, run: 52185502185, attempt: 1 };
const decision = { phase: 'decision', owner: ownerId, claude: 'clear', evidence: 'passed', ready: true };

test('draft #119 never passes even with a full revision tuple', () => {
  const draft = { ...scope, pull: 119, head: 'b12c444e161d7424e84b46200ff4f0042e5c493c',
    base: 'eabedc338422c72cf367bb33dbc9381030287475', combined: '7394de6428352f9b499a0ff578c375fb787caa01' };
  const { verdict } = observe(draft, { ...decision, draft: true });
  assert.notEqual(verdict, 'passed');
});

test('#110 replay needs one final owner decision for this exact revision and attempt', () => {
  const record = observe(scope, { ...decision, draft: false });
  assert.equal(record.repository, repoId);
  assert.equal(verify([record], scope), true);
  assert.equal(verify([], scope), false);
  assert.equal(verify([record, record], scope), false);
  assert.ok(matchesReview({ revision }, revision));
  assert.ok(!matchesReview({}, revision));
  for (const [key, value] of Object.entries({ head: scope.base, base: scope.head, combined: scope.head,
    run: 52185973997, attempt: 2, pull: 119 })) {
    const changed = { ...scope, [key]: value };
    assert.equal(verify([record], changed), false);
    if (key in revision) assert.ok(!matchesReview({ revision }, changed));
  }
  for (const change of [{ phase: 'review' }, { owner: undefined }, { ready: false }, { draft: undefined },
    { evidence: undefined }, { evidence: 'pending private test report validation' },
    { evidence: 'missing device verification' }, { claude: 'changes' }, { claude: 'uncertain' }]) {
    const held = observe(scope, { ...decision, draft: false, ...change });
    assert.equal(verify([held], scope), false);
    assert.equal(verify([{ ...held, verdict: 'passed' }], scope), false);
  }
});

test('ambiguous publication is reconciled by reading once without repeating the write', async () => {
  const record = observe(scope, { ...decision, draft: false });
  const published = [];
  await confirm(() => {
    published.push(record);
    throw new Error('response lost');
  }, () => published, records => verify(records, scope));
  assert.deepEqual(published, [record]);
});

test('#86 old Codex record and skipped required job cannot count as success', async () => {
  const head = 'd0ff4f6b10e7f87fbf7c662ed38f47193a20492c';
  const review = codexReview([{ user: { id: 199175422, type: 'Bot' }, performed_via_github_app: { id: 1144995 },
    body: '<!-- codex-review-state:v1 {"code_review":{"commit_sha":"b3864e2381055e30191888ee7bb1c5d18bd796f6"}} -->' }], head);
  assert.equal(review, 'different revision');
  const api = { list: async () => [['test', 161372721718], ['inspector', 161372721247], ['catalogs', 161372721434]]
    .map(([name, id]) => ({ name, id, app: { id: 15368 }, head_sha: scope.head, status: 'completed',
      conclusion: name === 'test' ? 'skipped' : 'success' })) };
  const ci = await checksFor(api, revision);
  assert.equal(ci, 'failed or skipped');
  for (const evidence of ['Codex ' + review, 'CI ' + ci]) {
    assert.notEqual(observe(scope, { ...decision, draft: false, evidence }).verdict, 'passed');
  }
});
