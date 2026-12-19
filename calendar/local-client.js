/**
 * Local Calendar Client
 * Accesses Calendar.app via AppleScript
 */

const { runAppleScript, runJXA, escapeAppleScript, escapeJXA, asInt, asBool, appleScriptDateStmts } = require('../utils/applescript');
const { normalizeRecurrence, checkUntilType, untilRequirement, parseLocalEventDate, allDayDate, allDayRange } = require('./recurrence');
const config = require('../config');

// EKAuthorizationStatus: 0 notDetermined, 1 restricted, 2 denied, 3 fullAccess, 4 writeOnly
const EK_FULL_ACCESS = 3;
// How long to wait for the user to answer the Calendars permission prompt.
// The completion block never fires inside osascript, so the status is polled.
const EK_REQUEST_TIMEOUT_SECONDS = 25;
// Ask for access at most once per server process: a host that never shows the
// prompt would otherwise pay the full timeout on every call.
let eventKitRequested = false;

/**
 * List upcoming events from every calendar, or one page of a window the
 * caller chose.
 * Uses EventKit (fast, one store query) when the host has full Calendars
 * access; otherwise falls back to scripting Calendar.app.
 * @param {number} count - Number of events to retrieve
 * @param {number} daysAhead - Number of days to look ahead
 * @param {Object} [page] - The caller's window: { start, end, offset, calendarNames }.
 *   Its end is exclusive, its events have one fixed order, and every calendar
 *   in it is read or the call fails. page.source is set to the backend that
 *   answered, which decides how recurring events are listed.
 * @returns {Promise<Array>} - List of events
 */
async function listEvents(count = 25, daysAhead = 30, page) {
  const now = page ? page.start : new Date();
  const future = (page && page.end) || new Date(now.getTime() + asInt(daysAhead, 30) * 24 * 60 * 60 * 1000);

  let status, missing;
  try {
    const result = JSON.parse(await runJXA(eventKitScript(now, future, !eventKitRequested, page)));
    status = result.status;
    if (result.requested) eventKitRequested = true;
    if (status === EK_FULL_ACCESS && Array.isArray(result.events)) {
      if (page) page.source = 'EventKit';
      return sortAndSlice(result.events, count, page);
    }
    missing = result.missing;
  } catch (error) {
    status = 'error: ' + error.message;
  }
  // EventKit has the calendar list: no need to launch Calendar.app to fail the same way.
  if (missing && missing.length) {
    throw new Error(`Calendar not found: ${missing.join(', ')}. list-calendars shows the names.`);
  }

  console.error(`[icloud-mcp] list-events: EventKit unavailable (status ${status}), using Calendar.app`);
  if (page) page.source = 'Calendar.app';
  return listEventsAppleScript(count, now, future, page);
}

/**
 * A value for a script, as a string literal the script parses: data is never
 * executable input (the form contacts/local-client.js uses).
 */
function jsonLiteral(data) {
  return JSON.stringify(JSON.stringify(data)).replace(/[\u2028\u2029]/g, char =>
    char === '\u2028' ? '\\u2028' : '\\u2029');
}

// Planning requires all overlapping occurrences. Calendar.app's list of
// starts cannot establish that an interval is free.
async function planningEvents(page, limit, execute = runJXA) {
  const script = eventKitScript(page.start, page.end, !eventKitRequested, page, limit);
  const result = JSON.parse(await execute(script));
  if (result.requested) eventKitRequested = true;
  if (result.status !== EK_FULL_ACCESS || result.missing?.length || !Array.isArray(result.events)
      || result.events.length > limit) throw new Error('Incomplete EventKit schedule.');
  return result.events;
}

/**
 * JXA that reads the window from EventKit. Occurrences of recurring events
 * are expanded; each carries its series' calendarItemIdentifier, which is
 * the Calendar.app `uid` that update-event and delete-event resolve.
 */
