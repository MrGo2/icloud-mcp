# Intel Mac device lab

**Keep the LaunchAgent unloaded.** Check for GitHub HTTP 401 and Calendar Apple event timeout -1712 before activation. Access from another Mac says nothing about that desktop. Only the owner may resume after checking the isolated session and reviewing the results below.

Run from a dedicated trusted checkout of main with Node 24.2+ and GitHub CLI. Never switch that checkout to a PR. Use a logged-in Intel Mac desktop with an isolated Calendar account, at least one named calendar and permission to automate Calendar. When installed, the LaunchAgent runs every 30 minutes while logged in. It cannot deliver.

The sole catalog entry, `calendar-list`, exercises the batch Calendar JXA property reads in `calendar/local-client.js` at reviewed blob `d0924e69a43bb686c1569d3a56f86f81d3134a93`. It checks nonempty names and corresponding boolean writable flags in memory. Only PASS or FAIL leaves osascript. It never writes events, runs PR code or executes issue text. It checks the merge's directory metadata against the pinned blob. Review the source and update the pin and test together if the implementation changes.

**Local smoke only** — A successful read proves Calendar connectivity. It cannot certify any PR, even a Calendar-only change. The CLI has no GitHub write operation. The --deliver option always exits with a hold before accessing any report or credentials. Retire any legacy passed reports from this runner and review prior submissions manually. Do not copy smoke results into a verification issue.

For an interactive check independent of GitHub, run `node .github/maintainer/lab/main.mjs --smoke` on the isolated Intel desktop. It only prints the local outcome and creates no report.

## Protect the private lab

Keep the lab repository private, owner-controlled and separate from the product. Disable Actions and forking, restrict collaborators and integrations, and protect main with reviewed changes and blocked force pushes and deletion. Check that the review rule is workable with the available reviewers before enabling it. Enable issues for requests only. Keep product code, PR checkouts, executable attachments, credentials and device logs out of the private repository.

Maintain a reviewed catalog in the private lab with one row per test ID, scope, pinned upstream path and blob, supported device, expected predicate and allowed output fields. Start with the single entry above. A catalog row documents a check and cannot add executable commands. Notes PR #117 retained the Calendar blob but changed Notes and its tests. It has no matching check.

Keep observations on the isolated device in the protected directory below. Allow only scope, test ID, OS version and architecture, fixed observation text and result as produced by `reportFor`. Keep revision and request identifiers in the separate local reservation. Never retain calendar names, events, account identifiers, screenshots, command output or issue bodies as evidence. Archive outside Git or remove according to the owner's retention policy.

## Configure and simulate

Use a private owner-controlled non-fork lab with issues enabled. The existing privateLab guard requires push permission. Use gh authenticated as the owner with access to the lab and read access to public PRs, refs and contents. The CLI only reads GitHub. Keep credentials in the keychain. Run the following in the trusted checkout root.

```sh
umask 077
export PRIVATE_LAB_ID="$(gh api "repos/$LAB_REPO" --jq .id)"
lab=.github/maintainer/lab
state="$HOME/.config/icloud-mcp-lab"
mkdir -p "$state"
chmod 700 "$state"
node "$lab/main.mjs" --dry-run
```

Set `LAB_REPO` beforehand to the private owner/repository. The default mode is also simulation. It reads all pages of owner issues and never invokes Calendar, writes evidence or changes GitHub. Missing permissions, malformed pages and command failures stop the run. Diagnostics omit bodies, identifiers, paths and command output.

## Diagnose while paused

With the numeric ID set and Calendar already open on the isolated desktop, run

```sh
node .github/maintainer/lab/main.mjs --diagnose
```

The CLI checks native Intel hardware, private repository metadata with issues enabled, then whether Calendar is running and has any calendars. Each subprocess has a five-second timeout (at most three calls, no retries). It reads no events, issues or approvals and creates no reservation or report. A hold exits 1. HTTP 401 requires checking GitHub access on that Mac. For -1712 or timeout, check the desktop session, Calendar responsiveness and Automation permissions locally. Never transfer tokens or publish diagnostics.

Keep the agent paused on any failure or inconclusive result. After a successful diagnosis, repeat the interactive smoke check and simulation on that desktop. Neither authorizes activation, delivery or a PR. A terminal success cannot establish LaunchAgent permissions.

## Approve one revision

Review the owner's open pending request in the private lab. Verify the proposed merge, both parents, PR scope and exact device version independently. Use `sw_vers -productVersion` for the version. Create a private JSON object in `$state/approval.json` with mode 600 using a local editor. Enter only these fields.

| Field | Value |
| --- | --- |
| repository | `MrGo2/icloud-mcp` |
| issue, pull | Numeric private request number and public PR number |
| updated | Exact REST issue `updated_at` string |
| head, base, merge | Reviewed full lowercase commit SHAs |
| kind, test | `device` and `calendar-list` respectively |
| macOS | Exact product version as a string |

Keep one active approval. Never populate it automatically from an issue. A changed timestamp, duplicate request, completed proof, draft, non-mergeable PR, stale main, changed parents or wrong device blocks execution. Check simulation again and run once interactively to handle any macOS consent prompt.

```sh
node "$lab/main.mjs" --dry-run
node "$lab/main.mjs" --run
```

The scheduled check requires exactly one modified file, `calendar/local-client.js`, matching the reviewed blob in both the paginated PR file list and the merge directory. The runner checks the PR revision before and after listing, verifies the file count, main and both merge parents, and repeats validation after the device read. A missing page, rename, additional file (even a test), unreviewed blob or unrelated change holds the check. For example, #117 changed Notes while retaining the same Calendar blob. It cannot qualify.

The private `<merge>.smoke.json` observation has result `observed` and contains no PR identity. The pending request stays open. A maintainer must separately test all functional changes on the exact revision before recording evidence under the parent maintenance guide. Remove the approval from the active location when finished.

## Activate, pause and remove

Only after explicit owner approval, copy the template outside the checkout. In the copy replace `__CHECKOUT__` with the absolute trusted checkout root and `__LAB_ID__` with the numeric ID. Adjust the node executable and PATH for gh if needed. Use XML escaping for paths. Never put tokens in the plist.

```sh
agent="$HOME/Library/LaunchAgents/com.mrgo2.icloud-mcp-lab.plist"
mkdir -p "$HOME/Library/LaunchAgents"
cp -n "$lab/com.mrgo2.icloud-mcp-lab.plist" "$agent"
# Edit the copy before continuing.
plutil -lint "$agent" && launchctl bootstrap "gui/$(id -u)" "$agent"
launchctl print "gui/$(id -u)/com.mrgo2.icloud-mcp-lab"
```

Pause with `launchctl bootout "gui/$(id -u)" "$agent"` and move the plist outside LaunchAgents to prevent reload at login. Restore the copy and bootstrap to resume. To uninstall, discard that copy and archive private state outside Git. No other service or workflow needs modification.

An exclusive `<merge>.attempt` prevents repeated device calls, including after a crash. Pause before investigating failures. Inspect permissions, the private request and the current revision before archiving the reservation and observation outside the active directory. Keep private files outside Git.
