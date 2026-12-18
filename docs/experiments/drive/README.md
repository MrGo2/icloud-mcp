# iCloud Drive discovery experiment

This is an opt-in macOS measurement outside the MCP runtime. It does not add a tool or change the release package. Run only on an account where inspecting the iCloud Drive index is appropriate. The sample contains visible regular PDFs directly under the default iCloud Drive root. Spotlight searches the entire subtree, then the probe intersects results with the sample in memory. The fixed text query is "documento". Output contains counts and timings only.

## Reproduce

From the repository root on macOS with Node 24 or newer, Swift and Spotlight available, run

```sh
(
  set -eu
  dir=$(mktemp -d)
  trap 'rm -f "$dir/status" && rmdir "$dir"' EXIT
  swiftc docs/experiments/drive/status.swift -o "$dir/status"
  node docs/experiments/drive/probe.mjs "$dir/status"
)
```

No document bodies are opened by the probe. It does not request downloads. The before and after checks cannot detect transient activity, network traffic, or changes to files outside the sample. The stable path check does not guarantee stable content. A name hit measures visibility in the index. A text hit does not prove completeness or freshness. A missing hit may simply mean the term is absent. Counts from the two queries overlap. Timings include process launch and the index queries cover a larger scope than the single directory listing.

## Alternatives and evidence

A. Node directory enumeration is the baseline for one folder. It works independently of the search index. A recursive walk can be expensive and ordinary file stats alone do not establish iCloud freshness.

B. Spotlight can search indexed text through [kMDItemTextContent](https://developer.apple.com/documentation/coreservices/kmditemtextcontent). The importer determines available text. The [asappia](https://github.com/asappia/icloud-mcp/tree/cda46180f331c2789403699c12bc9cc9c16fb5ba/files) and [mpowney](https://github.com/mpowney/icloud-mcp/tree/94b46f2c40aa86c7a2f7e5595a1c04efcea7b1bb/files) forks share the same Spotlight client. Both use mdfind and mdls. The former also exposes file mutation, eviction and download operations that are outside this experiment. [InstaCode](https://github.com/InstaCode/icloud-drive-mcp-server) documents handling of Finder tags and placeholders. The [MCP filesystem server](https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem) provides a useful comparison for explicit directory grants and cloud filesystem delays.

C. The Swift helper batches [Foundation download status](https://developer.apple.com/documentation/foundation/urlubiquitousitemdownloadingstatus/current) queries. A downloaded but stale copy differs from a current one. Missing status stays unknown. Shipping a helper would require a packaging and signing decision. No Swift toolchain should be assumed on end-user machines.

## Proposed next experiment

Keep enumeration in Node, use Spotlight for optional indexed search, and use Foundation as a reference for availability. Use explicit directory grants for every query and validate returned paths against those grants. Bound result sizes, time and concurrency. Never fall back to reading a file to resolve unknown availability. A future integration should follow the LOCAL check in safari/index.js and the readOnlyHint registration filter in index.js. Recheck mode at call time. Keep Drive disabled by default.

[CloudKit containers](https://developer.apple.com/documentation/cloudkit/enabling-cloudkit-in-your-app) do not establish general access to the user's Drive. [Windows](https://support.apple.com/en-ae/guide/icloud-windows/icwddbc813bd/icloud) has a synced filesystem to evaluate independently. No Linux cloud transport was verified.

Before exposing MCP tools, measure recall against verified local text, include scanned PDFs, test unavailable indexing and offline behavior, and compare large-directory latency and memory. Validate access restrictions with real folders. Treat on-demand downloads as a separate explicit decision.

## Bounded coverage study

Use this second experiment only on a Mac where the operator has authorized access to the selected folder. It surveys up to 12,000 entries, 400 directories and 2,500 visible regular PDFs. Set DRIVE_SUBDIR to a relative folder inside iCloud Drive to narrow the scope. The default is the Drive root. Enumeration skips hidden entries, symlinks and selected package types. This is a local research tool, not an MCP handler. Use trusted, stable folders and a trusted compiled helper.

From the repository root, with Node 24+, Swift and macOS, run the metadata survey below. To opt into document processing, append --measure to the node command. That mode also requires Poppler and Tesseract with Spanish language data. It feeds PDF bytes to subprocesses through pipes. Never redirect the Swift helper's read output to a log or terminal.

```sh
(
  set -eu
  dir=$(mktemp -d)
  trap 'rm -f "$dir/local" && rmdir "$dir"' EXIT
  swiftc -warnings-as-errors docs/experiments/drive/local.swift -o "$dir/local"
  node docs/experiments/drive/coverage.mjs "$dir/local"
)
```

The Swift process disables materializing dataless files before inspecting metadata. It rejects absolute paths and dot components, opens paths relative to the folder without following symlinks, checks the Foundation status and SF_DATALESS flag, and rechecks identity on the read descriptor. The size cap is 8 MiB. Unknown, stale or contradictory status never qualifies for reading. The measurement includes a negative control on one remote item when present.

The first 60 eligible paths after sorting the bounded inventory form a convenience sample. For text PDFs the reference is a whole-word search of pdftotext output across all pages. For images without extracted words, the secondary reference is Spanish OCR of page one only. Each term and document counts once. Divide the sum of both by the sum of both and localOnly for text recall. Compare imageHits and ocrOnly separately. Neither reference is a human transcription. Spotlight may have a different tokenizer or an older index. Failed reads are excluded from those denominators.

Raw and NFC-normalized paths are compared for index coverage. Normalization is only for matching results, never permission checks. Peak RSS covers Node alone. A process network restriction does not isolate macOS services or simulate a disconnected device. No state change between samples cannot rule out transient downloads. Do not infer completeness from a successful query.
