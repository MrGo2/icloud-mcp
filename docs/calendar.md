# Calendar in CLOUD mode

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
