# Privacy policy for Daybook Skills by MrGo2

This policy covers the five standalone Claude skills maintained by Carlos Lorenzo. The package contains instructions, documentation and a logo. It includes no executable scripts or MCP server.

## What the skills read

With your permission, Claude uses your existing local iCloud MCP connection on macOS. A request can involve names, addresses, mail headers, message text, calendar events, invitation details and reminders. Ask for headers only when reviewing mail if you want to avoid reading message bodies. Share only information you want Claude to process.

The skills ask for read operations and stop when they cannot confirm LOCAL mode. They do not grant or restrict the permissions of a server you installed. To enforce read-only access, set `READ_ONLY=true` on that server and restart it. A read-only tool can still return sensitive data.

## Where information goes

Tool results enter your Claude conversation. The skills do not send results to another service or to the publisher. The publisher operates no backend for this plugin and collects or retains no copy of those results. The skills add no telemetry or credential storage.

Claude, your workspace, macOS and your mail or calendar accounts have their own processing and retention settings. Manage chat history through Claude and its workspace controls. Disable the plugin to stop using the skills. Separately disable the MCP connection or revoke macOS permissions to stop access through that server. See the [iCloud MCP privacy policy](https://github.com/MrGo2/icloud-mcp/blob/main/PRIVACY.md) for the underlying server.

## Support

[GitHub issues](https://github.com/MrGo2/icloud-mcp/issues) are public and may remain visible in the issue history. Do not post private messages, invitations, credentials or identifying details. Follow the [security reporting guide](https://github.com/MrGo2/icloud-mcp/blob/main/SECURITY.md) for sensitive problems.
