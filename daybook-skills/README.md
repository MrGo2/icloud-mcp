# Daybook Skills by MrGo2

Five skills for people who already use [iCloud MCP](https://github.com/MrGo2/icloud-mcp#quick-start) on a Mac. This edition contains instructions only. It includes no server, scripts or package dependencies. It is an independent community project by Carlos Lorenzo.

## Before you start

Use Claude Code with a working local iCloud MCP connection. Ask Claude to check the server mode with the about tool. The skills require LOCAL mode and stop if they cannot confirm it. For server-enforced read-only access, choose the read-only configuration in the linked quick start. If you use the full Daybook plugin, you already have these skills.

## What to ask

- **Daily briefing** — Which meetings overlap today and which tasks are due?
- **Meeting prep** — Brief me on my next meeting using the invitation.
- **Review reminders** — Which open tasks are overdue?
- **Inbox triage** — Which incoming messages need my attention?
- **Waiting for** — Which requests I sent this week still seem unanswered?

## Privacy and limits

The skills request read operations through your existing connection. They do not change its permissions. Tool results can enter your Claude conversation. Mail reviews can include message bodies unless you request headers only. In that mode, sent messages provide provisional candidates because the summaries omit recipients. Always check coverage before relying on a missing reply.

[Privacy](https://github.com/MrGo2/icloud-mcp/blob/daybook-skills/daybook-skills/PRIVACY.md) · [Support](https://github.com/MrGo2/icloud-mcp/issues) · [MIT license](LICENSE)
