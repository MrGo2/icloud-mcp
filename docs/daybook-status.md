# Daybook distribution status

Updated 2026-12-19. **Next step — validate the skills-only package in the [Claude directory portal](https://claude.ai/directory/manage/new/plugin).** Neither edition has been submitted to Anthropic. GitHub releases and directory approval are tracked separately.

## Published on GitHub

- [iCloud MCP 3.1.1](https://github.com/MrGo2/icloud-mcp/releases/tag/v3.1.1) remains the server release on npm and the MCP Registry.
- [Daybook 1.1.1](https://github.com/MrGo2/icloud-mcp/releases/tag/daybook-v1.1.1) updates the full Claude Code plugin to iCloud MCP 3.1.1. The standalone skills and ChatGPT downloads remain at 1.1.0.
- [Daybook 1.1.0](https://github.com/MrGo2/icloud-mcp/releases/tag/daybook-v1.1.0) includes the Claude Code plugin, standalone skills for Claude Code and Codex, and a separate ChatGPT download. Codex discovered all five local skills. The maintainer confirmed the ChatGPT skills in ChatGPT. [CI](https://github.com/MrGo2/icloud-mcp/actions/runs/50267351400) checks the server and MCP Inspector.

## Claude directory handoff

Use repository `MrGo2/icloud-mcp` and select **Plugin bundle**. Keep the two source paths distinct.

| Priority | Branch | Plugin path in portal | Last checked commit | Status |
| --- | --- | --- | --- | --- |
| B · Daybook Skills | `daybook-skills` | `daybook-skills` | [a4843e8](https://github.com/MrGo2/icloud-mcp/tree/a4843e8/daybook-skills) | Local strict validation passed. Portal validation pending. |
| A · Full Daybook | `daybook` | Leave blank (repository root) | [efedbbd](https://github.com/MrGo2/icloud-mcp/tree/efedbbd) | Local strict validation passed. Previous portal result 5/7 on `9d0ea5f`. Organization verification requested. |

### B · Validate first

- [ ] Open a new submission without replacing the full plugin draft. Enter both fields from row B. Confirm the detected name is `daybook-skills-by-mrgo2` and the reported commit matches the branch.
- [ ] Run **Validate**. Record the date, commit, findings and next step here. Local validation alone cannot establish Community eligibility.
- [ ] If eligible, review the listing, data handling and compliance declarations before submitting. Explain that users supply a working local iCloud MCP connection. The package contains five skills, an icon, manifest, README and license. It installs no server or dependencies.

### A · Resume after organization verification

- [ ] Check [Help and appeals](https://claude.ai/directory/manage/help) for the verification decision. Domain ownership was confirmed separately. Keep the verification TXT record in place.
- [ ] Once Verified, revalidate row A. The four previous blockers covered local MCP, lockfile installation, restricted files and dependency declarations. Recheck the three additional findings about the lockfile, potential credential access and the server script. Record any remaining findings before submission.
- [ ] Check for duplicate listings and skill names before publishing both editions. Users with the full plugin already have the five skills.

## Keeping releases aligned

The source on main lives in [plugins/daybook-by-mrgo2](../plugins/daybook-by-mrgo2). The [ChatGPT edition](../plugins/daybook-chatgpt) uses different data sources. The two directory branches are maintained separately. After changing the local skills, compare them before revalidation.

```sh
git fetch origin main daybook daybook-skills
git diff --exit-code origin/main:plugins/daybook-by-mrgo2/skills origin/daybook:skills
git diff --exit-code origin/daybook:skills origin/daybook-skills:daybook-skills/skills
```

Run `claude plugin validate --profile directory --strict .` from each plugin folder in a clean checkout. Keep executable files and dependency manifests out of B. Use `daybook-v*` tags for Daybook releases. A `v*` tag starts the server release workflow.
