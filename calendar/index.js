/**
 * Calendar module for iCloud MCP
 * Provides calendar tools via CalDAV or EventKit and Calendar.app
 */

const { z } = require('zod');
const { cloudFields, cloudOptions } = require('./details');
const cloudClient = require('./caldav-client');
const localClient = require('./local-client');
const { isLocalMode } = require('../mode');
const { formatSuccess, formatError, withErrorHandler } = require('../utils/error-handler');
const { listOutput, listResult } = require('../utils/schemas');
const { formatDate } = require('../utils/date-utils');
const { RECURRENCE_INPUT, normalizeRecurrence, parseEventDate, parseLocalEventDate, allDayRange, addDays, formatDay } = require('./recurrence');
const config = require('../config');

/**
 * Normalize an event to one shape regardless of mode.
 *
 * Local (Calendar.app) keys events by UID and returns ISO strings; cloud
 * (CalDAV) keys them by URL and returns Date objects. Everything downstream
 * sees `ref` (the handle you pass back to update/delete), `start`/`end` as
 * Dates, and `calendarName`.
 */
function normalizeEvent(event, local) {
  if (!local) return { ...event, ref: event.url };

  return {
    summary: event.summary,
    start: event.startDate ? new Date(event.startDate) : null,
    end: event.endDate ? new Date(event.endDate) : null,
    location: event.location || '',
    calendarName: event.calendar,
    isAllDay: event.allDay === true,
    recurrence: event.recurrence ? String(event.recurrence).replace(/^RRULE:/i, '') : null,
    ref: event.id,
    uid: event.id
  };
}

/**
 * Normalize a calendar entry to one shape regardless of mode.
 */
function normalizeCalendar(calendar, local) {
  if (!local) return {
    displayName: calendar.displayName, ref: calendar.url,
    writable: calendar.supportsEvents, supportsEvents: calendar.supportsEvents
  };
  return { displayName: calendar.name, ref: calendar.id, writable: calendar.writable };
}

// Passing any of these reads a window the caller chose, page by page.
const WINDOW_ARGS = ['start', 'end', 'offset', 'calendarNames', 'query'];
// EventKit shortens a longer window to its first four years.
const MAX_WINDOW_DAYS = 1460;
// Offset pagination expands each series from the window start. Bound that
// prefix independently of the 100000-slot guard for rejected occurrences.
const MAX_OFFSET = 200000;
const windowDate = () => z.iso.datetime({ local: true, offset: true });
const listInput = z.object({
  query: z.string().trim().min(1).max(512).optional().describe('CLOUD only. Case-insensitive text in title, location or notes, before paging.'),
  count: z.number().int().min(1).max(50).optional().describe('Number of events to retrieve (default: 25, max: 50)'),
  daysAhead: z.number().int().min(1).max(365).optional().describe('Number of days to look ahead (default: 30). Ignored when end is given'),
  start: windowDate().optional().describe('Start of the window, inclusive, as an ISO 8601 date-time: 2026-01-15T00:00:00 is read in the server\'s time zone, 2026-01-15T08:00:00Z and 2026-01-15T00:00:00-08:00 are absolute. May be in the past (default: now)'),
  end: windowDate().optional().describe('End of the window, exclusive, in the same format (default: daysAhead days after start; at most 4 years after start)'),
  offset: z.number().int().min(0).max(MAX_OFFSET).optional().describe(`Events to skip (default 0, maximum ${MAX_OFFSET}). Needs start. Use smaller windows for longer lists.`),
  calendarNames: z.array(z.string().min(1)).min(1).optional().describe('Only events from the calendars with these names, as list-calendars shows them (default: every calendar)')
});

/**
 * Handler: List events
 */
