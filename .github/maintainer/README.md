# iCloud MCP maintenance

These Node scripts run in the repository’s existing GitHub Actions workflows. They are excluded from the npm package and the desktop bundle. The server does not read maintenance credentials.

## Responsibilities

- **Issue triage** reads the latest thread, labels, release, references in Git history, and recent issues. A new comment from the original reporter resumes an open issue. The publisher checks the thread again, preserves existing priority and type labels, and records a receipt in the response. A reply from the maintainer or the previous triage service prevents a second opening reply. Unclear or sensitive reports require private review.
- **Claude Code** can propose a small correction. The owner can also request one by commenting `@claude fix` on an issue. A separate hosted macOS job checks the unchanged suite, reproduces an assertion failure, applies the proposed edit, then runs the targeted and full tests. The writer reconstructs the edits on a fresh checkout. Only a draft PR on a dedicated branch is allowed. Existing proposals are never overwritten.
- **CI** and **Plugin marketplaces** run pull request code with read-only permissions. Each required job records the commit actually checked out. macOS starts on the standard Intel pool and retries on Apple Silicon when capacity is constrained. These jobs never receive publishing credentials or Apple accounts.
- **Claude Code Review** checks out the trusted base and reads the proposed diff as text, including for forks. Native Codex reviews retain their own attribution. The integration decision checks the exact head, base and merge commit, the expected GitHub Actions workflows, completed successful checks, unresolved discussions, and the most recent authenticated Codex result. An older review, an omitted job or a changed revision puts integration on hold.
- **Release** runs on an owner version tag. It verifies the tag on main, tests, package contents, descriptors and changelog. It stages the package through npm trusted publishing. After 2FA approval it checks the downloadable npm archive and commit, MCP registration, desktop bundle, draft attachment and public download. If npm lists the version before the archive is available, a 404 triggers up to twelve new download attempts at 30-second intervals. A persistent miss stops distribution without submitting the package again. Distribution credentials and the GitHub release author are separate.

## README maintenance

The macOS test job starts the source server and the pinned plugins and requests only initialization and tool listings. It compares each service with the default and optional Photos catalogs. It checks read-only behavior against the full list and counts the declared Drive tools without granting access to a folder.

The guide distinguishes the source version from the latest npm install and the exact plugin dependency. The version summary, plugin table and changelog heading live between paired `sync` comments. Keep additional prose outside those blocks. The renderer also updates the service totals, Node.js requirement, quick-start commands and download links. It expands relative documentation links for npm and checks local targets and headings without following external links.

When a tested owner push to `main` needs a change and `MAINTAINER_MERGE` is enabled, a separate job in `icloud-publisher` checks out that exact commit. Both the original push and any rerun must come from the owner. The publisher receives only integer counts from the test job, regenerates the guide and opens one README-only PR under the verified owner account. The usual reviews and checks apply. A matching guide produces no PR. A rerun recognizes an existing proposal for the same commit and never overwrites a branch.

GitHub counts the review job itself as a pending check. Only for a single owner-generated README commit can a review proceed while its own check is running. It verifies the current run and job IDs, the commit parent and file, all other checks and the combined commit status. The publisher repeats those checks before merging. Branch protection and the required CI jobs still apply.

If main changes during a review, only a new verified proposal can supersede an earlier one. The publisher checks the previous branch, owner, title, description, commit parent and sole README change before closing it. Edited proposals stay open.

For a local preview on macOS, install the locked dependencies with `pnpm install --frozen-lockfile` and `npm ci --prefix plugins/daybook-by-mrgo2 --ignore-scripts`. Run `node .github/maintainer/readme-measure.mjs` to check the guide or add `--write` to apply the result locally. If a link target is missing or measurements disagree, CI stops before publication. Fix the source of the mismatch and rerun the checks.

## Protected configuration

Keep personal credentials in protected environments. Restrict `icloud-project` to main and `icloud-publisher` to main and release tags. Use an owner token with the least required permissions for each job and rotate before expiry. The analysis job uses the existing `CLAUDE_CODE_OAUTH_TOKEN` subscription credential. A separate, random 32-byte repository secret, `MAINTAINER_HANDOFF_KEY` (base64), encrypts proposed responses and edits between jobs. It grants no account access. Rotate it when no maintenance job is running. No paid API fallback is configured.

| Environment | Secret | Environment variable |
| --- | --- | --- |
| `icloud-publisher` | `MAINTAINER_TOKEN` for issue, pull request and content writes on this repository and its private lab | `MAINTAINER_LAB_ID` |
| `icloud-project` | `PROJECTS_TOKEN` with personal Projects access | `MAINTAINER_PROJECT_NUMBER` |

The repository variables `MAINTAINER_BOARD`, `MAINTAINER_REPLIES`, `MAINTAINER_FIXES` and `MAINTAINER_MERGE` must each be `true` for the corresponding operation. Keep them off until the protected checks succeed. Missing credentials stop publication. The release path never substitutes the Actions bot.

## Recover stalled work

Set `MAINTAINER_RECOVERY=true` to enable the recovery jobs in **Issue triage**. On the default branch, GitHub schedules them at minutes 13 and 43 of each hour. A scheduled run can be delayed. Choose **inspect** to see a read-only plan or **sweep** to apply it immediately. Disable the variable to pause both jobs. The existing per-operation switches still apply.

