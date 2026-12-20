/**
 * CalDAV client for iCloud Calendar
 */

const { DAVClient } = require('tsdav');
const ICAL = require('ical.js');
const { cloudOptions, alarmLines, readDetails } = require('./details');
const { seriesParts, changeOccurrence } = require('./occurrence');
const config = require('../config');
const { getCredentials } = require('../auth');

const { normalizeRecurrence, checkUntilType, parseEventDate, civilTime, allDayRange } = require('./recurrence');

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

// The name a calendar goes by. tsdav turns a name like "2026" into a number,
// and "0" or "False" into values that only look like a missing name.
const calendarLabel = cal => String(cal.displayName ?? '') || 'Unnamed Calendar';

// RFC 4791 §5.2.3 allows all components when the set is absent.
// tsdav represents that case as an empty array.
function supportsEvents({ components }) {
  return components == null || (Array.isArray(components) &&
    (components.length === 0 || components.includes('VEVENT')));
}

async function getCalendars() {
  const client = await getClient();
  const calendars = await client.fetchCalendars();
  return calendars.map(cal => ({
    url: cal.url,
    displayName: calendarLabel(cal),
    supportsEvents: supportsEvents(cal),
    ctag: cal.ctag,
    syncToken: cal.syncToken
  }));
}

// VALUE=DATE has no instant. Use UTC fields as a stable civil-date carrier.
function eventDate(time) {
  return time?.isDate ? new Date(Date.UTC(time.year, time.month - 1, time.day)) : time?.toJSDate();
}

function eventStatus(component) {
  return component.getFirstPropertyValue('status')?.toUpperCase();
}