async function handleListEvents(args) {
  const parsed = listInput.safeParse(args);
  if (!parsed.success) return formatError(parsed.error);
  args = parsed.data;
  if (args.query && isLocalMode()) throw new Error('query requires CLOUD mode');
  const count = Math.min(args.count || 25, config.DEFAULTS.MAX_RESULTS);
  const daysAhead = args.daysAhead || 30;

  // A call with none of the window arguments takes the path it always took.
  let page;
  if (WINDOW_ARGS.some(name => args[name] !== undefined)) {
    page = {
      start: args.start ? new Date(args.start) : new Date(),
      end: args.end ? new Date(args.end) : undefined,
      offset: args.offset || 0,
      calendarNames: args.calendarNames,
      query: args.query
    };
    if (page.offset > 0 && !args.start) {
      // "Now" moves between two calls, and the pages would no longer line up.
      return formatError(new Error('offset needs start: pass the start reported with the previous page, so that every page reads the same window'));
    }
    if (page.end && page.end <= page.start) {
      return formatError(new Error(`end must be after start${args.start ? '' : ' (start defaults to now)'}`));
    }
    if (page.end && page.end - page.start > MAX_WINDOW_DAYS * 24 * 60 * 60 * 1000) {
      return formatError(new Error(`The window is longer than ${MAX_WINDOW_DAYS} days (4 years). Read it in several calls.`));
    }
  }

  const local = isLocalMode();
  const client = local ? localClient : cloudClient;

  // One event beyond the page tells whether more remain in the window.
  const raw = page
    ? await client.listEvents(count + 1, daysAhead, page)
    : await client.listEvents(count, daysAhead);
  const events = raw.slice(0, count).map(e => normalizeEvent(e, local));
  const offset = page ? page.offset : 0;

  const result = listResult(events);
  if (page) {
    result.start = page.start.toISOString();
    result.source = page.source;
    result.hasMore = raw.length > count;
    if (result.hasMore) {
      if (offset + count <= MAX_OFFSET) result.nextOffset = offset + count;
      else result.truncated = true;
    }
  }

  if (events.length === 0) {
    const none = page
      ? `No events in this window${offset ? ` from offset ${offset}` : ''} (source: ${page.source}).`
      : `No upcoming events in the next ${daysAhead} days.`;
    return formatSuccess(none, result);
  }

  const lines = events.map((event, i) => {
    // Local dates use local midnight. Cloud DATE values use UTC fields.
    const dateStr = event.isAllDay
      ? `All day: ${local ? formatDay(event.start) : formatDate(event.start, { timeZone: 'UTC', hour: undefined, minute: undefined })}`
      : `${formatDate(event.start)} - ${formatDate(event.end, { year: undefined, month: undefined, day: undefined })}`;

    let line = `${offset + i + 1}. ${event.summary}\n   ${dateStr}`;
    if (!local && event.isRecurring) line += `\n   Recurring event. For this occurrence pass occurrence: "${event.recurrenceId}". Without it, updates affect the series and deletion requires deleteSeries: true.`;
    if (event.location) line += `\n   Location: ${event.location}`;
    if (event.calendarName) line += `\n   Calendar: ${event.calendarName}`;
    if (event.recurrence) line += `\n   Repeats: ${event.recurrence}`;
    line += `\n   ${local ? 'ID' : 'URL'}: ${event.ref}`;

    return line;
  });

  let text = `${page ? `Events from ${page.source}` : 'Upcoming events'} (${events.length}):\n\n${lines.join('\n\n')}`;
  if (result.truncated) {
    text += '\n\nMore events remain, but the offset limit has been reached. Read a shorter date window.';
  } else if (result.hasMore) {
    text += `\n\nMore events remain in this window. For the next page, repeat the call with start "${result.start}" and offset ${result.nextOffset}.`;
  }

  return formatSuccess(text, result);
}

/**
 * Handler: Create event
 */
