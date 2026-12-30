# Reviewing Dependabot updates

[The configuration](../dependabot.yml) schedules three independent checks on Mondays at 09:00 Europe/Madrid. GitHub may also check immediately after a configuration change on the default branch.

| Scope | Files | Open version PRs |
| --- | --- | ---: |
| Server | Root package.json and pnpm-lock.yaml, using the npm ecosystem | 3 |
| GitHub Actions | Workflow action references | 2 |
| Daybook | plugins/daybook-by-mrgo2/package-lock.json only | 1 |

Each group collects eligible minor and patch version updates within one scope. Major versions and unmatched updates remain individual. Change a scope's schedule or cap independently. Security updates run separately when enabled, with a separate GitHub limit of ten open PRs. These groups do not request security grouping. Check repository and organization settings for additional security grouping.

## Daybook and advisories

Keep the exact mcp-icloud release under manual control. The lockfile-only strategy excludes manifest changes and the ignore rule excludes the server itself, including security proposals for that package. Monitor alerts even when no PR appears. If the server itself is vulnerable or its constraints block a fix, escalate for a separate reviewed plugin release.

The server is currently the only direct dependency. GitHub does not offer weekly indirect-only npm updates. A quiet weekly run is expected. Keep the dependency graph, alerts and security updates enabled so GitHub can propose compatible fixes for vulnerable transitive packages in this lock. Review unresolved alerts manually. In the plugin directory run `npm ci --ignore-scripts`, `npm audit --omit=dev` and `npm ls mcp-icloud`. Compare the manifest and locked server version with main. Investigate audit failures and unexpected changes to resolved URLs or integrity values.

## Merge checks

- Treat dependency changes as protected under `changeClass` in [pulls.mjs](pulls.mjs). The automatic Claude review accepts human authors only. Assign a maintainer to review the latest diff and upstream releases before merging. Never replace a full action SHA with a floating tag. Verify each proposed SHA in the original upstream repository and check its version comment. Review marketplace hashes and any other trust changes separately.
- On 2026-12-30 the main rules required a PR and the GitHub Actions checks `test`, `inspector` and `catalogs`, with zero required approvals. Repository auto-merge was disabled and security updates were enabled. Human approval is a manual control here. To enforce it, require a review in branch rules after considering the impact on other PRs.
- CI and marketplace PR checks use read-only permissions and need no repository secrets. Keep privileged publishing separate. The optional board job in [Claude Code Review](../workflows/claude-code-review.yml) has its own condition and can run for bots. It needs PROJECTS_TOKEN on the trusted base. GitHub restricts secrets for Dependabot-created base refs. Check the first bot run for authorization failures. If needed, skip bot-triggered board sync and reconcile from trusted main. Keep PR code out of privileged jobs and do not copy maintainer secrets into Dependabot.
- After rollout inspect the three update logs in the dependency graph and the first PR in each active scope. Check the actual lock diff, required checks and alert status. Local schema validation cannot confirm live resolution or workflow execution.

## Validation and rollback

Run `uvx check-jsonschema --schemafile https://json.schemastore.org/dependabot-2.0.json .github/dependabot.yml` from the root. This community schema checks structure. Consult GitHub's [options](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference), [ecosystem support](https://docs.github.com/en/code-security/reference/supply-chain-security/supported-ecosystems-and-repositories) and [Actions restrictions](https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-on-actions) for behavior.

Set the affected open-pull-requests-limit to zero to pause version proposals while retaining security updates and ignore rules. To undo the rollout, revert the configuration through a reviewed PR. Removing it also removes the Daybook ignore rule. Inspect outstanding PRs and alerts separately. Revert any merged dependency changes with their matching lockfiles and rerun required checks.
