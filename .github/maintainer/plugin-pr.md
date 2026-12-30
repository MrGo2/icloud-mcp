# Plugin release proposals

**Sync plugin releases** runs on the default branch after an owner push finishes the
**Release** workflow successfully. To recover a missed event, run **Sync plugin
releases** on `main` as MrGo2. Leave **publish** unchecked for a preview. Check it
only to request a pull request. Manual runs select the highest stable server version, ignoring Daybook and plugin releases even when GitHub marks them as latest.

The workflow checks the repository and owner, the stable tag and its commit,
the release run SHA when present, ancestry on current main, and the root package
version. It reuses the release audit for npm integrity and gitHead, the active MCP
listing and the public MCPB digest. A late event for an older release fails closed.
No event artifacts, event checkouts or PR branches are used.

The Daybook package pin and Claude manifest on main define the starting versions.
A server major or minor change increments the Daybook minor and resets the patch.
A server patch increments the Daybook patch. Matching pins produce no proposal.
The generators run from the repository root in order, first plugin-sync and then
plugin-docs with the same server and Daybook versions. Only tracked distribution
files on the allowlist can change. Preview reports the diff statistics. Publication
regenerates on a fresh checkout and requires the same base, release and file contents.

## Access

- Keep the workflow token at Contents read and Pull requests read. Checkout does
  not persist credentials. The preview job needs no publishing environment.
- Restrict the `icloud-publisher` environment to protected main for this workflow.
  Preserve any tag rules required by Release. Store `MAINTAINER_TOKEN` there as an
  environment secret. Use a MrGo2 fine-grained token scoped to this repository
  with Contents and Pull requests read/write and the default Metadata read.
  Only the final API step receives it and verifies the user ID and login.
- The API creates a single commit based on main and a new
  `automation/plugins-vSERVER` branch. It never updates an existing ref or merges.
  Review the PR diff, CI and marketplace checks before deciding whether to merge.
  This workflow does not submit plugins to stores or publish npm packages.

## Local verification

Run the tests from the repository root with Node 24. For a live preview, use a
clean disposable checkout of current upstream main with npm and a read-only
GitHub credential in `GH_TOKEN`. Unset `MAINTAINER_TOKEN`. Preview changes local
files and makes no remote writes. Compare two fresh previews and inspect the diff.

```sh
node --test .github/maintainer/plugin-pr.test.mjs
node .github/maintainer/plugin-pr.mjs preview
git diff --check
git diff --stat
```

## Recovery and rollback

An open automation proposal blocks a second one. A closed PR for the same branch
also suppresses retries. Review or reopen the existing PR. If a request times out,
inspect GitHub for the branch and PR before retrying. An orphan branch stops the
workflow. Verify its parent, author and complete diff against a fresh preview
before opening the PR manually or removing that branch and rerunning.

To stop proposals, disable **Sync plugin releases**. Close an unwanted PR and
remove its branch after review. For a merged change, revert the merge through a
reviewed PR, rerun marketplace checks and leave the workflow disabled until the
cause is fixed. Existing server releases and registry records remain intact.
