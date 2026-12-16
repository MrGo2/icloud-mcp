<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/MrGo2/icloud-mcp/main/assets/banner-dark.svg">
  <img src="https://raw.githubusercontent.com/MrGo2/icloud-mcp/main/assets/banner-light.svg" alt="icloud-mcp banner: Mail, Calendar, Contacts, Reminders, Notes, Messages and Safari for your AI assistant">
</picture>

<div align="center">

[![npm](https://img.shields.io/npm/v/mcp-icloud?style=flat-square&color=cb3837&logo=npm)](https://www.npmjs.com/package/mcp-icloud)
[![Monthly downloads](https://img.shields.io/npm/dm/mcp-icloud?style=flat-square&color=167553)](https://www.npmjs.com/package/mcp-icloud)
[![CI](https://github.com/MrGo2/icloud-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/MrGo2/icloud-mcp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](https://github.com/MrGo2/icloud-mcp/blob/main/LICENSE)

</div>

# iCloud MCP for Apple apps

Ask your AI assistant to check your calendar, find an email or turn a note into reminders. Connect **seven Apple apps on a Mac** without an Apple password, or use **iCloud Mail, Calendar and Contacts** from Windows, Linux or macOS.

[Quick start](#quick-start) · [Choose a mode](#features) · [All 49 tools](#tools) · [Permissions](#permissions-and-troubleshooting) · [Changelog](https://github.com/MrGo2/icloud-mcp/blob/main/CHANGELOG.md)

## Quick start

On a Mac with Node.js 20 or newer, run **one** of these commands in Terminal. Both start in [read-only mode](#read-only-mode) with 26 tools.

**Codex**

```bash
codex mcp add icloud --env READ_ONLY=true -- npx -y mcp-icloud
```

**Claude Code**

```bash
claude mcp add --transport stdio icloud --env READ_ONLY=true -- npx -y mcp-icloud
```

[![Install with NPX in VS Code](https://img.shields.io/badge/VS_Code-NPM-0098FF?style=flat-square&logo=visualstudiocode&logoColor=white)](https://insiders.vscode.dev/redirect/mcp/install?name=icloud&config=%7B%22command%22%3A%22npx%22%2C%22args%22%3A%5B%22-y%22%2C%22mcp-icloud%22%5D%7D)
[![Install in Cursor](https://img.shields.io/badge/Cursor-Install-000000?style=flat-square&logo=cursor&logoColor=white)](https://cursor.com/en/install-mcp?name=icloud&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIm1jcC1pY2xvdWQiXX0=)

The VS Code and Cursor buttons use the default 49 tools, including actions that can send or delete data. For other setups, see [Claude Desktop](#claude-desktop), [cloud setup](#cloud-setup) or the [full installation guide](#installation).

**Check the connection.** Open a new session and ask “Use the icloud `about` tool. Which mode is active?” On a Mac, expect LOCAL. Then try “List my meetings for tomorrow.” Approve Calendar access when macOS prompts you.

## Features

| Service | LOCAL · macOS | CLOUD · any OS |
| --- | --- | --- |
| Mail | Mail.app | iCloud Mail |
| Calendar | Calendar.app | iCloud Calendar |
| Contacts | macOS Contacts | iCloud Contacts |
| Reminders | Yes | — |
| Notes | Yes | — |
| Messages | Yes, with [setup for reading](#full-disk-access-reading-messages) | — |
| Safari | Yes | — |

LOCAL uses macOS permissions. CLOUD needs an [app-specific password](#app-specific-password-cloud-mode). Once configured, `set-mode` switches between them on a Mac without restarting.

### Try these prompts

- **Either mode, read-only** — “Find the email with my flight details and check my calendar for conflicts.”
- **Mac, read-only** — “Show my open Safari tabs and group them by project.”
- **Mac, writes enabled** — “Find my packing list in Notes. Show me the unchecked items and ask before adding them to Reminders.”

<img src="https://raw.githubusercontent.com/MrGo2/icloud-mcp/main/assets/demo.gif" alt="Claude creating a note, a reminder and a calendar event through icloud-mcp" width="100%">

By default, the server exposes 49 tools across Email, Calendar, Contacts, Reminders, Notes, Messages and Safari. Each tool carries a typed schema, a human title and behavioural annotations, and every `list-*` tool returns machine-readable `structuredContent` alongside its text output.

## Access and security model

If you suspect a security problem, [report it privately on GitHub](https://github.com/MrGo2/icloud-mcp/security/advisories/new). See the [security policy](https://github.com/MrGo2/icloud-mcp/security/policy) for what to include. Keep account details and logs out of public issues.

The server speaks JSON-RPC over stdin/stdout only. It opens no ports and listens on no socket.

Credentials are never logged. `ICLOUD_APP_PASSWORD` is read once at startup and handed only to the IMAP/SMTP/CalDAV/CardDAV clients; diagnostics print a fixed mask, never the value. Where you keep the password is up to you: a `.env` file beside the module for a manual install, or the `.mcpb` bundle's sensitive field, which the host stores in the macOS Keychain. Local mode has no password anywhere, since macOS gates access per app through its own privacy prompts, and you can revoke those at any time.

Every tool argument is validated against a zod schema before the handler runs. Arguments are also coerced at each AppleScript interpolation site, so a value that is not a number cannot reach a script template.

### Read-only mode

Set `READ_ONLY=true` in the server environment or its `.env` file and restart the server. Only the exact lowercase value `true` enables this mode. At startup the server registers 26 tools, the 25 marked `readOnlyHint: true` and one exception, `set-mode`. Excluded tools such as `send-email` and `delete-event` are absent from `tools/list` and cannot be called by name.

`set-mode` switches between LOCAL and CLOUD without changing user data. The same read-only filter stays in effect across mode switches. Restart the server after changing `READ_ONLY`.

## Privacy Policy

The server collects nothing and keeps nothing: no telemetry, no analytics, no state on disk. Your data moves only between your machine, the AI client you connect and Apple's services. The full policy, covering collection, storage, third-party sharing, retention and contact, is in [PRIVACY.md](https://github.com/MrGo2/icloud-mcp/blob/main/PRIVACY.md).

## Installation

Requires Node.js 20 or newer.

### Codex

For the full set of tools on macOS, use the following command on a fresh setup. If you already followed the quick start, remove `READ_ONLY` from the icloud server environment and restart the client to enable writes.

```bash
codex mcp add icloud -- npx -y mcp-icloud
codex mcp get icloud
```

### Claude Code

```bash
claude mcp add --transport stdio icloud -- npx -y mcp-icloud
```

### Claude Desktop

Add to `claude_desktop_config.json`:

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

On Windows or Linux, start here. In Claude Desktop, use the configuration below. For other clients, set the same three environment variables in the server configuration. Enter your app-specific password locally and keep it out of chats and issue reports.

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

Use the badge at the top of this README, or add the same `command`/`args` pair to your MCP settings.

### Desktop extension (.mcpb)

Download the `.mcpb` from [Releases](https://github.com/MrGo2/icloud-mcp/releases) and open it to sideload. The bundle prompts for the mode and, for cloud mode, stores the app-specific password in the macOS Keychain rather than a file.

### Let your AI install it

Paste this into an assistant with local shell or configuration access:

```
Install the iCloud MCP server. It is the npm package "mcp-icloud" (Node 20+),
stdio transport, server name "icloud", command "npx" with args ["-y", "mcp-icloud"].
On Claude Code run: claude mcp add --transport stdio icloud -- npx -y mcp-icloud
For other clients, add that command/args pair to the client's MCP config file.
Local mode (default) needs macOS; cloud mode needs env vars USE_LOCAL_MODE=false,
ICLOUD_EMAIL and ICLOUD_APP_PASSWORD (app-specific password from account.apple.com).
Docs: https://github.com/MrGo2/icloud-mcp
```

## Permissions and troubleshooting

### macOS Automation prompts (local mode)

The first time a tool touches an app, macOS asks whether the calling program may control it. This happens once per app, not once per tool. Approve the prompt, or grant it later under **System Settings → Privacy & Security → Automation**.

If you dismissed a prompt, calls to that app fail with an authorisation error (`osascript` error `-1743`, "not authorized to send Apple events"). macOS will not ask again on its own. Re-enable the checkbox under Automation, or reset the decisions:

```bash
tccutil reset AppleEvents
```

That clears Automation permissions for every app, so expect the prompts to return on next use.

### Contacts access (local mode)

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

### Full Disk Access (reading messages)

`list-chats` and `read-messages` read the Messages database through the `imsg` CLI, which is gated by Full Disk Access, not Automation. Grant it to the program that launches the server (Claude Desktop, your terminal, or your editor) under **System Settings → Privacy & Security → Full Disk Access**. Without it, those tools report that Full Disk Access is required.

If `imsg` is installed somewhere unusual, point at it explicitly:

```bash
export ICLOUD_MCP_IMSG_PATH=/opt/homebrew/bin/imsg
```

The server otherwise looks in `ICLOUD_MCP_IMSG_PATH`, `IMSG_PATH`, both Homebrew prefixes, and finally `PATH`.

### Known limitation: large mailboxes

In LOCAL mode, `search-emails` reads message IDs and filter fields in bulk, including read flags for `unreadOnly`. It then fetches matching summaries by ID. The 90-second limit includes time waiting for earlier Mail requests. A smaller `count` limits the results, but Mail may still need to read every ID. Narrow the request with `account` and `folder`, or use cloud mode for server-side IMAP filtering.

### Reminders access (local mode)

For pending reminders across all lists, `list-reminders` can use EventKit if the program running the server already has full Reminders access. The server still needs Automation access to Reminders.app to get the IDs used for edits and to preserve the app's order for items with the same due date.

The server does not request additional EventKit access. If that access is unavailable, the two sources disagree or the lookup times out, it reads the reminders through Reminders.app. Requests with a specific `listName` or `includeCompleted: true` always use the app directly.

### Calendar access (local mode)

`list-events` in local mode no longer scripts Calendar.app when it can avoid it. It reads the date window straight from EventKit, the macOS calendar store, in one query that returns in about a tenth of a second even with dozens of subscribed calendars. EventKit needs its own permission, separate from Automation: the first `list-events` call asks the program that launches the server (Claude Desktop, your terminal, or your editor) for access to your calendars. Approve it once, or grant it later under **System Settings → Privacy & Security → Calendars**.

If that access is denied, restricted or left unanswered, `list-events` falls back to the old Calendar.app query and logs `EventKit unavailable` on stderr. That path still filters the window inside Calendar.app with a `whose` query, but on accounts with many calendars, especially subscribed ones carrying years of events (holidays, sports fixtures, travel feeds), it can exceed any reasonable timeout. In that case grant Calendars access, or use cloud mode, where CalDAV filters server-side (see [#11](https://github.com/MrGo2/icloud-mcp/issues/11)).

In cloud mode, each matching occurrence is listed with the same resource URL. Updating or deleting that URL affects the **whole series**. Use Calendar to change just one occurrence.

Through EventKit, a recurring event appears once per occurrence in the window, and every occurrence carries the series id. Passing that id to `update-event` or `delete-event` in local mode changes or deletes the whole series.

### App-specific password (cloud mode)

Cloud mode needs an app-specific password. Your normal Apple ID password will not work, and Apple only issues app-specific passwords on accounts with two-factor authentication turned on.

1. Sign in at [appleid.apple.com](https://appleid.apple.com).
2. Go to **Sign-In and Security → App-Specific Passwords**.
3. Generate one and name it, for example, "iCloud MCP".
4. Put it in `ICLOUD_APP_PASSWORD`, together with `ICLOUD_EMAIL`.

Revoke it from the same page if it is ever exposed.

### Checking what the server thinks

Call `about` for the active mode and service list, and `check-auth-status` to confirm credentials are usable in the current mode.

## Requirements

- Node.js 20 or newer
- Local mode: macOS with the relevant apps installed, plus `imsg` and Full Disk Access if you want to read messages
- Cloud mode: any OS, an iCloud account with two-factor authentication, and an app-specific password. Covers Email, Calendar and Contacts only

## Configuration

| Variable | Default | Purpose |
|---|---|---|
| `ICLOUD_TIMEZONE` | System time zone | Display zone and default zone for CLOUD timed event creation and edits, e.g. `America/Chicago`. Invalid values fall back to the system zone. |
| `ICLOUD_LOCALE` | System locale | Date and relative-day formatting, e.g. `en-US` or `es-ES`. |
| `USE_LOCAL_MODE` | `true` | `false` selects cloud mode |
| `READ_ONLY` | `false` | Set to `true` and restart to expose only read-only tools and `set-mode` |
| `ICLOUD_FROM_ADDRESS` | Login address | Authorized sender address for cloud SMTP |
| `ICLOUD_FROM_NAME` | (unset) | Display name for cloud SMTP |
| `ICLOUD_SAVE_TO_SENT` | `true` | Set to `false` to skip the IMAP copy after SMTP acceptance |
| `ICLOUD_EMAIL` | (unset) | iCloud address, cloud mode only |
| `ICLOUD_APP_PASSWORD` | (unset) | App-specific password, cloud mode only |
| `ICLOUD_MCP_IMSG_PATH` | (unset) | Explicit path to the `imsg` binary |

Read from the environment, or from a `.env` file beside the module. See `.env.example`.

## Tools

Tools marked local only return an error in cloud mode, because the iCloud protocols do not expose those services.

### Authentication

- **about**
  - Returns information about this server, the active mode and whether credentials are configured
  - No input
- **check-auth-status**
  - Verifies credentials are usable for the active mode
  - No input
- **set-mode**
  - Switches between local and cloud without restarting
  - Input: `mode` (string, `local` or `cloud`)

### Paging through mail and contacts

For `list-emails`, `search-emails`, `list-contacts` and `search-contacts`, start with `{"count":25,"offset":0}` and supply any search filters. Repeat with the same filters and the returned `nextOffset` until `hasMore` is false. Each page holds up to 50 items. In structured results, `total` counts this page and `totalAvailable` counts matches in the reported scope. Check LOCAL search coverage. Live changes can shift page boundaries. Omit the offset for the original single-page calls.

### Email

Copy the message’s `ref` into `uid` and keep its folder and LOCAL account together. The same UID can identify different messages in different IMAP folders. Copy folder names exactly, including any `imap:` prefix. After a move, look up the message again in its destination.

| Tool | How to use it |
|---|---|
| **list-folders** | List available mailboxes and LOCAL accounts. |
| **list-emails** | Optional `folder` (defaults to inbox), `count` and `offset`. |
| **search-emails** | Add `query`, `from`, `subject` or `unreadOnly` to the list options. See CLOUD filters below. |
| **read-email** | Supply `uid` and optional `folder`. For bodies over 50,000 UTF-16 units, pass the printed next `offset` to resume. |
| **get-attachment** | Supply the same message details to list files. Add `index` starting at 1 for text, an image or an embedded resource (up to 10 MiB per file). |
| **send-email** | Send immediately with `to`, `subject`, `body` and optional `cc`, `bcc`, `attachments` and CLOUD-only `isHtml`. |
| **save-draft** | Use the send fields with optional recipients. Saves for review without sending. |
| **reply-email** | Send immediately with `uid`, `folder` and `body`. Optionally add `replyAll` or `attachments`. LOCAL uses Mail’s reply preferences. CLOUD quotes the original text and requires its Message-ID for threading. |
| **mark-as-read** | Use one `uid` or up to 100 `uids` from one folder and account. Set `isRead` to false for unread. LOCAL stops on the first failure and reports confirmed changes. |
| **flag-email** | Set `flagged` to true or false for a message. |
| **move-email** | Supply `uid`, source `folder` and an existing `destination` in the same account. |
| **delete-email** | Move to Trash only. CLOUD tries a single UID MOVE even when unadvertised. A rejection stops the operation without a copy or expunge fallback. |
| **create-folder** | Supply `name` and, for multiple LOCAL accounts, `account`. |

For outgoing attachments, supply an array of objects with `filename`, padded base64 `data` and optional MIME `contentType`. The limit is 20 files and 10 MiB combined after decoding. File paths are unsupported. Mail.app needs the message source downloaded for attachment reads.

**CLOUD filters** include `to`, `flaggedOnly`, `hasAttachment` (true or false), inclusive `since` and exclusive `before` dates (YYYY-MM-DD). To find attachments across folders, try `{"allFolders":true,"since":"2026-12-15","before":"2026-12-16","hasAttachment":true,"offset":0}`. Omit `folder` with `allFolders`. Single-folder pages use mailbox order, newest first. Cross-folder results use IMAP receipt time. Global and attachment searches may scan many batches of metadata for an exact count. Narrow the date range and select one folder when possible.

In LOCAL mode, pass an optional `account` name from `list-folders` to list, search and message-specific tools. CLOUD rejects `account` before any IMAP call, even for an empty string. After switching to CLOUD, omit the field and use a UID from the current IMAP folder for reading or marking. In LOCAL mode, omitting the filter lets list and search merge matching mailboxes across accounts, newest first. Search combines filters with AND and returns up to 50 results (default 25). Sender, subject and unread filters can reach the entire mailbox. A free-text `query` checks subjects throughout, but only checks bodies among the newest 20 messages per mailbox. Mail stops starting body reads after a shared 10-second budget. A read already in progress can take longer. Check the reported coverage and skipped accounts before concluding there are no matches. CLOUD delegates free text to IMAP TEXT.

`send-email` sends immediately. Mail.app sends plain text and returns no message ID. CLOUD submits once over SMTP and returns a Message-ID only when SMTP accepts every recipient. Partial acceptance reports accepted and rejected counts without addresses or a Message-ID. **Do not resend** after partial acceptance. If a transport error leaves delivery unconfirmed, check delivery before retrying. SMTP acceptance does not guarantee delivery. By default the server then saves a copy with Bcc in Sent via IMAP. If filing fails, check Sent and **do not resend**. Disable filing if your provider already saves a copy.

### Calendar

- **list-events**: `count` (default 25, max 50), `daysAhead` (default 30, max 365), optional `start`, `end`, `offset` and `calendarNames`
- **create-event**: `summary`, `start`, `end` (strings, ISO 8601); `description`, `location` (optional); `calendarUrl` (cloud) or `calendarName` (local)
- **update-event**: `eventUrl` (string); any of `summary`, `start`, `end`, `description`, `location`. In cloud mode, moving just the start also moves an existing end to preserve the duration
- **delete-event**: `eventUrl` (string)
- **list-calendars**: no input

For timed events in CLOUD, `create-event` and `update-event` interpret a date-time without an offset in `ICLOUD_TIMEZONE`. With `America/Chicago`, `2026-12-20T10:00:00` means 10 AM in Chicago (16:00 UTC), even on a server set to UTC. An explicit offset or `Z` takes precedence. If the clock skips or repeats an hour, specify an explicit offset to identify the instant. LOCAL uses the Mac's time zone.

With just `count` or `daysAhead`, listing returns the first upcoming events without paging metadata. For paging, pass a window using ISO date-times (inclusive `start`, exclusive `end`, at most 1,460 days), an offset or a list of calendar names. An explicit end overrides `daysAhead`.

CalDAV and EventKit page occurrences in start order across calendars. A series can span several pages. In CalDAV, a moved occurrence sorts by its new start. If two instances of the same series now start together, their original recurrence times (`recurrenceId`) break the tie. The Calendar.app fallback filters by event start and can miss repetitions of an older series.

- When `nextOffset` is present, reuse the returned `start`, keep the same end and filters, and pass `nextOffset` as `offset`. Restart at offset 0 if `source` changes.
- The maximum `offset` is 200000. If more events remain and the next offset would exceed that limit, the current page still contains its rows, with `hasMore: true` and `truncated: true` but no `nextOffset`. Split the date window into shorter intervals and restart each at offset 0.
- CalDAV stops with a recurrence expansion error if it reaches 100,000 discarded candidates in one series during a request. Occurrences included in the window do not consume this budget. This error is separate from page truncation.

Both create and update accept `allDay` and `recurrence`. For all-day events use YYYY-MM-DD dates with an exclusive end. For recurrence pass an RRULE without its prefix, for example `FREQ=WEEKLY;BYDAY=MO,WE`. Use a date for all-day UNTIL and a UTC date-time for timed UNTIL. An empty rule on update removes recurrence. LOCAL tries EventKit and then Calendar.app. If Calendar.app cannot clear the rule, the server reports a single-occurrence fallback (`FREQ=DAILY;COUNT=1`).

Use the event's `ref` as `eventUrl`. Updates and deletions affect the **whole series**. CLOUD updates are experimental. Supply both start and end when switching between timed and all-day. CalDAV refuses schedule or rule changes on series with detached instances, EXDATE, RDATE or EXRULE. Use Calendar for those changes.

LOCAL series deletion requires full Calendars access for EventKit. Grant it to the host app in macOS settings or delete the series manually in Calendar. The Calendar.app fallback only deletes nonrecurring events. If EventKit cannot confirm a deletion, check Calendar before trying again.

CLOUD updates and deletions require a strong ETag. The server sends it in `If-Match` and treats HTTP responses outside 2xx as failures. HTTP 412 indicates a conflict. The server does not retry the write. Read the event again and review the current series before making changes.

### Contacts

Eight tools are available by default in LOCAL mode. Account and group listing require LOCAL mode.

- **list-contacts**: `count` (integer, optional, 1–50, default 25)
- **search-contacts**: `query` (string), `count` (integer, optional, 1–50, default 25). In LOCAL mode, matches name, organisation and email substrings regardless of case, plus literal phone substrings or matching phone digits when the query contains at least six digits.
- **read-contact**: `contactUrl` (string)
- **create-contact**: `displayName`, `firstName`, `lastName`, `email`, `phone`, `organization`, `title`, `notes` (all optional), plus `accountId` (optional, LOCAL only)
- **update-contact**: `contactUrl` plus one or more of `firstName`, `lastName`, `organization`, `title`, `notes`, `email` or `phone`. Omitted fields stay unchanged. An empty string clears a name, organization, title or notes. Email and phone values append by default. To replace one entry and preserve its label, include its exact old value as `replaceEmail` or `replacePhone`. Ambiguous targets always fail.
- **delete-contact**: `contactUrl` (string)
- **list-contact-accounts**: no input (local only). Returns each account's `id`, `name`, `type` (`cardDAV`, `exchange`, `local`) and `groupCount`
- **list-contact-groups**: `accountId` (string, optional) (local only)

For `read-contact`, `update-contact` and `delete-contact`, copy the full **ID** (LOCAL) or **URL** (CLOUD) from `list-contacts` or `search-contacts` into `contactUrl`. In structured results, both modes use the `url` field. CLOUD accepts only HTTPS contact URLs in an address book discovered for the current account. If you switch modes or accounts, search again before using the contact.

In LOCAL mode, `list-contacts` and `search-contacts` show all email addresses and phone numbers with their available labels, including secondary entries. Copy the exact value without its label into the replacement selector.

In both modes, if the old value is missing, a retry succeeds without writing only when the new value is already present and the entire request leaves the contact unchanged. If any field would change, the whole request fails. Read the contact again before revising the edit.

In CLOUD, `delete-contact` reads the current card immediately before deletion. It requires a strong ETag and sends it with `If-Match`. If the card changes between those two requests, read it again and confirm that you still want to delete it.

For CLOUD phone edits, copy the exact stored value into `replacePhone`, including any `tel:` prefix and extension. On a `TEL;VALUE=uri` entry, `phone` accepts a global number such as `+15550102` or `tel:+15550102;ext=42`. Use digits only after the plus sign and for the optional extension. The server keeps the URI type, group and label. To add a new URI, supply `tel:` on a vCard 4.0 contact. New URI entries on vCard 3.0, converting a text entry to a URI, and unsupported URI replacements stop the entire edit before PUT.

Changing or clearing `title` or `notes` replaces the whole field, including any semicolons. Changing `organization` keeps the department and other organizational units.

CLOUD `update-contact` is experimental. Tests use a simulated CardDAV transport. The live GET/PUT round trip against iCloud remains unverified. It preserves the formatted vCard name (`FN`) when editing structured names (`N`), so the displayed name may stay the same. It requires a strong ETag and sends it with `If-Match`. On HTTP 412, read the contact again and review the changes before editing.

### Reminders (local only)

- **list-reminder-lists**: no input
- **list-reminders**: `listName` (string, optional), `includeCompleted` (boolean, optional), `count` (number, optional)
- **create-reminder**: `name` (string); `body`, `dueDate`, `listName` (optional); `priority` (number 0-9, optional)
- **update-reminder**: `reminderId` (string); any of `name`, `body`, `dueDate`, `priority`
- **complete-reminder**: `reminderId` (string), `completed` (boolean, optional)
- **delete-reminder**: `reminderId` (string)
- **search-reminders**: `query` (string), `count` (number, optional)

### Notes (local only)

- **list-note-folders**: no input
- **list-notes**: `folderName` (string, optional), `count` (number, optional)
- **read-note**: `noteId` (string)
- **create-note**: `title` (string), `body` (string, optional), `folderName` (string, optional)
- **search-notes**: `query` (string), `count` (number, optional)

### Messages (local only)

Reading requires the [`imsg`](https://github.com/steipete/imsg) CLI and Full Disk Access.

- **list-chats**: `limit` (number, optional, max 1000), `since` (ISO 8601, optional — only chats active since that date, e.g. a weekly review)
- **read-messages**: `chatId` (number); `limit` (number, optional); `start`, `end` (ISO 8601, optional); `attachments` (boolean, optional)
- **send-message**: `to` (string), `body` (string), `file` (string, optional)
- **react-message**: `chatId` (number), `type` (`love`, `like`, `dislike`, `laugh`, `emphasis`, `question`)

### Safari (local only)

- **list-safari-tabs**: no input
- **get-current-safari-url**: no input
- **open-safari-url**: `url` (string), `inNewWindow` (boolean, optional)
- **close-safari-tab**: `windowIndex` (number, optional), `tabIndex` (number, optional)

### Tool annotations (MCP hints)

Every tool declares its behaviour explicitly instead of relying on the spec defaults, which are deliberately pessimistic. All `list-*`, `read-*`, `search-*` and `get-*` tools, plus `about` and `check-auth-status`, are marked read-only. Fourteen tools carry `destructiveHint`: the four Mail actions (`reply-email`, `flag-email`, `move-email`, `delete-email`), the four deletions (`delete-event`, `delete-contact`, `delete-reminder`, `close-safari-tab`), the three that reach another person irrevocably (`send-email`, `send-message`, `react-message`) and the three in-place updates (`update-contact`, `update-event`, `update-reminder`). Tools that reach the network or another person carry `openWorldHint`: all Email and Calendar tools, `update-contact`, `send-message`, `react-message` and `open-safari-url`. The read-only tools plus `flag-email`, `mark-as-read`, `complete-reminder`, `update-reminder`, `update-event`, `update-contact` and `set-mode` are marked idempotent.

## Development

`pnpm` is the supported package manager; `pnpm-lock.yaml` is the committed lockfile.

```bash
pnpm install
pnpm test          # unit + contract suites, and a live stdio session
pnpm run inspect   # drive the server with the MCP Inspector
```

The test suites stub `osascript` and the `imsg` CLI, so they touch no real mail, calendar or message data. They need macOS, because local mode refuses to start elsewhere; CI runs them on a macOS runner.

## Community

See [recent changes](https://github.com/MrGo2/icloud-mcp/blob/main/CHANGELOG.md) and [contributors](https://github.com/MrGo2/icloud-mcp/graphs/contributors). To help improve the project, [report a bug or suggest a feature](https://github.com/MrGo2/icloud-mcp/issues/new/choose) or read the [contribution guide](https://github.com/MrGo2/icloud-mcp/blob/main/CONTRIBUTING.md). Please [report security concerns privately](https://github.com/MrGo2/icloud-mcp/security/advisories/new).

[![icloud-mcp MCP server](https://glama.ai/mcp/servers/MrGo2/icloud-mcp/badges/score.svg)](https://glama.ai/mcp/servers/MrGo2/icloud-mcp)
[![Listed on PlugMCP](https://plugmcp.ai/api/badge/mrgo2-icloud-mcp.svg)](https://plugmcp.ai/mcp/mrgo2-icloud-mcp)

## License

MIT. See [LICENSE](https://github.com/MrGo2/icloud-mcp/blob/main/LICENSE).
