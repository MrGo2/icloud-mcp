# Daybook by MrGo2

Prioritize email and plan your day with Mail, Calendar and Reminders on your Mac. Daybook uses the independent [iCloud MCP](https://github.com/MrGo2/icloud-mcp) project by Carlos Lorenzo. Apple does not sponsor or endorse it.

## Getting started

In Claude Code 2.1.275 or later, install from the repository marketplace.

```text
/plugin install daybook-by-mrgo2 --marketplace MrGo2/icloud-mcp
```

Use Claude Code on macOS with Node.js 24 or newer and npm on your PATH. The first installation needs access to the public npm registry for mcp-icloud 3.6.1 and its dependencies. To try a checkout, open the plugin folder containing this README. Run `npm ci --ignore-scripts` there, then `claude --plugin-dir .`. The server loads the installed package directly. Use `/mcp` to check that daybook connected. Grant macOS access only to the apps you intend to use. If access fails, check Privacy & Security in System Settings.

## Try it

- **Inbox triage** — “Which incoming emails need my attention?”
- **Waiting for** — “Who still owes me a reply?”
- **Daily briefing** — “Show today's meetings and reminders due today. Flag overlaps.”
- **Meeting prep** — “What do I need for my next meeting? Use only the invitation.”
- **Review reminders** — “Which open items in my Work list are overdue?”

## Access and privacy

Daybook 1.4.0 registers 37 tools in read-only mode, including the backend switch. It leaves Photos and Drive off, even if your shell enables them. Ask it to check conflicts or suggest free slots across calendars accessible to EventKit. CLOUD-only calendar queries require a separate connection with iCloud credentials.

`read-email` returns plain text by default. Request HTML to preserve links and tables. `search-messages` can return matching texts and senders across conversations. It requires [Full Disk Access](https://github.com/MrGo2/icloud-mcp/blob/main/docs/troubleshooting.md#full-disk-access-reading-messages) and a version of `imsg` that supports `messages.search`.

The mail skills inspect message headers and may read bodies to establish who needs to act. Ask for headers only to skip body reads. They leave attachments unopened and never send mail. A missing reply in the folders checked is inconclusive. The other skills use Calendar and Reminders. The server also exposes read tools for Contacts, Notes, Messages and Safari, subject to macOS permissions. Local accounts can include data outside iCloud. The server starts in local mode with writes disabled. It retains a backend switch, but the plugin supplies no cloud credentials. Drive access is disabled.

The server runs on your Mac. Tool results become part of your Claude conversation and can include personal information. Review requests before granting permission. To stop access, disable the plugin and revoke any macOS permissions you no longer need.

[Privacy](https://github.com/MrGo2/icloud-mcp/blob/main/PRIVACY.md) · [Support](https://github.com/MrGo2/icloud-mcp/issues) · [MIT license](https://github.com/MrGo2/icloud-mcp/blob/main/LICENSE)
