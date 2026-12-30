# CI and marketplace checks

Both workflows keep the required job names and the final verified checkout step.
Only first attempts on the same PR and workflow can cancel one another.
Retries use the original run ID and disable cancellation. Rerunning an old
revision therefore leaves the current validation in place, even when the
recovery service does not retry cancelled checks. Pushes and manual builds
also use run IDs. The README publisher retains its own lock and owner checks.

| Work | Existing Markdown edits only | Other changes, main or unknown |
| --- | --- | --- |
| test on macOS | Root and nested maintainer tests, Daybook, live README measurements | Same plus pnpm test |
| inspector | Official MCP tools/list | Same |
| catalogs | Manifest, runtime, permission and skill tests | Same plus archive build, hashes and ZIP checks |

Only manual builds upload artifacts. The pnpm jobs retain their existing cache.
There are still three required jobs. The reduction is two steps per qualifying
PR run, with no estimate of billed minutes or runner availability.

## Decision and trust boundary

The macOS test job fetches full history so the four proposal regressions
for #117 and #18 can read the original changes and their parents. The catalog
job needs only the merge and its parents (depth 2). Before installing dependencies,
they extract the standalone selector from the event's base SHA into a temporary
directory. The candidate's copy cannot select checks. Treat changes to workflow
YAML itself as privileged review material. A pull_request workflow can change
its own instructions. This selector does not replace repository rules or review.

Only a successful selector returning exactly `docs=true` reduces work.
On the first rollout the base lacks the selector, so both workflows run in full.
The CLI checks the event, checkout SHA and ordered parents, then reads the entire
local base-to-merge diff. No paginated PR file list or remote request is needed.
Missing history, Git errors, oversized output and malformed records default to
full. Renames appear as deletions and additions. Only edits of regular 100644
files named README.md at the root or simple Markdown paths under docs qualify.

`scope(files)` returns `{ full: boolean }`. Supply a complete array of modified
path strings or GitHub file records with filename and status. Strings assert
that the caller already checked modification status. Pass an empty array on
uncertainty. Arrays marked truncated or incomplete and lists of 3,000 or more
entries always require full work. Production uses `fromDiff(raw)` with NUL
delimiters and `mergeScope(base, head, merge)` to check Git provenance.

## Local replay

Run from the repository root with Node 24 and local merge history. This reads
existing objects without changing the branch, contacting GitHub or publishing.

```sh
git rev-parse --is-shallow-repository  # expect false
node --test .github/maintainer/proposal/main.test.mjs  # expect zero skipped
node --test .github/maintainer/*.test.mjs .github/maintainer/*/*.test.mjs test/marketplaces.test.js
actionlint .github/workflows/ci.yml .github/workflows/marketplaces.yml
node --input-type=module <<'JS'
import { execFileSync } from 'node:child_process';
import { fromDiff, scope } from './.github/maintainer/ci-scope.mjs';
for (const rev of ['9f39145', 'eabedc3']) {
  const raw = execFileSync('git', ['diff', '--raw', '-z', '--no-renames', rev + '^', rev, '--']);
  console.log(rev, fromDiff(raw.toString()));
}
console.log('#117', scope(['notes/local-client.js', 'test/notes-local.test.js']));
JS
```

Expect full=false for #113 (README refresh ce669e4), full=true for #121
(workflow and maintainer changes) and full=true for #117 (Notes).
After rollout verify all three jobs record the current merge SHA, a superseded
first attempt stops, and the next main push runs all steps. While a newer PR
run is active, rerun an older revision and verify the newer run continues.
Inspect manual packaging
on the next authorized build. Never use a cancelled run as merge evidence.

## Rollback

Remove the two step conditions referencing steps.scope.outputs.docs to force
full work immediately through a reviewed change. To undo scheduling as well,
remove the two top-level concurrency blocks. Keep the publisher lock, checkout
verification and all required jobs. Revert the module together for a complete
rollback, including its workflow assertions.
