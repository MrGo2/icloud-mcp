const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const { PassThrough } = require('node:stream');
const { connect } = require('../calendar/dav-access');
const mode = require('../mode');
const cloud = require('../calendar/caldav-client');
const config = require('../config');

// iCloud's empty REPORT includes whitespace. Calendar-data and ETag
// use different default namespaces. No account identifiers are retained.
const homeUrl = 'https://caldav.icloud.com/calendars/';
const calendar = { url: homeUrl + 'home/' };
const url = calendar.url + 'weekly-1.ics';
const range = [calendar, new Date('2026-12-14'), new Date('2026-12-21')];
const empty = '<multistatus xmlns="DAV:">\n  </multistatus>';
const xml = empty.replace('\n  ', '<response><href>/calendars/home/weekly-1.ics</href>' +
  '<propstat><prop><getetag>&quot;weekly-1&quot;</getetag>' +
  '<calendar-data xmlns="urn:ietf:params:xml:ns:caldav">BEGIN:VCALENDAR\nEND:VCALENDAR</calendar-data>' +
  '</prop><status>HTTP/1.1 200 OK</status></propstat></response>');

async function setup(t) {
  const state = { status: 207, body: xml, requests: [] };
  t.mock.method(mode, 'isLocalMode', () => false);
  t.mock.method(cloud, 'getClient', async () => ({
    account: { homeUrl }, credentials: {}, authHeaders: { Authorization: 'Basic Og==' },
    fetchCalendars: async () => [calendar]
  }));
  t.mock.method(https, 'request', (target, options, callback) => {
    state.requests.push([target.href, options.method]);
    const req = new PassThrough();
    req.resume();
    req.on('finish', () => {
      const res = new PassThrough();
      res.statusCode = state.status;
      res.headers = { etag: state.etag || '"weekly-1"' };
      callback(res);
      res.end(state.body);
    });
    return req;
  });
  state.ctx = await connect();
  return state;
}

test('Apple REPORT accepts empty whitespace and verifies every returned property', async t => {
  const state = await setup(t);
  const [event] = await state.ctx.query(...range);
  assert.equal(event.url, url);
  assert.equal(event.etag, '"weekly-1"');
  state.body = empty;
  assert.deepEqual(await state.ctx.query(...range), []);
  for (const body of [xml.replace('200 OK', '403 Forbidden'), xml.replace('/home/', '/work/'),
    empty.replace('DAV:', 'urn:ietf:params:xml:ns:caldav'), empty.replace('\n', '<responsedescription/>'),
    xml.replace('getetag', 'missing'), xml.replace('urn:ietf:params:xml:ns:caldav', 'DAV:')]) {
    state.body = body;
    await assert.rejects(state.ctx.query(...range));
  }
  state.status = 302;
  await assert.rejects(state.ctx.query(...range));
  assert.equal(state.requests.length, 9);
});

test('GET requires a direct child, a trusted host and a strong validator', async t => {
  const state = await setup(t);
  for (const ref of [url.replace('icloud.com', 'example.com'), url + '/other', url + '?query',
    url.replace('weekly', '%2e%2e/weekly'), url.replace('weekly', '%252fweekly')]) {
    await assert.rejects(state.ctx.event(ref));
  }
  assert.equal(state.requests.length, 0);
  state.status = 200;
  assert.equal((await state.ctx.event(url)).calendar, calendar);
  state.etag = 'W/"weekly-1"';
  await assert.rejects(state.ctx.event(url));
});

test('transport checks mode again before sending and hides discovery errors', async t => {
  const state = await setup(t);
  const old = config.READ_ONLY;
  t.after(() => { config.READ_ONLY = old; });
  config.READ_ONLY = true;
  for (const method of ['PUT', 'MOVE', 'MKCALENDAR', 'PROPPATCH']) {
    assert.throws(() => state.ctx.request(url, { method }));
  }
  cloud.getClient.mock.mockImplementation(async () => { throw Error(url); });
  await assert.rejects(connect(), { message: 'Cannot verify iCloud calendar discovery.' });
  mode.isLocalMode.mock.mockImplementation(() => true);
  await assert.rejects(state.ctx.event(url));
  assert.equal(state.requests.length, 0);
});
