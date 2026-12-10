/**
 * Calendar module for iCloud MCP
 * Provides calendar tools via CalDAV
 */

const { z } = require('zod');
const cloudClient = require('./caldav-client');
const localClient = require('./local-client');
const { isLocalMode } = require('../mode');
const { formatSuccess, formatError, withErrorHandler } = require('../utils/error-handler');
const { listOutput, listResult } = require('../utils/schemas');
const { formatDate } = require('../utils/date-utils');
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
    isAllDay: false,
    ref: event.id,
    uid: event.id
  };
}

/**
 * Normalize a calendar entry to one shape regardless of mode.
 */
function normalizeCalendar(calendar, local) {
  if (!local) return { displayName: calendar.displayName, ref: calendar.url, writable: true };
  return { displayName: calendar.name, ref: calendar.id, writable: calendar.writable };
}

// Passing any of these reads a window the caller chose, page by page.
const WINDOW_ARGS = ['start', 'end', 'offset', 'calendarNames'];
// EventKit shortens a longer window to its first four years.
const MAX_WINDOW_DAYS = 1460;

/**
 * Handler: List events
 */
async function handleListEvents(args) {
  const count = Math.min(args.count || 25, config.DEFAULTS.MAX_RESULTS);
  const daysAhead = args.daysAhead || 30;

  // A call with none of the window arguments takes the path it always took.
  let page;
  if (WINDOW_ARGS.some(name => args[name] !== undefined)) {
    page = {
      start: args.start ? new Date(args.start) : new Date(),
      end: args.end ? new Date(args.end) : undefined,
      offset: args.offset || 0,
      calendarNames: args.calendarNames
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
    if (result.hasMore) result.nextOffset = offset + count;
  }

  if (events.length === 0) {
    const none = page
      ? `No events in this window${offset ? ` from offset ${offset}` : ''} (source: ${page.source}).`
      : `No upcoming events in the next ${daysAhead} days.`;
    return formatSuccess(none, result);
  }

  const lines = events.map((event, i) => {
    const dateStr = event.isAllDay
      ? `All day: ${formatDate(event.start, { hour: undefined, minute: undefined })}`
      : `${formatDate(event.start)} - ${formatDate(event.end, { year: undefined, month: undefined, day: undefined })}`;

    let line = `${offset + i + 1}. ${event.summary}\n   ${dateStr}`;
    if (event.location) line += `\n   Location: ${event.location}`;
    if (event.calendarName) line += `\n   Calendar: ${event.calendarName}`;
    line += `\n   ${local ? 'ID' : 'URL'}: ${event.ref}`;

    return line;
  });

  let text = `${page ? `Events from ${page.source}` : 'Upcoming events'} (${events.length}):\n\n${lines.join('\n\n')}`;
  if (result.hasMore) {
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

  const local = isLocalMode();
  const client = local ? localClient : cloudClient;

  const result = await client.createEvent({
    summary: args.summary,
    start: args.start,
    end: args.end,
    description: args.description,
    location: args.location,
    calendarUrl: args.calendarUrl,   // cloud
    calendarName: args.calendarName  // local
  });

  return formatSuccess(
    `Event created successfully!\n\nTitle: ${args.summary}\nStart: ${formatDate(new Date(args.start))}\nEnd: ${formatDate(new Date(args.end))}${args.location ? `\nLocation: ${args.location}` : ''}${result.calendar ? `\nCalendar: ${result.calendar}` : ''}\n${local ? 'ID' : 'UID'}: ${result.uid || result.id}`
  );
}

/**
 * Handler: Update event
 */
async function handleUpdateEvent(args) {
  if (!args.eventUrl) {
    return formatError(new Error('Event URL is required (from list-events output)'));
  }

  const changes = {};
  for (const field of ['summary', 'start', 'end', 'description', 'location']) {
    if (args[field] !== undefined) changes[field] = args[field];
  }

  if (Object.keys(changes).length === 0) {
    return formatError(new Error('Nothing to update. Provide at least one of: summary, start, end, description, location.'));
  }

  for (const field of ['start', 'end']) {
    if (changes[field] !== undefined && Number.isNaN(new Date(changes[field]).getTime())) {
      return formatError(new Error(`Invalid ${field} date. Use ISO 8601, e.g. 2026-01-15T10:00:00`));
    }
  }

  const local = isLocalMode();
  const client = local ? localClient : cloudClient;

  await client.updateEvent(args.eventUrl, changes);

  const summary = Object.entries(changes)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');

  return formatSuccess(`Event updated successfully.\n\n${summary}`);
}

/**
 * Handler: Delete event
 */
async function handleDeleteEvent(args) {
  if (!args.eventUrl) {
    return formatError(new Error('Event URL is required'));
  }

  const client = isLocalMode() ? localClient : cloudClient;
  await client.deleteEvent(args.eventUrl);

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
    `${i + 1}. ${cal.displayName}\n   ${local ? 'ID' : 'URL'}: ${cal.ref}`
  );

  return formatSuccess(`Calendars (${calendars.length}):\n\n${lines.join('\n\n')}`, listResult(calendars));
}

// 2026-01-15T00:00:00 (the server's time zone), ...Z or ...-08:00. Not a bare date.
const windowDate = () => z.iso.datetime({ local: true, offset: true });

// Tool definitions
const calendarTools = [
  {
    name: 'list-events',
    outputSchema: {
      ...listOutput('Calendar events'),
      start: z.string().optional().describe('Start of the window that was read (ISO 8601), when start, end, offset or calendarNames was passed. Pass it back as start to read the next page'),
      hasMore: z.boolean().optional().describe('Whether events remain in the window after this page, when start, end, offset or calendarNames was passed'),
      nextOffset: z.number().int().optional().describe('The offset of the next page, present when hasMore is true'),
      source: z.string().optional().describe('The backend that listed the window: EventKit, Calendar.app or CalDAV. They list recurring events differently, so if it differs between two pages of one window, start again at offset 0')
    },
    title: 'List Events',
    description: 'Lists calendar events, soonest first. With only count and daysAhead it returns the first upcoming events of a look-ahead window (30 days by default, up to 365) and does not say whether more remain. Passing start, end, offset or calendarNames reads a window of your choice instead, past dates included, one page of count events at a time: the result then reports start, hasMore, nextOffset and source, and the next page is the same call with that start and with offset set to nextOffset. Each event carries its title, start and end times, and the ref handle that update-event and delete-event take as their eventUrl argument.',
    inputSchema: {
      count: z.number().int().min(1).max(50).optional().describe('Number of events to retrieve (default: 25, max: 50)'),
      daysAhead: z.number().int().min(1).max(365).optional().describe('Number of days to look ahead (default: 30). Ignored when end is given'),
      start: windowDate().optional().describe('Start of the window, inclusive, as an ISO 8601 date-time: 2026-01-15T00:00:00 is read in the server\'s time zone, 2026-01-15T08:00:00Z and 2026-01-15T00:00:00-08:00 are absolute. May be in the past (default: now)'),
      end: windowDate().optional().describe('End of the window, exclusive, in the same format (default: daysAhead days after start; at most 4 years after start)'),
      offset: z.number().int().min(0).optional().describe('Number of events of the window to skip, to read its next page (default: 0). Needs start'),
      calendarNames: z.array(z.string().min(1)).min(1).optional().describe('Only events from the calendars with these names, as list-calendars shows them (default: every calendar)')
    },
    annotations: {"readOnlyHint":true,"idempotentHint":true,"openWorldHint":true},
    handler: withErrorHandler(handleListEvents, 'list-events')
  },
  {
    name: 'create-event',
    title: 'Create Event',
    description: 'Creates a new calendar event',
    inputSchema: {
      summary: z.string().describe('Event title/summary'),
      start: z.string().describe('Start date/time in ISO 8601 format (e.g., 2026-01-15T10:00:00)'),
      end: z.string().describe('End date/time in ISO 8601 format'),
      description: z.string().optional().describe('Event description (optional)'),
      location: z.string().optional().describe('Event location (optional)'),
      calendarUrl: z.string().optional().describe('Cloud mode: URL of the calendar to add the event to (optional, uses the first calendar)'),
      calendarName: z.string().optional().describe('Local mode: name of the calendar to add the event to (optional, uses the default)')
    },
    annotations: {"readOnlyHint":false,"destructiveHint":false,"idempotentHint":false,"openWorldHint":true},
    handler: withErrorHandler(handleCreateEvent, 'create-event')
  },
  {
    name: 'update-event',
    title: 'Update Event',
    description: 'Updates an existing calendar event. Only the fields you pass are changed. In cloud mode the CalDAV property-merge preserves recurrence, invitees and alarms (experimental: the live round-trip is not yet verified). In local mode, every occurrence of a recurring event shares the series UID, so this acts on the whole series, not one occurrence.',
    inputSchema: {
      eventUrl: z.string().describe('Event handle from list-events: the URL in cloud mode, the UID in local mode'),
      summary: z.string().optional().describe('New event title (optional)'),
      start: z.string().optional().describe('New start date/time in ISO 8601 format (optional)'),
      end: z.string().optional().describe('New end date/time in ISO 8601 format (optional)'),
      description: z.string().optional().describe('New description (optional)'),
      location: z.string().optional().describe('New location (optional)')
    },
    annotations: {"readOnlyHint":false,"destructiveHint":true,"idempotentHint":true,"openWorldHint":true},
    handler: withErrorHandler(handleUpdateEvent, 'update-event')
  },
  {
    name: 'delete-event',
    title: 'Delete Event',
    description: 'Deletes a calendar event. In local mode, every occurrence of a recurring event shares the series UID, so this acts on the whole series, not one occurrence.',
    inputSchema: {
      eventUrl: z.string().describe('Event handle from list-events: the URL in cloud mode, the UID in local mode')
    },
    annotations: {"readOnlyHint":false,"destructiveHint":true,"idempotentHint":true,"openWorldHint":true},
    handler: withErrorHandler(handleDeleteEvent, 'delete-event')
  },
  {
    name: 'list-calendars',
    outputSchema: listOutput('Calendars'),
    title: 'List Calendars',
    description: 'Lists all available calendars',
    inputSchema: {},
    annotations: {"readOnlyHint":true,"idempotentHint":true,"openWorldHint":true},
    handler: withErrorHandler(handleListCalendars, 'list-calendars')
  }
];

module.exports = {
  calendarTools,
  handleListEvents,
  handleCreateEvent,
  handleUpdateEvent,
  handleDeleteEvent,
  handleListCalendars
};
