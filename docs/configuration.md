# Installation and configuration

[Overview](../README.md) · [Tools](tools.md) · [Configuration](configuration.md) · [Troubleshooting](troubleshooting.md)

## Requirements

- Node.js 24 or newer
- Local mode: macOS with the relevant apps installed, plus `imsg` and Full Disk Access if you want to read messages
- Cloud mode: any OS, an iCloud account with two-factor authentication, and an app-specific password. Covers Email, Calendar and Contacts only

## Installation

The [quick start](../README.md#quick-start) enables read-only mode. The examples below enable the default tools, including sending mail and deleting data. To restrict them, set `READ_ONLY=true` in the server environment.

### Codex

For the default tools on macOS, use the following command on a fresh setup. If you already followed the quick start, remove `READ_ONLY` from the icloud server environment and restart the client to enable writes.

```bash
codex mcp add icloud -- npx -y mcp-icloud
codex mcp get icloud
```

#### Read-only Codex setup

Use the [quick start](../README.md#quick-start) on a Mac. If you maintain `~/.codex/config.toml` by hand, the equivalent configuration is below. Update the existing entry if you already have one. Keep the same server name in both table headings.

```toml
[mcp_servers.icloud]
command = "npx"
args = ["-y", "mcp-icloud@latest"]

[mcp_servers.icloud.env]
USE_LOCAL_MODE = "true"
READ_ONLY = "true"
```

Run `codex mcp get icloud --json` locally and check that `transport.env.READ_ONLY` is the string `"true"`. A misplaced setting directly under `[mcp_servers.icloud]` can be ignored and leave write tools available. Keep the output private if your configuration contains credentials. Restart Codex and check that `send-email` and `delete-event` are absent.

### Claude Code

```bash
claude mcp add --transport stdio icloud -- npx -y mcp-icloud
```

### Claude Desktop

Add the following entry to `claude_desktop_config.json`.

```json
{
  "mcpServers": {
    "icloud": {
      "command": "npx",
      "args": ["-y", "mcp-icloud"]
    }
  }
}
```

### Cloud setup

On Windows or Linux, start here. Use the following configuration in Claude Desktop. For other clients, set the same three environment variables in the server configuration. Enter your app-specific password locally and keep it out of chats and issue reports.

```json
{
  "mcpServers": {
    "icloud": {
      "command": "npx",
      "args": ["-y", "mcp-icloud"],
      "env": {
        "USE_LOCAL_MODE": "false",
        "ICLOUD_EMAIL": "you@icloud.com",
        "ICLOUD_APP_PASSWORD": "xxxx-xxxx-xxxx-xxxx"
      }
    }
  }
}
```

### VS Code and Cursor

Use the [install buttons](../README.md#installation), or add the same `command`/`args` pair to your MCP settings.

### Desktop extension (.mcpb)

Download the `.mcpb` from [Releases](https://github.com/MrGo2/icloud-mcp/releases) and open it to sideload. Choose your mode when prompted. On macOS, the extension stores the CLOUD app-specific password in Keychain.

### Let your AI install it

Give the following instructions to an assistant with local shell or configuration access.

```
Install the iCloud MCP server. It is the npm package "mcp-icloud" (Node 24+),
stdio transport, server name "icloud", command "npx" with args ["-y", "mcp-icloud"].
On Claude Code run: claude mcp add --transport stdio icloud -- npx -y mcp-icloud
For other clients, add that command/args pair to the client's MCP config file.
Local mode (default) needs macOS; cloud mode needs env vars USE_LOCAL_MODE=false,
ICLOUD_EMAIL and ICLOUD_APP_PASSWORD (app-specific password from account.apple.com).
Docs: https://github.com/MrGo2/icloud-mcp
```

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `ICLOUD_TIMEZONE` | System time zone | Display zone and default zone for CLOUD timed event creation and edits, e.g. `America/Chicago`. Invalid values fall back to the system zone. |
| `ICLOUD_LOCALE` | System locale | Date and relative-day formatting, e.g. `en-US` or `es-ES`. |
| `USE_LOCAL_MODE` | `true` | `false` selects cloud mode |
| `READ_ONLY` | `false` | Set to `true` and restart to expose only read-only tools and `set-mode` |
| `ICLOUD_DRIVE_ENABLED` | `false` | Enable browsing and Spotlight search in LOCAL mode on macOS |
| `ICLOUD_DRIVE_ALLOWED_PATHS` | (unset) | JSON array of 1–16 existing absolute subfolder paths inside iCloud Drive. Required for [Drive access](tools.md#icloud-drive-optional-local-only) |
| `ICLOUD_DRIVE_READ_TEXT` | `false` | Allow the client to read current local UTF-8 TXT, Markdown and CSV files up to 256 KiB in every granted folder. Requires Drive and a working Swift reader |
| `ICLOUD_PHOTOS_ENABLED` | `false` | Add three read-only [Photos tools](tools.md#photos-optional-local-only). Requires macOS 27, a compatible local library and Full Disk Access for the server host |
| `ICLOUD_FROM_ADDRESS` | Login address | Authorized sender address for cloud SMTP |
| `ICLOUD_FROM_NAME` | (unset) | Display name for cloud SMTP |
| `ICLOUD_SAVE_TO_SENT` | `true` | Set to `false` to skip the IMAP copy after SMTP acceptance |
| `ICLOUD_EMAIL` | (unset) | iCloud address, cloud mode only |
| `ICLOUD_APP_PASSWORD` | (unset) | App-specific password, cloud mode only |
| `ICLOUD_MCP_IMSG_PATH` | (unset) | Explicit path to the `imsg` binary |

Read from the environment, or from a `.env` file beside the module. See [the example environment](../.env.example).

## Access and security model

The server communicates with its client through standard input and output (stdio). It does not open a listening port. Tool arguments are validated against Zod schemas.

LOCAL uses macOS permissions. CLOUD reads `ICLOUD_APP_PASSWORD` at startup for the IMAP, SMTP, CalDAV and CardDAV clients. Diagnostics mask the password. Keep the password out of chats, logs and issue reports. See [app-specific passwords](troubleshooting.md#app-specific-password-cloud-mode).

## Read-only mode

Set `READ_ONLY=true` in the server environment or its `.env` file and restart the server. Only the exact lowercase value `true` enables this mode. Excluded tools such as `send-email` and `delete-event` are absent from `tools/list` and cannot be called by name.

| Registered tools on macOS | Standard | Read-only |
|---|---:|---:|
| Drive off (default) | 66 | 37 |
| Drive browsing and indexed search | 70 | 41 |
| Drive with the separate text reader available | 71 | 42 |

`ICLOUD_PHOTOS_ENABLED=true` adds three read-only tools to each count.

Read-only mode still permits authorized file reads. Keep `ICLOUD_DRIVE_READ_TEXT` off to prevent the client from receiving file contents through Drive.

`set-mode` switches between LOCAL and CLOUD without changing user data. The same read-only filter stays in effect across mode switches. Restart the server after changing `READ_ONLY`.

## Development

Use `pnpm` with the committed `pnpm-lock.yaml` lockfile.

```bash
pnpm install
pnpm test          # unit + contract suites, and a live stdio session
pnpm run inspect   # drive the server with the MCP Inspector
```

The test suites stub `osascript` and the `imsg` CLI, so they touch no real mail, calendar or message data. They need macOS, because local mode refuses to start elsewhere; CI runs them on a macOS runner.
