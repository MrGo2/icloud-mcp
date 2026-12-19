'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readSchedule } = require('../calendar/planning-source');

// Madrid recurrence from issues #44 and #50 in calendar-eventkit.test.js.
const zone = [
  'BEGIN:VTIMEZONE', 'TZID:Europe/Madrid',
  'BEGIN:DAYLIGHT', 'TZOFFSETFROM:+0100', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
  'DTSTART:19810329T020000', 'TZNAME:CEST', 'TZOFFSETTO:+0200', 'END:DAYLIGHT',
  'BEGIN:STANDARD', 'TZOFFSETFROM:+0200', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
  'DTSTART:19961027T030000', 'TZNAME:CET', 'TZOFFSETTO:+0100', 'END:STANDARD',
  'END:VTIMEZONE'
].join('\r\n');

function calendar(...lines) {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', zone, 'BEGIN:VEVENT', ...lines,
    'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
}

function weeklyMeeting() {
  const data = calendar('UID:weekly-1', 'DTSTAMP:20220301T000000Z',
    'DTSTART;TZID=Europe/Madrid:20220307T100000', 'DTEND;TZID=Europe/Madrid:20220307T110000',
    'RRULE:FREQ=WEEKLY', 'SUMMARY:Weekly sync');

  // The skipped and individually rescheduled occurrences described in #44.
  const changed = data.replace('END:VEVENT', [
    'EXDATE;TZID=Europe/Madrid:20260323T100000', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:weekly-1', 'RECURRENCE-ID;TZID=Europe/Madrid:20260330T100000',
    'DTSTART;TZID=Europe/Madrid:20260330T110000', 'DTEND;TZID=Europe/Madrid:20260330T120000',
    'SUMMARY:Weekly sync', 'END:VEVENT'
  ].join('\r\n'));
  return { data, changed };
}

const range = { start: new Date('2026-03-23'), end: new Date('2026-03-31'), timeZone: 'Europe/Madrid' };
function read(data, options = {}) {
  return readSchedule({ ...range, ...options }, {
    local: false, connect: async () => ({
      calendars: [{ displayName: 'Work', components: ['VEVENT'] }],
      query: async (_, start, end) => {
        assert.equal(+start, +(options.start || range.start) - 2 * 86400000);
        assert.equal(+end, +(options.end || range.end) + 2 * 86400000);
        return [{ data, url: 'weekly-1.ics' }];
      }
    })
  });
}

test('CalDAV applies EXDATE, rescheduling, transparency and cancellation', async () => {
  const { changed } = weeklyMeeting();
  const rows = await read(changed, { calendarNames: ['Work'] });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].start.toISOString(), '2026-03-30T09:00:00.000Z');
  assert.equal(rows[0].end.toISOString(), '2026-03-30T10:00:00.000Z');
  assert.equal(rows[0].free, false);
  const override = value => changed.replace('20260330T120000', '20260330T120000\r\n' + value);
  assert.equal((await read(override('TRANSP:TRANSPARENT')))[0].free, true);
  assert.deepEqual(await read(override('STATUS:CANCELLED')), []);
});

test('Madrid all-day across spring transition is 23 hours and overlaps a UTC evening', async () => {
  const [row] = await read(calendar('UID:weekly-1', 'DTSTART;VALUE=DATE:20260329'),
    { start: new Date('2026-03-28T23:30Z'), end: new Date('2026-03-29T00:00Z') });
  assert.equal(row.start.toISOString(), '2026-03-28T23:00:00.000Z');
  assert.equal(row.end - row.start, 23 * 3600000);
});

test('missing calendars, bad dates, unresolved TZID or dense recurrence fail closed', async () => {
  const { changed } = weeklyMeeting();
  await assert.rejects(read(changed, { calendarNames: ['Work', 'Home'] }), /Missing calendar/);
  await assert.rejects(read(changed.replace('20260330T110000', '20260230T110000')), /Unresolved/);
  await assert.rejects(read(changed.replace(zone, '')), /Unresolved/);
  await assert.rejects(read(calendar('UID:weekly-1')), /Missing event/);
  await assert.rejects(read(calendar('UID:weekly-1', 'DTSTART:20260323T000000Z',
    'DTEND:20260323T000001Z', 'RRULE:FREQ=SECONDLY')), /Too many/);
});

// Execute the real JXA path with the same EventKit bridge pattern as issue #11.
function bridge(events, status = 3) {
  const store = {
    calendarsForEntityType: () => ({ count: 1 }),
    predicateForEventsWithStartDateEndDateCalendars: () => ({}),
    eventsMatchingPredicate: () => ({
      count: events.length, isNil: () => false, objectAtIndex: i => events[i]
    })
  };
  const $ = Object.assign(() => null, {
    EKEventStore: { alloc: { init: store }, authorizationStatusForEntityType: () => status },
    NSDate: { dateWithTimeIntervalSince1970: value => value }
  });
  return { local: true, execute: script => vm.runInNewContext(script,
    { $, ObjC: { import() {}, unwrap: value => value } }) };
}

test('EventKit includes ongoing occurrences, skips cancellation and preserves availability', async () => {
  const date = iso => ({ timeIntervalSince1970: Date.parse(iso) / 1000, isNil: () => false });
  const item = {
    startDate: date('2026-03-20T09:00Z'), endDate: date('2026-03-30T10:00Z'),
    calendar: { title: 'Work' }, calendarItemIdentifier: 'P', title: 'In progress', status: 1
  };
  const rows = await readSchedule(range, bridge([item, { ...item, status: 3 }, { ...item, availability: 1 }]));
  assert.deepEqual(rows.map(row => row.free), [false, true]);
  assert.equal(rows[0].start.toISOString(), '2026-03-20T09:00:00.000Z');
  await assert.rejects(readSchedule(range, bridge([], 2)), /Incomplete EventKit/);
  await assert.rejects(readSchedule(range, bridge(Array(5001))), /Incomplete schedule/);
});

test('EventKit last second and next midnight both include the whole final civil day', async () => {
  const date = value => ({ timeIntervalSince1970: +value / 1000, isNil: () => false });
  const item = {
    startDate: date(new Date(2026, 2, 29)), calendar: { title: 'Home' },
    calendarItemIdentifier: 'A', title: 'First', isAllDay: true
  };
  for (const end of [new Date(2026, 2, 29, 23, 59, 59), new Date(2026, 2, 30)]) {
    const [row] = await readSchedule(range, bridge([{ ...item, endDate: date(end) }]));
    assert.equal(row.start.toISOString(), '2026-03-28T23:00:00.000Z');
    assert.equal(row.end.toISOString(), '2026-03-29T22:00:00.000Z');
  }
});
