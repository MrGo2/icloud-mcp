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

test('#44 list the weekly Madrid meeting across the DST boundary', () => {
  const data = calendar('UID:weekly-1', 'DTSTAMP:20220301T000000Z',
    'DTSTART;TZID=Europe/Madrid:20220307T100000', 'DTEND;TZID=Europe/Madrid:20220307T110000',
    'RRULE:FREQ=WEEKLY', 'SUMMARY:Weekly sync');
  const events = eventsInWindow(data, 'weekly-1.ics', new Date('2026-03-23'), new Date('2026-04-06'));
  assert.ok(events.every(e => e.isRecurring));
  assert.deepEqual(events.map(e => e.start.toISOString()),
    ['2026-03-23T09:00:00.000Z', '2026-03-30T08:00:00.000Z']);

  // The skipped and individually rescheduled occurrences described in #44.
  const changed = data.replace('END:VEVENT', [
    'EXDATE;TZID=Europe/Madrid:20260323T100000', 'END:VEVENT',
    'BEGIN:VEVENT', 'UID:weekly-1', 'RECURRENCE-ID;TZID=Europe/Madrid:20260330T100000',
    'DTSTART;TZID=Europe/Madrid:20260330T110000', 'DTEND;TZID=Europe/Madrid:20260330T120000',
    'SUMMARY:Weekly sync', 'END:VEVENT'
  ].join('\r\n'));
  const moved = eventsInWindow(changed, 'weekly-1.ics', new Date('2026-03-23'), new Date('2026-04-06'));
  assert.deepEqual(moved.map(e => e.start.toISOString()), ['2026-03-30T09:00:00.000Z']);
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
