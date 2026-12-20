'use strict';

const { isLocalMode } = require('../mode');
const cloud = require('./caldav-client');
const local = require('./local-client');
const { midnight } = require('./planning-time');

const LIMIT = 5000;
const DAY = 86400000;

async function readCloud(page, connect) {
  const { calendars, query } = await connect();
  const names = page.calendarNames;
  const selected = calendars.filter(cal => cloud.supportsEvents(cal)
    && (!names || names.includes(cloud.calendarLabel(cal))));
  if (!selected.length || names?.some(name => !selected.some(cal => cloud.calendarLabel(cal) === name))) {
    throw new Error('Missing calendar.');
  }
  const rows = [];
  let resourceCount = 0;
  for (const cal of selected) {
    const resources = await query(cal, page.start, page.end);
    if (!Array.isArray(resources) || (resourceCount += resources.length) > LIMIT) {
      throw new Error('Incomplete calendar response.');
    }
    for (const { url, data } of resources) {
      // One extra occurrence detects truncation even for a single dense series.
      const events = cloud.eventsInWindow(data, url, page.start, page.end, LIMIT + 1 - rows.length, true);
      for (const event of events) {
        if (rows.length >= LIMIT) throw new Error('Too many calendar occurrences.');
        rows.push({
          ref: url, calendarName: cloud.calendarLabel(cal), summary: event.summary,
          start: event.start, end: event.end, allDay: event.isAllDay, free: event.free
        });
      }
    }
  }
  return rows;
}

function localDate(value, allDay) {
  if (!value) throw new Error('Missing event time.');
  if (!allDay) return new Date(value);
  // The JXA host supplies the original civil date, regardless of Node's TZ.
  return new Date(value.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3') + 'T00:00:00Z');
}

async function readSchedule({ start, end, calendarNames, timeZone }, dependencies = {}) {
  if (!(end > start) || end - start > 34 * DAY) throw new Error('Invalid planning window.');
  // Cover the difference between the backend's civil date and the caller's
  // zone. The caller has already applied any requested meeting buffers.
  const page = { start: new Date(+start - 2 * DAY), end: new Date(+end + 2 * DAY), calendarNames };
  const rows = (dependencies.local ?? isLocalMode())
    ? (await local.planningEvents(page, LIMIT, dependencies.execute)).map(event => ({
      ref: event.id, calendarName: event.calendar, summary: event.summary,
      start: localDate(event.startDate, event.allDay), end: localDate(event.endDate, event.allDay),
      allDay: event.allDay, free: event.free
    }))
    : await readCloud(page, dependencies.connect || require('./dav-access').connect);

  return rows.filter(row => {
    if (row.allDay) {
      row.start = midnight(row.start.toISOString().slice(0, 10), timeZone);
      row.end = midnight(row.end.toISOString().slice(0, 10), timeZone);
    }
    if (!(row.end >= row.start) || (row.allDay && +row.start === +row.end)) {
      throw new Error('Invalid event timing.');
    }
    return row.start < end && (row.end > start || +row.start === +start);
  });
}

module.exports = { readSchedule };
