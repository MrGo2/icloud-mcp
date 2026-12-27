# iCloud MCP for Cursor

MrGo2 maintains a [Git marketplace](../.cursor-plugin/marketplace.json) with two plugins for Apple apps on macOS. Choose one. Each starts `mcp-icloud@3.6.1` with Node.js 24 or newer and `npx` on your PATH. No iCloud password is needed.

| Plugin | Access | What to try |
| --- | --- | --- |
| [Daybook](../plugins/codex-daybook) | 37 tools in read-only mode and five skills | “Show today's meetings, conflicts and due reminders.” |
| [iCloud MCP](../plugins/codex-icloud-mcp) | 66 tools, including sending mail, editing records and deleting events | “Show tomorrow's free time in my work calendar.” |

Start with Daybook for briefings, inbox triage, meeting prep, reminders and follow-ups. Read-only mode still allows access to sensitive data, including message bodies. Keep other write-enabled integrations disabled if you need a read-only session. See the [privacy guide](../PRIVACY.md).

## Try a local plugin

With a Cursor CLI that supports `--plugin-dir`, clone the repository and start a session from your own project. These commands load Daybook.

```sh
git clone https://github.com/MrGo2/icloud-mcp.git "$HOME/icloud-mcp"
cursor-agent --plugin-dir "$HOME/icloud-mcp/plugins/codex-daybook"
```

For the full edition, replace `codex-daybook` with `codex-icloud-mcp`. Both folders contain a native Cursor manifest alongside the portable Agent Plugin files shared with Codex. Each edition uses a single `mcp.json`. Avoid installing an additional copy of the server from the standalone instructions.

## Install from the Git marketplace

On supported accounts, sign in to the Cursor CLI with `cursor-agent login` before registering the Git catalog.

```sh
cursor-agent plugin marketplace add https://github.com/MrGo2/icloud-mcp.git
cursor-agent plugin marketplace list
```

Open **Customize**, select the **icloud-mcp** marketplace and install one plugin. For a team catalog, an administrator can [import the Git repository](https://cursor.com/docs/plugins/overview) and choose who can install from it. Public marketplace review is separate from Git installation.

## Check access

1. Inspect the command and permissions before approving the MCP server. Ask Cursor to call `about` and check for version `3.6.1` and `LOCAL` mode.
2. Grant macOS access only for the apps you need. For a first Calendar check, ask for today's meetings.
3. With Daybook, verify that tools such as `send-email` and `delete-event` are absent. The server keeps `set-mode` available to switch backends without changing Apple data. Daybook skills require LOCAL mode.

Both plugins start with Drive and Photos disabled and blank cloud credentials. Some registered tools, such as invitation responses, require a separately configured [CLOUD connection](../README.md#cloud-setup). See [troubleshooting](troubleshooting.md) for permissions or startup errors.

To refresh the catalog, run `cursor-agent plugin marketplace update icloud-mcp` and check for plugin updates in Customize. To stop using a plugin, uninstall it there or omit `--plugin-dir` when starting your next local session. Remove the Git catalog with `cursor-agent plugin marketplace remove icloud-mcp` if no longer needed.
