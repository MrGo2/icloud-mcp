const { XMLParser, XMLValidator } = require('fast-xml-parser');

class SchedulingError extends Error {}
function check(condition, message = 'Cannot verify calendar ownership or scheduling identity.') {
  if (!condition) throw new SchedulingError(message);
}

const CALDAV = 'urn:ietf:params:xml:ns:caldav';
const parser = new XMLParser({
  ignoreAttributes: false, processEntities: false, parseTagValue: false, ignoreDeclaration: true
});

// Resolve namespaces at each level. A similarly named extension must never
// supply a principal, address or success code for a DAV property.
function children({ value, namespaces = {} }, name, namespace = 'DAV:') {
  check(value && typeof value === 'object');
  const matches = [];
  for (const [key, entries] of Object.entries(value)) {
    if (key.startsWith('@_') || key.split(':').pop() !== name) continue;
    for (const child of [].concat(entries)) {
      const scope = { ...namespaces };
      if (typeof child === 'object') {
        for (const [attr, uri] of Object.entries(child)) {
          if (attr === '@_xmlns' || attr.startsWith('@_xmlns:')) scope[attr] = uri;
        }
      }
      const [prefix, local] = key.split(':');
      check(scope[local ? '@_xmlns:' + prefix : '@_xmlns'] === namespace);
      matches.push({ value: child, namespaces: scope });
    }
  }
  return matches;
}

function one(parent, name, namespace) {
  const nodes = children(parent, name, namespace);
  check(nodes.length === 1);
  return nodes[0];
}

function href(node, base) {
  const path = one(node, 'href').value;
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
  check(/^HTTP\/\d(?:\.\d)? 200(?: |$)/.test(one(stat, 'status').value));
  return one(one(stat, 'prop'), property, namespace);
}

function address(uri) {
  return typeof uri === 'string' && /^mailto:/i.test(uri) ? uri.slice(7).toLowerCase() : null;
}

async function identities(ctx) {
  const set = await discover(ctx, ctx.principalUrl, 'calendar-user-address-set', CALDAV);
  const emails = new Set(children(set, 'href').map(node => address(node.value)).filter(Boolean));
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
