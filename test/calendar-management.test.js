const test = require('node:test');
const assert = require('node:assert/strict');
const { z } = require('zod');
const dav = require('../calendar/dav-access');
const mode = require('../mode');
const { tools } = require('../calendar/management');

// Same collections and event as the #73 and calendar recurrence regressions.
// The transport is intercepted. These tests never contact an account.
const homeUrl = 'https://caldav.example/';
const home = { url: homeUrl + 'home/', displayName: 'Home', components: ['VEVENT'] };
const work = { url: homeUrl + 'work/', displayName: 'Work', components: ['VEVENT', 'VTODO'] };
const tasks = { url: homeUrl + 'tasks/', displayName: 'Reminders', components: ['VTODO'] };
const eventUrl = home.url + 'weekly-1.ics';
const data = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:weekly-1',
  'DTSTAMP:20270101T000000Z', 'DTSTART:20270210T100000Z', 'DTEND:20270210T110000Z',
  'SUMMARY:Review', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');

function fixture(t) {
  t.mock.method(mode, 'isLocalMode', () => false);
  const writes = [];
  const ctx = {
    principalUrl: homeUrl + 'owner/', calendars: [home, work, tasks], homeUrl, writes,
    event: async (url = eventUrl) => ({ url, calendar: url === eventUrl ? home : work, etag: '"weekly-1"', data }),
    allow: 'MKCALENDAR, PROPPATCH, MOVE',
    client: { fetchCalendars: async () => [{ ...home, displayName: 'Review' }] },
    request: async (url, init) => {
      if (init.method === 'PROPFIND') return new Response('<D:multistatus xmlns:D="DAV:"><D:response><D:href>' +
        url + '</D:href><D:propstat><D:prop><D:owner><D:href>/owner/</D:href></D:owner></D:prop>' +
        '<D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response></D:multistatus>', { status: 207 });
      if (init.method === 'OPTIONS') return new Response(null, {
        headers: { Allow: ctx.allow, DAV: '1, calendar-access' }
      });
      writes.push({ url, ...init });
      return ctx.reply?.(url, init) ?? new Response(null, { status: 201 });
    }
  };
  t.mock.method(dav, 'connect', async () => ctx);
  return ctx;
}

async function call(name, args) {
  const tool = tools.find(t => t.name === name);
  const result = await tool.handler(z.object(tool.inputSchema).parse(args));
  if (result.isError) throw Error(result.content[0].text);
  return z.object(tool.outputSchema).parse(result.structuredContent);
}

const move = { confirmVisibility: true, eventUrl, destinationCalendarUrl: work.url, confirm: true };
const rename = { calendarUrl: home.url, name: 'Review', confirm: true };

test('CLOUD only, explicit consent, and no untrusted or non-event targets', async t => {
  const ctx = fixture(t);
  mode.isLocalMode.mock.mockImplementation(() => true);
  await assert.rejects(call('get-calendar-details', { calendarUrl: home.url }), /CLOUD/);
  assert.equal(dav.connect.mock.callCount(), 0);
  mode.isLocalMode.mock.mockImplementation(() => false);
  await assert.rejects(call('move-event', { ...move, confirm: false }));
  await assert.rejects(call('move-event', { ...move, confirmVisibility: false }));
  ctx.principalUrl = homeUrl + 'other/';
  await assert.rejects(call('move-event', { ...move, moveSeries: true }), /owned/);
  await assert.rejects(call('rename-calendar', rename), /owned/);
  for (const url of [tasks.url, home.url, homeUrl + 'typo/']) {
    await assert.rejects(call('move-event', { ...move, destinationCalendarUrl: url }));
  }
  await assert.rejects(call('rename-calendar', { ...rename, name: 'Work' }));
  await assert.rejects(call('create-calendar', { name: 'Home', confirm: true }));
  assert.deepEqual(ctx.writes, []);
});

test('details describe the collection without writing', async t => {
  const ctx = fixture(t);
  const result = await call('get-calendar-details', { calendarUrl: home.url });
  assert.equal(result.displayName, 'Home');
  assert.equal(result.supportsEvents, true);
  assert.deepEqual(ctx.writes, []);
});

test('MKCALENDAR uses an independent path, escaped name and create-only condition', async t => {
  const ctx = fixture(t);
  const name = 'Review & <Work>';
  ctx.client.fetchCalendars = async () => [{ url: ctx.writes[0].url, displayName: name }];
  const result = await call('create-calendar', { name, confirm: true });
  const [write] = ctx.writes;
  assert.equal(write.method, 'MKCALENDAR');
  assert.equal(write.headers['If-None-Match'], '*');
  assert.equal(result.calendarUrl, write.url);
  assert.match(write.url, /^https:\/\/caldav\.example\/[a-f0-9-]+\/$/);
  assert.match(write.body, /Review &amp; &lt;Work&gt;/);
  assert.match(write.body, /VEVENT/);
});

test('rename checks target property status inside 207 and verifies readback', async t => {
  const ctx = fixture(t);
  let code = 403;
  ctx.reply = () => new Response(`<D:multistatus xmlns:D="DAV:"><D:response><D:href>/home/</D:href>
    <D:propstat><D:prop><D:displayname/></D:prop><D:status>HTTP/1.1 ${code} Status</D:status></D:propstat>
    </D:response></D:multistatus>`, { status: 207 });
  await assert.rejects(call('rename-calendar', rename));
  code = 200;
  assert.equal((await call('rename-calendar', rename)).displayName, 'Review');
  assert.equal(ctx.writes[1].method, 'PROPPATCH');
  ctx.client.fetchCalendars = async () => [home];
  await assert.rejects(call('rename-calendar', rename), /confirm/i);
});

