# GitHub recovery watchdog on Linux

Run from this directory with Node 24.2+ and authenticated GitHub CLI. No npm install is needed.

```sh
node --test main.test.mjs
node main.mjs --dry-run
```

Omitting the flag also simulates. Neither simulation changes state or requests a run. Only `--apply` can dispatch **Issue triage** on `MrGo2/icloud-mcp`, branch `main`, with `mode=sweep`. This can resume real work under the existing GitHub switches. Use one host and one user. The watchdog never checks out a PR.

Every 15 minutes the user timer checks the past 24 hours of main runs. It counts scheduled maintenance and manual **Check stalled work** runs, excluding inspections and individual reviews. An unfinished run of either kind blocks dispatch. For a successful run the latest jobs must also show a successful **recover**. The 45 minutes start at the run's last update. A missing success in the window is overdue. The watchdog cannot see runs created earlier than the window or prevent a GitHub schedule starting between its check and dispatch. Keep the workflow titles and job name in sync with the script.

An overdue check reads the repository variable `MAINTAINER_RECOVERY` and verifies the owner ID required by the workflow. Use the owner's GitHub CLI login with repository Variables read and Actions read for simulation, Actions write for activation. The variable must be exactly `true`. Keep credentials outside the checkout and units. Verify that gh works without an interactive prompt in the user service environment.

## Install on Linux after approval

From a trusted checkout, in this directory, check that Node and gh are on the unit's PATH. If needed, put a literal absolute PATH assignment in the private user file `~/.config/icloud-watchdog/env` (mode 0600). Match the shell and service XDG state directories. Check user lingering if operation after logout is required.

```sh
install -d -m 700 ~/.local/lib/icloud-watchdog
mkdir -p ~/.config/systemd/user
install -m 600 main.mjs ~/.local/lib/icloud-watchdog/
install -m 644 icloud-watchdog.service icloud-watchdog.timer ~/.config/systemd/user/
systemd-analyze --user verify ~/.config/systemd/user/icloud-watchdog.{service,timer}
systemctl --user daemon-reload
node ~/.local/lib/icloud-watchdog/main.mjs --dry-run
```

Check the output before activating. A persistent timer may run immediately after missed ticks.

```sh
systemctl --user enable --now icloud-watchdog.timer
systemctl --user list-timers icloud-watchdog.timer
journalctl --user -u icloud-watchdog.service -n 10
```

## Diagnosis and rollback

- `recent`, `active`, `disabled` and `cooldown` skip the request. `ageMinutes` is null when no qualifying success is visible.
- `would-sweep` predicts a request. `requested` indicates acceptance only. Verify **Check stalled work** and its **recover** job in Actions.
- `unavailable` includes denied reads, timeouts and incomplete pagination (limit 1,000 records per query). Check gh access and the repository variable. `wrong-owner` means the workflow would reject this identity. `uncertain` means the request may have reached GitHub. Inspect Actions before any manual intervention.
- Apply mode writes a 45-minute hold before dispatch and on read or identity errors. The private directory under `$XDG_STATE_HOME/icloud-watchdog` (default `~/.local/state/icloud-watchdog`) must be on a local filesystem shared by the timer and manual invocations. The file `next` holds the next allowed epoch in milliseconds. For `invalid-state`, inspect `next` and wait at least 45 minutes from the last possible attempt before moving the damaged file aside.
- Manual and scheduled runs use the same built-in Node SQLite file lock (`BEGIN IMMEDIATE` on `lock.sqlite`). A competing run reports `locked` immediately. The OS releases ownership on exit, timeout termination or SIGKILL. Leave the file in place. A crash before reservation permits another check immediately. A crash during dispatch preserves the independent 45-minute hold. When upgrading, stop old instances first. The former `lock` directory is ignored.

Pause with `systemctl --user disable --now icloud-watchdog.timer`. Let any running check finish. This leaves GitHub scheduling unchanged. To remove the installation after pausing, retain the private cooldown for any reinstall.

```sh
rm ~/.config/systemd/user/icloud-watchdog.service ~/.config/systemd/user/icloud-watchdog.timer
rm ~/.local/lib/icloud-watchdog/main.mjs
systemctl --user daemon-reload
```

## Optional idle suppression and coverage

Set `ICLOUD_WATCHDOG_SKIP_IDLE=true` to check for open work before an overdue sweep. The default retains unconditional eligible sweeps. See [Recovery operations](../recovery-ops.md) for permissions, evidence, coverage measurement, staged activation and rollback. Run `node coverage.mjs` from the trusted checkout on Linux as the service user. The deployed service still needs only `main.mjs`.
