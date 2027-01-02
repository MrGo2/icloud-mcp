# Changelog

## [Daybook 1.5.1] — Update the bundled server

- Daybook and the full plugins for Claude Code, Codex, Cursor and Antigravity now use [iCloud MCP 3.7.1](https://github.com/MrGo2/icloud-mcp/releases/tag/v3.7.1). The Raycast import uses the same version.
- [Update your installation](docs/daybook-status.md#updating-an-existing-installation) and confirm the server version with `about`.

## [3.7.1](https://github.com/MrGo2/icloud-mcp/releases/tag/v3.7.1) — Require encrypted SMTP connections for CLOUD mail

- CLOUD mail now requires STARTTLS when sending messages and verifying the SMTP connection. If encryption cannot be established, the operation stops. LOCAL mail is unchanged.

## [Daybook 1.5.0] — Read local notes again

- Daybook and the full plugins for Claude Code, Codex, Cursor and Antigravity now use [iCloud MCP 3.7.0](https://github.com/MrGo2/icloud-mcp/releases/tag/v3.7.0). The Raycast import uses the same version.
- This update fixes a scripting error when reading Apple Notes in LOCAL mode and updates the MCP SDK to 2.6.0. Daybook keeps its five skills and 37 tools in read-only mode. The full plugin keeps 66 tools. Both leave Drive and Photos off.
- [Update your installation](docs/daybook-status.md#updating-an-existing-installation) and confirm version `3.7.0` with `about`. Standalone skills and ChatGPT downloads stay at 1.1.0.

## [3.7.0](https://github.com/MrGo2/icloud-mcp/releases/tag/v3.7.0) — Update the MCP SDK and improve mail delivery reporting

- Update the MCP server and core to 2.6.0 and share Nodemailer 11.4.1 with MailParser. Tool counts and the default access settings stay the same.
- In cloud mode, count recipients refused during address parsing alongside SMTP rejections. Partial delivery reports show counts without exposing blind recipients. The Sent copy retains only accepted Bcc recipients.
- Reject invalid senders and messages with no valid recipients before sending. Drafts can still have no recipients, but a rejected address now stops the save.

## [3.6.3](https://github.com/MrGo2/icloud-mcp/releases/tag/v3.6.3) — Refresh mail parsing and XML dependencies

- Update MailParser to 3.15.17 or later in the 3.x series and fast-xml-parser to 5.12.2. The desktop bundle and Daybook lock no longer include domutils 3.2.2. Daybook still selects iCloud MCP 3.6.1.
- Check production dependencies in CI and before npm staging. Existing desktop users can install the new bundle to receive the updated dependencies.

## [3.6.2](https://github.com/MrGo2/icloud-mcp/releases/tag/v3.6.2) — Read local notes again and search the Photos index

- [Read a note](https://github.com/MrGo2/icloud-mcp/pull/117) in LOCAL mode without the JavaScript for Automation syntax error reported in [#116](https://github.com/MrGo2/icloud-mcp/issues/116). The fix was checked against Notes on macOS 15.8.4. Thanks to DonFazen.
- [Search Photos](https://github.com/MrGo2/icloud-mcp/pull/115) by words in the on-device index, including people, places and text in pictures. These matches can reveal sensitive information. Photos stays off by default and requires macOS 27. Titles, captions and keywords still work when the index is missing or its layout is unrecognized. Thanks to sirfergy.

## [Daybook 1.4.0](https://github.com/MrGo2/icloud-mcp/releases/tag/daybook-v1.4.0) — Updated server and explicit Photos defaults

- The Claude Code, Codex, Cursor and Antigravity plugins use [iCloud MCP 3.6.1](https://github.com/MrGo2/icloud-mcp/releases/tag/v3.6.1). Daybook keeps its five skills and 37 read-only tools. The full edition includes the fixes for sending messages, reacting and replying in Mail.
- Bundled servers leave Photos and Drive disabled even when the parent environment enables them. For optional Photos access on macOS 27, use the [standalone configuration](https://github.com/MrGo2/icloud-mcp/blob/main/docs/configuration.md).
- The standalone skills and ChatGPT downloads remain at 1.1.0.

## [3.6.1](https://github.com/MrGo2/icloud-mcp/releases/tag/v3.6.1) — Optional Photos on macOS 27 and fixes for Mail and Messages

This is the first 3.6 package on npm. [v3.6.0](https://github.com/MrGo2/icloud-mcp/tree/v3.6.0) is a Git tag only. Release checks now have a distinct name so they cannot mask the checks on the main branch. The installation guide follows the published npm version and the plugins keep their own pins.

- [Browse Photos](https://github.com/MrGo2/icloud-mcp/pull/96) with three local, read-only tools. List albums, search photos and videos, and view a downsized local preview. The tools are off by default and require macOS 27, a compatible local library and Full Disk Access.
- [Reply in Mail](https://github.com/MrGo2/icloud-mcp/pull/99) with the response text preserved above the quoted original. The local client checks the attachment count before sending.
- [Send a message once](https://github.com/MrGo2/icloud-mcp/pull/102) with an optional attachment and an explicit service using `imsg` 0.21.0 or later. The server validates the receipt and disables automatic retries over SMS. Check Messages before retrying an uncertain send. A text receipt does not verify its attachment separately.
- [React in Messages](https://github.com/MrGo2/icloud-mcp/pull/100) using the supported `--reaction` option for all six standard Tapbacks. Messages targets the last or selected message.

Thanks to [@sirfergy](https://github.com/sirfergy) for these contributions.

## [Daybook 1.3.0](https://github.com/MrGo2/icloud-mcp/releases/tag/daybook-v1.3.0) — Messages search and HTML email in the plugins

- Daybook includes five planning skills and 37 tools in read-only mode. The full server plugin exposes 66 tools, including writes.
- The Claude Code, Codex, Cursor and Antigravity server plugins now use iCloud MCP 3.5.0. The standalone skills and ChatGPT downloads remain at 1.1.0.
- To search Messages on a Mac, grant Full Disk Access to the host and install a version of `imsg` that supports `messages.search`. Mail returns plain text unless you request HTML.

## [3.5.0](https://github.com/MrGo2/icloud-mcp/releases/tag/v3.5.0) — Search Messages and read HTML email

- [Search Messages](https://github.com/MrGo2/icloud-mcp/pull/91) across conversations by literal substring or exact text. This LOCAL tool works in read-only mode and requires macOS Full Disk Access and `imsg` with `messages.search` support. The server registers 66 tools by default or 37 in read-only mode, including `set-mode`.
- [Read HTML email](https://github.com/MrGo2/icloud-mcp/pull/76) with `read-email` and `format: "html"` in either mode. Plain text stays the default. HTML reads preserve link destinations, support offsets and fall back to text if the message has no HTML part.
- CLOUD checks the requested UID's `RFC822.SIZE` before fetching HTML. This avoids incorrect size rejections on iCloud. The 1 MiB limit applies to the whole message including attachments.

Thanks to [@sirfergy](https://github.com/sirfergy) for both contributions.

## [Daybook 1.2.0](https://github.com/MrGo2/icloud-mcp/releases/tag/daybook-v1.2.0) — Calendar planning for marketplace plugins

- Daybook now offers 36 read-only tools, including availability, meeting suggestions and calendar summaries. The five skills are unchanged.
- Claude Code, Codex and Antigravity now pin iCloud MCP 3.4.0. The full edition exposes 65 tools. Invitations and calendar management require CLOUD mode.

## [3.4.0](https://github.com/MrGo2/icloud-mcp/releases/tag/v3.4.0) — Calendar planning, invitations and management

The [calendar overview](docs/calendar-3.4.md) documents three development milestones delivered together. The server registers 65 standard tools, including 36 available in read-only mode.

- **3.2** adds availability, free slots, conflicts, ranked suggestions and summaries through EventKit and CalDAV.
- **3.3** adds CLOUD invitation and attendee queries plus confirmed scheduling changes for individual events. Explicit iTIP email mode supports requests, cancellations and Inbox replies through iCloud Mail.
- **3.4** adds CLOUD calendar details, creation, renaming and conditional event moves. Calendar deletion is excluded.

## [Daybook 1.1.2](https://github.com/MrGo2/icloud-mcp/releases/tag/daybook-v1.1.2) — Plugin runtime update

- Pin Daybook and the full server plugins for Claude Code, Codex and Antigravity to iCloud MCP 3.1.2. The five skills and permission settings are unchanged.

## [3.1.2](https://github.com/MrGo2/icloud-mcp/releases/tag/v3.1.2) — Tool descriptions and Safari retry safety

- Clarify calendar selection, contact lookup, message targeting, mail operations and retry behavior across 20 standard tools and five optional iCloud Drive tools. Tool names and accepted arguments are unchanged.
- Mark `close-safari-tab` as non-idempotent. Repeating the call can close another tab after indices change.
- Document repository marketplaces for Claude Code and Codex and local Antigravity plugins. Plugin packages pin their own runtime versions independently.

## [Daybook 1.1.1](https://github.com/MrGo2/icloud-mcp/releases/tag/daybook-v1.1.1) — Claude Code plugin

- Pin the read-only server to iCloud MCP 3.1.1 and refresh the npm lockfile. The five skills and permissions are unchanged.

## [3.1.1](https://github.com/MrGo2/icloud-mcp/releases/tag/v3.1.1) — CLOUD calendar selection and dependency fixes

- CLOUD `create-event` selects the first calendar that supports events when `calendarUrl` is omitted. An empty, unknown or incompatible URL now fails before any write, without echoing the URL (#73).
- CLOUD `list-calendars` marks collections that cannot hold events.
- Require Zod 4.6.6 or later within 4.x (#75). Switch CLOUD Mail to aa-imap and safe-utf7 to remove the vulnerable semver dependency from npm installs and Claude Desktop bundles.

## [Daybook 1.1.0](https://github.com/MrGo2/icloud-mcp/releases/tag/daybook-v1.1.0) — Optional macOS skills

- Review incoming mail and track requests awaiting replies alongside daily briefings, meeting preparation and reminder reviews.
- A separate ChatGPT download works with authorized connected apps or user-provided data.
- Install the five skills with an existing local iCloud MCP server or use the read-only Claude Code plugin. The server stays at 3.1.0.

## [3.1.0](https://github.com/MrGo2/icloud-mcp/releases/tag/v3.1.0) — Optional iCloud Drive access on macOS

- On macOS, optionally browse authorized iCloud Drive folders, check file availability and search filenames or indexed text with Spotlight. Results may be incomplete, especially for scans.
- A separate setting allows clients to read current local UTF-8 TXT, Markdown and CSV files up to 256 KiB. This requires a working Swift toolchain and applies even in read-only mode. Both Drive settings are off by default.
- Existing configurations keep the same 51 tools, or 28 in read-only mode. [Configure Drive](https://github.com/MrGo2/icloud-mcp/blob/v3.1.0/docs/tools.md#icloud-drive-optional-local-only) to add four discovery tools and an optional text reader.

## [3.0.0](https://github.com/MrGo2/icloud-mcp/releases/tag/v3.0.0) — Node.js 24 required

- **Breaking change** — The npm package and desktop extension require Node.js 24 or newer. Upgrade Node.js before updating from the 2.x series.
- CI runs the full suite on macOS and MCP Inspector on Linux, both on Node.js 24.

## [2.5.0](https://github.com/MrGo2/icloud-mcp/releases/tag/v2.5.0) — Mail windows, recurring events and contact details

- Mail in LOCAL mode resolves inbox, sent and trash per account and can search across folders within a receipt window. Adapted from @sirfergy’s #69 and #68.
- CLOUD Calendar supports single-occurrence edits and cancellations. Deleting a series now requires explicit confirmation (#61).
- CLOUD Calendar adds event details, text search, alerts, availability and status (#62).
- Both Contacts backends support birthday filters, contact photos and additional fields when creating a contact (#63).
- The server exposes 51 tools by default and 28 with READ_ONLY=true.

## [2.4.0](https://github.com/MrGo2/icloud-mcp/releases/tag/v2.4.0) — Mail attachments, replies and pagination

Thanks to @dlaporte for reporting these workflows.

- [#57](https://github.com/MrGo2/icloud-mcp/issues/57) adds optional paging beyond 50 results for Mail and Contacts in both modes.
- [#58](https://github.com/MrGo2/icloud-mcp/issues/58) adds threaded replies, drafts, moves, Trash, flags and folder creation.
- [#59](https://github.com/MrGo2/icloud-mcp/issues/59) adds attachment reads and sends, plus resumable reads of long messages.
- [#60](https://github.com/MrGo2/icloud-mcp/issues/60) adds CLOUD search by date, recipient, flag and attachments across folders. Both modes can mark up to 100 messages read or unread at once.
- The server exposes 49 tools by default and 26 with READ_ONLY=true.

## [2.3.3](https://github.com/MrGo2/icloud-mcp/releases/tag/v2.3.3) — Faster Mail, Notes and Reminders on macOS

- LOCAL Mail reads message IDs and read flags in bulk for `search-emails` with `unreadOnly`. If the mailbox changes during the lookup, it retries once.
- LOCAL `list-notes` reads metadata in batches by folder, checks the order of note IDs and falls back to individual reads for an inconsistent folder. Results are still sorted by modification date before applying the limit.
- LOCAL `list-reminders` can now fetch pending items through EventKit when access is already granted. It keeps Reminders.app IDs and checks the pending items against the app before returning results.

## [2.3.2](https://github.com/MrGo2/icloud-mcp/releases/tag/v2.3.2)

- [#53](https://github.com/MrGo2/icloud-mcp/issues/53) Preserve UTF-8 characters in CLOUD mail headers when listing or searching messages.
- [#54](https://github.com/MrGo2/icloud-mcp/issues/54) Use the configured time zone for CLOUD timed event creation and edits when the input omits an offset. Ask for an offset if the local time is ambiguous or missing.
- [#55](https://github.com/MrGo2/icloud-mcp/issues/55) Stop a CLOUD contact deletion if the card changes between the preflight read and the delete request.
- [#56](https://github.com/MrGo2/icloud-mcp/issues/56) Update Nodemailer to 10.6.7, Mailparser to 3.15.5 and the MCP server SDK to 2.5.0. Mailparser now uses the same Nodemailer version as the SMTP client.

Thanks to @dlaporte for reporting all four issues.

## [2.3.1](https://github.com/MrGo2/icloud-mcp/releases/tag/v2.3.1)

- CLOUD Contacts now checks that a contact belongs to an address book for the current account before reading, updating or deleting it. If an old URL stops working, run `search-contacts` again.
- The quick start includes read-only setup for Codex and Claude Code. The npm package includes the security policy.

## [2.3.0](https://github.com/MrGo2/icloud-mcp/releases/tag/v2.3.0)

- Start with `READ_ONLY=true` to expose 25 tools instead of the default 42.
- Select a local Mail account, page through calendar results and edit contacts. CLOUD contact updates are experimental.
- Thanks to @bobbygeo, @Niklas-P, @sirfergy, @fernando-augustop, @dlaporte, @jvdutrag and @tkolstee for contributions and regression cases. See [the release PR](https://github.com/MrGo2/icloud-mcp/pull/51).

## [2.2.3](https://github.com/MrGo2/icloud-mcp/releases/tag/v2.2.3)

- Moved local contact operations to the macOS Contacts framework.
- Fixed issues in Calendar, Mail, Reminders and regional settings.

[Earlier releases](https://github.com/MrGo2/icloud-mcp/releases)
