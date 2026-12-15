/**
 * CalDAV client for iCloud Calendar
 */

const { DAVClient } = require('tsdav');
const ICAL = require('ical.js');
const config = require('../config');
const { getCredentials } = require('../auth');

let cachedClient = null;

/**
 * Get or create CalDAV client
 */
async function getClient() {
  if (cachedClient) {
    return cachedClient;
  }

  const creds = getCredentials();

  const client = new DAVClient({
    serverUrl: config.CALDAV.SERVER_URL,
    credentials: {
      username: creds.email,
      password: creds.password
    },
    authMethod: 'Basic',
    defaultAccountType: 'caldav'
  });

  try {
    await client.login();
    cachedClient = client;
    return client;
  } catch (error) {
    if (error.message?.includes('401') || error.message?.includes('auth')) {
      throw new Error('UNAUTHORIZED');
    }
    throw error;
  }
}

/**
 * Clear cached client (for re-auth)
 */
function clearClient() {
  cachedClient = null;
}

/**
 * Get all calendars
 */
async function getCalendars() {
  const client = await getClient();
  const calendars = await client.fetchCalendars();
  return calendars.map(cal => ({
    url: cal.url,
    displayName: cal.displayName || 'Unnamed Calendar',
    ctag: cal.ctag,
    syncToken: cal.syncToken
  }));
}

/**
 * Parse iCalendar event to simple object
 */
function eventResult(event, url, start = event.startDate, end = event.endDate) {
  const vevent = event.component;
  return {
    url,
    uid: event.uid,
    summary: event.summary || '(No title)',
    description: event.description || '',
    location: event.location || '',
    start: start?.toJSDate(),
    end: end?.toJSDate(),
    isAllDay: start?.isDate || false,
    organizer: vevent.getFirstPropertyValue('organizer'),
    attendees: vevent.getAllProperties('attendee').map(a => a.getFirstValue()),
    status: event.status,
    created: vevent.getFirstPropertyValue('created')?.toJSDate(),
    lastModified: vevent.getFirstPropertyValue('last-modified')?.toJSDate()
  };
}

function parseEvent(icalData, url) {
  try {
    const components = new ICAL.Component(ICAL.parse(icalData)).getAllSubcomponents('vevent');
    const master = components.find(c => !c.hasProperty('recurrence-id')) || components[0];
    return master ? eventResult(new ICAL.Event(master), url) : null;
  } catch (error) {
    console.error('Error parsing event:', error.message);
    return null;
  }
}

// CalDAV selects resources, not individual occurrences. Expand before the
// global sort and count, using the same half-open window as the server.
function eventsInWindow(data, url, from, until, limit = 50) {
  const components = new ICAL.Component(ICAL.parse(data)).getAllSubcomponents('vevent');
  const results = [];
  function include(event, start, end) {
    if (!start || event.status === 'CANCELLED') return;
    const date = start.toJSDate();
    if (date >= until || (date < from && (!end || end.toJSDate() <= from))) return;
    const result = eventResult(event, url, start, end);
    if (event.isRecurring() || event.isRecurrenceException()) result.isRecurring = true;
    results.push(result);
  }

  // Detached instances may have moved into the window from outside it.
  const exceptions = components.filter(c => c.hasProperty('recurrence-id'));
  for (const component of exceptions) {
    const item = new ICAL.Event(component);
    if (item.startDate) include(item, item.startDate, item.endDate);
  }
  for (const component of components) {
    if (component.hasProperty('recurrence-id')) continue;
    const event = new ICAL.Event(component, {
      exceptions: exceptions.filter(c => c.getFirstPropertyValue('uid') === component.getFirstPropertyValue('uid'))
    });
    if (!event.startDate || event.status === 'CANCELLED') continue;
    if (!event.isRecurring()) {
      include(event, event.startDate, event.endDate);
      continue;
    }
    const iterator = event.iterator();
    let remaining = limit;
    // Bound work for malformed or very high-frequency series.
    for (let steps = 0; remaining > 0; steps++) {
      if (steps >= 100000) throw new Error('Calendar recurrence expansion limit reached');
      const occurrence = iterator.next();
      if (!occurrence || occurrence.toJSDate() >= until) break;
      const { item, startDate, endDate } = event.getOccurrenceDetails(occurrence);
      if (item !== event && !item.modifiesFuture()) continue;
      if (item !== event && item.recurrenceId.compare(occurrence) === 0) continue;
      const before = results.length;
      include(item, startDate, endDate);
      if (results.length > before) remaining--;
    }
  }
  return results;
}

/**
 * List events from all calendars
 */