function eventKitScript(now, future, request, page, planningLimit) {
  return `
    ObjC.import('EventKit');
    ObjC.import('Foundation');
    const T = $.EKEntityTypeEvent;
    const store = $.EKEventStore.alloc.init;
    const readStatus = () => Number($.EKEventStore.authorizationStatusForEntityType(T));
    let status = readStatus();
    let requested = false;

    if (${request ? 'true' : 'false'} && (status === 0 || status === 4)) {
      requested = true;
      if (store.respondsToSelector('requestFullAccessToEventsWithCompletion:')) {
        store.requestFullAccessToEventsWithCompletion((granted, err) => {});
      } else {
        store.requestAccessToEntityTypeCompletion(T, (granted, err) => {});
      }
      const deadline = Date.now() + ${asInt(EK_REQUEST_TIMEOUT_SECONDS, 25)} * 1000;
      while (status !== 3 && Date.now() < deadline) {
        $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.2));
        status = readStatus();
        if (status === 1 || status === 2) break;
      }
    }

    // A caller's window: only the named calendars, and its end is exclusive.
    const planningLimit = ${asInt(planningLimit, 0)};
    const paged = ${asBool(Boolean(page))};
    const names = JSON.parse(${jsonLiteral((page && page.calendarNames) || null)});
    let calendars = $();
    let missing = [];
    if (status === 3 && planningLimit && !store.calendarsForEntityType(T).count) throw new Error("No calendars");
    if (status === 3 && names) {
      calendars = $.NSMutableArray.alloc.init;
      const all = store.calendarsForEntityType(T);
      const found = [];
      for (let i = 0; i < all.count; i++) {
        const cal = all.objectAtIndex(i);
        const title = ObjC.unwrap(cal.title);
        if (names.includes(title)) {
          calendars.addObject(cal);
          found.push(title);
        }
      }
      missing = names.filter((name) => !found.includes(name));
    }

    let events = null;
    if (status === 3 && missing.length === 0) {
      const rangeStart = new Date(${JSON.stringify(now.toISOString())});
      const rangeEnd = new Date(${JSON.stringify(future.toISOString())});
      const nsDate = (d) => $.NSDate.dateWithTimeIntervalSince1970(d.getTime() / 1000);
      const toDate = (ns) => ns && !ns.isNil() ? new Date(Number(ns.timeIntervalSince1970) * 1000) : null;
      // EKRecurrenceRule has no RRULE accessor, so rebuild one from its fields.
      const FREQ = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'];
      const WEEKDAY = ['', 'SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
      const list = (arr, f) => {
        const out = [];
        if (arr && !arr.isNil()) for (let k = 0; k < arr.count; k++) out.push(f(arr.objectAtIndex(k)));
        return out;
      };
      const num = (n) => Number(ObjC.unwrap(n));
      const icalUTC = (d) => d.toISOString().split('.')[0].split('-').join('').split(':').join('') + 'Z';
      const icalDay = (d) => String(d.getFullYear()) + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
      const isTrue = (v) => v === true || v === 1;
      // UNTIL takes the start's value type: a date for all-day events.
      const rruleOf = (rule, allDay) => {
        const freq = FREQ[Number(rule.frequency)];
        if (!freq) return null;
        const parts = ['FREQ=' + freq];
        const interval = Number(rule.interval);
        if (interval > 1) parts.push('INTERVAL=' + interval);
        const days = list(rule.daysOfTheWeek, (d) => WEEKDAY[Number(d.dayOfTheWeek)] ? (Number(d.weekNumber) || '') + WEEKDAY[Number(d.dayOfTheWeek)] : null)
          .filter(Boolean);
        if (days.length) parts.push('BYDAY=' + days.join(','));
        [['BYMONTHDAY', rule.daysOfTheMonth], ['BYMONTH', rule.monthsOfTheYear], ['BYWEEKNO', rule.weeksOfTheYear],
          ['BYYEARDAY', rule.daysOfTheYear], ['BYSETPOS', rule.setPositions]].forEach(([key, arr]) => {
          const values = list(arr, num);
          if (values.length) parts.push(key + '=' + values.join(','));
        });
        const end = rule.recurrenceEnd;
        if (end && !end.isNil()) {
          const until = toDate(end.endDate);
          if (until) parts.push('UNTIL=' + (allDay ? icalDay(until) : icalUTC(until)));
          else if (Number(end.occurrenceCount) > 0) parts.push('COUNT=' + Number(end.occurrenceCount));
        }
        const wkst = Number(rule.firstDayOfTheWeek);
        if (wkst > 0 && WEEKDAY[wkst]) parts.push('WKST=' + WEEKDAY[wkst]);
        return parts.join(';');
      };
      const recurrenceOf = (ev) => {
        if (!isTrue(ev.hasRecurrenceRules)) return null;
        const rules = list(ev.recurrenceRules, (r) => rruleOf(r, isTrue(ev.isAllDay))).filter(Boolean);
        return rules.length ? rules[0] : null;
      };
      const pred = store.predicateForEventsWithStartDateEndDateCalendars(nsDate(rangeStart), nsDate(rangeEnd), calendars);
      const evs = store.eventsMatchingPredicate(pred);
      if (planningLimit && (!evs || evs.isNil() || evs.count > planningLimit)) throw new Error("Incomplete schedule");
      events = [];
      for (let i = 0; i < evs.count; i++) {
        const ev = evs.objectAtIndex(i);
        if (planningLimit && Number(ev.status) === 3) continue;
        const start = toDate(ev.startDate);
        if (planningLimit) {
          const end = toDate(ev.endDate);
          if (!start || !end || end < start) throw new Error("Invalid event");
          if (start >= rangeEnd || (start < rangeStart && end <= rangeStart)) continue;
          const allDay = isTrue(ev.isAllDay);
          // Calendar.app may store the last second of the final day.
          // Preserve an already exclusive midnight from other providers.
          if (allDay && (end.getHours() || end.getMinutes() || end.getSeconds() || end.getMilliseconds())) {
            end.setDate(end.getDate() + 1);
          }
          events.push({
            id: ObjC.unwrap(ev.calendarItemIdentifier),
            summary: ObjC.unwrap(ev.title) || '',
            calendar: ObjC.unwrap(ev.calendar.title),
            allDay, free: Number(ev.availability) === 1,
            startDate: allDay ? icalDay(start) : start.toISOString(),
            endDate: allDay ? icalDay(end) : end.toISOString()
          });
          continue;
        }
        // Same window as the Calendar.app path: events starting inside it.
        if (!start || start < rangeStart || start > rangeEnd) continue;
        // A caller's window excludes its end, so adjacent windows share no event.
        if (paged && start.getTime() === rangeEnd.getTime()) continue;
        const end = toDate(ev.endDate);
        events.push({
          id: ObjC.unwrap(ev.calendarItemIdentifier),
          summary: ObjC.unwrap(ev.title) || '',
          startDate: start.toISOString(),
          endDate: end ? end.toISOString() : null,
          location: ObjC.unwrap(ev.location) || '',
          calendar: ObjC.unwrap(ev.calendar.title),
          // The getter of EKEvent's allDay property is isAllDay.
          allDay: isTrue(ev.isAllDay),
          recurrence: recurrenceOf(ev)
        });
      }
    }

    JSON.stringify({ status, requested, events, missing });
  `;
}

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function sortAndSlice(events, count, page) {
  // The stores promise no order for events that start together, and the pages
  // of a window must agree on one: by id, then by calendar.
  events.sort((a, b) => new Date(a.startDate) - new Date(b.startDate)
    || (page ? compare(a.id, b.id) || compare(a.calendar, b.calendar)
      || compare(a.endDate, b.endDate) || compare(a.summary, b.summary) || compare(a.location, b.location) : 0));
  const offset = page ? asInt(page.offset, 0) : 0;
  return events.slice(offset, offset + asInt(count, 25));
}

