# Maintenance policy observation

The existing owner publisher remains the only integration path. No new job, check run,
commit status, comment, credential, permission or auto-merge request is created.
Do not require the review workflow as a head check. Its trusted checkout is main
and a skipped job or successful preview is insufficient evidence.

## Reading a run

The step summary and log contain a line beginning with `maintenance-policy` and
the step and job output `maintenance_policy` contains the same JSON. Count one
source only. The schema is `maintenance-policy/v1`. The repository ID, pull number,
head, base, combined (test merge), run ID and attempt identify the observation.
Only fixed decision codes and public metadata are included.

* A review record is always held. Even a clear preview with passing CI lacks final
  owner validation. The sealed Claude handoff includes the exact revision tuple.
  Keep the existing revision, payload and operation outputs when adding caching.
  Never reuse a policy observation or bypass evaluatePull on a cache hit.
* A decision record can pass only on the merge path after publisher identity,
  Claude, current main and merge parents, reviews and conversations, Codex, required
  CI provenance and checkout, protection, file classification and any required
  private report have been checked. The publisher reads the PR again before
  integration. A stale revision, exception, draft, feedback or lab request may
  yield no decision record. Treat absence as held.
* A pass describes the pre-write decision. It does not prove that the merge
  succeeded. Check the owner, resulting parents and tree and post-merge main CI
  separately. A concurrent change can occur between the final read and write.

For offline comparison import `verify` from `maintenance-policy.mjs`. Supply an array
of decision records for one attempt and independently obtained metadata
`{ pull, head, base, combined, run, attempt }` with numeric IDs. Require exactly one
record from the trusted decision step. Verify repository, workflow revision,
attempt and successful execution independently. The JSON is unsigned and the
helper checks consistency only. Never accept copied log text as authorization.

## Equivalence and rollback

Run `node --test .github/maintainer/maintenance-policy.test.mjs` from the root.
The offline tests replay public PR metadata and perturb individual conditions.
They do not demonstrate live equivalence. In a private rehearsal compare the
owner decision and resulting tree against a candidate head-bound check on the
same tuple. Include a clean case, #119 draft, stale Codex, changed head, advanced
main, changed merge tree, new unresolved thread, skipped CI, invalid or withdrawn
private evidence, duplicate delivery, rerun and cancellation. Require the candidate
to invalidate every stale pass before integration, preserve owner attribution
and verify the resulting main commit. Never use this change to approve itself.

Native auto-merge stays disabled by this implementation. A head-only result cannot
demonstrate invalidation on later thread, report or base changes. Before any future
switch, prove equivalent enforcement at merge time and ensure a single writer.
For a future rollback, stop new requests, cancel queued native merges, reconcile
actual merge state, restore previous protection and then resume the owner path
with fresh reviews. To remove observation alone, revert the policy module,
pull handler and workflow output changes together after draining active runs.
No repository setting needs changing for this version.