async function handleCreateEvent(args) {
  if (!args.summary) {
    return formatError(new Error('Event summary/title is required'));
  }
  if (!args.start) {
    return formatError(new Error('Start date/time is required (ISO 8601 format)'));
  }
  if (!args.end) {
    return formatError(new Error('End date/time is required (ISO 8601 format)'));
  }

  const recurrence = normalizeRecurrence(args.recurrence);
  const allDay = args.allDay === true;

  const local = isLocalMode();
  const client = local ? localClient : cloudClient;

  const result = await client.createEvent({
    ...cloudOptions(args, local),
    summary: args.summary,
    start: args.start,
    end: args.end,
    description: args.description,
    location: args.location,
    allDay,
    recurrence,
    calendarUrl: args.calendarUrl,   // cloud
    calendarName: args.calendarName  // local
  });

  let when;
  if (allDay) {
    const { startDay, endDay } = allDayRange(args.start, args.end);
    const lastDay = addDays(endDay, -1);
    when = `All day: ${formatDay(startDay)}${lastDay > startDay ? ` to ${formatDay(lastDay)}` : ''}`;
  } else {
    const parse = local ? parseLocalEventDate : parseEventDate;
    when = `Start: ${formatDate(parse(args.start))}\nEnd: ${formatDate(parse(args.end))}`;
  }

  return formatSuccess(
    `Event created successfully!\n\nTitle: ${args.summary}\n${when}${args.location ? `\nLocation: ${args.location}` : ''}${recurrence ? `\nRepeats: ${recurrence}` : ''}${result.calendar ? `\nCalendar: ${result.calendar}` : ''}\n${local ? 'ID' : 'UID'}: ${result.uid || result.id}`
  );
}

/**
 * Handler: Update event
 */
async function handleUpdateEvent(args) {
  if (!args.eventUrl) {
    return formatError(new Error('Event URL is required (from list-events output)'));
  }

  const changes = cloudOptions(args, isLocalMode());
  for (const field of ['summary', 'start', 'end', 'description', 'location', 'allDay', 'recurrence']) {
    if (args[field] !== undefined) changes[field] = args[field];
  }

  if (Object.values(changes).every(value => value === undefined)) {
    return formatError(new Error('Nothing to update. Provide at least one of: summary, start, end, description, location, allDay, recurrence, alertMinutes, showAs, status.'));
  }

  if (args.occurrence !== undefined) {
    if (isLocalMode()) throw new Error('occurrence requires CLOUD mode');
    changes.occurrence = args.occurrence;
  }
  if (changes.recurrence !== undefined) changes.recurrence = normalizeRecurrence(changes.recurrence);

  for (const field of ['start', 'end']) {
    if (changes[field] !== undefined && Number.isNaN(new Date(changes[field]).getTime())) {
      return formatError(new Error(`Invalid ${field} date. Use ISO 8601, e.g. 2026-01-15T10:00:00`));
    }
  }

  const local = isLocalMode();
  const client = local ? localClient : cloudClient;

  const result = await client.updateEvent(args.eventUrl, changes);
  if (result && result.success === false) {
    return formatError(new Error(`${result.message || 'Update failed'}: ${args.eventUrl}`));
  }

  const summary = Object.entries(changes)
    .map(([k, v]) => k === 'recurrence' && v === '' ? 'recurrence: removed' : `${k}: ${v}`)
    .join('\n');

  return formatSuccess(`Event updated successfully.\n\n${summary}${result && result.note ? `\n\nNote: ${result.note}` : ''}`);
}

/**
 * Handler: Delete event
 */
async function handleDeleteEvent(args) {
  if (!args.eventUrl) {
    return formatError(new Error('Event URL is required'));
  }

  const local = isLocalMode();
  if (local && (args.occurrence !== undefined || args.deleteSeries !== undefined)) {
    throw new Error('occurrence and deleteSeries require CLOUD mode');
  }
  const result = local ? await localClient.deleteEvent(args.eventUrl) : await cloudClient.deleteEvent(args.eventUrl, args);
  if (result && result.success === false) {
    return formatError(new Error(`${result.message || 'Delete failed'}: ${args.eventUrl}`));
  }

  return formatSuccess(`Event deleted successfully.`);
}

/**
 * Handler: List calendars
 */
async function handleListCalendars() {
  const local = isLocalMode();
  const raw = local ? await localClient.listCalendars() : await cloudClient.getCalendars();
  const calendars = raw.map(c => normalizeCalendar(c, local));

  if (calendars.length === 0) {
    return formatSuccess('No calendars found.', listResult([]));
  }

  const lines = calendars.map((cal, i) =>
    `${i + 1}. ${cal.displayName}${cal.supportsEvents === false ? ' (no events)' : ''}\n   ${local ? 'ID' : 'URL'}: ${cal.ref}`
  );

  return formatSuccess(`Calendars (${calendars.length}):\n\n${lines.join('\n\n')}`, listResult(calendars));
}