async function listEvents(count = 25, daysAhead = 30) {
  const client = await getClient();
  const calendars = await client.fetchCalendars();

  const now = new Date();
  const endDate = new Date();
  endDate.setDate(endDate.getDate() + daysAhead);

  const allEvents = [];

  for (const calendar of calendars) {
    try {
      const calendarObjects = await client.fetchCalendarObjects({
        calendar,
        timeRange: {
          start: now.toISOString(),
          end: endDate.toISOString()
        }
      });

      for (const obj of calendarObjects) {
        try {
          for (const event of eventsInWindow(obj.data, obj.url, now, endDate, count)) {
            event.calendarName = calendar.displayName || 'Calendar';
            allEvents.push(event);
          }
        } catch (error) {
          console.error('Error expanding calendar object:', error.message);
        }
      }
    } catch (error) {
      console.error(`Error fetching from calendar ${calendar.displayName}:`, error.message);
    }
  }

  // Sort by start date
  allEvents.sort((a, b) => (a.start || 0) - (b.start || 0));

  return allEvents.slice(0, count);
}

/**
 * Create a new event
 */
async function createEvent({ summary, start, end, description, location, calendarUrl }) {
  const client = await getClient();

  // Get calendars if URL not provided
  let targetCalendar;
  if (calendarUrl) {
    const calendars = await client.fetchCalendars();
    targetCalendar = calendars.find(c => c.url === calendarUrl);
  }

  if (!targetCalendar) {
    const calendars = await client.fetchCalendars();
    targetCalendar = calendars[0]; // Use first calendar
  }

  if (!targetCalendar) {
    throw new Error('No calendar found');
  }

  // Create iCalendar data
  const uid = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}@icloud-mcp`;

  const startDate = new Date(start);
  const endDate = new Date(end);

  const icalData = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//iCloud MCP//EN
BEGIN:VEVENT
UID:${uid}
DTSTAMP:${formatICalDate(new Date())}
DTSTART:${formatICalDate(startDate)}
DTEND:${formatICalDate(endDate)}
SUMMARY:${escapeICalText(summary)}${description ? `\nDESCRIPTION:${escapeICalText(description)}` : ''}${location ? `\nLOCATION:${escapeICalText(location)}` : ''}
END:VEVENT
END:VCALENDAR`;

  const result = await client.createCalendarObject({
    calendar: targetCalendar,
    filename: `${uid}.ics`,
    iCalString: icalData
  });

  return {
    success: true,
    uid,
    url: result?.url,
    calendar: targetCalendar.displayName
  };
}

/**
 * Rewrite individual properties of an existing VEVENT.
 *
 * Deliberately a line-level edit rather than rebuilding the iCalendar from
 * scratch: a rebuild would silently drop RRULE, ATTENDEE, VALARM and any other
 * property this server does not model, which on a real calendar means losing
 * recurrence and invitees on every edit.
 *
 * @param {string} ical - Existing iCalendar text
 * @param {Object} changes - Properties to set; undefined values are left alone
 * @returns {string} - Updated iCalendar text
 */
