# Recovery operations on Linux

Keep GitHub scheduling unchanged during observation. The [watchdog installation guide](watchdog/README.md) covers the single-host timer, owner identity, state directory and pause procedure. Run the following from the trusted checkout in `.github/maintainer/watchdog` as the service user.

## Check the candidate

```sh
node --test main.test.mjs
node main.mjs --dry-run
ICLOUD_WATCHDOG_SKIP_IDLE=true node main.mjs --dry-run
node coverage.mjs
```

Simulation reads the existing hold, never requests a run and never writes watchdog state. A recent recovery, active sweep or hold prevents the optional probe. Only the exact value `true` enables it. The CLI needs read access to Issues, Pull requests and the main ref for the additional GraphQL query. Check Actions read and Variables read as in the installation guide. Only apply mode needs Actions write.

Every 15 minutes, the service checks for a successful **recover** job within 45 minutes or a pending recovery. Once overdue and authorized, the optional probe reads open issue and PR counts and the main SHA together. Any open item, including drafts and old PRs awaiting reviews or private lab reports, keeps the sweep eligible (`activity=open`). The host never reads the lab. For an empty queue, the probe checks push runs on that SHA. Both CI and marketplace validations must have completed successfully for `status=idle`. This leaves the next tick free to detect new work. Keep the two workflow IDs aligned with `checks.mjs` when replacing workflows.

An unfinished or unsuccessful validation gives `activity=validation`. Only the protected GitHub workflow decides which interrupted jobs can retry. Partial optional reads, missing checks or probe errors give `activity=unknown` and preserve the ordinary sweep. Mandatory history or permission errors still prevent dispatch. The snapshot can change before the next tick. No savings are assumed while work remains open.

## Observe before changing GitHub scheduling

1. Save the current service file, installed script, private environment file if present and current GitHub cron expressions outside the checkout. Record the activation timestamp. Keep the same state directory, SQLite lock and `next` reservation. Test the candidate in a separate directory with dry runs only.
2. After approval, pause the timer and wait for any active service to finish. Install the tested script per the guide. Add `ICLOUD_WATCHDOG_SKIP_IDLE=true` to the private service environment file, preserving other entries. Resume the timer. Verify the next service results and compare with GitHub Actions.
3. Run `node coverage.mjs` daily on Linux. It reads the local user journal for the last seven days ending at the last complete UTC quarter hour (672 expected slots). Compare `observed` unique slots with `expected`. Duplicate outcomes count separately in `statuses` but cannot fill a gap. `failures` counts error outcomes including lock contention. `degraded` counts optional probe failures. A hold, disabled switch or failed check can occupy a slot. Missing logs, journal rotation and service crashes can all cause gaps. Investigate with `journalctl --user -u icloud-watchdog.service --since '7 days ago'` and `systemctl --user list-timers icloud-watchdog.timer`. Check the activation timestamp before attributing results to this version.
4. Match each `requested` or `uncertain` with **Check stalled work** and its **recover** job. Inspect skipped or failed jobs and verify that scheduled backup runs actually arrive. A request alone proves no recovery. For a historical example, [scheduled run 52713580923](https://github.com/MrGo2/icloud-mcp/actions/runs/52713580923) finished at 08:39:34 UTC on 30 December 2026. [Sweep 52746674328](https://github.com/MrGo2/icloud-mcp/actions/runs/52746674328) started at 12:07:39 UTC, 208 full minutes later.
5. Keep the existing cron until several days show consistent coverage, working recovery and no unexplained gaps or errors. The coordinator can then change the schedule in `.github/workflows/issue-triage.yml` to `13 */6 * * *` (00:13, 06:13, 12:13 and 18:13 UTC). GitHub may delay delivery. Continue comparing both sources.

## Roll back

Restore the recorded GitHub schedule first if it changed. Remove the optional environment entry to restore ordinary sweeps on the next service start. To revert the script, pause the timer, let the current service finish, restore the saved script and environment, dry-run and resume the timer. Preserve the 45-minute hold even after an uncertain request. Avoid running two hosts simultaneously.
