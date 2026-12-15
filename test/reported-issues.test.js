// Public reproductions from MrGo2/icloud-mcp issues #44, #46, #48 and #49.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { applyICalChanges, parseEvent, eventsInWindow } = require('../calendar/caldav-client');
const { parseMessageChunks } = require('../email/imap-client');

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

test('#46 move a timed event without rewriting DAYLIGHT or leaving folded text', () => {
  const data = calendar('UID:event-1', 'DTSTAMP:20270101T000000Z',
    'DTSTART;TZID=Europe/Madrid:20270210T100000', 'DTEND;TZID=Europe/Madrid:20270210T110000',
    'SUMMARY:Review', 'DESCRIPTION:A long description that the server folds across more than one line of the',
    ' file\\, second half.');
  const out = applyICalChanges(data, {start: '2027-02-11T12:30:00+01:00', description: 'Short'});
  assert.ok(out.includes(zone));
  assert.ok(out.includes('DTSTART;TZID=Europe/Madrid:20270211T123000'));
  const event = parseEvent(out);
  assert.equal(event.description, 'Short');
  assert.equal(event.start.toISOString(), '2027-02-11T11:30:00.000Z');
  assert.equal(event.end - event.start, 3600000);
});

test('#46 move a holiday without changing its type or length', () => {
  const out = applyICalChanges(calendar('UID:event-2', 'DTSTART;VALUE=DATE:20270301',
    'DTEND;VALUE=DATE:20270302', 'SUMMARY:Holiday'), {start: '2027-03-08'});
  assert.ok(out.includes('DTSTART;VALUE=DATE:20270308'));
  assert.ok(out.includes('DTEND;VALUE=DATE:20270309'));
});

test('#46 a Madrid host shows the March 8 holiday throughout March 8 in Chicago', () => {
  const holiday = applyICalChanges(calendar('UID:event-2', 'DTSTART;VALUE=DATE:20270301',
    'DTEND;VALUE=DATE:20270302', 'SUMMARY:Holiday'), { start: '2027-03-08' });
  const output = execFileSync(process.execPath, ['-e', `
    const cloud = require('./calendar/caldav-client');
    const { handleListEvents } = require('./calendar');
    const holiday = JSON.parse(process.argv[1]);
    function list(from, until) {
      return cloud.eventsInWindow(holiday, 'holiday.ics', new Date(from), new Date(until));
    }
    cloud.listEvents = async () => list('2027-03-09T05:00Z', '2027-03-09T06:00Z');
    handleListEvents({}).then(result => console.log(JSON.stringify({
      text: result.content[0].text,
      count: result.structuredContent.total,
      start: result.structuredContent.items[0]?.start,
      end: result.structuredContent.items[0]?.end,
      before: list('2027-03-08T05:00Z', '2027-03-08T06:00Z').length
    })));
  `, JSON.stringify(holiday)], {
    cwd: require('node:path').join(__dirname, '..'),
    env: { TZ: 'Europe/Madrid', ICLOUD_TIMEZONE: 'America/Chicago', ICLOUD_LOCALE: 'en-US', USE_LOCAL_MODE: 'false' }
  });
  const result = JSON.parse(output);
  assert.match(result.text, /All day: 03\/08\/2027/);
  assert.equal(result.count, 1);
  assert.equal(result.start, '2027-03-08T00:00:00.000Z');
  assert.equal(result.end, '2027-03-09T00:00:00.000Z');
  assert.equal(result.before, 0);
});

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

function marchEvents(data) {
  return eventsInWindow(data, 'weekly-1.ics', new Date('2026-03-23'), new Date('2026-04-06'));
}

test('#50 include earlier THISANDFUTURE meetings before the original slot', () => {
  const { changed } = weeklyMeeting();
  const earlier = changed.replace('RECURRENCE-ID;', 'RECURRENCE-ID;RANGE=THISANDFUTURE;')
    .replace('20260330T110000', '20260330T090000').replace('20260330T120000', '20260330T100000');
  const events = eventsInWindow(earlier, 'weekly-1.ics',
    new Date('2026-04-06T06:00Z'), new Date('2026-04-06T07:30Z'));
  assert.deepEqual(events.map(e => e.start.toISOString()), ['2026-04-06T07:00:00.000Z']);
});

test('#50 seek past 100000 historical slots without losing interval alignment', () => {
  const { data } = weeklyMeeting();
  const events = eventsInWindow(data.replace('FREQ=WEEKLY', 'FREQ=MINUTELY;INTERVAL=10'),
    'weekly-1.ics', new Date('2026-03-30T08:03Z'), new Date('2026-03-30T08:14Z'));
  assert.equal(events.length, 7);
  assert.equal(events[0].start.toISOString(), '2026-03-30T07:10:00.000Z');
  assert.equal(events[6].start.toISOString(), '2026-03-30T08:10:00.000Z');
  const expired = data.replace('FREQ=WEEKLY', 'FREQ=MINUTELY;INTERVAL=10;COUNT=100001');
  assert.deepEqual(marchEvents(expired), []);
});

test('#44 list the weekly Madrid meeting across the DST boundary', () => {
  const { data, changed } = weeklyMeeting();
  const events = marchEvents(data);
  assert.ok(events.every(e => e.isRecurring));
  assert.deepEqual(events.map(e => e.start.toISOString()),
    ['2026-03-23T09:00:00.000Z', '2026-03-30T08:00:00.000Z']);
  const moved = marchEvents(changed);
  assert.deepEqual(moved.map(e => e.start.toISOString()), ['2026-03-30T09:00:00.000Z']);
});

