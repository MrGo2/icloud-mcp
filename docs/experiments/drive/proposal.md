# Proposed iCloud Drive contract for macOS

Status: research proposal. No tools are registered by this experiment.

## Decision

A. Node alone keeps installation simple. It can list a granted folder but the tested Stats object lacks the native dataless flag. Limit this option to metadata.

B. Node plus Spotlight adds indexed content search. Use this for discovery. An empty response is inconclusive for scanned documents, unindexed locations and recently changed content.

C. Add a native helper for availability and guarded reading. This gives more precise state checks at a distribution cost. Prefer this for reads after testing packaging on both Mac architectures. Without a verified helper, disable reading. Evaluate a signed prebuilt helper against a system-provided alternative before release.

## Boundaries

Drive is disabled by default. Require explicit absolute directory grants within local iCloud Drive and expose opaque root IDs. No implicit home, whole-Drive fallback or automatic grants from clients. Register only on supported Macs with grants. Check LOCAL mode at every call, including after set-mode. Expose read-only annotations and never request downloads, writes or eviction. Return relative names only inside the requested root. No caller-supplied Spotlight predicates or shell commands.

Keep authorization independent of index matching. Resolve entries from a pinned grant descriptor, refuse symlink traversal, reject paths outside the grant and recheck opened file identity. Report unknown availability explicitly. Require fresh state before reads. Never log queries, paths or content.

## Proposed tools

| Tool | Input | Result |
|---|---|---|
| get-drive-status | None | Root IDs and available capabilities |
| list-drive-files | Root ID, relative directory, cursor, limit | Entries, availability, next cursor |
| search-drive-files | Root ID, literal query, name or indexed text, cursor, limit | Scoped matches, source, completeness warning, next cursor |
| get-drive-file-info | Root ID, relative path | Type, size, modification time and availability |
| read-drive-file | Root ID, relative path and byte limit | Bounded local text or explicit refusal |

Start with 50 entries per page, maximum 100. Bind cursors to the grant and query. Reject invalid cursors. Cap plain-text responses at 256 KiB. Defer PDF parsing, OCR and binary delivery to a separate opt-in design. Return distinct errors for mode, grant denial, unavailable index, timeout, unknown availability and remote-only content. If Spotlight is unavailable, keep directory listing usable and report indexed search unavailable. Never silently replace a search with a recursive content scan.

## Implementation gates

1. Exercise directory grants, mode switching, pagination and disabled defaults with real fixtures. Validate metadata access under revoked permissions and a changing folder.
2. Add bounded, cancellable index queries and test indexing disabled, empty results, Unicode and slow providers. Recheck paths before returning them.
3. Validate native helper packaging, offline behavior on a disconnected test Mac, and state changes during reads. Test the installed npm package and desktop extension on clean Macs before enabling reads.
4. Run existing regression tests, MCP Inspector and a real client. Document partial search coverage and verify that project files and results remain outside published packages.
