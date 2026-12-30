# Reusing a Claude review

The workflow enables reuse only when MAINTAINER_REVIEW_CACHE is exactly true. Disable the variable to roll back immediately.
It saves only the Claude call. Keep `preparePull`, `evaluatePull` and `publishPull`
and their existing conditions, permissions and fresh evidence checks. Never use
a cache hit to authorize feedback, lab access or integration. CI, Codex, threads,
draft state, device evidence and current revisions remain live policy inputs.

## Contract and limits

* The lookup command emits a SHA-256 key and, only on hit, an `analysis` path.
  It creates the exact local file expected by `handoff.analysis()` exclusively
  with mode 0600. This is a reconstructed reader envelope, not a new Claude
  execution. A fresh action must still supply its own execution file on a miss.
* The key binds repository, PR, head, base, combined merge SHA, entire prepared
  JSON (including title, body and patches), model, workflow, CLAUDE.md and
  pulls.mjs. The base SHA also covers other committed dependencies. Bump the
  policy version in `identity` for policy changes outside Git. Mutable provider
  changes behind a model alias cannot be detected automatically.
* Record recomputes the identity and signs only successful clear decisions with
  empty comment and boolean device flag. The next step's name exposes the flag and a
  domain-separated HMAC using the existing canonical base64 32-byte handoff
  key. Never publish that key. No comments, issue bodies, patches, transcripts,
  PR artifacts or Actions cache archives are read as proof or saved by this module.
* Read the newest 100 runs of workflow 406405739 in repository 1133758283 and
  inspect up to five relevant runs, excluding the current one. Target events
  use PR head SHA. Manual runs require main at the base SHA and the existing PR
  run title. Titles only narrow the search. Require a successful run and a single
  successful `claude-review` job in that attempt, matching repository, workflow
  path and SHA. In that job, `Run Claude review`, `Sign Claude review` and the
  signed marker step must each occur once, succeed and appear in that order.
  The signature binds run ID and attempt. A `review-cache-reused` step with
  skipped Claude and signing steps only advances the
  search. It cannot grant a hit or refresh the original 24-hour TTL measured
  from run creation. Missing records, failures, truncated jobs, key rotation,
  API errors or changed identity force a full review. The bounded search can
  cause additional full reviews. No synchronization beyond workflow concurrency.
* The [step name context](https://docs.github.com/en/actions/reference/workflows-and-actions/contexts)
  supports earlier step outputs. The [runner](https://github.com/actions/runner/blob/main/src/Runner.Worker/ActionRunner.cs)
  can update the timeline name at execution. If the jobs API omits the expanded
  name the next lookup misses. Keep this marker inside the existing job.
  A queued or skipped extra check blocks the single-running-check rule in #110.
* Run `node --test .github/maintainer/{readme,policy,review-cache}.test.mjs` offline. The tests
  replay #110 checks, #115 merge metadata and #119's skipped review, simulate signed steps,
  exercise the action reader and run both commands without network credentials.
  On rollout verify a first fresh clear run, then a repeat while checks are
  pending. Inspect `gh api repos/MrGo2/icloud-mcp/actions/runs/RUN_ID/attempts/ATTEMPT/jobs`
  with the actual IDs. Expect a skipped AI step, an executed policy step and
  a successful `review-cache-reused` step. Confirm changed base causes a fresh
  call. Live wiring is unverified.
* To roll back, disable `MAINTAINER_REVIEW_CACHE`. For permanent removal restore
  the original AI condition and policy input `${{ steps.ai.outputs.execution_file }}`
  and remove lookup, signing and marker steps. Existing signatures are invalid
  under the changed workflow.
