const test = require('node:test');
const assert = require('node:assert/strict');
const ICAL = require('ical.js');
const dav = require('../calendar/dav-access');
const mode = require('../mode');
const { tools } = require('../calendar/invitations');

const run = (name, args) => tools.find(t => t.name === name).handler(args);
const calendar = { url: 'https://caldav.example/cal/', components: ['VEVENT'] };
const principalUrl = 'https://caldav.example/principal/';
const eventUrl = calendar.url + 'weekly-1.ics';
const etag = '"v1"';
const owner = 'owner@example.com';
const guest = 'guest@example.com';
const extra = 'someone@example.com';
const change = { eventUrl, etag, confirmScheduling: true };
const add = { ...change, attendees: [extra] };
const respond = { ...change, attendeeEmail: guest, response: 'tentative' };
const range = { start: '2026-01-01T00:00:00Z', end: '2026-02-01T00:00:00Z' };

// Reuse the #62 Calendar regression fields and alarm, with a single event.
const organizer = 'ORGANIZER;CN=Organizer:mailto:' + owner;
const attendee = 'ATTENDEE;PARTSTAT=ACCEPTED;CN=Attendee:mailto:' + guest;
const data = [
  'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//iCloud MCP//EN', 'BEGIN:VEVENT',
  'UID:series-1', 'DTSTAMP:20260101T090000Z', 'DTSTART;TZID=Europe/Madrid:20260105T100000',
  'DTEND;TZID=Europe/Madrid:20260105T110000', 'SUMMARY:Weekly sync', organizer, attendee,
  'URL:https://caldav.example/cal/', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Reminder',
  'TRIGGER:-PT10M', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR', ''
].join('\r\n');

function fixture(t) {
  const state = { resource: { url: eventUrl, calendar, etag, data }, puts: [], self: owner,
    features: '1, calendar-access, calendar-auto-schedule', owner: '/principal/', http: 204,
    xml: text => text };
  t.mock.method(mode, 'isLocalMode', () => false);
  t.mock.method(dav, 'connect', async () => ({
    calendars: [calendar], principalUrl,
    async query(cal, start, end) {
      assert.equal(cal, calendar);
      assert.deepEqual([start, end], [new Date(range.start), new Date(range.end)]);
      return [state.resource];
    },
    async event(url) {
      assert.equal(url, eventUrl);
      return state.resource;
    },
    async request(url, options) {
      if (options.method === 'OPTIONS') {
        assert.equal(url, calendar.url);
        return new Response(null, { headers: { DAV: state.features } });
      }
      if (options.method === 'PROPFIND') {
        assert.equal(options.headers.Depth, '0');
        const isPrincipal = url === principalUrl;
        const prop = isPrincipal ? 'c:calendar-user-address-set' : 'd:owner';
        assert.ok(options.body.includes(prop));
        const href = isPrincipal ? 'mailto:' + state.self : state.owner;
        const xml = '<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">' +
          '<d:response><d:href>' + new URL(url).pathname + '</d:href><d:propstat><d:prop><' + prop +
          '><d:href xmlns:d="DAV:" preferred="1">' + href + '</d:href></' + prop + '></d:prop><d:status>HTTP/1.1 200 OK</d:status>' +
          '</d:propstat></d:response></d:multistatus>';
        return new Response(state.xml(xml), { status: 207 });
      }
      assert.equal(url, eventUrl);
      assert.equal(options.method, 'PUT');
      state.puts.push(options);
      if (state.persist) state.resource = { ...state.resource, data: options.body, etag: '"v2"' };
      return new Response(null, { status: state.http });
    }
  }));
  return state;
}

function saved(state) {
  assert.equal(state.puts.length, 1);
  const { headers, body } = state.puts[0];
  assert.equal(headers['If-Match'], etag);
  assert.match(body, /DESCRIPTION:Reminder/);
  assert.match(body, /DTSTART;TZID=Europe\/Madrid:20260105T100000/);
  return new ICAL.Component(ICAL.parse(body)).getFirstSubcomponent('vevent');
}

test('attendee status exposes the exact version and recorded participation', async t => {
  fixture(t);
  const status = JSON.parse((await run('get-attendee-status', { eventUrl })).content[0].text);
  assert.equal(status.etag, etag);
  assert.equal(status.attendees[0].response, 'ACCEPTED');
  assert.equal(status.organizer.address, 'mailto:' + owner);
});

