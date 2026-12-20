const test = require('node:test');
const assert = require('node:assert/strict');
const ICAL = require('ical.js');
const auth = require('../auth');
const mail = require('../email/imap-client');
const smtp = require('../calendar/itip-send');
const { inspect, respond } = require('../calendar/itip-reply');

// Single #62 regression event as a UTC invitation, with the same private alarm.
const host = 'owner@example.com';
const guest = 'guest@example.com';
const request = [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//iCloud MCP//EN', 'METHOD:REQUEST', 'BEGIN:VEVENT',
  'UID:series-1', 'DTSTAMP:20260101T090000Z', 'DTSTART:20260105T090000Z',
  'DTEND:20260105T100000Z', 'SUMMARY:Weekly sync', 'SEQUENCE:2',
  'ORGANIZER;CN=Organizer:mailto:' + host, 'ATTENDEE;RSVP=TRUE:mailto:' + guest,
  'URL:https://caldav.example/cal/', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Reminder',
  'TRIGGER:-PT10M', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR', ''
].join('\r\n');

function fixture(t) {
  const msg = {
    from: { value: [{ address: host }] }, to: { value: [{ address: guest }] },
    attachments: [{ contentType: 'text/calendar', content: Buffer.from(request) }]
  };
  t.mock.method(auth, 'getCredentials', () => ({ email: guest }));
  t.mock.method(mail, 'readParsedEmail', async (uid, folder) => {
    assert.equal(uid, 1);
    assert.equal(folder, 'inbox');
    return msg;
  });
  t.mock.method(smtp, 'send', async () => ({ submitted: true, notificationDelivery: 'unverified' }));
  return msg;
}

test('preview and confirm read the same Inbox REQUEST and send a minimal REPLY', async t => {
  fixture(t);
  const preview = await inspect({ messageUid: 1 });
  assert.equal(preview.organizerEmail, host);
  assert.equal(preview.attendeeEmail, guest);
  assert.equal(preview.start, '2026-01-05T09:00:00.000Z');
  assert.equal(smtp.send.mock.callCount(), 0);
  for (const response of ['accepted', 'declined', 'tentative']) {
    const result = await respond({ ...preview, response, confirmScheduling: true });
    assert.equal(result.calendarUpdated, false);
    const [{ to, method, content, sequence }] = smtp.send.mock.calls.at(-1).arguments;
    assert.equal(to, host);
    assert.equal(method, 'REPLY');
    assert.equal(sequence, 2);
    assert.doesNotMatch(content, /VALARM|URL:|DESCRIPTION:|CN=|RSVP=/);
    const cal = new ICAL.Component(ICAL.parse(content));
    assert.equal(cal.getFirstPropertyValue('method'), 'REPLY');
    const event = new ICAL.Event(cal.getFirstSubcomponent('vevent'));
    assert.equal(event.uid, preview.uid);
    assert.equal(event.attendees[0].getParameter('partstat'), response.toUpperCase());
    assert.equal(event.endDate.toJSDate().toISOString(), preview.end);
  }
  assert.equal(mail.readParsedEmail.mock.callCount(), 4);
});

test('re-read prevents stale, unconfirmed, and misdirected replies', async t => {
  const msg = fixture(t);
  const args = { ...await inspect({ messageUid: 1 }), response: 'accepted', confirmScheduling: true };
  for (const change of [{ confirmScheduling: false }, { response: 'x' }, { requestToken: '' },
    { organizerEmail: guest }, { attendeeEmail: host }]) {
    await assert.rejects(respond({ ...args, ...change }));
  }
  msg.attachments[0].content = Buffer.from(request.replace('SEQUENCE:2', 'SEQUENCE:3'));
  await assert.rejects(respond(args));
  assert.equal(smtp.send.mock.callCount(), 0);
});

test('reject ambiguous MIME, sender mismatches, and invalid invitation components', async t => {
  const msg = fixture(t);
  const preview = () => inspect({ messageUid: 1 });
  await assert.rejects(inspect({ messageUid: 0 }));
  msg.from.value[0].address = guest;
  await assert.rejects(preview());
  msg.from.value[0].address = host;
  msg.attachments.push(msg.attachments[0]);
  await assert.rejects(preview());
  msg.attachments.pop();
  for (const change of ['STATUS:CANCELLED', 'RRULE:FREQ=WEEKLY', 'UID:other', 'ATTENDEE:mailto:' + host,
    'RECURRENCE-ID:20260105T090000Z', 'SEQUENCE:-1', 'DTSTART:20260101T080000Z']) {
    msg.attachments[0].content = Buffer.from(request.replace('SUMMARY:', change + '\r\nSUMMARY:'));
    await assert.rejects(preview());
  }
  for (const change of [request.replace('REQUEST', 'CANCEL'), request.replace(guest, host),
    request.replace(host, guest), request.replace('CN=Organizer', 'SENT-BY="mailto:' + guest + '"')]) {
    msg.attachments[0].content = Buffer.from(change);
    await assert.rejects(preview());
  }
  assert.equal(smtp.send.mock.callCount(), 0);
});
