# Calendar planning

These five tools work in read-only mode. They calculate availability from the selected calendars in the current connection. They never contact guests, reserve a slot or return event titles, references, descriptions or attendees. An empty slot is a snapshot. Check again immediately before booking.

| Tool | Result |
| --- | --- |
| `get-free-busy` | Merged busy intervals and the remaining free intervals. Request a shorter range if there are more than 256 busy blocks. |
| `check-conflicts` | Whether the proposed interval is available and how many busy events block it. Adjacent events do not conflict unless a buffer applies. |
| `find-free-slots` | The earliest non-overlapping alternatives that fit a duration. Defaults to all days and all hours. |
| `suggest-meeting-times` | Alternatives ranked by distance from `preferredStart` (default 10:00), then earliest instant. Defaults to Monday through Friday, 09:00–17:00. |
| `get-calendar-summary` | Event and all-day counts plus elapsed busy and free minutes across the whole window. Overlaps occupy time only once. |

Pass `start` (inclusive) and `end` (exclusive) with explicit UTC offsets or Z, to millisecond precision or coarser. The window may span up to 32 elapsed days. Use `calendarNames` from `list-calendars` to narrow the scope. Omit it to consider all calendars. A failed or incomplete source read must not be interpreted as free time. Explicitly free events count toward summary totals without blocking time. Other events, including all-day commitments, block their duration. A zero-duration event occupies no time.

## Example with a lunch break

Ask `find-free-slots` for three 45-minute meetings during a work week in Madrid. Leave 15 minutes around existing appointments.

```json
{
  "start": "2026-03-30T00:00:00+02:00",
  "end": "2026-04-06T00:00:00+02:00",
  "timeZone": "Europe/Madrid",
  "weekdays": [1, 2, 3, 4, 5],
  "workingHours": [
    { "start": "09:00", "end": "13:00" },
    { "start": "14:00", "end": "18:00" }
  ],
  "durationMinutes": 45,
  "bufferMinutes": 15,
  "limit": 3
}
```

Each candidate starts on a whole minute and fits inside a single local day and one working block. Use up to eight non-overlapping blocks, with 24:00 permitted only as an end. Weekdays run from Monday (1) to Sunday (7). Durations range from 1 to 1,440 minutes and limits from 1 to 50 (default 3). Alternatives are choices for one meeting. Buffers apply to existing events, including events just outside the window, so a buffer of up to 1,440 minutes can extend the source query to 34 days.

The IANA `timeZone` sets the wall clock for scheduling and defaults to the configured server zone. Results use UTC timestamps. On a daylight saving transition, skipped minutes never appear and repeated local times have distinct UTC instants. Meeting length always measures elapsed minutes.

LOCAL planning requires full EventKit calendar access. Calendar.app cannot reliably supply ongoing occurrences. CLOUD planning requires resolved event time zones. Floating times and unresolved TZIDs stop the request. All-day dates use the requested zone. Each provider reads two extra days on each side for civil-date conversion, then discards events outside the buffered window. The maximum backend window is 38 days. More than 5,000 EventKit results, CalDAV resources or expanded occurrences in this read cause an error. Narrow the window or select fewer calendars and retry.
