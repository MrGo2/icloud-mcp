# Calendar in CLOUD mode

## Choose the calendar for a new event

iCloud lists Reminders collections beside the event calendars, sometimes
first. `create-event` only writes to calendars that hold events: a calendar
whose supported component set includes `VEVENT`, or that declares none.
Without `calendarUrl` it uses the first such calendar. A `calendarUrl` that
names no event calendar is refused before anything is written, so copy it
from `list-calendars`. Omit the field entirely to use the default selection.
An empty string is rejected. The selected calendar follows server order and
may differ from the user's default in Calendar.app.

In CLOUD mode, `list-calendars` keeps all collections visible and marks
those without event support as `(no events)` and `supportsEvents: false`.
Component support does not guarantee permission to write. If the selected
calendar rejects a write, the server reports the error without retrying elsewhere.

## Change one occurrence

Copy the event's `ref` into `eventUrl` and its `recurrenceId` into `occurrence`.
Use the original value even after a meeting has moved. Keep the date, local
wall time or UTC suffix exactly as listed.

- `update-event` writes a detached event for that occurrence. A new start
  alone preserves its duration. A single occurrence cannot change the
  recurrence rule or switch between all-day and timed.
- `delete-event` adds an exclusion to the master and removes a detached
  copy if present. Deleting an entire series requires `deleteSeries: true`.
  Never combine this confirmation with an occurrence.

Without `occurrence`, updates target the master. Whole-series schedule changes
with exceptions and single edits to range exceptions are refused. If the
server reports a conflict, read the event again before retrying.

In LOCAL mode these two options are rejected. The UID targets the whole series.

## Find a meeting and read its details

Pass `query` to `list-events` to search titles, locations and notes without
regard to case. Filtering happens before pagination. Keep the query and window
unchanged when requesting the next page. The CalDAV client reads the date
window and filters it locally.

Pass the listed `ref` as `eventUrl` to `read-event`. Its `event` includes the
organizer, attendees and responses, alarms, meeting URL, recurrence rule,
excluded and added dates, and changed occurrences. The meeting URL is
distinct from the CalDAV `ref`. Reading works in read-only mode.

## Set availability, status and alerts

On CLOUD create or update use `showAs` (`busy` or `free`) and `status`
(`confirmed`, `tentative` or `cancelled`). Cancelled events disappear from
listings. Set `alertMinutes` to minutes before the event, or a list of up
to 20 values between zero and 525600. Zero means the start of the meeting.
A supplied list replaces display alerts, an empty list clears them, and
omitting the option preserves current alerts. Other alarm types remain.
