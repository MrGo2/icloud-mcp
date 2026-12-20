# Managing iCloud calendars in CLOUD mode

Start with `list-calendars`. Copy a calendar's exact `ref` into `calendarUrl`. A name alone cannot identify the target. For an event, use its `ref` from `list-events` as `eventUrl`. LOCAL identifiers cannot be used here.

| Tool | Arguments | Result |
| --- | --- | --- |
| `get-calendar-details` | `calendarUrl` | URL, display name, advertised components, event support, HTTP methods and CalDAV capability. No event content is requested. |
| `create-calendar` | `name`, `confirm` | Verified URL and display name of a new event calendar. |
| `rename-calendar` | `calendarUrl`, `name`, `confirm` | Existing URL and verified new display name. Other users of a shared calendar may see the change. |
| `move-event` | `eventUrl`, `destinationCalendarUrl`, `confirm`, `confirmVisibility`, optional `moveSeries` | New event URL and destination calendar URL. Stop using the old event URL. |

Confirm the action and target with the user before setting `confirm` to `true`. For example, after the user confirms creating a calendar for project reviews, call `create-calendar` with `{"name":"Project reviews","confirm":true}`. Check who can see the destination before moving a private event there. A recurrent event requires explicit approval for the entire series and `moveSeries: true`, including any exceptions.

## Checks and limitations

- Servers can restrict operations even when OPTIONS advertises support. Methods reported for a calendar may differ from those for its events. The server enforces access rights. Calendar writes are limited to event collections directly under the discovered calendar home.
- Names are trimmed and limited to 128 characters. The client rejects duplicate names in discovery, ignoring case. Another client may still create a duplicate concurrently.
- Creation uses [MKCALENDAR](https://www.rfc-editor.org/rfc/rfc4791#section-5.3.1) at a new generated URL with `If-None-Match: *`. Renaming uses [PROPPATCH](https://www.rfc-editor.org/rfc/rfc4918#section-9.2) on an existing calendar and checks the display name's individual status in the 207 response. Both operations check the name via fresh discovery. Concurrent renames can overwrite one another.
- Rename and move require verified ownership of every affected calendar. Owners can share calendars. Confirm visibility with the user before a move because destination viewers may see notes, alarms and other private fields.
- A move requires one server-side [MOVE](https://www.rfc-editor.org/rfc/rfc4918#section-9.9) within the same origin. iCloud advertises MOVE on the collections. The tool preserves the source filename and checks the UID at the returned URL. A strong source ETag protects against changes after reading the event. `Overwrite: F` protects the destination. There is no copy-and-delete fallback. Events with an organizer, attendees or a scheduling method are excluded to avoid unintended [scheduling effects](https://www.rfc-editor.org/rfc/rfc6638#section-3.2.3.4).
- [Deleting a collection](https://www.rfc-editor.org/rfc/rfc4918#section-9.6.1) can remove all its children. There is no delete-calendar tool because another client could add an event after an emptiness check.
- If a write times out or returns an uncertain result, refresh `list-calendars` and check both calendars with `list-events` before deciding whether to retry. A failed readback does not undo a server change.

The offline regression suite uses intercepted DAV requests. Run `node --test test/calendar-management.test.js`. A [live macOS check](calendar-3.4.md) also exercised these operations. Method availability and permissions may differ across accounts.
