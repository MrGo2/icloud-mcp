# Permissions and troubleshooting

[Overview](../README.md) · [Tools](tools.md) · [Configuration](configuration.md) · [Troubleshooting](troubleshooting.md)

Start with `about` to check which mode is active. If a tool is missing, check [read-only mode](configuration.md#read-only-mode) and restart your client after changing the setting.

[Automation](#macos-automation-prompts-local-mode) · [Contacts](#contacts-access-local-mode) · [Messages](#full-disk-access-reading-messages) · [Mail](#known-limitation-large-mailboxes) · [Reminders](#reminders-access-local-mode) · [Calendar](#calendar-access-local-mode) · [CLOUD credentials](#app-specific-password-cloud-mode)

## macOS Automation prompts (local mode)

The first time a tool touches an app, macOS asks whether the calling program may control it. This happens once per app, not once per tool. Approve the prompt, or grant it later under **System Settings → Privacy & Security → Automation**.

If you dismissed a prompt, calls to that app fail with an authorisation error (`osascript` error `-1743`, "not authorized to send Apple events"). macOS will not ask again on its own. Re-enable the checkbox under Automation, or reset the decisions:

```bash
tccutil reset AppleEvents
```

That clears Automation permissions for every app, so expect the prompts to return on next use.

## Contacts access (local mode)

The eight LOCAL Contacts tools use the macOS Contacts framework. Grant the app
that launches the server (for example Claude Desktop or your terminal) access
under **System Settings → Privacy & Security → Contacts**.

For `create-contact`, use an `accountId` from `list-contact-accounts` to choose
the contact account. Omit it to use the account macOS has set as the default.
If the chosen account is unknown or unwritable, the tool returns an error.
CLOUD uses CardDAV and ignores `accountId`.

Contact notes require Apple's separate `com.apple.developer.contacts.notes`
entitlement for the script runner. Without it, `read-contact` returns the
other details with an empty note. Creating a contact with a nonempty note or editing notes fails
before the contact is saved.

LOCAL list, search and create return the identifier for an individual contact
record. Pass the full ID as `contactUrl` to read, update or delete. In a disposable
local address book on macOS 26.6.2, Contacts.app and the framework returned
the same `UUID:ABPerson` ID for the test contact. Read, update and delete require an
exact individual ID. If an old ID no longer resolves, retrieve the current
ID with `search-contacts`.

## Full Disk Access (reading messages)

`list-chats`, `read-messages` and `search-messages` read the Messages database through the `imsg` CLI, which needs Full Disk Access, not Automation. Grant it to the program launching the server (Claude Desktop, your terminal, or your editor) under **System Settings → Privacy & Security → Full Disk Access**. If search reports that the database is unavailable, check that the database exists as well as the launcher's access. `send-message` with `service: imessage` or `sms` needs the same access to confirm what it sent, and sends nothing if its pre-send check cannot read the database. Without a service, it still sends through `imsg` but cannot confirm the result.

Check `imsg --version` if chat history works but search fails. [imsg 0.14.0](https://github.com/openclaw/imsg/blob/v0.14.0/docs/rpc.md#messagessearch) introduced `messages.search`, and `send-message` without a service needs imsg 0.14.0 or later to attach a file. `send-message` with `service: imessage` or `sms` needs [imsg 0.21.0](https://github.com/openclaw/imsg/releases/tag/v0.21.0) or later: imsg refuses to reuse a chat on the other service from 0.15.1, and matches the sent message on the requested service from 0.21.0. We tested substring and exact matches on macOS with [imsg 0.22.0](https://github.com/openclaw/imsg/releases/tag/v0.22.0). After upgrading, restart the MCP client and check that its configured path points to the new executable.

If `imsg` is installed somewhere unusual, point at it explicitly:

```bash
export ICLOUD_MCP_IMSG_PATH=/opt/homebrew/bin/imsg
```

The server otherwise looks in `ICLOUD_MCP_IMSG_PATH`, `IMSG_PATH`, both Homebrew prefixes, and finally `PATH`.

## Known limitation: large mailboxes

In LOCAL mode, `search-emails` reads message IDs and filter fields in bulk, including read flags for `unreadOnly`. It then fetches matching summaries by ID. The 90-second limit includes time waiting for earlier Mail requests. A smaller `count` limits the results, but Mail may still need to read every ID. Narrow the request with `account` and `folder`, or use cloud mode for server-side IMAP filtering.

In CLOUD, searches across all folders or by attachment may take longer because the server reads metadata to count matches. Choose one folder and narrow the date range when possible. See [Mail filters](tools.md#email).

## Reminders access (local mode)

For pending reminders across all lists, `list-reminders` can use EventKit if the program running the server already has full Reminders access. The server still needs Automation access to Reminders.app to get the IDs used for edits and to preserve the app's order for items with the same due date.

The server does not request additional EventKit access. If that access is unavailable, the two sources disagree or the lookup times out, it reads the reminders through Reminders.app. Requests with a specific `listName` or `includeCompleted: true` always use the app directly.

## Calendar access (local mode)

`list-events` in local mode no longer scripts Calendar.app when it can avoid it. It reads the date window straight from EventKit, the macOS calendar store, in one query that returns in about a tenth of a second even with dozens of subscribed calendars. EventKit needs its own permission, separate from Automation: the first `list-events` call asks the program that launches the server (Claude Desktop, your terminal, or your editor) for access to your calendars. Approve it once, or grant it later under **System Settings → Privacy & Security → Calendars**.

If that access is denied, restricted or left unanswered, `list-events` falls back to the old Calendar.app query and logs `EventKit unavailable` on stderr. That path still filters the window inside Calendar.app with a `whose` query, but on accounts with many calendars, especially subscribed ones carrying years of events (holidays, sports fixtures, travel feeds), it can exceed any reasonable timeout. In that case grant Calendars access, or use cloud mode, where CalDAV filters server-side (see [#11](https://github.com/MrGo2/icloud-mcp/issues/11)).

In cloud mode, each matching occurrence is listed with the same resource URL. To change or delete one instance, pass the original `recurrenceId` as `occurrence` alongside the URL. Deleting the entire series requires `deleteSeries: true`. See [calendar operations](calendar.md).

Through EventKit, a recurring event appears once per occurrence in the window, and every occurrence carries the series id. Passing that id to `update-event` or `delete-event` in local mode changes or deletes the whole series.

## App-specific password (cloud mode)

Cloud mode needs an app-specific password. Your normal Apple ID password will not work, and Apple only issues app-specific passwords on accounts with two-factor authentication turned on.

1. Sign in at [account.apple.com](https://account.apple.com).
2. Go to **Sign-In and Security → App-Specific Passwords**.
3. Generate one and name it, for example, "iCloud MCP".
4. Put it in `ICLOUD_APP_PASSWORD`, together with `ICLOUD_EMAIL`.

Revoke it from the same page if it is ever exposed.

## Check the connection

Call `about` for the active mode and service list, and `check-auth-status` to confirm credentials are usable in the current mode.