/**
 * Calendar.app path: used when EventKit access is not granted.
 * Slow on accounts with many or subscribed calendars.
 */
async function listEventsAppleScript(count, now, future, page) {

  // Batch property access: per-event JXA calls trigger AppleEvent errors.
  // The window is filtered inside the script so a busy calendar cannot push
  // upcoming events out of the result set before we ever see them.
  const script = `
    const calendar = Application('Calendar');
    const cals = calendar.calendars;
    const calNames = cals.name();
    const rangeStart = new Date(${JSON.stringify(now.toISOString())});
    const rangeEnd = new Date(${JSON.stringify(future.toISOString())});
    // A caller's window: only the named calendars, and its start is inclusive.
    const paged = ${asBool(Boolean(page))};
    const names = JSON.parse(${jsonLiteral((page && page.calendarNames) || null)});
    const missing = names ? names.filter((name) => !calNames.includes(name)) : [];
    if (missing.length) throw new Error('Calendar not found: ' + missing.join(', '));
    let allEvents = [];

    for (let i = 0; i < calNames.length; i++) {
      if (names && !names.includes(calNames[i])) continue;
      try {
        // Filter the window app-side: reading every property of every event
        // of every calendar transfers whole subscribed-calendar histories
        // and hangs on real accounts.
        const evts = cals[i].events.whose({
          _and: [
            { startDate: paged ? { _greaterThanEquals: rangeStart } : { _greaterThan: rangeStart } },
            { startDate: { _lessThan: rangeEnd } }
          ]
        });
        const uids = evts.uid();
        const summaries = evts.summary();
        const starts = evts.startDate();
        const ends = evts.endDate();
        const locations = evts.location();
        // Optional extras: a calendar that cannot report them still lists.
        let alldays = [], recurrences = [];
        try { alldays = evts.alldayEvent(); } catch (e) {}
        try { recurrences = evts.recurrence(); } catch (e) {}

        for (let j = 0; j < uids.length; j++) {
          const start = starts[j];
          if (!start) continue;
          if (start < rangeStart || start > rangeEnd) continue;

          allEvents.push({
            id: uids[j],
            summary: summaries[j] || '',
            startDate: start.toISOString(),
            endDate: ends[j] ? ends[j].toISOString() : null,
            location: locations[j] || '',
            calendar: calNames[i],
            allDay: alldays[j] === true,
            recurrence: recurrences[j] || null
          });
        }
      } catch (e) {
        // A skipped calendar would end a paged window early and shift its later pages.
        if (paged) throw new Error('Calendar could not be read: ' + calNames[i] + ' (' + e + ')');
        // One unreadable calendar must not hide the rest, but say which.
        console.log('calendar skipped: ' + calNames[i] + ' (' + e + ')');
      }
    }

    JSON.stringify(allEvents);
  `;

  const result = await runJXA(script);
  if (!result) return [];

  return sortAndSlice(JSON.parse(result), count, page);
}