function eventResult(event, url, start = event.startDate, end = event.endDate) {
  const vevent = event.component;
  return {
    url,
    uid: event.uid,
    summary: event.summary || '(No title)',
    description: event.description || '',
    location: event.location || '',
    start: eventDate(start),
    end: eventDate(end),
    isAllDay: start?.isDate || false,
    recurrence: vevent.getFirstPropertyValue('rrule')?.toString() || null,
    organizer: vevent.getFirstPropertyValue('organizer'),
    attendees: vevent.getAllProperties('attendee').map(a => a.getFirstValue()),
    status: eventStatus(vevent),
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

class RecurrenceLimitError extends Error {}

// For fixed intervals, jump by whole local-clock steps. Preserve the original
// phase and include starts before the window whose duration overlaps it.
function recurrenceIterator(event, from) {
  const rules = event.component.getAllProperties('rrule');
  const rule = rules.length === 1 && rules[0].getFirstValue();
  const unit = { SECONDLY: 1, MINUTELY: 60, HOURLY: 3600 }[rule?.freq];
  if (!unit || event.startDate.isDate || Object.keys(rule.parts).length || event.rangeExceptions.length) {
    return event.iterator();
  }
  const step = unit * rule.interval;
  const anchor = event.startDate.clone();
  const local = anchor.zone === ICAL.Timezone.localTimezone
    ? ICAL.Time.fromJSDate(from, false)
    : ICAL.Time.fromJSDate(from, true).convertToZone(anchor.zone);
  const elapsed = local.subtractDate(anchor).toSeconds() - event.duration.toSeconds();
  const skipped = Math.floor(elapsed / step) - 1;
  if (!Number.isFinite(skipped) || skipped <= 0) return event.iterator();
  anchor.adjust(0, 0, 0, skipped * step);
  if (rule.count) {
    // COUNT includes the skipped slots. Never restart an expired series.
    const component = new ICAL.Component(structuredClone(event.component.toJSON()), event.component.parent);
    if (skipped >= rule.count) component.removeAllProperties('rrule');
    else component.getFirstPropertyValue('rrule').count -= skipped;
    if (!component.hasProperty('rrule') && !component.hasProperty('rdate')) return { next: () => null };
    return new ICAL.RecurExpansion({ component, dtstart: anchor });
  }
  return event.iterator(anchor);
}

// ical.js normalizes impossible dates and treats unresolved TZIDs as
// floating (host time). Neither is safe evidence of an available interval.
function validatePlanningEvents(components) {
  if (!components.length) throw new Error('No VEVENT in calendar resource.');
  for (const component of components) {
    if (eventStatus(component) !== 'CANCELLED' && !component.hasProperty('dtstart')) {
      throw new Error('Missing event start.');
    }
    for (const key of ['dtstart', 'dtend', 'recurrence-id', 'rdate', 'exdate']) {
      for (const property of component.getAllProperties(key)) {
        const raw = property.toJSON().slice(3);
        property.getValues().forEach((time, index) => {
          if (!(time instanceof ICAL.Time) || time.toString() !== raw[index]
              || (!time.isDate && time.zone === ICAL.Timezone.localTimezone)) {
            throw new Error('Unresolved calendar date or time zone.');
          }
        });
      }
    }
    if (eventStatus(component) === 'CANCELLED') continue;
    const event = new ICAL.Event(component);
    if (!event.endDate || event.startDate.isDate !== event.endDate.isDate
        || !(eventDate(event.endDate) >= eventDate(event.startDate))) {
      throw new Error('Invalid calendar interval.');
    }
  }
}

// CalDAV selects resources, not individual occurrences. Expand before the
// global sort and count, using the same half-open window as the server.
function visitWindow(data, url, from, until, limit, visit, query, planning) {
  const matches = event => !query || [event.summary, event.location, event.description]
    .some(field => field?.toLowerCase().includes(query));
  const components = new ICAL.Component(ICAL.parse(data)).getAllSubcomponents('vevent');
  if (planning) validatePlanningEvents(components);
  const templates = new WeakMap();
  let civilFrom, civilUntil;
  const windowEnd = time => time.isDate ? (civilUntil ??= civilTime(until)) : until;
  function include(event, start, end, original) {
    if (!start || !matches(event) || eventStatus(event.component) === 'CANCELLED') return;
    const date = eventDate(start);
    const windowStart = start.isDate ? (civilFrom ??= civilTime(from)) : from;
    if (date >= windowEnd(start) || (date < windowStart && (!end || eventDate(end) <= windowStart))) return;
    // Share VEVENT metadata across slots. Only the returned page needs
    // full result objects. A reschedule changes DTSTART, not the slot ID.
    let template = templates.get(event);
    if (!template) {
      template = eventResult(event, url, start, end);
      if (planning) template.free = event.component.getFirstPropertyValue('transp')?.toUpperCase() === 'TRANSPARENT';
      if (original) {
        template.isRecurring = true;
        const zone = original.zone;
        if (!original.isDate && zone && zone !== ICAL.Timezone.localTimezone) {
          template.recurrenceTimeZone = zone.tzid;
        }
      }
      templates.set(event, template);
    }
    // Pack the original civil fields as a sortable number. Converting to an
    // instant would collapse distinct wall-clock slots at a DST transition.
    const slotId = original && Date.UTC(original.year, original.month - 1, original.day,
      original.hour, original.minute, original.second);
    visit({ template, start: +date, end: end ? +eventDate(end) : null, slotId });
    return true;
  }

  // Detached instances may have moved into the window from outside it.
  const exceptions = components.filter(c => c.hasProperty('recurrence-id'));
  const cancelledSeries = new Set(components
    .filter(c => !c.hasProperty('recurrence-id') && eventStatus(c) === 'CANCELLED')
    .map(c => c.getFirstPropertyValue('uid')));
  for (const component of exceptions) {
    if (cancelledSeries.has(component.getFirstPropertyValue('uid'))) continue;
    const item = new ICAL.Event(component);
    if (item.startDate) include(item, item.startDate, item.endDate, item.recurrenceId);
  }
  for (const component of components) {
    if (component.hasProperty('recurrence-id')) continue;
    const event = new ICAL.Event(component, {
      exceptions: exceptions.filter(c => c.getFirstPropertyValue('uid') === component.getFirstPropertyValue('uid'))
    });
    if (!event.startDate || cancelledSeries.has(event.uid)) continue;
    if (!matches(event) && !event.rangeExceptions.length) continue;
    if (!event.isRecurring()) {
      include(event, event.startDate, event.endDate);
      continue;
    }
    const iterator = recurrenceIterator(event, from);
    let remaining = limit;
    let rejected = 0;
    // Count rejected slots separately. Offset, page and lookahead all need
    // productive slots, including when a page ends at occurrence 100000.
    while (remaining > 0) {
      if (rejected >= 100000) throw new RecurrenceLimitError('Calendar recurrence expansion limit reached');
      const occurrence = iterator.next();
      if (!occurrence) break;
      rejected++;
      const { item, startDate, endDate } = event.getOccurrenceDetails(occurrence);
      if (item !== event && !item.modifiesFuture()) continue;
      if (item !== event && item.recurrenceId.compare(occurrence) === 0) continue;
      if (startDate && eventDate(startDate) >= windowEnd(startDate)) break;
      if (include(item, startDate, endDate, occurrence)) {
        remaining--;
        rejected--;
      }
    }
  }
}

function materialize(slot) {
  const result = { ...slot.template, start: new Date(slot.start), end: slot.end === null ? null : new Date(slot.end) };
  if (slot.slotId !== undefined) {
    const civil = new Date(slot.slotId).toISOString();
    result.recurrenceId = result.isAllDay ? civil.slice(0, 10) : civil.slice(0, 19);
    if (result.recurrenceTimeZone === 'UTC') result.recurrenceId += 'Z';
  }
  return result;
}

function eventsInWindow(data, url, from, until, limit = 50, planning = false) {
  const results = [];
  visitWindow(data, url, from, until, limit, slot => {
    if (planning && results.length >= limit) throw new Error('Too many calendar occurrences.');
    results.push(materialize(slot));
  }, undefined, planning);
  return results;
}

function compareSlots(a, b, paged) {
  const left = a.template;
  const right = b.template;
  const diff = left.isAllDay === right.isAllDay ? a.start - b.start
    : left.isAllDay ? a.start - civilTime(new Date(b.start)) : civilTime(new Date(a.start)) - b.start;
  if (diff || !paged) return diff;
  for (const key of ['url', 'uid', 'calendarName']) {
    const x = left[key] ?? '';
    const y = right[key] ?? '';
    if (x !== y) return x < y ? -1 : 1;
  }
  return (a.slotId ?? -Infinity) - (b.slotId ?? -Infinity) || 0;
}

/**
 * List events from all calendars
 */
async function listEvents(count = 25, daysAhead = 30, page) {
  const client = await getClient();
  let calendars = await client.fetchCalendars();

  // tsdav answers a failed discovery with no calendars, which a window would
  // report as holding no events.
  if (page && calendars.length === 0) throw new Error('No calendar found');

  if (page && page.calendarNames) {
    const missing = page.calendarNames.filter(name => !calendars.some(cal => calendarLabel(cal) === name));
    if (missing.length) {
      throw new Error(`Calendar not found: ${missing.join(', ')}. list-calendars shows the names.`);
    }
    calendars = calendars.filter(cal => page.calendarNames.includes(calendarLabel(cal)));
  }

  const now = page ? page.start : new Date();
  const endDate = (page && page.end) || new Date(now);
  if (!(page && page.end)) endDate.setDate(endDate.getDate() + daysAhead);
  // tsdav cuts both bounds to whole seconds, which would drop the last second
  // of a window whose end carries a fraction.
  const reportEnd = page ? new Date(Math.ceil(endDate.getTime() / 1000) * 1000) : endDate;

  // A series may fill every page up to this one, including the lookahead.
  const offset = page?.offset ?? 0;
  const query = page?.query?.toLowerCase();
  // Keep only the earliest global prefix plus a bounded sorting buffer.
  // Stable sorts preserve server order for non-paged ties. Once discarded,
  // a slot cannot re-enter the prefix as more resources are added.
  const limit = offset + count;
  const buffer = Math.min(8192, Math.max(256, Math.ceil(limit / 4)));
  const slots = [];
  const compare = (a, b) => compareSlots(a, b, page);
  function trim() {
    slots.sort(compare);
    if (slots.length > limit) slots.length = limit;
  }

  for (const calendar of calendars) {
    try {
      const calendarObjects = await client.fetchCalendarObjects({
        calendar,
        timeRange: {
          start: now.toISOString(),
          end: reportEnd.toISOString()
        }
      });

      for (const obj of calendarObjects) {
        try {
          const name = calendarLabel(calendar);
          visitWindow(obj.data, obj.url, now, endDate, limit, slot => {
            slot.template.calendarName = name;
            slots.push(slot);
            if (slots.length >= limit + buffer) trim();
          }, query);
        } catch (error) {
          if (error instanceof RecurrenceLimitError) throw error;
          console.error('Error expanding calendar object:', error.message);
        }
      }
    } catch (error) {
      if (error instanceof RecurrenceLimitError) throw error;
      if (page) throw new Error(`Calendar could not be read: ${calendarLabel(calendar)} (${error.message})`);
      console.error(`Error fetching from calendar ${calendar.displayName}:`, error.message);
    }
  }

  trim();
  if (page) page.source = 'CalDAV';
  return slots.slice(offset).map(materialize);
}

/**
 * Create a new event
 */
async function createEvent({ summary, start, end, description, location, calendarUrl, allDay = false, recurrence, ...options }) {
  const { alertMinutes, showAs, status } = cloudOptions(options);
  const rule = normalizeRecurrence(recurrence);
  checkUntilType(rule, allDay === true);
  const client = await getClient();

  // iCloud can return VTODO-only Reminders lists before event calendars (#73).
  const eventCalendars = (await client.fetchCalendars()).filter(supportsEvents);
  let targetCalendar;
  if (calendarUrl !== undefined) {
    targetCalendar = eventCalendars.find(c => c.url && c.url === calendarUrl);
    if (!targetCalendar) {
      throw new Error('No matching event calendar. Use list-calendars to find one.');
    }
  } else {
    targetCalendar = eventCalendars[0];
    if (!targetCalendar) throw new Error('No event calendar found');
  }

  // Create iCalendar data
  const uid = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}@icloud-mcp`;

  let dtStart, dtEnd;
  if (allDay === true) {
    const { startDay, endDay } = allDayRange(start, end);
    dtStart = `DTSTART;VALUE=DATE:${formatICalDay(startDay)}`;
    dtEnd = `DTEND;VALUE=DATE:${formatICalDay(endDay)}`;
  } else {
    dtStart = `DTSTART:${formatICalDate(parseEventDate(start))}`;
    dtEnd = `DTEND:${formatICalDate(parseEventDate(end))}`;
  }

  const icalData = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//iCloud MCP//EN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${formatICalDate(new Date())}`,
    dtStart,
    dtEnd,
    `SUMMARY:${escapeICalText(summary)}`,
    description ? `DESCRIPTION:${escapeICalText(description)}` : null,
    location ? `LOCATION:${escapeICalText(location)}` : null,
    rule ? `RRULE:${rule}` : null,
    showAs ? 'TRANSP:' + (showAs === 'free' ? 'TRANSPARENT' : 'OPAQUE') : null,
    status ? 'STATUS:' + status.toUpperCase() : null,
    ...alarmLines(alertMinutes, escapeICalText(summary)),
    'END:VEVENT',
    'END:VCALENDAR'
  ].filter(Boolean).map(foldLine).join('\r\n');

  const result = await client.createCalendarObject({
    calendar: targetCalendar,
    filename: `${uid}.ics`,
    iCalString: icalData
  });

  checkWrite(result, 'create');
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
function applyICalChanges(ical, { summary, start, end, description, location, allDay: requestedDay, recurrence, ...options }) {
  const { alertMinutes, showAs, status } = cloudOptions(options);
  const rule = normalizeRecurrence(recurrence);
  // Adapted from @fernando-augustop's PR #31. Keep untouched folded properties intact.
  // One entry per property: its first line plus any continuation lines.
  const props = [];
  for (const line of ical.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && props.length) props[props.length - 1].push(line);
    else props.push([line]);
  }
  const unfolded = i => props[i].map((line, n) => n ? line.slice(1) : line).join('');
  const head = i => unfolded(i).trim().toUpperCase();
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
  const wasDay = master.own.some(i => nameOf(i) === 'DTSTART' && /;VALUE="?DATE"?[;:]/i.test(unfolded(i)));
  const allDay = requestedDay ?? wasDay;
  // EXDATE and detached instances refer to the original recurrence slots.
  if ((start !== undefined || end !== undefined || rule !== undefined || allDay !== wasDay) &&
      (vevents.some(ev => ev.isOverride) || master.own.some(j => ['EXDATE', 'RDATE', 'EXRULE'].includes(nameOf(j))))) {
    throw new Error('Cannot change the schedule of a series with exceptions. Use Calendar to edit it.');
  }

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

  if (allDay !== wasDay) {
    if (start === undefined || end === undefined) throw new Error('Changing allDay needs start and end');
    const oldRule = find('RRULE');
    if (rule === undefined && oldRule !== undefined) checkUntilType(unfolded(oldRule).replace(/^RRULE:/i, ''), allDay);
  }
  if (rule) {
    checkUntilType(rule, allDay);
    set('RRULE', 'RRULE:' + rule);
  } else if (rule === '') drop('RRULE');

  if (showAs) set('TRANSP', 'TRANSP:' + (showAs === 'free' ? 'TRANSPARENT' : 'OPAQUE'));
  if (status) set('STATUS', 'STATUS:' + status.toUpperCase());
  if (alertMinutes !== undefined) {
    // Replace only display alerts on this event. Preserve email/audio alarms
    // and all alarms belonging to detached occurrences.
    for (let i = master.firstChild ?? master.end; i < master.end; i++) {
      if (head(i) !== 'BEGIN:VALARM') continue;
      const begin = i;
      let display = false;
      while (++i < master.end && head(i) !== 'END:VALARM') {
        if (head(i) === 'ACTION:DISPLAY') display = true;
      }
      if (i === master.end) throw new Error('Incomplete VALARM');
      if (display) for (let j = begin; j <= i; j++) removed.add(j);
    }
  }
  if (summary !== undefined) set('SUMMARY', 'SUMMARY:' + escapeICalText(summary));
  if (description !== undefined) set('DESCRIPTION', 'DESCRIPTION:' + escapeICalText(description));
  if (location !== undefined) set('LOCATION', 'LOCATION:' + escapeICalText(location));
  if (start !== undefined || end !== undefined) {
    const calendar = new ICAL.Component(ICAL.parse(ical));
    const component = calendar.getAllSubcomponents('vevent').find(c => !c.hasProperty('recurrence-id'));
    const event = new ICAL.Event(component);
    const original = name => component.getFirstProperty(name);
    function instant(value) {
      if (!allDay) return parseEventDate(value);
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
    const oldStart = allDay === wasDay ? current(event.startDate) : null;
    const newStart = start === undefined ? oldStart : instant(start);
    if (start !== undefined) writeDate('DTSTART', newStart);
    if (end !== undefined || (start !== undefined && original('dtend'))) {
      let newEnd = end === undefined
        ? new Date(newStart.getTime() + (current(event.endDate) - oldStart))
        : instant(end);
      if (allDay && newEnd <= newStart) newEnd = new Date(newStart.getTime() + 86400000);
      if (newEnd <= newStart) throw new Error('Event end must be after start');
      drop('DURATION');
      writeDate('DTEND', newEnd);
    }
  }
  set('DTSTAMP', `DTSTAMP:${formatICalDate(new Date())}`);

  if (alertMinutes !== undefined) {
    const title = find('SUMMARY');
    const text = summary !== undefined ? escapeICalText(summary)
      : title === undefined ? '' : unfolded(title).replace(/^SUMMARY[^:]*:/i, '');
    inserts.push(...alarmLines(alertMinutes, text).map(foldLine));
  }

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

// tsdav returns the HTTP Response even on failed PUT and DELETE requests.
function checkWrite(response, action) {
  const status = response?.status;
  if (status === 412) throw new Error('CalDAV ' + action + ' conflict (HTTP 412). Read the event again before making changes.');
  if (!Number.isInteger(status) || status < 200 || status >= 300 || response.ok === false) {
    throw new Error('CalDAV ' + action + ' failed (HTTP ' + (status ?? 'unknown') + ')');
  }
}

// tsdav sends calendarObject.etag as If-Match, dropping empty values.
async function fetchEvent(client, eventUrl, forWrite = true) {
  for (const calendar of await client.fetchCalendars()) {
    let objects;
    try {
      objects = await client.fetchCalendarObjects({ calendar, objectUrls: [eventUrl] });
    } catch {
      continue; // A multiget on the wrong calendar may fail.
    }
    const existing = objects.find(obj => obj.url === eventUrl && obj.data);
    if (!existing) continue;
    if (forWrite && (typeof existing.etag !== 'string' || !/^"[\x21\x23-\x7e\x80-\xff]*"$/.test(existing.etag))) {
      throw new Error('A strong ETag is required to change this calendar event');
    }
    return existing;
  }
  throw new Error('Event not found: ' + eventUrl);
}

async function readEvent(eventUrl) {
  const { data } = await fetchEvent(await getClient(), eventUrl, false);
  return readDetails(data, eventUrl);
}

async function updateEvent(eventUrl, changes) {
  const client = await getClient();
  const { data, etag } = await fetchEvent(client, eventUrl);
  require('./itip-roster').requireUnmanaged(seriesParts(data).event.component);
  const updated = changes.occurrence === undefined ? applyICalChanges(data, changes)
    : changeOccurrence(seriesParts(data), changes.occurrence, changes, recurrenceIterator, applyICalChanges);
  return putEvent(client, eventUrl, etag, updated);
}

async function putEvent(client, url, etag, data) {
  const response = await client.updateCalendarObject({ calendarObject: { url, data, etag } });
  checkWrite(response, 'update');
  return { success: true, url };
}

async function deleteEvent(eventUrl, { occurrence, deleteSeries = false } = {}) {
  if (occurrence !== undefined && deleteSeries) throw new Error('Choose occurrence or deleteSeries, not both');
  const client = await getClient();
  const { data, etag } = await fetchEvent(client, eventUrl);
  const parts = seriesParts(data);
  require('./itip-roster').requireUnmanaged(parts.event.component);
  if (occurrence !== undefined) {
    return putEvent(client, eventUrl, etag, changeOccurrence(parts, occurrence, null, recurrenceIterator));
  }
  if (parts.recurring && deleteSeries !== true) {
    throw new Error('Recurring event. Pass occurrence to delete one instance or deleteSeries: true to delete the entire series.');
  }
  const response = await client.deleteCalendarObject({
    calendarObject: { url: eventUrl, etag }
  });
  checkWrite(response, 'delete');
  return { success: true };
}

/**
 * Format date for iCalendar
 */
function formatICalDay(date) {
  const pad = n => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
}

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
    .replace(/\r\n|\r|\n/g, '\\n');
}

module.exports = {
  calendarLabel,
  supportsEvents,
  getClient,
  clearClient,
  getCalendars,
  listEvents,
  createEvent,
  readEvent,
  updateEvent,
  deleteEvent,
  parseEvent,
  eventsInWindow,
  applyICalChanges,
  foldLine
};
