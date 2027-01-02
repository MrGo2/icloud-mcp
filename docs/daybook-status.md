# Daybook distribution status

Claude directory status as of 2026-12-20. [Daybook Skills by MrGo2](https://claude.ai/customize/plugins/id/6688d5ce-243a-4ec2-b54a-af5735ddb05a%40anthropic-plugin-directory?via=directory) is live in Claude’s directory as a community plugin. The full Daybook plugin still needs organization verification. Both are available separately through the Git marketplace.

## Repository plugins

Daybook 1.5.1 and the full server plugins for Claude Code, Codex, Cursor and Antigravity use [iCloud MCP 3.7.1](https://github.com/MrGo2/icloud-mcp/releases/tag/v3.7.1). Daybook exposes 37 tools in read-only mode. The full server exposes 66 tools by default, including tools that send and delete data. Both leave Photos and Drive off, even if your shell enables them. The standalone skills and ChatGPT downloads remain at 1.1.0.

## Updating an existing installation

Keep the same edition. Installing a newer standalone npm package leaves the plugin’s pinned server unchanged.

| Client | Update the installed copy |
| --- | --- |
| [Claude Code](marketplace-claude.md#updates-and-removal) | Refresh the marketplace, update your plugin and reload plugins. For a local checkout, pull the changes and rerun `npm ci --ignore-scripts` in the Daybook plugin folder. |
| [Codex](marketplace-codex.md#update) | Upgrade the marketplace and add the same plugin again. |
| [Cursor](marketplace-cursor.md#check-access) | Refresh the Git catalog and check for updates in Customize. |
| [Antigravity](marketplace-antigravity.md#choose-one-setup) | Update the checkout and reinstall the same plugin directory. |
| [Raycast](marketplace-raycast.md#manual-setup-or-update) | Edit the existing server’s package argument, check its environment and restart it. |

In a new session, call only `about`. Confirm LOCAL mode and the server version shown above. If you use Daybook or Raycast, check that send and delete tools are absent before granting access to Apple apps. Skills-only installations use your existing server and permissions.

## Earlier releases on GitHub

- [Daybook 1.4.0](https://github.com/MrGo2/icloud-mcp/releases/tag/daybook-v1.4.0) pinned iCloud MCP 3.6.1 and explicitly disabled Photos in the bundled configurations.

- [iCloud MCP 3.5.0](https://github.com/MrGo2/icloud-mcp/releases/tag/v3.5.0) adds local Messages search and optional HTML email. The full server registers 66 tools by default.
- [Daybook 1.3.0](https://github.com/MrGo2/icloud-mcp/releases/tag/daybook-v1.3.0) updates the Claude Code, Codex, Cursor and Antigravity plugins to iCloud MCP 3.5.0 with 37 tools in read-only mode. The standalone skills and ChatGPT downloads remain at 1.1.0.
- [Daybook 1.1.0](https://github.com/MrGo2/icloud-mcp/releases/tag/daybook-v1.1.0) includes the Claude Code plugin, standalone skills for Claude Code and Codex, and a separate ChatGPT download. Codex discovered all five local skills. The maintainer confirmed the ChatGPT skills in ChatGPT. [CI](https://github.com/MrGo2/icloud-mcp/actions/runs/50267351400) checks the server and MCP Inspector.

## Distribution channels

On 2026-12-20, we installed Daybook 1.3.0 from GitHub in fresh Claude Code and Codex profiles. Both installed configurations started iCloud MCP 3.5.0 in LOCAL mode with 37 tools. The [published npm package](https://www.npmjs.com/package/mcp-icloud/v/3.5.0) matched the [release build](https://github.com/MrGo2/icloud-mcp/actions/runs/50622821030) byte for byte. We verified the four downloadable ZIPs and the Antigravity catalog against [SHA256SUMS](https://github.com/MrGo2/icloud-mcp/releases/download/daybook-v1.3.0/SHA256SUMS).

| Channel | Where to install or follow progress |
| --- | --- |
| Cursor | [Two plugins in the Git marketplace](marketplace-cursor.md). The public publisher application was submitted for review. |
| Cline | [Read-only CLI setup](../README.md#cline-on-macos). Cline CLI 3.0.77 registered both configurations. The `@cline/core` 0.2.3 client connected with 37 tools in read-only mode and 66 in full mode. The [marketplace submission](https://github.com/cline/mcp-marketplace/issues/5050) is open. |
| Codex | [Plugin catalog](marketplace-codex.md) or [standalone configuration](configuration.md#read-only-codex-setup). |
| ChatGPT | [Five standalone skills](../plugins/daybook-chatgpt). The directory ZIP is prepared. The public upload requires a verified developer identity. |
| Raycast | [Mac import file and instructions](marketplace-raycast.md). |
| Docker | [Local CLOUD image](marketplace-docker.md). The documented catalog submission repository is archived. |
| OpenBot | The [Apple apps update](https://github.com/openbot-hub/openbot/pull/34972) awaits review. We tested its 3.5.0 launch arguments with Bun and Node.js in both permission modes. |
| PlugMCP | The [verified listing](https://plugmcp.ai/mcp/mrgo2-icloud-mcp?version=3.5.0) lists all 66 tools. Cached pages and the embedded README can lag. Check for `mcp-icloud@3.5.0` before installing. The [catalog update](https://github.com/plugmcp-ai/awesome-mcp-servers/pull/53) is separate. |
| Glama | The [server page](https://glama.ai/mcp/servers/MrGo2/icloud-mcp) lists all 66 tools. Glama evaluated all 66 definitions for 3.5.0. The [calendar ranking](https://glama.ai/mcp/best/calendar) refreshes separately. |
| PulseMCP | [Direct submissions paused](https://www.pulsemcp.com/submit). Check the upstream [MCP Registry entry](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.MrGo2%2Ficloud-mcp/versions/3.5.0). |

## Claude directory

The two editions use separate sources in the same repository. Check existing [submissions](https://claude.ai/directory/manage) before creating a new one.

| Edition | Branch | Plugin path | Last checked commit | Status |
| --- | --- | --- | --- | --- |
| Daybook Skills | `daybook-skills` | `daybook-skills` | [84657c6](https://github.com/MrGo2/icloud-mcp/tree/84657c6/daybook-skills) | Published as 1.1.0 after the security scan passed. Five skills for an existing LOCAL connection, no server. |
| Full Daybook | `daybook` | Repository root | [023faa7](https://github.com/MrGo2/icloud-mcp/tree/023faa7885f4a0bd83f287a6add4e6a73e1c20ba) | Strict local validation passed for 1.3.0 with iCloud MCP 3.5.0. Awaiting publisher verification. |

The web validator passed the seven skills-only checks. Its five warnings concern the icon and four [listing fields](https://code.claude.com/docs/en/plugins-reference) that the directory reads and Claude Code ignores at runtime. All five skills are also available in the full edition.

### Full plugin after organization verification

- [ ] Organization verification was still open on 2026-12-20. Check [Help and appeals](https://claude.ai/directory/manage/help) for the verification decision. Domain ownership was confirmed separately. Keep the verification TXT record in place.
- [ ] Once Verified, revalidate the full plugin. The four previous blockers covered local MCP, lockfile installation, restricted files and dependency declarations. Recheck the three additional findings about the lockfile, potential credential access and the server script. Record any remaining findings before submission.
- [ ] Check for duplicate listings and skill names before publishing both editions. Users with the full plugin already have the five skills.

## Repository marketplaces

The [Claude Code](marketplace-claude.md), [Codex](marketplace-codex.md), [Cursor](marketplace-cursor.md) and [Antigravity](marketplace-antigravity.md) packages are distributed separately from directory submissions. When changing skills, copy the five canonical skill folders from `plugins/daybook-by-mrgo2/skills/` into the other LOCAL editions. The ChatGPT edition has separate instructions. Bump the affected plugin versions. Keep all runtime pins aligned with the published server version used by Daybook. Run `node --test test/marketplaces.test.js` before publishing.

From the repository root, run `node .github/maintainer/plugin-sync.mjs SERVER DAYBOOK` followed by `node .github/maintainer/plugin-docs.mjs SERVER DAYBOOK` with the same exact versions. Review the generated changelog entry against the server changes. Check tool counts, permissions and client requirements separately. Keep dated verification results and published asset links tied to the versions actually tested or uploaded.

The Plugin marketplaces workflow validates each pull request. For Antigravity release assets, run the workflow manually from the intended commit with the target release tag. Attach the three ZIP files and marketplace.json from the resulting artifact to that release together. The workflow never publishes them automatically.

## Keeping releases aligned

The source on main lives in [plugins/daybook-by-mrgo2](../plugins/daybook-by-mrgo2). The [ChatGPT edition](../plugins/daybook-chatgpt) uses different data sources. The two directory branches are maintained separately. After changing the local skills, compare them before revalidation.

```sh
git fetch origin main daybook daybook-skills
git diff --exit-code origin/main:plugins/daybook-by-mrgo2/skills origin/daybook:skills
git diff --exit-code origin/daybook:skills origin/daybook-skills:daybook-skills/skills
```

Run `claude plugin validate --profile directory --strict .` from each plugin folder in a clean checkout. Keep executable files and dependency manifests out of the skills-only edition. Use `daybook-v*` tags for Daybook releases. A `v*` tag starts the server release workflow.

## OpenAI directory package

Run the following from the repository root in a clean checkout to package the five ChatGPT skills for directory upload. Use a new archive, since adding files to an existing ZIP can leave stale entries.

```sh
mkdir -p dist/submissions
git archive --format=zip --output=dist/submissions/daybook-skills-1.1.0.zip HEAD:plugins/daybook-chatgpt LICENSE plugin.json assets/icon.png skills
unzip -Z1 dist/submissions/daybook-skills-1.1.0.zip
```

Expect one manifest, one icon, the MIT license and five SKILL.md files. This is separate from the [download for individual skill uploads](https://github.com/MrGo2/icloud-mcp/releases/download/daybook-v1.1.0/daybook-chatgpt-1.1.0.zip). Check the four public listing URLs and verify the developer identity before [uploading](https://developers.openai.com/plugins/deploy/submission). A [local MCP plugin](https://developers.openai.com/plugins/deploy/desktop-only) requires separate eligibility.