test('move is one conditional MOVE with no replace, no retry on 412', async t => {
  const ctx = fixture(t);
  const result = await call('move-event', move);
  const [req] = ctx.writes;
  assert.equal(req.method, 'MOVE');
  assert.equal(req.url, eventUrl);
  assert.equal(req.headers.Destination, result.eventUrl);
  assert.equal(result.eventUrl, work.url + 'weekly-1.ics');
  assert.equal(req.headers.Overwrite, 'F');
  assert.equal(req.headers['If-Match'], '"weekly-1"');
  ctx.reply = () => new Response(null, { status: 412 });
  await assert.rejects(call('move-event', move), /412/);
  assert.equal(ctx.writes.length, 2);
});

test('refuse unsupported methods, weak validators, invitations and unconfirmed series', async t => {
  const ctx = fixture(t);
  ctx.allow = 'OPTIONS, GET';
  await assert.rejects(call('move-event', move));
  await assert.rejects(call('rename-calendar', rename));
  ctx.allow = 'MOVE';
  const original = await ctx.event();
  for (const change of [
    { etag: 'W/"weekly-1"' },
    { data: data.replace('SUMMARY:', 'ATTENDEE:mailto:organizer@example.com\r\nSUMMARY:') },
    { data: data.replace('SUMMARY:', 'RRULE:FREQ=WEEKLY\r\nSUMMARY:') }
  ]) {
    ctx.event = async url => ({ ...original, ...change, url, calendar: url === eventUrl ? home : work });
    await assert.rejects(call('move-event', move));
  }
  assert.equal(ctx.writes.length, 0);
  await call('move-event', { ...move, moveSeries: true });
  assert.equal(ctx.writes.length, 1);
});

test('missing readback or a lost MOVE response does not cause retries or expose DAV errors', async t => {
  const ctx = fixture(t);
  await assert.rejects(call('create-calendar', { name: 'Review', confirm: true }), /not confirmed/);
  ctx.reply = () => { throw new Error('sensitive provider details'); };
  await assert.rejects(call('move-event', move), error =>
    /not confirmed/.test(error.message) && !error.message.includes('sensitive provider details'));
  assert.deepEqual(ctx.writes.map(w => w.method), ['MKCALENDAR', 'MOVE']);
});

test('iCloud shard home and public calendar href identify the same account path', async t => {
  const ctx = fixture(t);
  ctx.homeUrl = 'https://p27-caldav.icloud.com/calendars/';
  const publicHome = 'https://caldav.icloud.com/calendars/';
  const visible = () => ctx.writes[0].url.replace(ctx.homeUrl, publicHome);
  ctx.client.fetchCalendars = async () => [{ url: visible(), displayName: 'Review' }];
  const created = await call('create-calendar', { name: 'Review', confirm: true });
  assert.equal(created.calendarUrl, visible());
  ctx.calendars = await ctx.client.fetchCalendars();
  ctx.principalUrl = 'https://caldav.icloud.com/owner/';
  ctx.client.fetchCalendars = async () => [{ url: visible(), displayName: 'Renamed' }];
  ctx.reply = () => new Response('<D:multistatus xmlns:D="DAV:"><D:response><D:href>' + visible() +
    '</D:href><D:propstat><D:prop><D:displayname/></D:prop><D:status>HTTP/1.1 200 OK</D:status>' +
    '</D:propstat></D:response></D:multistatus>', { status: 207 });
  await call('rename-calendar', { calendarUrl: visible(), name: 'Renamed', confirm: true });
  assert.equal(ctx.writes[1].url, visible());
  ctx.homeUrl = 'https://p27-caldav.icloud.com/other/calendars/';
  await assert.rejects(call('rename-calendar', { calendarUrl: visible(), name: 'Other', confirm: true }));
  assert.equal(ctx.writes.length, 2);
});

test('iCloud advertises MOVE on collections and rejects OPTIONS on event URLs', async t => {
  const ctx = fixture(t);
  const request = ctx.request;
  let targetAllowed = false;
  ctx.request = async (url, options) => {
    if (options.method === 'OPTIONS') {
      if (url === eventUrl) return new Response(null, { status: 400 });
      if (url === work.url && !targetAllowed) return new Response(null, { headers: { Allow: 'GET' } });
    }
    return request(url, options);
  };
  await assert.rejects(call('move-event', move), /MOVE/);
  assert.equal(ctx.writes.length, 0);
  targetAllowed = true;
  await call('move-event', move);
  assert.equal(ctx.writes.length, 1);
});

test('a moved event needs a verified destination with the original UID', async t => {
  const ctx = fixture(t);
  const read = ctx.event;
  ctx.event = async url => {
    if (url === eventUrl) return read(url);
    throw new Error('404');
  };
  await assert.rejects(call('move-event', move), /not confirmed/);
  assert.equal(ctx.writes.length, 1);
  ctx.event = async url => url === eventUrl ? read(url) :
    { ...await read(url), data: data.replace('UID:weekly-1', 'UID:other') };
  await assert.rejects(call('move-event', move), /not confirmed/);
  assert.equal(ctx.writes.length, 2);
});
