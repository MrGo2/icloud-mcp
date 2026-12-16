// Runs in osascript, not Node. Never prompt for additional macOS permissions.
// Return null on an inconsistent snapshot so the caller uses Reminders.app.
function pendingReminders(limit) {
  ObjC.import('EventKit');
  ObjC.import('Foundation');
  const type = $.EKEntityTypeReminder;
  if (Number($.EKEventStore.authorizationStatusForEntityType(type)) !== 3) return null;
  const store = $.EKEventStore.alloc.init;
  const calendars = store.calendarsForEntityType(type);
  // In JXA null becomes NSNull. Use undefined for unbounded dates.
  const predicate = store.predicateForIncompleteRemindersWithDueDateStartingEndingCalendars(
    undefined, undefined, calendars
  );
  let ready = false;
  let records;
  store.fetchRemindersMatchingPredicateCompletion(predicate, result => {
    records = result;
    ready = true;
  });
  const deadline = Date.now() + 5000;
  while (!ready && Date.now() < deadline) {
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.05));
  }
  if (!ready || !records || (records.isNil && records.isNil())) return null;

  // EventKit returns a different order and bare IDs. Use the app's pending
  // IDs for both tie-breaking and compatibility with existing write tools.
  const ids = Application('Reminders').reminders.whose({ completed: false }).id();
  if (!Array.isArray(ids) || ids.length !== Number(records.count)) return null;
  const byId = new Map();
  for (let i = 0; i < ids.length; i++) {
    const row = records.objectAtIndex(i);
    const key = ObjC.unwrap(row.calendarItemIdentifier);
    if (!key || byId.has(key) || row.isCompleted) return null;
    byId.set(key, row);
  }

  const rows = [];
  for (const id of ids) {
    const key = id.split('/').pop();
    const row = byId.get(key);
    if (!row) return null;
    byId.delete(key);
    const due = row.dueDateComponents;
    let dueDate = null;
    if (due && !due.isNil()) {
      const date = $.NSCalendar.currentCalendar.dateFromComponents(due);
      if (!date || date.isNil()) return null;
      dueDate = new Date(Number(date.timeIntervalSince1970) * 1000).toISOString();
    }
    rows.push({
      id, name: ObjC.unwrap(row.title) || '', body: ObjC.unwrap(row.notes) || '',
      completed: false, dueDate, priority: Number(row.priority), list: ObjC.unwrap(row.calendar.title)
    });
  }
  rows.sort((a, b) => {
    if (!a.dueDate) return b.dueDate ? 1 : 0;
    if (!b.dueDate) return -1;
    return Date.parse(a.dueDate) - Date.parse(b.dueDate);
  });
  return rows.slice(0, limit);
}

module.exports = { pendingReminders };
