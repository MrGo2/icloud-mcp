# Build Daybook release assets locally

Run from the root of a reviewed source tree with Node.js 24+, Git with
`archive --mtime` support and Info-ZIP `unzip`. The output path must be
absolute and empty or absent. The build works offline and publishes nothing.

```sh
out=$(mktemp -d)
node .github/maintainer/daybook-dist.mjs "$out"
(cd "$out" && shasum -a 256 -c SHA256SUMS)
node --test .github/maintainer/daybook-dist.test.mjs
```

The builder reads the current files, including uncommitted changes. For a
release, extract the reviewed revision with `git archive` into an empty
directory and run the same commands there. No source Git metadata or
installed dependencies are needed. Check the intended server version
before building. The full plugin manifest supplies the runtime pin because
the root npm package can advance before the plugin sync PR lands.

The [1.4.0 release](https://github.com/MrGo2/icloud-mcp/releases/tag/daybook-v1.4.0)
defines the six-file layout.

- `daybook-<version>.zip` contains one versioned directory with the Claude
  manifest and icon, launcher, MCP config, locked npm package, README,
  license and five skills. Extract it before running `npm ci --ignore-scripts`.
- `antigravity-daybook.zip`, `antigravity-daybook-skills.zip` and
  `antigravity-icloud-mcp.zip` have their manifests at the archive root.
  Only the first two include skills. The skills-only version is independent.
- `marketplace.json` points to the three ZIPs under `daybook-v<version>`
  with SHA-256 digests. These are prospective URLs until release.
- `SHA256SUMS` covers the four ZIPs and catalog in filename order.

The temporary Git index contains only the release inventory. The builder
checks marketplace pins and permissions, registry URLs and SHA-512 syntax,
then compares ZIP paths and extracted bytes with the sources. Fixed UTC
timestamps reproduce the [Antigravity packaging method](../../docs/marketplace-antigravity.md)
and remove the variable timestamp in the historical Claude ZIP. Compare
extracted files when ZIP metadata or compression differs across versions.
The separate ChatGPT and individual skill downloads are outside this build.

## Release checks

On macOS with npm registry access, run the opt-in test to compare the
locked server digest with npm and install the extracted lockfile in a
temporary directory. It only initializes MCP and lists tools. It checks
37 read-only tools against the 66-tool full catalog, with inherited Drive
and Photos flags enabled and read-only mode initially disabled.

```sh
DAYBOOK_DIST_RUNTIME=1 node --test .github/maintainer/daybook-dist.test.mjs
for file in "$out"/antigravity-*.zip; do agy plugin validate --strict "$file" || exit 1; done
```

The second check requires the Antigravity CLI. To compare with the existing
packager, run the following in a Git checkout where HEAD matches the
reviewed plugin files.

```sh
reference=$(mktemp -d)
version=$(node -p "require('./plugins/daybook-by-mrgo2/.claude-plugin/plugin.json').version")
node .antigravity-plugin/package.cjs "daybook-v$version" "$reference"
for file in "$reference"/*; do cmp "$file" "$out/${file##*/}" || exit 1; done
```