/**
 * List all calendars
 * @returns {Promise<Array>} - List of calendars
 */
async function listCalendars() {
  // Use batch property access - JXA iteration causes AppleEvent errors
  const script = `
    const calendar = Application('Calendar');
    const cals = calendar.calendars;
    const names = cals.name();
    const writables = cals.writable();

    let result = [];
    for (let i = 0; i < names.length; i++) {
      result.push({
        name: names[i],
        id: names[i], // Use name as ID since cal.id() causes errors
        writable: writables[i]
      });
    }

    JSON.stringify(result);
  `;

  const result = await runJXA(script);
  return result ? JSON.parse(result) : [];
}

/**
 * Create a new event
 * @param {Object} options - Event options
 * @param {boolean} [options.allDay] - All-day event; end is exclusive (see allDayRange)
 * @param {string} [options.recurrence] - RFC 5545 RRULE, e.g. FREQ=YEARLY
 * @returns {Promise<Object>} - Created event info
 */
async function createEvent({ summary, start, end, location, description, calendarName, allDay = false, recurrence }) {
  const isAllDay = asBool(allDay);
  const rule = normalizeRecurrence(recurrence);
  checkUntilType(rule, isAllDay);
  let startDate, endDate;
  if (isAllDay) {
    const { startDay, endDay } = allDayRange(start, end);
    startDate = startDay;
    endDate = lastSecondBefore(endDay);
  } else {
    startDate = parseLocalEventDate(start);
    endDate = parseLocalEventDate(end);
  }

  // Use default calendar if none specified
  const targetCalendar = calendarName || 'Calendar';

  const script = `
      tell application "Calendar"
        ${appleScriptDateStmts('newStart', startDate)}
        ${appleScriptDateStmts('newEnd', endDate)}
        tell calendar "${escapeAppleScript(targetCalendar)}"
          set newEvent to make new event with properties {summary:"${escapeAppleScript(summary)}", start date:newStart, end date:newEnd${isAllDay ? ', allday event:true' : ''}}
          ${location ? `set location of newEvent to "${escapeAppleScript(location)}"` : ''}
          ${description ? `set description of newEvent to "${escapeAppleScript(description)}"` : ''}
          ${rule ? `set recurrence of newEvent to "${escapeAppleScript(rule)}"` : ''}
          return uid of newEvent
        end tell
      end tell
    `;

  const uid = await runAppleScript(script);
  return { success: true, id: uid, message: 'Event created successfully' };
}

