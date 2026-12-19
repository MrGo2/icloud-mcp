#!/usr/bin/env node
/**
 * Recurring and all-day events in create-event / update-event / list-events (issue #30).
 *
 * osascript, tsdav and the credential store are stubbed: the tests read the
 * AppleScript and iCalendar the clients would send, and never touch
 * Calendar.app or iCloud.
 */

// West of Greenwich, where reading a bare date as UTC midnight lands on the
// previous day. Set before any Date is built so the date tests mean something.
process.env.TZ = 'America/Los_Angeles';
process.env.ICLOUD_TIMEZONE = 'America/Chicago';
process.env.ICLOUD_LOCALE = 'en-US';

const path = require('path');
const Module = require('module');
const { z } = require('zod');
const ICAL = require('ical.js');

const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); console.log('  PASS  ' + name); pass++; }
  catch (e) { console.log('  FAIL  ' + name + ' -> ' + e.message); fail++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
async function rejects(fn, pattern) {
  let error = null;
  try { await fn(); } catch (e) { error = e; }
  assert(error, 'expected an error, got none');
  if (pattern) assert(pattern.test(error.message), 'unexpected error: ' + error.message);
}

// Stubs ------------------------------------------------------------------

const scripts = [];
let appleScriptResult = 'UID-1';
let existingAllDay = false;
let selectedUpdate;
// Interpret the update's guard and branch only. Keep the actual Calendar.app
// setters in the trace so a mutation before validation fails the test.
function traceUpdate(script) {
  const lines = script.split('\n').map(line => line.trim());
  let active = true;
  selectedUpdate = [];
  for (const line of lines) {
    if (line === 'if existingAllDay then') { active = existingAllDay; continue; }
    if (line === 'else') { active = !active; continue; }
    if (line === 'end if') { active = true; continue; }
    if (!active) continue;
    if (line === 'set existingAllDay to allday event of theEvent' && existingAllDay instanceof Error) throw existingAllDay;
    if (line.includes('class of existingAllDay') && typeof existingAllDay !== 'boolean') return 'unknown allDay';
    if (line === 'if existingAllDay is not ' + !existingAllDay + ' then return "invalid UNTIL"') return 'invalid UNTIL';
    if (line.startsWith('set ')) selectedUpdate.push(line);
  }
  return 'updated';
}
// What Calendar.app answers to the clear-recurrence and delete scripts, which
// report which attempt worked after checking the result.
let clearReply = 'cleared:empty';
let deleteReply = 'deleted:direct';
const dav = require('tsdav');
const icsSent = [];
const writes = [];
const eventUrl = 'https://caldav.example/cal/weekly-1.ics';
let httpStatus = 201, etag = '"weekly-1"';
// Use tsdav's real request builders but never send a network request.
async function captureWrite(url, options) {
  const headers = new Headers(options.headers);
  if (headers.get('If-None-Match') === '*') icsSent.push(options.body);
  else writes.push({ url, data: options.body, method: options.method, etag: headers.get('If-Match') });
  return new Response(null, { status: httpStatus });
}
let listedEvents = [];
// The account's calendars as tsdav reports them, and where each create went.
const TEST_CALENDAR = { url: 'https://caldav.example/cal/', displayName: 'Test' };
let davCalendars = [TEST_CALENDAR];
const createdIn = [];

const realRequire = Module.prototype.require;
Module.prototype.require = function (id) {
  if (id === '../utils/applescript' && this.filename.includes(`${path.sep}calendar${path.sep}`)) {
    const real = realRequire.apply(this, arguments);
    return {
      ...real,
      runAppleScript: async (script) => {
        scripts.push(script);
        if (appleScriptResult === 'not found') return 'not found';
        if (script.includes('return "updated"')) return traceUpdate(script);
        if (script.includes('"cleared:none"')) return clearReply;
        if (script.includes('"deleted:direct"')) return deleteReply;
        return appleScriptResult;
      },
      runJXA: async (script) => {
        scripts.push(script);
        if (script.includes("ObjC.import('EventKit')")) return JSON.stringify({ status: 2, requested: false, events: null });
        return JSON.stringify(listedEvents);
      }
    };
  }
  if (id === 'tsdav') {
    return {
      DAVClient: class {
        async login() {}
        async fetchCalendars() { return davCalendars; }
        async createCalendarObject(params) {
          createdIn.push(params.calendar.url);
          return dav.createCalendarObject({ ...params, fetch: captureWrite });
        }
        async fetchCalendarObjects() {
          return [{ url: eventUrl, data: lastIcs().replace(/^UID:.+$/gm, 'UID:weekly-1'), etag }];
        }
        async updateCalendarObject(params) { return dav.updateCalendarObject({ ...params, fetch: captureWrite }); }
        async deleteCalendarObject(params) { return dav.deleteCalendarObject({ ...params, fetch: captureWrite }); }
      }
    };
  }
  if (id === '../auth' && this.filename.includes(`${path.sep}calendar${path.sep}`)) {
    return { getCredentials: () => ({ email: 'user@example.com', password: 'not-a-real-password' }) };
  }
  return realRequire.apply(this, arguments);
};

const { normalizeRecurrence, checkUntilType, allDayRange, allDayDate, parseEventDate, parseLocalEventDate } = require(path.join(ROOT, 'calendar/recurrence'));
const local = require(path.join(ROOT, 'calendar/local-client'));
const cloud = require(path.join(ROOT, 'calendar/caldav-client'));
const mode = require(path.join(ROOT, 'mode'));
const { calendarTools } = require(path.join(ROOT, 'calendar'));
const tool = name => calendarTools.find(t => t.name === name);
const schemaFor = name => z.object(tool(name).inputSchema);

const EXPLOIT_AS = 'FREQ=YEARLY"\nend tell\ndo shell script "touch /tmp/icloud-mcp-pwned"\ntell application "Calendar';
const EXPLOIT_ICS = 'FREQ=DAILY\r\nATTENDEE:mailto:attacker@example.com';

const lastScript = () => scripts[scripts.length - 1] || '';
const lastIcs = () => icsSent[icsSent.length - 1] || '';
const veventOf = ics => new ICAL.Component(ICAL.parse(ics)).getFirstSubcomponent('vevent');

(async () => {
  console.log('\nRRULE validation');

  await check('accepts the rules from the issue and normalizes case and prefix', () => {
    assert(normalizeRecurrence('FREQ=YEARLY') === 'FREQ=YEARLY');
    assert(normalizeRecurrence('FREQ=WEEKLY;BYDAY=MO') === 'FREQ=WEEKLY;BYDAY=MO');
    assert(normalizeRecurrence('FREQ=MONTHLY;COUNT=12') === 'FREQ=MONTHLY;COUNT=12');
    assert(normalizeRecurrence('rrule:freq=daily;interval=2') === 'FREQ=DAILY;INTERVAL=2');
    assert(normalizeRecurrence('FREQ=MONTHLY;BYDAY=-1FR;UNTIL=20271231T235959Z') === 'FREQ=MONTHLY;BYDAY=-1FR;UNTIL=20271231T235959Z');
    assert(normalizeRecurrence('FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=14;WKST=MO') === 'FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=14;WKST=MO');
  });

  await check('empty string means remove; undefined means leave alone', () => {
    assert(normalizeRecurrence('') === '');
    assert(normalizeRecurrence('  ') === '');
    assert(normalizeRecurrence(undefined) === undefined);
  });

  await check('"RRULE:" alone is an error, not a request to remove the recurrence', async () => {
    await rejects(() => normalizeRecurrence('RRULE:'), /Invalid recurrence/);
  });

  await check('rule-part ranges follow RFC 5545', async () => {
    for (const ok of ['FREQ=MONTHLY;BYMONTHDAY=-1', 'FREQ=MONTHLY;BYDAY=MO;BYSETPOS=-1', 'FREQ=MONTHLY;BYDAY=+2TU',
      'FREQ=YEARLY;BYYEARDAY=366', 'FREQ=YEARLY;BYWEEKNO=-53', 'FREQ=DAILY;BYHOUR=0,23;BYMINUTE=59', 'FREQ=YEARLY;UNTIL=20280229']) {
      assert(normalizeRecurrence(ok) === ok, 'rejected ' + ok);
    }
    for (const bad of ['FREQ=YEARLY;BYMONTH=0', 'FREQ=YEARLY;BYMONTH=13', 'FREQ=YEARLY;BYMONTH=-1', 'FREQ=DAILY;BYHOUR=24',
      'FREQ=MONTHLY;BYMONTHDAY=0', 'FREQ=MONTHLY;BYMONTHDAY=32', 'FREQ=WEEKLY;BYDAY=0MO', 'FREQ=YEARLY;BYDAY=54MO',
      'FREQ=MONTHLY;BYSETPOS=0', 'FREQ=DAILY;UNTIL=20261399', 'FREQ=DAILY;UNTIL=20260101T999999Z', 'FREQ=YEARLY;UNTIL=20270229']) {
      await rejects(() => normalizeRecurrence(bad), /Invalid recurrence/);
    }
  });

  await check('every accepted rule parses in ical.js', () => {
    for (const rule of ['FREQ=YEARLY', 'FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=2', 'FREQ=MONTHLY;BYDAY=-1FR;UNTIL=20271231T235959Z',
      'FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=14;WKST=MO', 'FREQ=MONTHLY;BYDAY=MO;BYSETPOS=-1;COUNT=6']) {
      ICAL.Recur.fromString(normalizeRecurrence(rule));
    }
  });

  await check('REJECTS rules that are not RRULEs', async () => {
    for (const bad of ['COUNT=3;FREQ=DAILY', 'FREQ=FORTNIGHTLY', 'FREQ=DAILY;FOO=1', 'FREQ=DAILY;COUNT=2;COUNT=3',
      'FREQ=DAILY;COUNT=2;UNTIL=20270101', 'FREQ=WEEKLY;BYDAY=XX', 'FREQ=DAILY;', 'FREQ=DAILY;COUNT=0',
      'FREQ=DAILY;UNTIL=2027-01-01', 'FREQ=DAILY;' + 'BYHOUR=1,'.repeat(80) + '1']) {
      await rejects(() => normalizeRecurrence(bad), /Invalid recurrence/);
    }
  });

  await check('REJECTS AppleScript and iCalendar injection payloads', async () => {
    await rejects(() => normalizeRecurrence(EXPLOIT_AS), /Invalid recurrence/);
    await rejects(() => normalizeRecurrence(EXPLOIT_ICS), /Invalid recurrence/);
    await rejects(() => normalizeRecurrence('FREQ=DAILY\\'), /Invalid recurrence/);
  });

  await check('zod schema rejects the payloads at the boundary and accepts real rules', () => {
    const create = schemaFor('create-event');
    const base = { summary: 'x', start: '2026-12-25', end: '2026-12-25' };
    assert(!create.safeParse({ ...base, recurrence: EXPLOIT_AS }).success, 'AppleScript payload passed zod');
    assert(!create.safeParse({ ...base, recurrence: EXPLOIT_ICS }).success, 'iCalendar payload passed zod');
    assert(!create.safeParse({ ...base, allDay: 'true; evil' }).success, 'allDay accepted a string');
    assert(create.safeParse({ ...base, recurrence: 'FREQ=YEARLY', allDay: true }).success);
    assert(schemaFor('update-event').safeParse({ eventUrl: 'x', recurrence: '' }).success, 'empty recurrence rejected');
  });

  console.log('\nAll-day dates');

  await check('a bare date is local midnight, not UTC midnight', () => {
    const d = parseLocalEventDate('2026-12-25');
    assert(allDayDate('2026-12-25').getTime() === d.getTime());
    assert(d.getFullYear() === 2026 && d.getMonth() === 11 && d.getDate() === 25 && d.getHours() === 0);
  });

  await check('impossible dates and trailing garbage are rejected, not rolled over', async () => {
    await rejects(() => parseEventDate('2026-02-30'), /Invalid date/);
    await rejects(() => allDayDate('2026-13-45'), /Invalid date/);
    await rejects(() => allDayDate('2026-12-25junk'), /Invalid date/);
    assert(allDayDate('2026-12-25T10:00:00').getDate() === 25);
  });

  await check('end is exclusive; an end on or before start means one day', () => {
    const one = allDayRange('2026-12-25', '2026-12-25');
    assert(one.endDay.getDate() === 26, 'same-day end not widened');
    const two = allDayRange('2026-12-25', '2026-12-27');
    assert(two.endDay.getDate() === 27, 'explicit end changed');
    const utc = allDayRange('2026-12-25T00:00:00Z', '2026-12-25T00:00:00Z');
    assert(utc.startDay.getDate() === 25, 'UTC timestamp shifted the day');
  });

  console.log('\nLOCAL create-event / update-event (AppleScript)');

  await check('create sets the recurrence after making the event', async () => {
    await local.createEvent({ summary: 'Birthday', start: '2026-12-25T10:00:00', end: '2026-12-25T11:00:00', calendarName: 'Home', recurrence: 'FREQ=YEARLY' });
    const s = lastScript();
    assert(s.includes('set recurrence of newEvent to "FREQ=YEARLY"'), 'no recurrence line');
    assert(s.indexOf('make new event') < s.indexOf('set recurrence'), 'recurrence set before the event exists');
    assert(!s.includes('allday event'), 'timed event marked all-day');
  });

  await check('create without recurrence emits no recurrence line', async () => {
    await local.createEvent({ summary: 'Once', start: '2026-12-25T10:00:00', end: '2026-12-25T11:00:00' });
    assert(!lastScript().includes('recurrence'));
  });

  await check('all-day create: flag set, bare dates land on the right local days', async () => {
    await local.createEvent({ summary: 'Holiday', start: '2026-12-25', end: '2026-12-25', allDay: true, recurrence: 'FREQ=YEARLY' });
    const s = lastScript();
    assert(s.includes('allday event:true'), 'not all-day');
    assert(/set day of newStart to 25/.test(s) && /set time of newStart to 0\b/.test(s), 'start day wrong');
    // Calendar.app reads next-day midnight as a second day; EventKit itself
    // ends a one-day event at 23:59:59.
    assert(/set day of newEnd to 25/.test(s) && /set time of newEnd to 86399/.test(s), 'end is not the last second of the 25th');
  });

  await check('a multi-day all-day event ends on its last day', async () => {
    await local.createEvent({ summary: 'Trip', start: '2026-12-25', end: '2026-12-28', allDay: true });
    assert(/set day of newEnd to 27/.test(lastScript()) && /set time of newEnd to 86399/.test(lastScript()));
  });

  await check('UNTIL must match the start type', async () => {
    await rejects(() => local.createEvent({ summary: 'x', start: '2026-12-25', end: '2026-12-25', allDay: true, recurrence: 'FREQ=YEARLY;UNTIL=20301231T235959Z' }), /UNTIL as a date/);
    await rejects(() => cloud.createEvent({ summary: 'x', start: '2026-12-25T10:00:00Z', end: '2026-12-25T11:00:00Z', recurrence: 'FREQ=YEARLY;UNTIL=20301231' }), /UTC date-time/);
  });

  await check('an invalid rule throws before osascript runs', async () => {
    const before = scripts.length;
    await rejects(() => local.createEvent({ summary: 'x', start: '2026-12-25', end: '2026-12-25', recurrence: EXPLOIT_AS }), /Invalid recurrence/);
    await rejects(() => local.updateEvent('UID-1', { recurrence: EXPLOIT_AS }), /Invalid recurrence/);
    assert(scripts.length === before, 'osascript ran');
  });

  await check('update sets a rule, and an empty string clears it', async () => {
    await local.updateEvent('UID-1', { recurrence: 'FREQ=WEEKLY;BYDAY=MO' });
    assert(lastScript().includes('set recurrence of theEvent to "FREQ=WEEKLY;BYDAY=MO"'));
    const r = await local.updateEvent('UID-1', { recurrence: '' });
    assert(r.success === true && r.method === 'empty', JSON.stringify(r));
  });

  await check('clearing tries EventKit, then each Calendar.app way, checking after each', async () => {
    scripts.length = 0;
    await local.updateEvent('UID-1', { recurrence: '' });
    assert(scripts[0].includes("ObjC.import('EventKit')") && scripts[0].includes('removeRecurrenceRule'), 'EventKit not tried first');
    const s = lastScript();
    const order = ['set recurrence of theEvent to ""', 'set recurrence of theEvent to missing value']
      .map(step => s.indexOf(step));
    assert(order.every(i => i !== -1) && order[0] < order[1], 'attempts missing or out of order');
    assert((s.match(/set r to recurrence of theEvent/g) || []).length === 3, 'not every attempt is checked');
  });

  await check('a recurrence Calendar.app will not drop is an error, not a silent success', async () => {
    clearReply = 'failed:FREQ=YEARLY;INTERVAL=1';
    try {
      const r = await local.updateEvent('UID-1', { recurrence: '' });
      assert(r.success === false && /kept the recurrence/.test(r.message), JSON.stringify(r));
    } finally { clearReply = 'cleared:empty'; }
  });

  await check('weekly-1 COUNT=12 cannot be reported as cleared or rewritten to delete', async () => {
    clearReply = 'failed:FREQ=MONTHLY;COUNT=12';
    try {
      const r = await local.updateEvent('weekly-1', { recurrence: '' });
      assert(!r.success && !lastScript().includes('contains "COUNT=1"'), 'COUNT=12 matches COUNT=1');
      await local.deleteEvent('weekly-1');
      assert(!lastScript().includes('set recurrence'), 'delete rewrites recurrence');
    } finally { clearReply = 'cleared:empty'; }
  });

  await check('delete refuses a recurring UID before any Calendar.app mutation', async () => {
    const r = await local.deleteEvent('weekly-1');
    assert(r.success && r.method === 'direct');
    const s = lastScript();
    assert(s.includes('return "failed:recurring"') && s.indexOf('return "failed:recurring"') < s.indexOf('delete theEvent'));
    assert(s.includes('count of (every event of theCal whose uid is "weekly-1")'));
    assert(!s.includes('set recurrence') && !s.includes('delete (every event'));
  });

  await check('a recurring event Calendar.app will not delete is an error', async () => {
    deleteReply = 'failed:recurring';
    try {
      const r = await local.deleteEvent('UID-1');
      assert(r.success === false && /did not delete this recurring event/.test(r.message), JSON.stringify(r));
    } finally { deleteReply = 'deleted:direct'; }
  });

  await check('update finds the event first and writes outside the lookup try', async () => {
    await local.updateEvent('UID-1', { summary: 'New' });
    const s = lastScript();
    const lookupEnd = s.indexOf('end repeat');
    assert(lookupEnd !== -1 && s.indexOf('set summary of theEvent') > lookupEnd, 'write still inside the lookup');
    assert(s.includes('if theEvent is missing value then return "not found"'));
  });

  for (const zone of ['America/Los_Angeles', 'Europe/Madrid']) {
    await check('#51 end-only and civil dates use the existing all-day flag in ' + zone, async () => {
      const previous = process.env.TZ;
      process.env.TZ = zone;
      try {
        existingAllDay = true;
        const before = scripts.length;
        await local.updateEvent('UID-1', { end: '2026-12-28' });
        const script = lastScript();
        assert(selectedUpdate.includes('set day of newEnd to 27') && selectedUpdate.includes('set time of newEnd to 86399'), selectedUpdate.join(', '));
        assert(scripts.length === before + 1 && script.includes('first event of cal whose uid is "UID-1"'));
        assert(script.includes('if uid of theEvent is not "UID-1" then return "not found"'));
        assert(script.indexOf('set existingAllDay to allday event of theEvent') > script.indexOf('end repeat'));
        assert(!script.includes('set allday event of theEvent'));
        const inferred = selectedUpdate.filter(line => line.includes('newEnd'));
        await local.updateEvent('UID-1', { allDay: true, end: '2026-12-28' });
        assert(inferred.join() === selectedUpdate.filter(line => line.includes('newEnd')).join());
        await local.updateEvent('UID-1', { start: '2026-12-25T00:00:00Z' });
        assert(selectedUpdate.includes('set day of newStart to 25') && selectedUpdate.includes('set time of newStart to 0'));
        await local.updateEvent('UID-1', { start: '2026-12-25', end: '2026-12-25' });
        assert(selectedUpdate.includes('set day of newEnd to 25') && selectedUpdate.includes('set time of newEnd to 86399'));
      } finally { process.env.TZ = previous; existingAllDay = false; }
    });

    await check('#51 timed updates and explicit false preserve instants in ' + zone, async () => {
      const previous = process.env.TZ;
      process.env.TZ = zone;
      try {
        const dates = { start: '2026-12-25T00:00:00Z', end: '2026-12-28T00:00:00Z' };
        for (const explicit of [false, true]) {
          existingAllDay = explicit;
          await local.updateEvent('UID-1', explicit ? { ...dates, allDay: false } : dates);
          for (const [field, value] of Object.entries(dates)) {
            const name = field === 'start' ? 'newStart' : 'newEnd';
            const localDate = new Date(value);
            assert(selectedUpdate.includes('set day of ' + name + ' to ' + localDate.getDate()));
            assert(selectedUpdate.includes('set time of ' + name + ' to ' + localDate.getHours() * 3600));
          }
          assert(lastScript().includes('set allday event of theEvent to false') === explicit);
        }
      } finally { process.env.TZ = previous; existingAllDay = false; }
    });
  }

  await check('#51 an incompatible UNTIL or unreadable type prevents every setter', async () => {
    const noWrites = () => assert(!selectedUpdate.some(line => line.includes(' of theEvent to ')), selectedUpdate.join(', '));
    try {
      for (existingAllDay of [true, false]) {
        const date = 'FREQ=YEARLY;UNTIL=20301231';
        const timed = date + 'T235959Z';
        for (const fields of [{}, { summary: 'New' }]) {
          await rejects(() => local.updateEvent('UID-1', { ...fields, recurrence: existingAllDay ? timed : date }), /UNTIL/);
          noWrites();
        }
        assert((await local.updateEvent('UID-1', { recurrence: existingAllDay ? date : timed })).success);
      }
      for (existingAllDay of [null, new Error('unreadable')]) {
        await rejects(() => local.updateEvent('UID-1', { end: '2026-12-28', summary: 'New' }), /all.day|unreadable/i);
        noWrites();
      }
    } finally { existingAllDay = false; }
  });

  await check('update toggles allDay before touching the dates', async () => {
    await local.updateEvent('UID-1', { allDay: true, start: '2026-12-25', end: '2026-12-25' });
    const s = lastScript();
    assert(s.includes('set allday event of theEvent to true'));
    assert(s.indexOf('set allday event') < s.indexOf('set start date'), 'dates set before the flag');
    assert(/set day of newEnd to 25/.test(s) && /set time of newEnd to 86399/.test(s), 'all-day end not on the last day');
    await local.updateEvent('UID-1', { allDay: false });
    assert(lastScript().includes('set allday event of theEvent to false'));
    // A UTC timestamp still names the 25th, even eight hours west of Greenwich.
    await local.updateEvent('UID-1', { allDay: true, start: '2026-12-25T00:00:00Z' });
    assert(/set day of newStart to 25/.test(lastScript()) && /set time of newStart to 0\b/.test(lastScript()), 'start moved to the 24th');
  });

  console.log('\nCLOUD create-event (CalDAV)');

  await check('timed recurring event: RRULE line inside VEVENT, valid iCalendar', async () => {
    await cloud.createEvent({ summary: 'Standup', start: '2026-12-21T09:00:00Z', end: '2026-12-21T09:15:00Z', recurrence: 'FREQ=WEEKLY;BYDAY=MO' });
    const vevent = veventOf(lastIcs());
    assert(vevent.getFirstPropertyValue('rrule').toString() === 'FREQ=WEEKLY;BYDAY=MO', 'RRULE missing');
    const it = new ICAL.Event(vevent).iterator();
    it.next();
    const second = it.next().toJSDate();
    assert(second.toISOString() === '2026-12-28T09:00:00.000Z', 'second occurrence: ' + second.toISOString());
  });

  await check('all-day yearly event: DATE values, exclusive end, repeats next year', async () => {
    await cloud.createEvent({ summary: 'Holiday', start: '2026-12-25', end: '2026-12-25', allDay: true, recurrence: 'FREQ=YEARLY' });
    const ics = lastIcs();
    assert(ics.includes('DTSTART;VALUE=DATE:20261225') && ics.includes('DTEND;VALUE=DATE:20261226'), ics);
    const it = new ICAL.Event(veventOf(ics)).iterator();
    it.next();
    assert(it.next().toString() === '2027-12-25', 'no 2027 occurrence');
  });

  await check('no RRULE without a recurrence; injection payload never reaches the ICS', async () => {
    await cloud.createEvent({ summary: 'Once', start: '2026-12-21T09:00:00Z', end: '2026-12-21T10:00:00Z' });
    assert(!lastIcs().includes('RRULE'));
    const sent = icsSent.length;
    await rejects(() => cloud.createEvent({ summary: 'x', start: '2026-12-21', end: '2026-12-21', recurrence: EXPLOIT_ICS }), /Invalid recurrence/);
    assert(icsSent.length === sent, 'ICS was sent');
  });

  // #73: iCloud lists a Reminders collection (VTODO only) among the calendars,
  // and on some accounts first. An event must never be written there.
  const REMINDERS = { url: 'https://caldav.example/tasks/', displayName: 'Reminders', components: ['VTODO'] };
  const HOME = { url: 'https://caldav.example/home/', displayName: 'Home', components: ['VEVENT'] };
  const ONCE = { summary: 'Dentist', start: '2026-12-21T09:00:00Z', end: '2026-12-21T10:00:00Z' };

  const WORK = { url: 'https://caldav.example/work/', displayName: 'Work', components: ['VEVENT', 'VTODO'] };

  await check('#73 without calendarUrl the event goes to the first event calendar, never to a Reminders list', async () => {
    davCalendars = [REMINDERS, HOME, WORK];
    try {
      const created = await cloud.createEvent(ONCE);
      assert(createdIn[createdIn.length - 1] === HOME.url, 'written to ' + createdIn[createdIn.length - 1]);
      assert(created.calendar === 'Home', 'reported calendar: ' + created.calendar);
    } finally { davCalendars = [TEST_CALENDAR]; }
  });

  await check('#73 a calendar that declares no component set still counts as an event calendar', async () => {
    davCalendars = [{ url: 'https://caldav.example/any/', displayName: 'Any', components: [] }];
    try {
      await cloud.createEvent(ONCE);
      assert(createdIn[createdIn.length - 1] === 'https://caldav.example/any/', 'written to ' + createdIn[createdIn.length - 1]);
    } finally { davCalendars = [TEST_CALENDAR]; }
  });

  await check('#73 a calendarUrl that names no event calendar is refused before anything is written', async () => {
    davCalendars = [REMINDERS, HOME];
    try {
      const sent = icsSent.length;
      for (const calendarUrl of ['', ' ', 'https://caldav.example/typo/', REMINDERS.url]) {
        await rejects(() => cloud.createEvent({ ...ONCE, calendarUrl }), /^No matching event calendar\. Use list-calendars to find one\.$/);
      }
      assert(icsSent.length === sent, 'ICS was sent');
    } finally { davCalendars = [TEST_CALENDAR]; }
  });

  await check('#73 a calendarUrl that names an event calendar is used', async () => {
    davCalendars = [REMINDERS, HOME, WORK];
    try {
      await cloud.createEvent({ ...ONCE, calendarUrl: WORK.url });
      assert(createdIn[createdIn.length - 1] === WORK.url, 'written to ' + createdIn[createdIn.length - 1]);
    } finally { davCalendars = [TEST_CALENDAR]; }
  });

  await check('#73 an account with no event calendar gets an error, not a write', async () => {
    davCalendars = [REMINDERS];
    try {
      const sent = icsSent.length;
      await rejects(() => cloud.createEvent(ONCE), /No event calendar found/);
      assert(icsSent.length === sent, 'ICS was sent');
    } finally { davCalendars = [TEST_CALENDAR]; }
  });

  await check('ICS lines end in CRLF and long lines fold at 75 octets', async () => {
    const longTitle = 'Revisión trimestral del año '.repeat(5);
    await cloud.createEvent({ summary: longTitle, start: '2026-12-21T09:00:00Z', end: '2026-12-21T10:00:00Z', recurrence: 'FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1;BYMONTH=1,2,3,4,5,6,7,8,9,10,11,12' });
    const ics = lastIcs();
    assert(!/[^\r]\n/.test(ics), 'bare LF line ending');
    for (const line of ics.split('\r\n')) assert(Buffer.byteLength(line) <= 75, 'line over 75 octets: ' + line);
    const vevent = veventOf(ics);
    assert(vevent.getFirstPropertyValue('summary') === longTitle, 'summary changed by folding');
    assert(/BYMONTH=1,2,3/.test(vevent.getFirstPropertyValue('rrule').toString()), 'rule changed by folding');
  });

  await check('a line break in SUMMARY, even a lone CR, cannot start a new property', async () => {
    await cloud.createEvent({ summary: 'Title\rATTENDEE:mailto:attacker@example.com', start: '2026-12-21T09:00:00Z', end: '2026-12-21T10:00:00Z' });
    assert(!/[\r\n]ATTENDEE/.test(lastIcs()), 'injected a property');
  });

  const monthly = { summary: 'Weekly sync', start: '2022-03-07T09:00:00Z', end: '2022-03-07T10:00:00Z', recurrence: 'FREQ=MONTHLY;COUNT=12' };
  const change = () => cloud.updateEvent(eventUrl, { recurrence: monthly.recurrence });
  const remove = () => cloud.deleteEvent(eventUrl, { deleteSeries: true });
  await cloud.createEvent(monthly);
  await check('email invitations must be cancelled before update or delete', async () => {
    const count = writes.length;
    icsSent.push(lastIcs().replace('END:VEVENT', 'X-MCP-ITIP-ATTENDEE:guest@example.com\r\nEND:VEVENT'));
    try {
      await rejects(change, /Remove email attendees/);
      await rejects(remove, /Remove email attendees/);
      assert(writes.length === count);
    } finally { icsSent.pop(); }
  });
  const floating = 'FREQ=DAILY;UNTIL=20261228T100000';
  await check('#51 timed UNTIL requires UTC, all-day UNTIL remains date-only', async () => {
    for (const [rule, allDay] of [[floating + 'Z', false], ['FREQ=DAILY;UNTIL=20261228', true]]) {
      assert(normalizeRecurrence(rule) === rule);
      checkUntilType(rule, allDay);
    }
    await rejects(() => checkUntilType(floating, false), /UNTIL/);
  });
  await check('#51 normalizeRecurrence rejects a floating UNTIL', async () => {
    await rejects(() => normalizeRecurrence(floating), /UNTIL/);
  });
  for (const [name, client, id] of [['LOCAL', local, 'UID-1'], ['CLOUD', cloud, eventUrl]]) {
    for (const [operation, run] of [
      ['create', () => client.createEvent({ ...monthly, recurrence: floating })],
      ['update', () => client.updateEvent(id, { summary: 'New', recurrence: floating })]
    ]) {
      await check(`#51 ${name} ${operation} rejects a floating UNTIL before writing`, async () => {
        const before = scripts.length + icsSent.length + writes.length;
        await rejects(run, /UNTIL/);
        assert(scripts.length + icsSent.length + writes.length === before, 'unexpected script or DAV write');
      });
    }
  }
  await check('#51 an unrelated edit preserves an existing floating UNTIL', () => {
    const original = lastIcs().replace(monthly.recurrence, floating);
    assert(cloud.applyICalChanges(original, { summary: 'New' }).includes('RRULE:' + floating + '\r\n'));
  });
  for (const [name, action] of [['create', () => cloud.createEvent(monthly)], ['update', change], ['delete', remove]]) {
    await check(name + ' rejects HTTP 412 without retry', async () => {
      httpStatus = 412;
      const before = writes.length + icsSent.length;
      try {
        await rejects(action, /412/);
        assert(writes.length + icsSent.length === before + 1);
      } finally { httpStatus = 204; }
    });
  }
  for (const [name, action] of [['update', change], ['delete', remove]]) {
    await check(name + ' requires and sends a strong ETag', async () => {
      const before = writes.length;
      try {
        for (etag of [undefined, '', '*', 'W/"weekly-1"', 'weekly-1']) await rejects(action, /ETag/);
        assert(writes.length === before);
      } finally { etag = '"weekly-1"'; }
      assert((await action()).success && writes.at(-1).etag === etag);
      assert(writes.at(-1).url === eventUrl && writes.at(-1).method === (name === 'update' ? 'PUT' : 'DELETE'));
    });
  }

  console.log('\nCLOUD update-event (property merge)');

  const SERIES = [
    'BEGIN:VCALENDAR', 'VERSION:2.0',
    'BEGIN:VTIMEZONE', 'TZID:Europe/Madrid',
    'BEGIN:DAYLIGHT', 'DTSTART:19810329T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200', 'END:DAYLIGHT',
    'END:VTIMEZONE',
    'BEGIN:VEVENT', 'UID:series-1', 'DTSTAMP:20260101T090000Z',
    'DTSTART;TZID=Europe/Madrid:20260105T100000', 'DTEND;TZID=Europe/Madrid:20260105T110000',
    'SUMMARY:Weekly sync',
    'RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20271231T235959Z;WKST=MO;BYSETPOS=1,2,3,4,5,6,7,8,9,10,11,12,13,1',
    ' 4,15,16',
    'EXDATE;TZID=Europe/Madrid:20260112T100000',
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Reminder', 'TRIGGER:-PT10M', 'END:VALARM',
    'END:VEVENT',
    'BEGIN:VEVENT', 'UID:series-1', 'RECURRENCE-ID;TZID=Europe/Madrid:20260119T100000',
    'DTSTART;TZID=Europe/Madrid:20260119T120000', 'DTEND;TZID=Europe/Madrid:20260119T130000', 'SUMMARY:Moved sync',
    'END:VEVENT',
    'END:VCALENDAR'
  ].join('\r\n');

  // #50 protects exception slots. Use the same master without exceptions for schedule edits.
  const SIMPLE = SERIES.replace(/EXDATE[^\r]+\r\n/, '')
    .replace(/END:VEVENT\r\nBEGIN:VEVENT[\s\S]*?END:VEVENT/, 'END:VEVENT');

  const ALL_DAY = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:day-1', 'DTSTAMP:20260101T090000Z',
    'DTSTART;VALUE=DATE:20261225', 'DURATION:P1D', 'SUMMARY:Holiday', 'END:VEVENT', 'END:VCALENDAR'
  ].join('\r\n');

  await check('#61 deleting a series needs explicit confirmation, even with its URL', async () => {
    const before = writes.length;
    await rejects(() => cloud.deleteEvent(eventUrl), /deleteSeries/);
    await rejects(() => cloud.deleteEvent(eventUrl, { occurrence: '2022-03-07T09:00:00Z', deleteSeries: true }), /both/);
    await rejects(() => cloud.deleteEvent(eventUrl, { occurrence: '2022-03-08T09:00:00Z' }), /occurrence/);
    assert(writes.length === before);
  });

  await check('#61 move the weekly meeting, edit it again, then cancel just that slot', async () => {
    const series = SIMPLE.replace(/RRULE:FREQ=WEEKLY[\s\S]*?BEGIN:VALARM/, 'RRULE:FREQ=WEEKLY;COUNT=4\r\nBEGIN:VALARM');
    const list = data => cloud.eventsInWindow(data, eventUrl, new Date('2026-01-01'), new Date('2026-02-01')).sort((a, b) => a.start - b.start);
    const occurrence = list(series)[1].recurrenceId;
    assert(occurrence === '2026-01-12T10:00:00');
    icsSent.push(series);
    try {
      await cloud.updateEvent(eventUrl, { occurrence, start: '2026-01-15T10:00:00Z' });
      const moved = writes.at(-1).data;
      assert(list(moved).length === 4 && list(moved)[1].recurrenceId === occurrence);
      assert(list(moved)[1].start.toISOString() === '2026-01-15T10:00:00.000Z');
      assert(list(moved)[1].end - list(moved)[1].start === 3600000);
      assert(moved.includes('RECURRENCE-ID;TZID=Europe/Madrid:20260112T100000'));
      icsSent.push(moved);
      try {
        await cloud.updateEvent(eventUrl, { occurrence, location: 'Agenda' });
        assert(list(writes.at(-1).data)[1].location === 'Agenda');
        assert(list(writes.at(-1).data)[0].location !== 'Agenda');
        await cloud.deleteEvent(eventUrl, { occurrence });
        const cancelled = writes.at(-1);
        assert(cancelled.method === 'PUT' && cancelled.etag === etag);
        assert(cancelled.data.includes('EXDATE;TZID=Europe/Madrid:20260112T100000'));
        assert(!cancelled.data.includes('RECURRENCE-ID') && list(cancelled.data).length === 3);
      } finally { icsSent.pop(); }
    } finally { icsSent.pop(); }
  });

  await check('#61 a detached meeting preserves elapsed duration and the original end zone across DST', async () => {
    const weekly = SIMPLE.replace(/RRULE:FREQ=WEEKLY[\s\S]*?BEGIN:VALARM/, 'RRULE:FREQ=WEEKLY;COUNT=4\r\nBEGIN:VALARM')
      .replace('END:VTIMEZONE', 'BEGIN:STANDARD\r\nTZOFFSETFROM:+0200\r\nRRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU\r\nDTSTART:19961027T030000\r\nTZOFFSETTO:+0100\r\nEND:STANDARD\r\nEND:VTIMEZONE')
      .replace('20260105T100000', '20260322T013000');
    for (const [original, expected, utcStart] of [
      ['DTEND;TZID=Europe/Madrid:20260322T033000', 'DTEND;TZID=Europe/Madrid:20260329T043000'],
      ['DTEND:20260322T023000Z', 'DTEND:20260329T023000Z'],
      ['DTEND;TZID=Europe/Madrid:20260322T033000', 'DTEND;TZID=Europe/Madrid:20260329T043000', true]
    ]) {
      const series = weekly.replace('DTEND;TZID=Europe/Madrid:20260105T110000', original);
      icsSent.push(utcStart ? series.replace('DTSTART;TZID=Europe/Madrid:20260322T013000', 'DTSTART:20260322T003000Z') : series);
      try {
        const occurrence = utcStart ? '2026-03-29T00:30:00Z' : '2026-03-29T01:30:00';
        await cloud.updateEvent(eventUrl, { occurrence, summary: 'Weekly sync' });
        const edited = writes.at(-1).data;
        assert(edited.includes(expected), 'expected ' + expected);
        const copy = new ICAL.Component(ICAL.parse(edited)).getAllSubcomponents('vevent')[1];
        assert(new ICAL.Event(copy).duration.toSeconds() === 7200);
      } finally { icsSent.pop(); }
    }
  });

  await check('#61 all-day occurrences use DATE and cannot change the recurrence rule', async () => {
    icsSent.push(ALL_DAY.replace('END:VEVENT', 'RRULE:FREQ=YEARLY;COUNT=3\r\nEND:VEVENT'));
    const occurrence = '2027-12-25';
    try {
      await rejects(() => cloud.updateEvent(eventUrl, { occurrence, recurrence: '' }), /recurrence/);
      await cloud.updateEvent(eventUrl, { occurrence, summary: 'Holiday' });
      assert(writes.at(-1).data.includes('RECURRENCE-ID;VALUE=DATE:20271225'));
      await cloud.deleteEvent(eventUrl, { occurrence });
      assert(writes.at(-1).data.includes('EXDATE;VALUE=DATE:20271225'));
    } finally { icsSent.pop(); }
  });

  const { applyICalChanges } = cloud;
  const masterOf = ics => new ICAL.Component(ICAL.parse(ics)).getAllSubcomponents('vevent')
    .find(v => !v.hasProperty('recurrence-id'));

  await check('replaces a folded RRULE without leaving its continuation behind', () => {
    const out = applyICalChanges(SIMPLE, { recurrence: 'FREQ=MONTHLY;COUNT=12' });
    assert(out.includes('RRULE:FREQ=MONTHLY;COUNT=12'), 'rule not set');
    assert(!out.includes(' 4,15,16'), 'orphaned continuation line');
    assert(masterOf(out).getFirstPropertyValue('rrule').toString() === 'FREQ=MONTHLY;COUNT=12');
  });

  await check('empty recurrence removes the master RRULE, keeps the time zone rule', () => {
    const out = applyICalChanges(SIMPLE, { recurrence: '' });
    const comp = new ICAL.Component(ICAL.parse(out));
    const vevents = comp.getAllSubcomponents('vevent');
    assert(vevents.length === 1, 'override VEVENT kept: ' + vevents.length);
    assert(!vevents[0].hasProperty('rrule') && !vevents[0].hasProperty('exdate'), 'recurrence left behind');
    assert(out.includes('RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU'), 'VTIMEZONE rule removed');
    assert(vevents[0].getFirstSubcomponent('valarm'), 'alarm lost');
  });

  await check('start changes the event, not the VTIMEZONE DTSTART', () => {
    const out = applyICalChanges(SIMPLE, { start: '2026-02-02T09:00:00Z' });
    assert(out.includes('DTSTART:19810329T020000'), 'VTIMEZONE DTSTART rewritten');
    assert(out.includes('DTSTART;TZID=Europe/Madrid:20260202T'), 'event DTSTART not set');
  });

  await check('description goes on the event, not the VALARM, and before the VALARM', () => {
    const out = applyICalChanges(SERIES, { description: 'Agenda' });
    assert(out.includes('DESCRIPTION:Reminder'), 'alarm description changed');
    assert(out.indexOf('DESCRIPTION:Agenda') < out.indexOf('BEGIN:VALARM'), 'property after a sub-component');
    assert(masterOf(out).getFirstPropertyValue('description') === 'Agenda');
  });

  await check('summary changes leave overrides untouched', () => {
    const out = applyICalChanges(SERIES, { summary: 'Renamed' });
    assert(out.includes('SUMMARY:Moved sync'), 'override touched');
    assert(out.includes('RECURRENCE-ID'), 'override dropped');
  });

  await check('an all-day event stays all-day when only its dates change; DURATION gives way to DTEND', () => {
    const out = applyICalChanges(ALL_DAY, { start: '2027-01-01', end: '2027-01-01' });
    assert(out.includes('DTSTART;VALUE=DATE:20270101') && out.includes('DTEND;VALUE=DATE:20270102'), out);
    assert(!out.includes('DURATION'), 'DURATION and DTEND both present');
    new ICAL.Event(masterOf(out));
  });

  await check('switching allDay in cloud mode needs start and end', async () => {
    await rejects(() => applyICalChanges(ALL_DAY, { allDay: false }), /start and end/);
    const out = applyICalChanges(ALL_DAY, { allDay: false, start: '2027-01-01T10:00:00Z', end: '2027-01-01T11:00:00Z' });
    assert(out.includes('DTSTART:20270101T100000Z') && out.includes('DTEND:20270101T110000Z'), out);
  });

  await check('a folded DTSTART;VALUE=DATE is still recognized as all-day', () => {
    const folded = ALL_DAY.replace('DTSTART;VALUE=DATE:20261225', 'DTSTART;\r\n VALUE=DATE:20261225');
    const out = applyICalChanges(folded, { end: '2026-12-28' });
    assert(out.includes('DTEND;VALUE=DATE:20261228'), out);
  });

  await check('moving only the start of an all-day event keeps its length', () => {
    const ics = ALL_DAY.replace('DURATION:P1D', 'DTEND;VALUE=DATE:20261227');
    const out = applyICalChanges(ics, { start: '2026-12-30' });
    assert(out.includes('DTSTART;VALUE=DATE:20261230') && out.includes('DTEND;VALUE=DATE:20270101'), out);
  });

  await check('switching allDay on a series with exceptions and changing or removing the rule are refused', async () => {
    const args = { allDay: true, start: '2026-01-05', end: '2026-01-05' };
    await rejects(() => applyICalChanges(SERIES, args), /exceptions/);
    await rejects(() => applyICalChanges(SERIES, { ...args, recurrence: '' }), /exceptions/);
    await rejects(() => applyICalChanges(SERIES, { recurrence: '' }), /exceptions/);
    await rejects(() => applyICalChanges(SERIES, { recurrence: 'FREQ=WEEKLY;BYDAY=TU' }), /exceptions/);
    const out = applyICalChanges(SIMPLE, { ...args, recurrence: '' });
    assert(out.includes('DTSTART;VALUE=DATE:20260105') && !masterOf(out).hasProperty('rrule'), out);
  });

  await check('a new rule must match the event type', async () => {
    await rejects(() => applyICalChanges(ALL_DAY, { recurrence: 'FREQ=YEARLY;UNTIL=20301231T235959Z' }), /UNTIL as a date/);
    assert(applyICalChanges(ALL_DAY, { recurrence: 'FREQ=YEARLY;UNTIL=20301231' }).includes('RRULE:FREQ=YEARLY;UNTIL=20301231'));
  });

  await check('parseEvent reads the master even when an override comes first', () => {
    const lines = SERIES.split('\r\n');
    const masterStart = lines.indexOf('BEGIN:VEVENT');
    const overrideStart = lines.lastIndexOf('BEGIN:VEVENT');
    const master = lines.slice(masterStart, overrideStart);
    const override = lines.slice(overrideStart, lines.length - 1);
    const reordered = [...lines.slice(0, masterStart), ...override, ...master, 'END:VCALENDAR'].join('\r\n');
    const ev = cloud.parseEvent(reordered, 'u');
    assert(ev.summary === 'Weekly sync' && /^FREQ=WEEKLY/.test(ev.recurrence), JSON.stringify(ev));
  });

  await check('parseEvent reports the recurrence', () => {
    const ev = cloud.parseEvent(SERIES, 'https://caldav.example/cal/1.ics');
    assert(/^FREQ=WEEKLY;BYDAY=MO/.test(ev.recurrence), 'got ' + ev.recurrence);
    assert(cloud.parseEvent(ALL_DAY, 'u').recurrence === null);
  });

  console.log('\nHandlers');

  const originalMode = mode.getMode();
  mode.setMode('cloud');

  await check('#73 CLOUD list-calendars identifies valid event destinations without hiding reminders', async () => {
    davCalendars = [REMINDERS, HOME, WORK, TEST_CALENDAR];
    try {
      const result = await tool('list-calendars').handler({});
      const items = result.structuredContent.items;
      assert(items.length === 4 && items[0].ref === REMINDERS.url);
      assert(items[0].supportsEvents === false && !items[0].writable);
      assert(items.slice(1).every(c => c.supportsEvents === true));
      assert(result.content[0].text.includes('Reminders (no events)'));
    } finally { davCalendars = [TEST_CALENDAR]; }
  });

  await check('#54 CLOUD create and update use Chicago time on a host in another zone', async () => {
    const result = await tool('create-event').handler({
      summary: '#54', start: '2026-12-20T10:00:00', end: '2026-12-20T11:00'
    });
    const text = result.content[0].text;
    assert(!result.isError && /10:00\s*AM/.test(text), text);
    assert(lastIcs().includes('DTSTART:20261220T160000Z'), 'wrong start');
    assert(lastIcs().includes('DTEND:20261220T170000Z'), 'wrong end');
    const moved = applyICalChanges(lastIcs(), { start: '2027-02-11T10:00:00' });
    assert(moved.includes('DTSTART:20270211T160000Z'), 'wrong updated start');
    assert(moved.includes('DTEND:20270211T170000Z'), 'lost duration');
    const resized = applyICalChanges(moved, { end: '2027-02-11T12:00:00' });
    assert(resized.includes('DTEND:20270211T180000Z'), 'wrong updated end');
  });

  await check('#54 CLOUD uses the offset on the requested date and respects explicit offsets', () => {
    assert(parseLocalEventDate('2026-12-20T10:00:00').toISOString() === '2026-12-20T18:00:00.000Z');
    assert(parseEventDate('2026-12-20').toISOString() === '2026-12-20T06:00:00.000Z');
    assert(parseEventDate('2026-07-20 10:00:00.123').toISOString() === '2026-07-20T15:00:00.123Z');
    assert(parseEventDate('2026-12-20T10:00:00Z').toISOString() === '2026-12-20T10:00:00.000Z');
    assert(parseEventDate('2026-11-01T01:30-05:00').toISOString() === '2026-11-01T06:30:00.000Z');
    assert(parseEventDate('2026-11-01T01:30-06:00').toISOString() === '2026-11-01T07:30:00.000Z');
  });

  await check('#54 CLOUD asks for offsets at missing or repeated hours before writing', async () => {
    const before = icsSent.length;
    for (const start of ['2026-03-08T02:30', '2026-11-01T01:30']) {
      await rejects(() => cloud.createEvent({ summary: '#54', start, end: start }), /offset/);
    }
    assert(icsSent.length === before);
  });

  await check('#62 CLOUD reads attendees, responses, organizer, links, alarms and exceptions', async () => {
    const data = SERIES.replace('SUMMARY:Weekly sync', [
      'SUMMARY:Weekly sync', 'ORGANIZER;CN=Organizer:mailto:owner@example.com',
      'ATTENDEE;PARTSTAT=ACCEPTED;CN=Attendee:mailto:guest@example.com', 'URL:https://caldav.example/cal/'
    ].join('\r\n'));
    icsSent.push(data);
    try {
      const result = await tool('read-event').handler({ eventUrl });
      const { event } = z.object(tool('read-event').outputSchema).parse(result.structuredContent);
      assert(event.organizer.name === 'Organizer' && event.attendees[0].response === 'ACCEPTED');
      assert(event.url === 'https://caldav.example/cal/' && event.ref === eventUrl);
      assert(event.alarms[0].trigger === '-PT10M');
      assert(event.skippedDates[0] === '2026-01-12T10:00:00');
      assert(event.changedOccurrences[0].recurrenceId === '2026-01-19T10:00:00');
    } finally { icsSent.pop(); }
  });

  await check('#62 CLOUD query filters by title, location or notes before pagination', async () => {
    const args = { start: '2026-01-01T00:00:00Z', end: '2026-02-01T00:00:00Z', count: 1 };
    const series = SIMPLE.replace(/RRULE:FREQ=WEEKLY[\s\S]*?BEGIN:VALARM/, 'RRULE:FREQ=WEEKLY;COUNT=4\r\nLOCATION:Office\r\nDESCRIPTION:Dentist\r\nBEGIN:VALARM');
    icsSent.push(series);
    try {
      for (const query of ['WEEKLY', 'office', 'dentist']) {
        const page = await tool('list-events').handler({ ...args, query });
        assert(page.structuredContent.hasMore && page.structuredContent.total === 1);
      }
      const none = await tool('list-events').handler({ ...args, query: 'Holiday' });
      assert(none.structuredContent.total === 0);
    } finally { icsSent.pop(); }
  });

  await check('#62 CLOUD alert, busy/free and status round-trip, omission and clearing', async () => {
    const options = { ...monthly, alertMinutes: [0, 15], showAs: 'free', status: 'tentative' };
    const created = await tool('create-event').handler(options);
    assert(!created.isError);
    const original = lastIcs();
    assert(original.includes('TRANSP:TRANSPARENT') && original.includes('STATUS:TENTATIVE'));
    assert(veventOf(original).getAllSubcomponents('valarm').length === 2);
    assert(applyICalChanges(original, { location: 'Office' }).includes('TRIGGER:-PT15M'));
    const updated = await tool('update-event').handler({ eventUrl, alertMinutes: 10, showAs: 'busy', status: 'confirmed' });
    assert(!updated.isError);
    const next = writes.at(-1).data;
    assert(next.includes('TRANSP:OPAQUE') && next.includes('STATUS:CONFIRMED'));
    assert(veventOf(next).getAllSubcomponents('valarm').length === 1 && next.includes('TRIGGER:-PT10M'));
    const cleared = applyICalChanges(next, { alertMinutes: [], status: 'cancelled' });
    assert(!cleared.includes('VALARM') && cleared.includes('STATUS:CANCELLED'));
    assert(!schemaFor('create-event').safeParse({ ...options, alertMinutes: -1 }).success);
    assert(!schemaFor('update-event').safeParse({ eventUrl, status: 'unknown' }).success);
  });

  mode.setMode('local');

  await check('#62 reject CLOUD-only options before LOCAL reads and writes', async () => {
    const before = scripts.length;
    assert((await tool('read-event').handler({ eventUrl })).isError);
    assert((await tool('list-events').handler({ query: 'dentist' })).isError);
    assert((await tool('create-event').handler({ ...monthly, alertMinutes: 0 })).isError);
    assert((await tool('update-event').handler({ eventUrl, summary: 'Weekly', showAs: 'free' })).isError);
    assert(scripts.length === before);
  });

  await check('#61 LOCAL cannot silently apply a single-occurrence request to a series', async () => {
    const before = scripts.length;
    const args = { eventUrl: 'weekly-1', occurrence: '2026-01-12T10:00:00' };
    assert((await tool('update-event').handler({ ...args, summary: 'Weekly sync' })).isError);
    assert((await tool('delete-event').handler(args)).isError);
    assert(scripts.length === before);
  });

  await check('create-event rejects a bad rule with a tool error, before any script', async () => {
    const before = scripts.length;
    const r = await tool('create-event').handler({ summary: 'x', start: '2026-12-25', end: '2026-12-25', recurrence: 'FREQ=SOMETIMES' });
    assert(r.isError === true, 'not an error');
    assert(/Invalid recurrence/.test(r.content[0].text), r.content[0].text);
    assert(scripts.length === before, 'osascript ran');
  });

  await check('create-event reports the all-day day and the rule', async () => {
    const r = await tool('create-event').handler({ summary: 'Holiday', start: '2026-12-25', end: '2026-12-25', allDay: true, recurrence: 'freq=yearly', calendarName: 'Home' });
    assert(!r.isError, r.content[0].text);
    assert(/All day: 2026-12-25/.test(r.content[0].text) && /Repeats: FREQ=YEARLY/.test(r.content[0].text), r.content[0].text);
  });

  await check('update-event says when the recurrence was removed', async () => {
    const r = await tool('update-event').handler({ eventUrl: 'UID-1', recurrence: '' });
    assert(!r.isError && /recurrence: removed/.test(r.content[0].text), r.content[0].text);
  });

  await check('COUNT=12 is still a recurrence after a refused clear', async () => {
    clearReply = 'failed:FREQ=MONTHLY;COUNT=12';
    try {
      const r = await tool('update-event').handler({ eventUrl: 'weekly-1', recurrence: '' });
      assert(r.isError && /COUNT=12/.test(r.content[0].text), r.content[0].text);
      assert(!lastScript().includes('COUNT=1'));
    } finally { clearReply = 'cleared:empty'; }
  });

  await check('update-event and delete-event surface Calendar.app refusals as errors', async () => {
    clearReply = 'failed:FREQ=YEARLY';
    deleteReply = 'failed:recurring';
    try {
      const u = await tool('update-event').handler({ eventUrl: 'UID-1', recurrence: '' });
      assert(u.isError === true && /kept the recurrence/.test(u.content[0].text), u.content[0].text);
      const d = await tool('delete-event').handler({ eventUrl: 'UID-1' });
      assert(d.isError === true && /did not delete/.test(d.content[0].text), d.content[0].text);
    } finally { clearReply = 'cleared:empty'; deleteReply = 'deleted:direct'; }
  });

  await check('update-event and delete-event report a missing event as an error', async () => {
    appleScriptResult = 'not found';
    try {
      const u = await tool('update-event').handler({ eventUrl: 'NOPE', recurrence: '' });
      assert(u.isError === true && /not found/i.test(u.content[0].text), 'update: ' + u.content[0].text);
      const d = await tool('delete-event').handler({ eventUrl: 'NOPE' });
      assert(d.isError === true && /not found/i.test(d.content[0].text), 'delete: ' + d.content[0].text);
    } finally {
      appleScriptResult = 'UID-1';
    }
  });

  await check('create-event confirms a multi-day all-day event by its last day', async () => {
    const r = await tool('create-event').handler({ summary: 'Trip', start: '2026-12-25', end: '2026-12-28', allDay: true });
    assert(/All day: 2026-12-25 to 2026-12-27/.test(r.content[0].text), r.content[0].text);
  });

  await check('list-events shows the rule and the all-day day, and returns both as data', async () => {
    listedEvents = [
      { id: 'W', summary: 'Weekly', startDate: new Date(Date.now() + 86400000).toISOString(), endDate: null, location: '', calendar: 'Home', allDay: false, recurrence: 'FREQ=WEEKLY;BYDAY=MO' },
      { id: 'H', summary: 'Holiday', startDate: new Date(2099, 11, 25).toISOString(), endDate: null, location: '', calendar: 'Home', allDay: true, recurrence: 'RRULE:FREQ=YEARLY' }
    ];
    const r = await tool('list-events').handler({ count: 10, daysAhead: 365 });
    const text = r.content[0].text;
    assert(/Repeats: FREQ=WEEKLY;BYDAY=MO/.test(text) && /All day: 2099-12-25/.test(text), text);
    const items = r.structuredContent.items;
    assert(items.find(e => e.ref === 'H').isAllDay === true && items.find(e => e.ref === 'H').recurrence === 'FREQ=YEARLY', 'prefix not stripped');
    assert(items.find(e => e.ref === 'W').isAllDay === false);
  });

  mode.setMode(originalMode);

  console.log('\n' + '='.repeat(56));
  console.log(fail === 0 ? 'ALL PASS (' + pass + ')' : 'PASS ' + pass + '  FAIL ' + fail);
  process.exit(fail === 0 ? 0 : 1);
})();
