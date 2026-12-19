# Calendar work through 3.4.0

## Why these features

The [Glama calendar comparison](https://glama.ai/mcp/best/calendar) in December 2026 placed iCloud MCP tenth at 61.6. It described an earlier build with 41 tools. Glama multiplied a weighted mean of 79.0 by a relevance factor of 0.78. Adoption carried 40% of the weighted mean and tool quality carried 13%. The ranking changes over time. Adding tools does not guarantee a higher score.

| Reference | Useful workflow | Decision for iCloud MCP |
| --- | --- | --- |
| [Google Workspace](https://github.com/taylorwilsdon/google_workspace_mcp) and [Google Calendar](https://github.com/nspady/google-calendar-mcp) | Check availability and coordinate meetings | Compute free time, conflicts and suggestions on accessible calendars. Keep participant changes separate from planning. |
| [CalDAV MCP](https://github.com/langmail/caldav-mcp) and [Nextcloud MCP](https://github.com/cbcoutinho/nextcloud-mcp-server) | Manage calendars alongside events | Discover capabilities and verify resources before a change. Preserve the iCloud account boundary. |
| [Keeper](https://github.com/ridafkih/keeper.sh) and [Thunderbird MCP](https://github.com/TKasperczyk/thunderbird-mcp) | Coordinate time across calendars or work with a desktop client | Use the calendars already available through EventKit or the current CalDAV connection. |

## Delivered together in the 3.4.0 candidate

| Milestone | New reads | New writes | Limits |
| --- | --- | --- | --- |
| [3.2 · Planning](calendar-planning.md) | get-free-busy, find-free-slots, check-conflicts, suggest-meeting-times, get-calendar-summary | None | LOCAL requires full EventKit access. CLOUD covers discovered event calendars. An inaccessible or undiscovered calendar can contain conflicts. |
| [3.3 · Invitations](calendar-invitations.md) | list-invitations, get-attendee-status | add-attendees, remove-attendees, respond-invitation | CLOUD only. Pending status is for the series master. Scheduling writes require a single active event and confirmed participant changes. |
| [3.4 · Management](calendar-management.md) | get-calendar-details | create-calendar, rename-calendar, move-event | CLOUD only. No collection deletion. A move requires a confirmed audience and cannot replace an existing resource. |

The standard registry grows from 51 to 65 tools. Read-only registration grows from 28 to 36. Only the eight new reads are available with READ_ONLY=true. The Daybook and full marketplace plugins retain their separately pinned runtime.

## Verification and remaining limits

- Run `pnpm install --frozen-lockfile`, `pnpm test`, `node --test test/marketplaces.test.js` and `pnpm audit --prod` with Node 24. The calendar tests cover recurrence, civil dates, DST, unavailable sources, identity, cancellation, ownership, stale revisions, visibility confirmation, partial DAV failures and uncertain writes.
- The review found that stripping XML namespaces could turn an unrelated response into an empty schedule. REPORT now checks DAV and CalDAV namespaces and each property result. A real iCloud read also exposed whitespace in empty responses and attributes on address elements. Both formats have regression coverage.
- Smoke checks on macOS exercised all five planning tools with EventKit and all eight new reads with iCloud CalDAV. Only aggregate outcomes were retained. Results depend on permissions and the connected account.
- Live macOS validation created and renamed private temporary calendars, then moved a test event in both directions. CalDAV and EventKit agreed on the busy interval. Readback verified the destination reference and original UID. These results cover one account.
- On macOS, the email mode sent a request that appeared in Outlook and a cancellation that marked that meeting cancelled. Outlook recorded separate accepted and declined replies to two real Inbox requests. Temporary events were removed. This covers one account pair. Native CalDAV delivery remains unverified. See [invitation limits](calendar-invitations.md).
- Multi-account routing, additional providers and HTTP hosting remain outside this release.