// Only the RRULE alphabet passes the boundary; normalizeRecurrence then checks
// the rule part by part before it reaches AppleScript or iCalendar.
const recurrenceSchema = z.string().max(512).regex(RECURRENCE_INPUT, 'recurrence may only contain letters, digits and = ; , : + -');
const RRULE_EXAMPLES = 'e.g. FREQ=YEARLY, FREQ=WEEKLY;BYDAY=MO or FREQ=MONTHLY;COUNT=12';
// Tool definitions
const occurrenceInput = z.string().regex(/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}Z?)?$/).optional()
  .describe('CLOUD only. Copy the original recurrenceId from list-events exactly to target one occurrence, even if it moved.');

async function handleReadEvent({ eventUrl }) {
  if (isLocalMode()) throw new Error('read-event requires CLOUD mode');
  if (!eventUrl) throw new Error('Event URL is required');
  const event = await cloudClient.readEvent(eventUrl);
  return formatSuccess(JSON.stringify(event, null, 2), { event });
}

const calendarTools = [
  {
    name: 'read-event',
    title: 'Read Event',
    description: 'Read one iCloud Calendar event via CalDAV (CLOUD only). Pass the ref from list-events as eventUrl to inspect organizer, attendee responses, alarms, URL, recurrence, exclusions and changed occurrences before editing.',
    inputSchema: { eventUrl: z.string().min(1).describe('The event ref from list-events') },
    outputSchema: { event: z.looseObject({}).describe('Event and changed occurrences') },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
    handler: withErrorHandler(handleReadEvent, 'read-event')
  },
  {
    name: 'list-events',
    outputSchema: {
      ...listOutput('Calendar events'),
      start: z.string().optional().describe('Start of the window that was read (ISO 8601), when start, end, offset, calendarNames or query was passed. Pass it back as start to read the next page'),
      hasMore: z.boolean().optional().describe('Whether events remain in the window after this page, when start, end, offset, calendarNames or query was passed'),
      truncated: z.boolean().optional().describe('More events remain beyond the paging limit. Read a shorter date window.'),
      nextOffset: z.number().int().min(1).max(MAX_OFFSET).optional().describe('The offset of the next page, present when hasMore is true and the page is not truncated'),
      source: z.string().optional().describe('The backend that listed the window: EventKit, Calendar.app or CalDAV. They list recurring events differently, so if it differs between two pages of one window, start again at offset 0')
    },
    title: 'List Events',
    description: 'Lists calendar events, soonest first. With only count and daysAhead it returns the first upcoming events of a look-ahead window (30 days by default, up to 365) and does not say whether more remain. Passing start, end, offset, calendarNames or query reads a window of your choice instead, past dates included, one page of count events at a time: repeat the call with the returned start and nextOffset as offset when available. If truncated, read shorter windows. Each event carries its title, start and end times, all-day status, recurrence rule when available, and the ref handle that update-event and delete-event take as their eventUrl argument.',
    inputSchema: listInput.shape,
    annotations: {"readOnlyHint":true,"idempotentHint":true,"openWorldHint":true},
    handler: withErrorHandler(handleListEvents, 'list-events')
  },
  {
    name: 'create-event',
    title: 'Create Event',
    description: 'Create a timed, all-day or recurring (RRULE) event. Use update-event to change an existing one. Choose a target with list-calendars: calendarName for macOS Calendar (LOCAL) or an event calendar ref as calendarUrl for iCloud CalDAV (CLOUD). Returns a confirmation with the ID or UID. Check list-events before retrying to avoid duplicates.',
    inputSchema: {
      ...cloudFields,
      summary: z.string().describe('Event title/summary'),
      start: z.string().describe('Start date/time in ISO 8601 format (e.g., 2026-01-15T10:00:00)'),
      end: z.string().describe('End date/time in ISO 8601 format'),
      description: z.string().optional().describe('Event description (optional)'),
      location: z.string().optional().describe('Event location (optional)'),
      allDay: z.boolean().optional().describe('All-day event (optional). Pass dates as YYYY-MM-DD; end is exclusive as in iCalendar, and an end on or before start means a single day'),
      recurrence: recurrenceSchema.optional().describe(`Repeat rule as an RFC 5545 RRULE without the "RRULE:" prefix (optional), ${RRULE_EXAMPLES}`),
      calendarUrl: z.string().optional().describe('Cloud mode: URL of the calendar to add the event to, from list-calendars (optional, uses the first calendar that holds events; a URL that names no event calendar is refused)'),
      calendarName: z.string().optional().describe('LOCAL calendar name from list-calendars. Omitting it targets the calendar named "Calendar".')
    },
    annotations: {"readOnlyHint":false,"destructiveHint":false,"idempotentHint":false,"openWorldHint":true},
    handler: withErrorHandler(handleCreateEvent, 'create-event')
  },
  {
    name: 'update-event',
    title: 'Update Event',
    description: 'Updates an existing calendar event. Only the fields you pass are changed; recurrence sets or (with an empty string) removes the repeat rule. In CLOUD, pass occurrence to update one slot. Whole-series schedule and rule changes require a series without exceptions. In cloud mode the CalDAV property-merge preserves recurrence, invitees and alarms (experimental: the live round-trip is not yet verified). In local mode, every occurrence of a recurring event shares the series UID, so this acts on the whole series, not one occurrence.',
    inputSchema: {
      occurrence: occurrenceInput,
      eventUrl: z.string().describe('Event handle from list-events: the URL in cloud mode, the UID in local mode'),
      ...cloudFields,
      summary: z.string().optional().describe('New event title (optional)'),
      start: z.string().optional().describe('New start date/time in ISO 8601 format (optional)'),
      end: z.string().optional().describe('New end date/time in ISO 8601 format (optional)'),
      description: z.string().optional().describe('New description (optional)'),
      location: z.string().optional().describe('New location (optional)'),
      allDay: z.boolean().optional().describe('Make the event all-day or timed (optional). In cloud mode, pass start and end in the same call when this changes'),
      recurrence: recurrenceSchema.optional().describe(`New repeat rule as an RFC 5545 RRULE without the "RRULE:" prefix (optional), ${RRULE_EXAMPLES}. An empty string removes the recurrence`)
    },
    annotations: {"readOnlyHint":false,"destructiveHint":true,"idempotentHint":true,"openWorldHint":true},
    handler: withErrorHandler(handleUpdateEvent, 'update-event')
  },
  {
    name: 'delete-event',
    title: 'Delete Event',
    description: 'Deletes a calendar event. CLOUD recurring events require occurrence for one slot or deleteSeries: true for the whole series. Recurring local events require full EventKit access. In local mode, every occurrence of a recurring event shares the series UID, so this acts on the whole series, not one occurrence.',
    inputSchema: {
      occurrence: occurrenceInput,
      deleteSeries: z.boolean().optional().describe('CLOUD only. Explicitly confirm deletion of the entire series. Cannot be true with occurrence.'),
      eventUrl: z.string().describe('Event handle from list-events: the URL in cloud mode, the UID in local mode')
    },
    annotations: {"readOnlyHint":false,"destructiveHint":true,"idempotentHint":true,"openWorldHint":true},
    handler: withErrorHandler(handleDeleteEvent, 'delete-event')
  },
  {
    name: 'list-calendars',
    outputSchema: listOutput('Calendars'),
    title: 'List Calendars',
    description: 'List calendars before creating an event. Use the macOS calendar name as calendarName in LOCAL mode. In CLOUD mode pass the ref of an iCloud calendar with supportsEvents=true as calendarUrl. The provider checks write access separately.',
    inputSchema: {},
    annotations: {"readOnlyHint":true,"idempotentHint":true,"openWorldHint":true},
    handler: withErrorHandler(handleListCalendars, 'list-calendars')
  },
  ...require('./planning').tools,
  ...require('./invitations').tools,
  ...require('./management').tools
];

module.exports = {
  calendarTools,
  handleListEvents,
  handleReadEvent,
  handleCreateEvent,
  handleUpdateEvent,
  handleDeleteEvent,
  handleListCalendars
};