function updateDateStmts(start, end, allDay) {
  const lines = [];
  if (start) lines.push(appleScriptDateStmts('newStart', allDay ? allDayDate(start) : parseLocalEventDate(start)));
  if (end) {
    const date = allDay
      ? lastSecondBefore(start ? allDayRange(start, end).endDay : allDayDate(end))
      : parseLocalEventDate(end);
    lines.push(appleScriptDateStmts('newEnd', date));
  }
  return lines.join('\n      ');
}

/**
 * Update an existing event
 * @param {string} eventId - Event UID
 * @param {Object} updates - Fields to update; recurrence '' removes the rule
 * @returns {Promise<Object>} - Result
 */
async function updateEvent(eventId, { summary, start, end, location, description, allDay, recurrence }) {
  const rule = normalizeRecurrence(recurrence);
  const required = allDay === undefined ? untilRequirement(rule) : undefined;
  const updateCommands = [];
  const setup = [];

  if (allDay === undefined) {
    // Resolve the UID only once. Read and validate its type on the same
    // Calendar.app reference before writing even a title or a location.
    setup.push('set existingAllDay to allday event of theEvent',
      'if (class of existingAllDay) is not boolean then return "unknown allDay"');
    if (required) setup.push(`if existingAllDay is not ${required.allDay} then return "invalid UNTIL"`);
    if (start || end) {
      setup.push('if existingAllDay then', updateDateStmts(start, end, true),
        'else', updateDateStmts(start, end, false), 'end if');
    }
  } else {
    const makeAllDay = asBool(allDay);
    checkUntilType(rule, makeAllDay);
    setup.push(updateDateStmts(start, end, makeAllDay));
    // Calendar.app reinterprets the dates when the flag flips.
    updateCommands.push(`set allday event of theEvent to ${makeAllDay}`);
  }
  if (summary) updateCommands.push(`set summary of theEvent to "${escapeAppleScript(summary)}"`);
  if (start) updateCommands.push('set start date of theEvent to newStart');
  if (end) updateCommands.push('set end date of theEvent to newEnd');
  if (rule) updateCommands.push(`set recurrence of theEvent to "${escapeAppleScript(rule)}"`);
  if (location !== undefined) updateCommands.push(`set location of theEvent to "${escapeAppleScript(location || '')}"`);
  if (description !== undefined) updateCommands.push(`set description of theEvent to "${escapeAppleScript(description || '')}"`);

  if (updateCommands.length === 0 && rule !== '') {
    return { success: false, message: 'No updates provided' };
  }

  if (updateCommands.length > 0) {
    // Look the event up first and change it outside the try, so a failed write
    // surfaces as an error instead of reading as "not found".
    const script = `
    tell application "Calendar"
      ${findEventStmts(eventId)}
      if theEvent is missing value then return "not found"
      if uid of theEvent is not "${escapeAppleScript(eventId)}" then return "not found"
      ${setup.join('\n      ')}
      ${updateCommands.join('\n      ')}
      return "updated"
    end tell
  `;

    const result = await runAppleScript(script);
    if (result === 'unknown allDay') throw new Error('Cannot read the all-day flag of this event');
    if (result === 'invalid UNTIL') throw new Error(required.message);
    if (result === 'not found') {
      return { success: false, message: 'Event not found' };
    }
  }

  // An empty rule turns a recurring event back into a single one.
  if (rule === '') {
    const cleared = await clearRecurrence(eventId);
    if (!cleared.success) return cleared;
    return { success: true, message: 'Event updated successfully', method: cleared.method, note: cleared.note };
  }
  return { success: true, message: 'Event updated successfully' };
}

