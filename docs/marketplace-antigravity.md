# Antigravity plugins

Install from a local checkout with the [Antigravity CLI](https://antigravity.google/docs/plugins/). These are repository plugins. Google reviews partner submissions separately for its [Marketplace](https://antigravity.google/docs/marketplace/).

The [Daybook 1.4.0 catalog](https://github.com/MrGo2/icloud-mcp/releases/download/daybook-v1.4.0/marketplace.json) lists the three [release ZIPs](https://github.com/MrGo2/icloud-mcp/releases/tag/daybook-v1.4.0) and their SHA-256 checksums. Use the checkout below for the repository version.

## Choose one setup

Use macOS and run the commands from the repository root. The two plugins that start a server require Node.js 24 or later and npx on the Antigravity PATH. The first launch can download the pinned npm package. Grant access only to the Apple apps you plan to use.

| Directory under `plugins/` | Installed name | Access |
| --- | --- | --- |
| `antigravity-daybook` | `daybook` | Recommended. Five planning skills and a read-only MCP server. |
| `antigravity-daybook-skills` | `daybook-skills` | Five skills. Requires an existing local iCloud MCP server. Its permissions stay unchanged. |
| `antigravity-icloud-mcp` | `icloud-mcp` | Full local server, including send, edit and delete tools. No skills. |

The bundled server configurations pin `mcp-icloud@3.7.0` and start in LOCAL mode with Drive and Photos disabled and blank iCloud credentials. The full server can send messages and modify records. Review tool requests before granting access.

For Daybook, run the following commands. Substitute the directory from the table to select another setup.

```sh
agy plugin validate --strict ./plugins/antigravity-daybook
agy plugin install ./plugins/antigravity-daybook
agy plugin list --json
```

Start a new session and ask Daybook to call `about` to check the mode before reading any data. To update a local install, update the checkout and rerun the install command. To remove it, use the installed name, for example `agy plugin uninstall daybook`.

## Release packaging

From a checkout at the intended release commit, use a new output directory and pass the exact GitHub release tag. Set `TAG` to that tag before running these commands.

```sh
out=$(mktemp -d)
node .antigravity-plugin/package.cjs "${TAG:?Set the GitHub release tag}" "$out"
for file in "$out"/*.zip; do agy plugin validate --strict "$file" || exit 1; done
```

The generator uses Git with `archive --mtime` support to package the three directories from HEAD. It writes three ZIP files and a catalog with HTTPS release URLs and SHA-256 checksums. Publish all four files unchanged on the matching release before checking the live URLs with `agy plugin validate --strict "$out/marketplace.json"`. Generating the files does not publish them or submit anything to Google.

Tested with CLI 1.6.1 in an isolated home. All three directories and ZIPs passed strict validation. Install, list and uninstall worked for each directory. Reinstalling Daybook replaced the previous copy. A temporary HTTPS server on loopback served the same ZIPs for strict catalog validation with only the URL prefix changed. This verifies packaging and discovery. Apple app access and the public release URLs require separate checks.

[Google plugin authoring guide](https://antigravity.google/docs/build-plugins/)
