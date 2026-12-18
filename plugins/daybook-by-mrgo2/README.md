# Daybook by MrGo2

Plan your day with Calendar and Reminders on your Mac. Daybook uses the independent [iCloud MCP](https://github.com/MrGo2/icloud-mcp) project by Carlos Lorenzo. Apple does not sponsor or endorse it.

## Getting started

Use Claude Code on macOS with Node.js 24 or newer and npm on your PATH. The first installation needs access to the public npm registry for mcp-icloud 3.1.0 and its dependencies. To try a checkout, open the plugin folder containing this README. Run `npm ci --ignore-scripts` there, then `claude --plugin-dir .`. The server loads the installed package directly. Use `/mcp` to check that daybook connected. Grant macOS access only to the apps you intend to use. If access fails, check Privacy & Security in System Settings.

## Try it

- **Daily briefing** — “Show today's meetings and reminders due today. Flag overlaps.”
- **Meeting prep** — “What do I need for my next meeting? Use only the invitation.”
- **Review reminders** — “Which open items in my Work list are overdue?”

## Access and privacy

The skills use Calendar and Reminders. The server also exposes read tools for Mail, Contacts, Notes, Messages and Safari, subject to macOS permissions. Local accounts can include data outside iCloud. The server starts in local mode with writes disabled. It retains a backend switch, but the plugin supplies no cloud credentials. Drive access is disabled.

The server runs on your Mac. Tool results become part of your Claude conversation and can include personal information. Review requests before granting permission. To stop access, disable the plugin and revoke any macOS permissions you no longer need.

[Privacy](https://github.com/MrGo2/icloud-mcp/blob/main/PRIVACY.md) · [Support](https://github.com/MrGo2/icloud-mcp/issues) · [MIT license](https://github.com/MrGo2/icloud-mcp/blob/main/LICENSE)