// EKSpanFutureEvents: from a series' first occurrence, that is the whole series.
const EK_SPAN_FUTURE_EVENTS = 1;

/**
 * Remove or strip a whole series through EventKit. Runs only with full
 * Calendars access (status 3) and never asks for it, so with any other status
 * it does nothing and the caller falls back to Calendar.app.
 *
 * Calendar.app scripting cannot do either for a recurring event: it ignores
 * `set recurrence to ""` and its `delete` leaves the series in place.
 *
 * @param {string} eventId - calendarItemIdentifier (= Calendar.app uid)
 * @param {'delete'|'clear-recurrence'} action
 * @returns {Promise<{status, found, done}>}
 */
async function eventKitSeriesAction(eventId, action) {
  const script = `
    ObjC.import('EventKit');
    const status = Number($.EKEventStore.authorizationStatusForEntityType($.EKEntityTypeEvent));
    const out = { status, found: false, done: false };
    if (status === 3) {
      const store = $.EKEventStore.alloc.init;
      const id = ${JSON.stringify(String(eventId))};
      const fetch = () => {
        const item = store.calendarItemWithIdentifier(id);
        return item && !item.isNil() ? item : null;
      };
      const isTrue = (v) => v === true || v === 1;
      const ev = fetch();
      if (ev) {
        out.found = true;
        if (${JSON.stringify(action)} === 'delete') {
          const removed = store.removeEventSpanCommitError(ev, ${asInt(EK_SPAN_FUTURE_EVENTS, 1)}, true, null);
          out.done = isTrue(removed) && fetch() === null;
        } else {
          const rules = ev.recurrenceRules;
          const copy = [];
          if (rules && !rules.isNil()) for (let i = 0; i < rules.count; i++) copy.push(rules.objectAtIndex(i));
          copy.forEach((rule) => ev.removeRecurrenceRule(rule));
          const saved = store.saveEventSpanCommitError(ev, ${asInt(EK_SPAN_FUTURE_EVENTS, 1)}, true, null);
          const again = fetch();
          out.done = isTrue(saved) && !!again && !isTrue(again.hasRecurrenceRules);
        }
      }
    }
    JSON.stringify(out);
  `;
  try {
    return JSON.parse(await runJXA(script));
  } catch (error) {
    return { status: 'error: ' + error.message, found: false, done: false };
  }
}

/**
 * Turn a recurring event into a single one, checking the result each time:
 * only an absent or empty rule counts as success.
 */
