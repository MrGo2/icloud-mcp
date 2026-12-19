# Install from the iCloud MCP marketplace in Claude Code

This GitHub repository hosts the catalog. Use a current Claude Code release on macOS. The two server options require Node.js 24 or newer and npm with registry access. Grant macOS access only to apps you intend to use.

From a terminal, add the marketplace once.

```sh
claude plugin marketplace add MrGo2/icloud-mcp
```

Pick one command. Installing a second server can duplicate tools, and a read-only plugin cannot restrict a separate write-enabled server.

| Choose | Command | What it installs |
| --- | --- | --- |
| Daybook (recommended) | `claude plugin install daybook-by-mrgo2@icloud-mcp` | Five skills and the read-only local server. Claude Code installs the pinned npm dependency. |
| Full server | `claude plugin install icloud-mcp@icloud-mcp` | Starts in LOCAL mode with 51 tools, including sending and deleting. Uses npx with a pinned package. Drive starts disabled and the plugin sets the two iCloud credential variables to empty strings. |
| Skills only | `claude plugin install daybook-skills@icloud-mcp` | Five skills for an existing LOCAL connection. Adds no server. The skills cannot change the permissions of your existing connection. |

Restart Claude Code. Run `/mcp` to check the connection. Ask Claude to call `about` and confirm LOCAL mode before using the skills. For Daybook or skills only, type `/` and search for `daily-briefing`. If the server cannot start, check that Claude Code can find Node.js and npm on its PATH.

## Updates and removal

To opt into [automatic updates](https://code.claude.com/docs/en/discover-plugins), open `/plugin`, choose **Marketplaces**, select **icloud-mcp**, and enable auto-update. Run `/reload-plugins` or restart after an update. Each server plugin pins its runtime, so new npm releases take effect when the plugin updates its pin.

For a manual update, replace the Daybook identifier below if you chose another plugin.

```sh
claude plugin marketplace update icloud-mcp
claude plugin update daybook-by-mrgo2@icloud-mcp
```

To remove Daybook and the catalog, uninstall the plugin before removing the marketplace. Substitute the identifier of your installed plugin.

```sh
claude plugin uninstall daybook-by-mrgo2@icloud-mcp
claude plugin marketplace remove icloud-mcp
```
