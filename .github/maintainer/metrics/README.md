# Maintenance activity and branch inventory

Use Node 24.2+ and an authenticated GitHub CLI with read access to Actions,
contents and pull requests on MrGo2/icloud-mcp. From the repository root:

```sh
node --test .github/maintainer/metrics/main.test.mjs
node .github/maintainer/metrics/main.mjs --json
node .github/maintainer/metrics/main.mjs --branches
```

Both reports are read-only simulations. They use GET requests to github.com
and write JSON to stdout. Exit 0 means complete, 2 means partial data and
1 means invalid arguments. Check `incomplete` before using any counts.
A missing page, repeated row, timeout, API failure or unverified page limit
can leave a partial report. Never infer inactivity from a partial report.
There are no stored snapshots or changes to undo. To roll back, remove
any caller imports first, then revert this directory.

## Actions

Import `collectMetrics` from `./main.mjs` and await it once per report.
It returns the latest 100 repository runs in API order (fewer if the
repository has fewer), using only the attempt listed for each run. This is
a rolling sample, independent of calendar days. It does not measure earlier
attempts. Do not sum overlapping samples.

- Integer fields `runs`, `success`, `skipped`, `failed` and `other` count runs.
  Only conclusion `failure` goes into `failed`. All remaining conclusions,
  including cancellations and timeouts, go into `other`. An unfinished run
  also makes the report incomplete. A successful job with an empty step
  list marks both the group and report incomplete. It cannot establish
  board-only activity or the absence of an AI step.
- `aiSteps` counts started, non-skipped steps named
  `Run anthropics/claude-code-action@…` in active jobs and `Run Claude review` within `claude-review`. Cleanup steps,
  skipped jobs and job names alone contribute nothing. A failed action
  can still have started. Other custom step names, other providers and native
  Codex reviews are outside this measure. Step metadata cannot prove a
  model call, token consumption or savings. `cost` is always null.
- `boardOnly` counts complete runs whose only non-skipped job was
  `board` and which had zero observed AI steps. It measures activity
  independently of success. Public run 52460296063 is the regression case.
- `incomplete` is boolean. `groups` is an array with the same counters
  and completeness flag per `workflow` (file path) and `event` (trigger).
  Use the top-level flag for coverage across groups.

Requests use 100 rows per page, up to three run pages and three job pages
per run, four concurrent job readers and a 20-second timeout per request.
A full sample normally needs 101 GETs. No branch reads occur in this mode.

## Branches

`inventoryBranches()` returns the sampled `main` SHA, `incomplete` and a
`branches` array. The list and PR history are fetched independently, up
to two and five pages of 100 respectively. A full last page at the cap is
ambiguous and disables all candidates. Up to four comparisons run at once.
Each compares the sampled main SHA with the sampled branch SHA.
`ahead` and `behind` are commit counts. For an explicit GitHub response
that the two SHAs have no common ancestor, both are null and `unrelated`
is true. Other comparison failures make the inventory incomplete.

Each row includes `name`, `sha`, `protected`, open PR numbers using this
branch as a local head or as a base (including PRs from forks) in
`open`, and PR numbers merged into main at that
exact head (`merged`). A `candidate` is for manual review only. It must
be unprotected, distinct from main, have zero unique commits, no open PR
and a matching merged PR. Even a merged PR can leave unique commits,
as in #83. Incomplete inventories disable all candidates. These reads
are not atomic. Recheck live references and protection before any decision.
This tool has no deletion mode.