async function clearRecurrence(eventId) {
  const ek = await eventKitSeriesAction(eventId, 'clear-recurrence');
  if (ek.done) return { success: true, method: 'eventkit' };
  if (ek.found || String(ek.status).startsWith('error:')) {
    return { success: false, message: 'EventKit could not confirm recurrence removal. Check Calendar before trying again' };
  }

  const script = `
    tell application "Calendar"
      ${findEventStmts(eventId)}
      if theEvent is missing value then return "not found"
      set r to recurrence of theEvent
      if r is missing value or r is "" then return "cleared:none"
      try
        set recurrence of theEvent to ""
      end try
      set r to recurrence of theEvent
      if r is missing value or r is "" then return "cleared:empty"
      try
        set recurrence of theEvent to missing value
      end try
      set r to recurrence of theEvent
      if r is missing value or r is "" then return "cleared:missing-value"
      return "failed:" & r
    end tell
  `;
  const result = await runAppleScript(script);
  if (result === 'not found') return { success: false, message: 'Event not found' };
  const method = result.replace(/^(cleared|failed):/, '');
  if (['cleared:none', 'cleared:empty', 'cleared:missing-value'].includes(result)) {
    if (method !== 'none' && method !== 'empty') {
      console.error(`[icloud-mcp] update-event: recurrence cleared via ${method} (EventKit status ${ek.status})`);
    }
    return { success: true, method };
  }
  return { success: false, message: `Calendar.app kept the recurrence (${method})` };
}

/**
 * AppleScript that sets `theEvent` to the event with this UID, searching every
 * calendar, and `theCal` to its calendar; both stay missing value if absent.
 */
function findEventStmts(eventId) {
  return [
    'set theEvent to missing value',
    'set theCal to missing value',
    'repeat with cal in calendars',
    '  try',
    `    set theEvent to first event of cal whose uid is "${escapeAppleScript(eventId)}"`,
    '    set theCal to contents of cal',
    '  end try',
    '  if theEvent is not missing value then exit repeat',
    'end repeat'
  ].join('\n      ');
}

/**
 * Calendar.app's all-day end date: the last second of the last day, which is
 * how EventKit itself stores one. Midnight of the next day would read as an
 * extra day.
 */
function lastSecondBefore(day) {
  return new Date(day.getTime() - 1000);
}

/**
 * Delete an event
 * @param {string} eventId - Event UID
 * @returns {Promise<Object>} - Result
 */
async function deleteEvent(eventId) {
  const ek = await eventKitSeriesAction(eventId, 'delete');
  if (ek.done) return { success: true, method: 'eventkit', message: 'Event deleted successfully' };

  // A failed EventKit write may have taken effect. Never issue another delete.
  if (ek.found || String(ek.status).startsWith('error:')) {
    return { success: false, message: 'EventKit could not confirm deletion. Check Calendar before trying again' };
  }

  // Never rewrite a series to make it deletable.
  const uid = escapeAppleScript(eventId);
  const left = `(count of (every event of theCal whose uid is "${uid}"))`;
  const script = `
    tell application "Calendar"
      ${findEventStmts(eventId)}
      if theEvent is missing value then return "not found"
      set original to recurrence of theEvent
      if original is not missing value and original is not "" then return "failed:recurring"
      delete theEvent
      if ${left} is 0 then return "deleted:direct"
      return "failed:single"
    end tell
  `;

  const result = await runAppleScript(script);
  if (result === 'not found') {
    return { success: false, message: 'Event not found' };
  }
  if (result === 'deleted:direct') {
    return { success: true, method: 'direct', message: 'Event deleted successfully' };
  }
  return {
    success: false,
    message: result === 'failed:recurring'
      ? 'Calendar.app did not delete this recurring event; delete it in Calendar, or grant full Calendars access so EventKit can'
      : 'Calendar.app did not delete the event'
  };
}

module.exports = {
  planningEvents,
  listEvents,
  listCalendars,
  createEvent,
  updateEvent,
  deleteEvent
};