- Edits to the issue title, description or a reporter comment can restart triage. An outdated answer is discarded. The publisher checks the latest thread before posting. A previous receipt or a maintainer reply prevents duplicate answers. A linked open pull request prevents the automatic fix job from preparing a competing patch.
- Recovery looks at open conversations updated in the last 14 days. It gives the first review 12 minutes before requesting another one. A completed lab report can also resume an older pull request. Each pass makes at most four requests. The run title records a fingerprint of the conversation or review state. A queued or completed assessment suppresses duplicates. A failed assessment gets one more attempt for that state.
- Closed discussions, delayed checks, fresh Codex results and device reports lead to a new assessment. Every merge still requires the normal review, provenance and branch checks. Resolving a thread cannot override an outstanding Codex finding. If a provider is unavailable, the next pass can retry without treating the outage as approval.
- GitHub reads retry twice on transient errors. The service checks the outcome of an uncertain publication before proceeding. The recovery job only retries interrupted validation runs. A failed assertion, a user cancellation or a release stays out of that path.

The protected lab step passes matching report numbers to a separate job on the trusted main checkout. Only that second job has `actions: write`. It uses the repository token to request a new assessment or a specific CI run. It has no personal token, installs no dependencies and never executes the proposed code. A repository-token dispatch can only enter **recover** mode on the two assessment workflows.

Set `MAINTAINER_FORK_CHECKS=true` to authorize individual CI and marketplace runs for eligible first-time contributors. GitHub's fork policy remains enabled. The public fork, contributor, head, branch, workflow ID and file must match. The scope is limited to ten ordinary source, test or documentation files and 450 changed lines. Renames, deletions, protected files and changes outside that list need a maintainer. A clean Codex review and resolved conversations are required. The job checks the merge revision and base again before each approval. Only GitHub-hosted pull request checks with read-only permissions execute the change.

With both recovery switches enabled, a Codex review summary can also release those checks as soon as the review finishes. **Review notification for PR** reads the latest summary and PR state from GitHub. It can only approve the two held checks on that PR. It has no lab access and cannot dispatch a review, merge, or post a reply. This path works independently of the scheduled pass. In Actions, filter **Issue triage** by the `schedule` event to check delivery of the periodic pass. Manual inspections, sweeps and review notifications are separate events.

## Verify automatic pull request reviews

GitHub [blocks `pull_request_target` by default in public repositories](https://docs.github.com/en/actions/reference/security/securely-using-pull_request_target#default-policy-for-pull_request_target). In **Settings → Actions → Policies**, scope the event policy to `.github/workflows/claude-code-review.yml` alone. Allow only `pull_request_target` and `workflow_dispatch` for that file. Keep the checkout on the trusted default branch and treat the contributor's diff as data.

On a new or updated non-draft PR targeting `main`, open **Claude Code Review** in Actions. Check that the event is `pull_request_target`, the review summary names the current PR head SHA, and the board job verifies the card when board sync is enabled. Manual runs use `workflow_dispatch` and test a different entry point.

If GitHub reports `startup_failure` with zero jobs, read the run annotation first. For an event policy rejection, check the exact workflow path and allowed events. After correcting the policy, use **resume** for each missed PR that still needs a decision and **board** to reconcile the project. Verify automatic execution on the next PR event.

## Checks and recovery

1. On main, run **Claude Code** in **identity** mode twice. Verify one private discussion with a single reply under the expected owner. **board** reconciles open and linked items and verifies the result. A second run should report zero changes. **distribution** verifies the current public version without publishing.
2. Run **Issue triage** with an issue number for a read-only preview. For a missed event, select **resume** after checking the latest conversation. A newer reporter message takes precedence. Do not retry an uncertain outbound mail or message.
3. Run **Claude Code Review** in **preview** mode for a read-only assessment. Use **resume** after a delayed review or check. Only narrowly scoped documentation changes can integrate without additional functional confirmation. For code, wait for the recovery job to match a completed private report or enter its issue number in **verification_issue**. Use isolated accounts and controlled recipients for device tests. Sensitive paths require direct review. An integration rechecks main before reporting success.
4. If main fails, hold further integration and distribution. Investigate on a separate branch and submit the correction or revert through a PR. If a submission to npm is uncertain, check Staged Packages first. After approval, rerun only failed jobs. A pending approval beyond 350 minutes leaves the publication job recoverable. A conflicting asset or package requires investigation.
5. For a pause, disable the affected repository variable and cancel its active runs. To halt distribution, disable the Release workflow before creating any tag. Rotate compromised or expired credentials in the corresponding environment and repeat the protected checks.

## Functional evidence

When all other checks pass, the publisher can open a private test request for the exact proposed merge. This is a work request, never proof that a test ran. The personal Mac is not a runner for arbitrary fork code. Use a reviewed test on the appropriate macOS version. Record the observed result without including the user's data. Leave an unsuccessful check pending for investigation.

The owner records the test as a private lab issue and closes it as completed. Its body must be a JSON object with `repository`, `pull` (number), exact `head`, `base` and `merge` SHAs, `kind` (`device` or `functional`), `test`, `environment`, `observed` and `result` (`passed`). Omit credentials, contact details and personal data. Only the protected publisher can read this report. A change to either parent invalidates it. The maintainer is responsible for the device observations.

For local verification use Node 24, `node --test .github/maintainer/*.test.mjs test/marketplaces.test.js`, `pnpm test` and `actionlint`. Version 1.7.12 predates [GitHub's concurrency queue](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#concurrency). Check the workflow on a development branch to verify that GitHub accepts the queue and skips protected jobs. The policy tests use public event metadata with discussion text and reporter identities removed.
