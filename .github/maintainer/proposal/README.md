# Private patch proposals

Run from the root of a trusted checkout with Node 24.2+ and an authenticated
GitHub CLI with read access to public releases, contents and pull requests
on GitHub.com. Historical tests use a full clone including PRs #18 and #117.

```sh
node --test .github/maintainer/proposal/main.test.mjs
node .github/maintainer/proposal/main.mjs --dry-run
```

No arguments also simulates. Only `--write` saves files locally. Both modes
use GET requests to MrGo2/icloud-mcp. The script never checks out PRs,
runs downloaded code, edits the checkout, creates branches or tags, opens
PRs or publishes. Errors exit nonzero. A decision to hold exits zero with
a Spanish reason in `block`. Resolve read failures before the next daily run.

## Decision and handoff

The highest published stable vX.Y.Z release is the baseline. Drafts,
prereleases, Git-only tags and Daybook releases do not set it. Open PRs
including drafts block preparation when the branch indicates a release,
the title announces a version or either contains the target number.
Review unconventional names manually. The script walks the first parents
of the pinned main SHA back to the release. Changes confined to docs,
root Markdown, plugins, tests and .github are ignored. Server changes need
a merged PR title starting with `fix:` or `fix(scope):` and a PR number.
Features, breaking changes, direct commits and ambiguous titles need manual
review. Decide minor or major outside this tool.

For each candidate the script checks every GitHub patch against its hunk
lengths and file addition/deletion totals. Missing, truncated or binary
diffs require human review. Only modifications to existing service
`local-client.js` files qualify automatically, alongside ancillary files.
Other runtime paths, new files, renames and changes that appear to touch
schemas, handlers, exports, signatures or result fields require review.
For example, #18 introduced the optional `since` parameter despite its
`fix(messages):` prefix. The internal Notes correction in #117 qualifies.
These checks are conservative heuristics and can miss semantic changes.
Verify compatibility and check for unpublished tags before proceeding.

On a clear patch the CLI prepares five files from the exact main revision,
then rechecks main, the stable version and open proposals before saving.
Each private directory contains PROPOSAL.md and replacement copies of
package.json, manifest.json, server.json, README.md and CHANGELOG.md.
Plugin pins stay unchanged. Identical runs leave the existing copy intact.
A new main SHA gets its own directory. Discard outdated copies.

```sh
ls "$HOME/.local/state/icloud-mcp/proposal"
```

Review PROPOSAL.md and the linked pull requests. In a separate clean checkout
at the recorded main SHA, set `proposal` to the absolute directory above
including the version-SHA component. Confirm the SHA still matches current
main and repeat the simulation before copying.

```sh
test "$(basename "$proposal")" = "$(basename "$proposal" | cut -d- -f1)-$(git rev-parse HEAD)" &&
  test -z "$(git status --porcelain)" &&
  cp "$proposal"/{package.json,manifest.json,server.json,README.md,CHANGELOG.md} .
git diff --check
git diff
```

Use Bash for the copy command. Replace the generic summary and fix links
with reviewed release notes, align the README changes summary and run
the repository release checks. Keep PROPOSAL.md private. The owner
authorizes publication separately.

## Linux user timer

The example assumes a trusted clone at ~/icloud-mcp and Node and gh in the
unit PATH. Adjust the installed WorkingDirectory and PATH for the account.
Check the simulation under that account first. No dependencies are installed
by the timer. The user manager must be running for unattended operation.

```sh
mkdir -p ~/.config/systemd/user
install -m 0644 .github/maintainer/proposal/icloud-proposal.{timer,service} ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now icloud-proposal.timer
systemctl --user list-timers icloud-proposal.timer
journalctl --user -u icloud-proposal.service -n 10
```

Runs daily at 08:30 Europe/Madrid. Persistent scheduling may catch up on
activation. Pause with the first two commands below. To remove the timer,
also remove the installed unit files and reload. Retain private copies for
review or delete only the obsolete version-SHA directories.

```sh
systemctl --user disable --now icloud-proposal.timer
systemctl --user stop icloud-proposal.service
rm ~/.config/systemd/user/icloud-proposal.{timer,service}
systemctl --user daemon-reload
```