test('pending invitations match principal and omit cancelled meetings and accepted responses', async t => {
  const state = fixture(t);
  state.self = guest;
  const list = async () => (await run('list-invitations', range)).structuredContent;
  assert.equal((await list()).total, 0);
  state.resource.data = data.replace(';PARTSTAT=ACCEPTED', '');
  assert.equal((await list()).items[0].eventUrl, eventUrl);
  state.self = owner;
  assert.equal((await list()).total, 0);
  state.self = guest;
  state.resource.data = state.resource.data.replace('SUMMARY:', 'STATUS:CANCELLED\r\nSUMMARY:');
  assert.equal((await list()).total, 0);
  assert.ok((await run('list-invitations', { ...range, end: range.start })).isError);
});

test('organizer can invite while preserving other participants, alarm and timezone', async t => {
  const state = fixture(t);
  const result = await run('add-attendees', add);
  assert.match(result.content[0].text, /unverified/);
  const guests = saved(state).getAllProperties('attendee');
  assert.equal(guests[0].getParameter('partstat'), 'ACCEPTED');
  assert.equal(guests[1].getParameter('rsvp'), 'TRUE');
  assert.equal(guests[1].getFirstValue(), 'mailto:' + extra);
});

test('first invitation requires a verified explicit organizer', async t => {
  const state = fixture(t);
  state.resource.data = data.replace(organizer + '\r\n' + attendee + '\r\n', '');
  assert.ok((await run('add-attendees', add)).isError);
  assert.ok((await run('add-attendees', { ...add, organizerEmail: extra })).isError);
  await run('add-attendees', { ...add, organizerEmail: owner });
  assert.equal(saved(state).getFirstPropertyValue('organizer'), 'mailto:' + owner);
});

test('removes only requested participants', async t => {
  const state = fixture(t);
  state.resource.data = data.replace(attendee, attendee + '\r\nATTENDEE:mailto:' + extra);
  await run('remove-attendees', add);
  assert.deepEqual(saved(state).getAllProperties('attendee').map(p => p.getFirstValue()), ['mailto:' + guest]);
});

test('only an invited principal can respond for itself', async t => {
  const state = fixture(t);
  assert.ok((await run('respond-invitation', respond)).isError);
  state.self = guest;
  assert.ok((await run('respond-invitation', { ...respond, attendeeEmail: extra })).isError);
  await run('respond-invitation', respond);
  const property = saved(state).getFirstProperty('attendee');
  assert.equal(property.getParameter('partstat'), 'TENTATIVE');
  assert.equal(property.getParameter('cn'), 'Attendee');
});

test('invalid input, stale version, role and unsupported scheduling never reach PUT', async t => {
  const state = fixture(t);
  for (const override of [
    { etag: 'W/"v1"' }, { etag: '"other"' }, { confirmScheduling: false }, { confirmScheduling: undefined },
    { attendees: [extra, guest] }, { attendees: [extra, extra.toUpperCase()] }, { attendees: [owner] },
    { attendees: [extra + '\r\nATTENDEE:mailto:' + guest] }
  ]) assert.ok((await run('add-attendees', { ...add, ...override })).isError);
  assert.ok((await run('remove-attendees', { ...change, attendees: [guest, extra] })).isError);
  state.self = guest;
  assert.ok((await run('add-attendees', add)).isError);
  state.self = owner;
  state.features = 'calendar-schedule, calendar-auto-schedule-test';
  assert.ok((await run('add-attendees', add)).isError);
  state.features = 'calendar-auto-schedule';
  state.owner = '/someone-else/';
  assert.ok((await run('add-attendees', add)).isError);
  assert.equal(state.puts.length, 0);
});

