const { XMLParser, XMLValidator } = require('fast-xml-parser');

const { SchedulingError, check, CALDAV, children, one, leaf } = require('./dav-xml');
const parser = new XMLParser({
  ignoreAttributes: false, processEntities: false, parseTagValue: false, ignoreDeclaration: true
});

function href(node, base) {
  const path = leaf(one(node, 'href'));
  check(typeof path === 'string' && (path.startsWith('/') || path.startsWith('https://')));
  return new URL(path, base).href;
}

async function discover(ctx, url, property, namespace) {
  const response = await ctx.request(url, {
    method: 'PROPFIND',
    headers: { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' },
    body: '<d:propfind xmlns:d="DAV:" xmlns:c="' + CALDAV + '"><d:prop><' +
      (namespace === CALDAV ? 'c:' : 'd:') + property + '/></d:prop></d:propfind>'
  });
  check(response.status === 207);
  const xml = await response.text();
  check(xml.length <= 131072 && !/<!|&/.test(xml) && XMLValidator.validate(xml) === true);
  const root = one({ value: parser.parse(xml) }, 'multistatus');
  const result = one(root, 'response');
  check(href(result, url) === url);
  const stat = one(result, 'propstat');
  check(/^HTTP\/\d(?:\.\d)? 200(?: |$)/.test(leaf(one(stat, 'status'))));
  return one(one(stat, 'prop'), property, namespace);
}

function address(uri) {
  return typeof uri === 'string' && /^mailto:/i.test(uri) ? uri.slice(7).toLowerCase() : null;
}

async function identities(ctx) {
  const set = await discover(ctx, ctx.principalUrl, 'calendar-user-address-set', CALDAV);
  const emails = new Set(children(set, 'href').map(node => address(leaf(node))).filter(Boolean));
  check(emails.size > 0);
  return emails;
}

async function verifyCalendar(ctx, calendar) {
  const response = await ctx.request(calendar.url, { method: 'OPTIONS' });
  const features = (response.headers.get('DAV') || '').split(',').map(s => s.trim());
  check(response.ok && features.includes('calendar-auto-schedule'),
    'This calendar does not advertise CalDAV automatic scheduling.');
  await verifyOwner(ctx, calendar);
}

async function verifyOwner(ctx, calendar) {
  const owner = await discover(ctx, calendar.url, 'owner', 'DAV:');
  check(href(owner, calendar.url) === ctx.principalUrl, 'This operation requires a calendar owned by the current principal.');
}

module.exports = { SchedulingError, check, address, identities, verifyOwner, verifyCalendar };