function applyICalChanges(ical, { summary, start, end, description, location }) {
  // Adapted from @fernando-augustop's PR #31. Keep untouched folded properties intact.
  // One entry per property: its first line plus any continuation lines.
  const props = [];
  for (const line of ical.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && props.length) props[props.length - 1].push(line);
    else props.push([line]);
  }
  const head = i => props[i][0].trim().toUpperCase();
  const nameOf = i => head(i).split(/[:;]/, 1)[0];

  // Locate every VEVENT and its own (depth 0) properties.
  const vevents = [];
  for (let i = 0; i < props.length; i++) {
    if (head(i) !== 'BEGIN:VEVENT') continue;
    const ev = { end: props.length, own: [], firstChild: null };
    let depth = 0;
    for (let j = i + 1; j < props.length; j++) {
      const h = head(j);
      if (h.startsWith('BEGIN:')) {
        if (depth === 0 && ev.firstChild === null) ev.firstChild = j;
        depth++;
      } else if (h.startsWith('END:')) {
        if (depth === 0) { ev.end = j; break; }
        depth--;
      } else if (depth === 0) {
        ev.own.push(j);
      }
    }
    ev.isOverride = ev.own.some(j => nameOf(j) === 'RECURRENCE-ID');
    vevents.push(ev);
    i = ev.end;
  }
  const masters = vevents.filter(ev => !ev.isOverride);
  if (masters.length !== 1 || masters[0].end >= props.length || head(masters[0].end) !== 'END:VEVENT') {
    throw new Error('Expected exactly one complete master VEVENT');
  }
  const master = masters[0];

  const removed = new Set();
  const inserts = [];
  const find = name => master.own.find(j => !removed.has(j) && nameOf(j) === name);
  const drop = name => master.own.forEach(j => { if (nameOf(j) === name) removed.add(j); });
  const set = (name, line) => {
    const idx = find(name);
    drop(name);
    if (idx === undefined) {
      inserts.push(foldLine(line));
    } else {
      removed.delete(idx);
      props[idx] = [foldLine(line)];
    }
  };

  if (summary !== undefined) set('SUMMARY', 'SUMMARY:' + escapeICalText(summary));
  if (description !== undefined) set('DESCRIPTION', 'DESCRIPTION:' + escapeICalText(description));
  if (location !== undefined) set('LOCATION', 'LOCATION:' + escapeICalText(location));
  if (start !== undefined || end !== undefined) {
    const calendar = new ICAL.Component(ICAL.parse(ical));
    const component = calendar.getAllSubcomponents('vevent').find(c => !c.hasProperty('recurrence-id'));
    const event = new ICAL.Event(component);
    const allDay = event.startDate.isDate;
    const original = name => component.getFirstProperty(name);
    function instant(value) {
      if (!allDay) {
        const date = new Date(value);
        if (!Number.isFinite(date.getTime())) throw new Error('Invalid event date');
        return date;
      }
      const day = value.slice(0, 10);
      const date = new Date(day + 'T00:00:00Z');
      if (date.toISOString().slice(0, 10) !== day) throw new Error('Invalid all-day date');
      return date;
    }
    function writeDate(name, date) {
      if (allDay) return set(name, name + ';VALUE=DATE:' + formatICalDate(date).slice(0, 8));
      const prop = original(name) || original('dtstart');
      const zone = prop.getParameter('tzid');
      if (!zone) return set(name, name + ':' + formatICalDate(date));
      // Keep local wall-clock recurrence semantics and the original TZID.
      const embedded = calendar.getTimeZoneByID(zone);
      let local;
      if (embedded) {
        local = ICAL.Time.fromJSDate(date, true).convertToZone(embedded).toICALString();
      } else {
        const formatter = new Intl.DateTimeFormat('en-GB', {
          timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
          hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit'
        });
        const parts = Object.fromEntries(formatter.formatToParts(date).map(p => [p.type, p.value]));
        local = parts.year + parts.month + parts.day + 'T' + parts.hour + parts.minute + parts.second;
      }
      set(name, name + ';TZID=' + zone + ':' + local);
    }
    const current = time => allDay ? instant(time.toString()) : time.toJSDate();
    const oldStart = current(event.startDate);
    const newStart = start === undefined ? oldStart : instant(start);
    if (start !== undefined) writeDate('DTSTART', newStart);
    if (end !== undefined || (start !== undefined && original('dtend'))) {
      const newEnd = end === undefined
        ? new Date(newStart.getTime() + (current(event.endDate) - oldStart))
        : instant(end);
      if (newEnd <= newStart) throw new Error('Event end must be after start');
      drop('DURATION');
      writeDate('DTEND', newEnd);
    }
  }
  set('DTSTAMP', `DTSTAMP:${formatICalDate(new Date())}`);

  // New properties go before the first sub-component (VALARM), as RFC 5545
  // orders them, or before END:VEVENT.
  const insertAt = master.firstChild !== null ? master.firstChild : master.end;
  const out = [];
  props.forEach((lines, i) => {
    if (i === insertAt) out.push(...inserts);
    if (!removed.has(i)) out.push(...lines);
  });
  return out.join('\r\n');
}

/**
 * Update an existing event, preserving every property not being changed.
 */
async function updateEvent(eventUrl, changes) {
  const client = await getClient();
  const calendars = await client.fetchCalendars();

  let existing = null;
  for (const calendar of calendars) {
    try {
      const objects = await client.fetchCalendarObjects({
        calendar,
        objectUrls: [eventUrl]
      });
      if (objects && objects.length && objects[0].data) {
        existing = objects[0];
        break;
      }
    } catch (error) {
      // Wrong calendar for this URL; keep looking.
    }
  }

  if (!existing) {
    throw new Error(`Event not found: ${eventUrl}`);
  }

  const updated = applyICalChanges(existing.data, changes);

  await client.updateCalendarObject({
    calendarObject: {
      url: eventUrl,
      data: updated,
      etag: existing.etag || ''
    }
  });

  return { success: true, url: eventUrl };
}

/**
 * Delete an event
 */
async function deleteEvent(eventUrl) {
  const client = await getClient();

  await client.deleteCalendarObject({
    calendarObject: {
      url: eventUrl,
      etag: '' // Will be fetched
    }
  });

  return { success: true };
}

/**
 * Format date for iCalendar
 */
function formatICalDate(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

function foldLine(line) {
  const out = [];
  let current = '';
  let octets = 0;
  for (const ch of line) {
    const size = Buffer.byteLength(ch);
    if (octets + size > 75) {
      out.push(current);
      current = ' ';
      octets = 1;
    }
    current += ch;
    octets += size;
  }
  out.push(current);
  return out.join('\r\n');
}

/**
 * Escape text for iCalendar
 */
function escapeICalText(text) {
  if (!text) return '';
  return text
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\n/g, '\\n');
}

module.exports = {
  getClient,
  clearClient,
  getCalendars,
  listEvents,
  createEvent,
  updateEvent,
  deleteEvent,
  parseEvent,
  eventsInWindow,
  applyICalChanges
};