test('refuses unsafe scheduling resources or ambiguous DAV responses', async t => {
  const state = fixture(t);
  for (const modified of [
    data.replace(attendee, attendee + '\r\n' + attendee),
    data.replace(organizer, organizer + '\r\n' + organizer),
    data.replace('PARTSTAT=', 'SCHEDULE-AGENT=CLIENT;PARTSTAT='),
    data.replace('PARTSTAT=', 'SCHEDULE-AGENT=CLIENT;SCHEDULE-AGENT=SERVER;PARTSTAT='),
    data.replace('PARTSTAT=ACCEPTED', 'PARTSTAT=DELEGATED'),
    data.replace('SUMMARY:', 'RRULE:FREQ=WEEKLY\r\nSUMMARY:'),
    data.replace('SUMMARY:', 'STATUS:CANCELLED\r\nSUMMARY:')
  ]) {
    state.resource.data = modified;
    assert.ok((await run('add-attendees', add)).isError);
  }
  state.resource.data = data;
  for (const modify of [
    xml => '<!DOCTYPE data>' + xml, xml => xml.replace('200 OK', '403 Forbidden'),
    xml => xml.replace('DAV:', 'urn:unknown'), xml => xml.replace('/cal/', '/other/'),
    xml => xml.replace(/<d:response>.*<\/d:response>/, '$&$&')
  ]) {
    state.xml = modify;
    assert.ok((await run('add-attendees', add)).isError);
  }
  assert.equal(state.puts.length, 0);
});

test('a concurrent revision aborts without retry', async t => {
  const state = fixture(t);
  state.http = 412;
  const result = await run('add-attendees', add);
  assert.ok(result.isError);
  assert.match(result.content[0].text, /changed/);
  assert.equal(state.puts.length, 1);
});

test('local mode refuses all scheduling operations before connection', async t => {
  t.mock.method(mode, 'isLocalMode', () => true);
  const connect = t.mock.method(dav, 'connect', async () => assert.fail());
  for (const tool of tools) assert.ok((await tool.handler({})).isError);
  assert.equal(connect.mock.callCount(), 0);
});

function emailFixture(t) {
  const state = fixture(t);
  state.resource.data = data.replace(organizer + '\r\n' + attendee + '\r\n', '')
    .replaceAll(';TZID=Europe/Madrid', '').replaceAll(/T(\d{6})\r/g, 'T$1Z\r');
  state.persist = true;
  state.sent = [];
  t.mock.method(require('../auth'), 'getCredentials', () => ({ email: owner }));
  t.mock.method(require('../calendar/itip-send'), 'send', async msg => {
    state.sent.push(msg);
    return { submitted: true, notificationDelivery: 'unverified' };
  });
  return state;
}

const invite = { ...add, organizerEmail: owner, transport: 'email' };
test('mail REQUEST and CANCEL persist participants and omit private metadata', async t => {
  const s = emailFixture(t);
  const result = await run('add-attendees', invite);
  assert.ok(!result.isError, result.content[0].text);
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0].method, 'REQUEST');
  assert.equal(s.sent[0].to, extra);
  assert.doesNotMatch(s.sent[0].content, /VALARM|Reminder|caldav.example|SCHEDULE-AGENT/);
  assert.match(s.resource.data, /X-MCP-ITIP-ATTENDEE/);
  assert.ok((await run('add-attendees', invite)).isError);
  const cancel = await run('remove-attendees', { ...invite, etag: '"v2"' });
  assert.ok(!cancel.isError, cancel.content[0].text);
  assert.equal(s.sent.length, 2);
  assert.equal(s.sent[1].method, 'CANCEL');
  assert.equal(s.sent[1].uid, s.sent[0].uid);
  assert.equal(s.sent[1].sequence, s.sent[0].sequence + 1);
  assert.doesNotMatch(s.resource.data, /ATTENDEE|ORGANIZER/);
});

test('never use SMTP after a conflict, unverified change or failed CalDAV request', async t => {
  const s = emailFixture(t);
  s.persist = false;
  for (const code of [412, 500, 204]) {
    s.http = code;
    assert.ok((await run('add-attendees', invite)).isError);
  }
  assert.equal(s.sent.length, 0);
  assert.equal(s.puts.length, 3);
});

test('mail mode rejects multiple recipients, actual self and automatic scheduling', async t => {
  const s = emailFixture(t);
  for (const attendees of [[guest, extra], [owner]]) {
    assert.ok((await run('add-attendees', { ...invite, attendees, confirmExternalMailbox: true })).isError);
  }
  s.resource.data = data;
  assert.ok((await run('add-attendees', invite)).isError);
  assert.equal(s.puts.length, 0);
  assert.equal(s.sent.length, 0);
});