test('#44 hide cancelled occurrences and cancelled series including overrides', () => {
  const { changed } = weeklyMeeting();
  const cancelled = changed.replace('RECURRENCE-ID', 'STATUS:CANCELLED\r\nRECURRENCE-ID');
  assert.deepEqual(marchEvents(cancelled), []);
  const series = changed.replace('SUMMARY:', 'STATUS:CANCELLED\r\nSUMMARY:');
  assert.equal(parseEvent(series).status, 'CANCELLED');
  assert.deepEqual(marchEvents(series), []);
});

test('#44/#46 reject ambiguous schedule edits but allow master text changes', () => {
  const { changed } = weeklyMeeting();
  for (const series of [changed, changed.replace(/^EXDATE.*\r\n/m, ''),
    changed.slice(0, changed.lastIndexOf('BEGIN:VEVENT')) + 'END:VCALENDAR']) {
    assert.throws(() => applyICalChanges(series, { start: '2022-03-07T11:00:00+01:00' }), /exceptions/i);
    assert.throws(() => applyICalChanges(series, { end: '2022-03-07T12:00:00+01:00' }), /exceptions/i);
  }
  const edited = applyICalChanges(changed, { summary: 'Review' });
  assert.equal(parseEvent(edited).summary, 'Review');
  assert.deepEqual(marchEvents(edited).map(e => e.summary), ['Weekly sync']);
});

test('#48 preserve split UTF-8 and 8-bit Latin-1 bodies', async () => {
  const header = charset => Buffer.from('MIME-Version: 1.0\r\nContent-Type: text/plain; charset=' +
    charset + '\r\nContent-Transfer-Encoding: 8bit\r\n\r\n');
  const body = Buffer.from('Zoë says hello\r\n');
  const cut = body.indexOf(0xc3) + 1;
  const utf = await parseMessageChunks([header('utf-8'), body.subarray(0, cut), body.subarray(cut)]);
  const latin = await parseMessageChunks([header('iso-8859-1'), Buffer.from('café\r\n', 'latin1')]);
  assert.equal(utf.text.trim(), 'Zoë says hello');
  assert.equal(latin.text.trim(), 'café');
});

test('#49 Chicago local defaults and explicit Madrid overrides', () => {
  function settings(timeZone, locale) {
    return JSON.parse(execFileSync(process.execPath, ['-e', 'console.log(JSON.stringify(require("./config").DEFAULTS))'],
      {cwd: require('node:path').join(__dirname, '..'), env: {TZ: 'America/Chicago', LANG: 'en_US.UTF-8',
        ICLOUD_TIMEZONE: timeZone, ICLOUD_LOCALE: locale}}));
  }
  const chicago = settings('', '');
  assert.equal(chicago.TIMEZONE, 'America/Chicago');
  assert.equal(chicago.DATE_FORMAT, 'en-US');
  const madrid = settings('Europe/Madrid', 'es-ES');
  assert.equal(madrid.TIMEZONE, 'Europe/Madrid');
  assert.equal(madrid.DATE_FORMAT, 'es-ES');
});

test('#54 offsetless event times are read in ICLOUD_TIMEZONE', () => {
  const result = JSON.parse(execFileSync(process.execPath, ['-e', `
    const { parseEventDate } = require('./calendar/recurrence');
    const { applyICalChanges } = require('./calendar/caldav-client');
    const { formatDate } = require('./utils/date-utils');
    const winter = parseEventDate('2026-12-20T10:00:00');
    const summer = parseEventDate('2026-07-20T10:00:00');
    const explicit = parseEventDate('2026-12-20T10:00:00Z');
    const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:tz-1',
      'DTSTAMP:20261201T000000Z', 'DTSTART:20261220T100000Z', 'DTEND:20261220T110000Z',
      'SUMMARY:Test', 'END:VEVENT', 'END:VCALENDAR'].join('\\r\\n');
    const updated = applyICalChanges(ics, { start: '2026-12-20T10:00:00' });
    console.log(JSON.stringify({
      winter: winter.toISOString(), summer: summer.toISOString(),
      explicit: explicit.toISOString(), shown: formatDate(winter),
      startLine: updated.split('\\r\\n').find(line => line.startsWith('DTSTART:'))
    }));
  `], { cwd: require('node:path').join(__dirname, '..'),
    env: { ...process.env, TZ: 'UTC', ICLOUD_TIMEZONE: 'America/Chicago', ICLOUD_LOCALE: 'en-US', USE_LOCAL_MODE: 'false' } }));
  assert.equal(result.winter, '2026-12-20T16:00:00.000Z');
  assert.equal(result.summer, '2026-07-20T15:00:00.000Z');
  assert.equal(result.explicit, '2026-12-20T10:00:00.000Z');
  assert.match(result.shown, /12\/20\/2026, 10:00\sAM/);
  assert.equal(result.startLine, 'DTSTART:20261220T160000Z');
});

// Opt in only on a Mac with a populated Reminders database and Automation access.
test('#28 read real pending reminders in due-date order', {
  skip: process.env.ICLOUD_TEST_REMINDERS !== 'true',
  timeout: 65000
}, async () => {
  const { listReminders } = require('../reminders/local-client');
  const results = await listReminders(null, false, 50);
  assert.ok(results.length > 0 && results.length <= 50);
  let previous = -Infinity;
  for (const reminder of results) {
    assert.equal(reminder.completed, false);
    const due = reminder.dueDate ? Date.parse(reminder.dueDate) : Infinity;
    assert.ok(due >= previous);
    previous = due;
  }
});
