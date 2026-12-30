# iCloud MCP for Raycast on Mac

Use Raycast AI with Mail, Calendar, Contacts, Reminders, Notes, Messages and Safari through your Mac. The [import file](raycast-icloud.json) starts `mcp-icloud@3.7.0` in LOCAL mode with `READ_ONLY=true`. It needs no Apple password and leaves iCloud Drive and Photos disabled.

You need [Raycast Pro](https://manual.raycast.com/ai/model-context-protocol) and Node.js 24 or newer with `npx` on your PATH. JSON import arrived in [Raycast for Mac 2.17](https://www.raycast.com/changelog/macos/2-17).

## Import the server

1. [Download the JSON file](https://raw.githubusercontent.com/MrGo2/icloud-mcp/main/docs/raycast-icloud.json) and inspect it. If the browser shows the text, save it as `raycast-icloud.json`.
2. Open **Import MCP Servers** in Raycast and select the file. Raycast skips existing servers with the same name. If `icloud` already exists, review its settings in **Manage MCP Servers** before updating it.
3. In **Manage MCP Servers**, select `icloud` and choose **Start**. Expect 37 tools, including `set-mode`. Tools that send, edit or delete data are excluded.
4. In Quick AI or AI Chat, ask **@icloud Call only the about tool. Which server version and mode are active?** Check for `3.7.0` and `LOCAL`. Then try **@icloud When is my next meeting today?**

Read-only tools can still return private data to Raycast AI. For example, `search-messages` can find matching texts across conversations. It requires [Full Disk Access](troubleshooting.md#full-disk-access-reading-messages) and an `imsg` build with `messages.search`. Review Raycast's tool permissions before granting access. The [Raycast MCP Server](https://manual.raycast.com/ai/model-context-protocol) setting for sharing Raycast with other apps can stay off.

## Manual setup or update

In **Install MCP Server**, set the name to `icloud`, transport to **Standard Input/Output**, command to `npx` and arguments to `["-y", "mcp-icloud@3.7.0"]`. Copy the environment entries from [the JSON file](raycast-icloud.json), including the two empty credential values. Installing manually starts the server immediately.

If `npx` cannot be found, check `node --version` and `command -v npx` in Terminal. Restart Raycast after changing PATH. When upgrading an existing configuration, check its environment, update the pinned package and restart the server. Importing a second time does not replace it.

For write access, review the [configuration guide](configuration.md) first. Removing `READ_ONLY` and restarting exposes all 66 default tools, including sending mail and deleting events. To remove the integration, select **Uninstall** in **Manage MCP Servers**.

## Verification (3.6.1)

On 28 December 2026 we ran the command and environment from the 3.6.1 import file on macOS with Node.js 24 and a fresh npm cache. The MCP handshake, tool list and `about` confirmed version 3.6.1, 37 tools, LOCAL mode and no configured cloud credentials. We tested the connection over stdio outside the Raycast app. The import works independently of Raycast Store approval.
