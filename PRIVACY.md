# Privacy policy

Effective 10 August 2026. Applies to the mcp-icloud server (the software you
run), not to any AI client you connect it to.

## The short version

mcp-icloud runs on your machine and works for you. It has no servers of its
own, no analytics, no telemetry, and no way to see your data. The author
never receives anything.

## What the software touches, and where it goes

In LOCAL mode, `search-messages` passes the query to `imsg` over standard input. Even in read-only mode, the client can receive matching text across conversations, sender handles, message and chat IDs, timestamps and whether you sent each message. When `send-message` sends through `imsg`, `imsg` passes the recipient, text and any staged attachment path to `osascript` as process arguments, which local process listings can show while the send runs.

If you explicitly enable iCloud Drive on macOS, the client can receive relative filenames, folder names, sizes, modification dates, availability and search matches from granted folders. Spotlight matches can reveal whether a document contains a term. Search terms and the scoped directory are passed to the local mdfind process and can be visible in its arguments. Document bodies are excluded by default. Enabling ICLOUD_DRIVE_READ_TEXT separately allows the client to receive the entire text of supported local files in every granted folder, including in read-only mode. The Swift reader uses local pipes and does not write document copies to disk.

If you enable Photos on macOS (ICLOUD_PHOTOS_ENABLED), the client can receive your album names and item counts, and each photo's capture time, original filename, media type, pixel size, favorite status and album names. A text search reveals which items have a title, caption or keyword containing the search term, or whose entries in Photos' search index hold every search word, including places, people, scenes and text found in photos, without returning that text. A place word can therefore reveal where photos were taken. Photos' ID document entries are never searched, but text found in a photo, including a photo of an ID, can still match. On request the client receives a downsized copy of a photo's local preview. Location and other Exif, XMP and IPTC metadata are removed from images, and hidden or recently deleted items are never returned. The server reads the Photos database and its search index read-only using the Full Disk Access granted to its host, so macOS shows no separate Photos prompt. To resize, it writes a private temporary copy of the preview and deletes it afterwards. Stopping the server during a resize can leave that copy behind.

When a connected AI client (Claude Desktop, for example) calls a tool, the
server reads or writes data in your Apple services: mail, calendar events,
contacts, reminders, notes, messages, and Safari tabs. Two things happen
with that data, and nothing else.

First, tool results are returned to the AI client that asked for them. What
that client does with the data is governed by its own privacy policy, not
this one. Nothing is sent anywhere unless a client you connected asks.

Second, in cloud mode the server talks to Apple's servers on your behalf
(imap.mail.me.com, smtp.mail.me.com, caldav.icloud.com,
contacts.icloud.com), over TLS, authenticated with credentials you
provided. In local mode the server makes no network connections at all; it
drives the apps already on your Mac, and macOS asks for your consent per
app before any of that works. Optional Photos access requires macOS 27, a
compatible local library and Full Disk Access. You can revoke that consent at any time in
System Settings under Privacy and Security.

## Credentials

Cloud mode needs your iCloud address and an app-specific password. You
store them yourself, either in a local .env file or in the macOS Keychain
when you install the desktop extension. The server reads them once at
startup, sends them only to Apple, and never writes them to any log.
Diagnostics print a fixed mask instead of the value. Local mode needs no
credentials at all.

## What is kept

The server keeps no database or persistent message cache. To attach files
in LOCAL mode, it writes the supplied bytes to private temporary files for
Mail.app and removes the directory after the operation, including on errors.
An abrupt shutdown can leave temporary files behind. Mail.app and iCloud
retain messages, drafts and attachments according to your account settings.
A file sent with `send-message` stays in a copy that `imsg` makes under
`~/Library/Messages/Attachments/imsg/`.

## Third parties

There are none. No data is sold, shared, or transferred to anyone. The only
parties that ever see your data are Apple (which already has it) and the AI
client you chose to connect.

## Changes and contact

Changes to this policy are made in this file, in the open, with the
repository's history as the record.

Use [GitHub issues](https://github.com/MrGo2/icloud-mcp/issues) for general questions.
For suspected security problems or unintended data exposure,
[send a private report](https://github.com/MrGo2/icloud-mcp/security/advisories/new).
Remove personal data and credentials before sharing examples.
