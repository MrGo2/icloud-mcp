const { randomUUID } = require('node:crypto');
const { XMLParser, XMLValidator } = require('fast-xml-parser');
const { z } = require('zod');
const { seriesParts } = require('./occurrence');
const dav = require('./dav-access');
const { verifyOwner } = require('./invitations-dav');
const mode = require('../mode');
const { withErrorHandler, formatSuccess } = require('../utils/error-handler');

const calendarUrl = z.string().min(1).describe('Exact CLOUD calendar ref from list-calendars');
const name = z.string().trim().min(1).max(128).regex(/^[^\p{Cc}\p{Cs}\uFFFE\uFFFF]+$/u)
  .describe('Unique display name, 1 to 128 characters');
const confirm = z.literal(true).describe('Set only after user confirmation of the operation and target');
const collection = { calendarUrl: z.string(), displayName: z.string() };

function tool(name, title, description, inputSchema, outputSchema, action) {
  const read = action === details;
  return {
    name, title, description, inputSchema, outputSchema,
    annotations: { readOnlyHint: read, destructiveHint: !read && action !== create,
      idempotentHint: read, openWorldHint: true },
    handler: withErrorHandler(async args => {
      if (mode.isLocalMode()) throw new Error('Calendar management requires CLOUD mode.');
      if (!read && args.confirm !== true) throw new Error('Confirm this calendar operation first.');
      const result = await action(await dav.connect(), args);
      return formatSuccess(JSON.stringify(result), result);
    }, name)
  };
}

function supportsEvents(cal) {
  return cal.components == null || (Array.isArray(cal.components) &&
    (!cal.components.length || cal.components.includes('VEVENT')));
}

// iCloud discovers a shard home but lists the same collection on its public
// host. Compare these aliases only. Always send the original discovered URL.
function comparable(url) {
  return url.replace(/^https:\/\/p\d+-caldav\.icloud\.com(?=(?:\.cn)?\/)/, 'https://caldav.icloud.com');
}

function calendar(ctx, ref, write = true) {
  const matches = ctx.calendars.filter(c => c.url === ref);
  if (matches.length !== 1) throw new Error('Choose a unique calendar from list-calendars.');
  const [cal] = matches;
  if (write) {
    if (!supportsEvents(cal)) throw new Error('Choose a calendar that supports events.');
    const base = comparable(home(ctx));
    const path = comparable(ref);
    if (!path.startsWith(base) || !/^[^/?#]+\/?$/.test(path.slice(base.length))) {
      throw new Error('Only calendars directly in the discovered calendar home are supported.');
    }
  }
  return cal;
}

function home(ctx) {
  if (!ctx.homeUrl) throw new Error('No calendar home was discovered.');
  return ctx.homeUrl.replace(/\/?$/, '/');
}

function uniqueName(ctx, value) {
  if (ctx.calendars.some(c => String(c.displayName ?? '').trim().normalize().toLowerCase() === value.normalize().toLowerCase())) {
    throw new Error('A calendar with this name already exists. Check list-calendars.');
  }
}

async function capabilities(ctx, url) {
  const response = await ctx.request(url, { method: 'OPTIONS' });
  if (![200, 204].includes(response.status)) throw new Error('Calendar OPTIONS failed.');
  const values = header => (response.headers.get(header) || '').split(',').map(x => x.trim()).filter(Boolean);
  return { methods: values('Allow'), caldav: values('DAV').includes('calendar-access') };
}

async function details(ctx, args) {
  const cal = calendar(ctx, args.calendarUrl, false);
  const { methods, caldav } = await capabilities(ctx, cal.url);
  return { calendarUrl: cal.url, displayName: String(cal.displayName ?? ''),
    components: cal.components ?? [], supportsEvents: supportsEvents(cal), methods, caldav };
}

function xml(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

const uncertain = 'Change not confirmed. Refresh calendars and events before retrying.';

async function write(ctx, url, options, expected) {
  if (mode.isLocalMode()) throw new Error('CLOUD mode required.');
  let response;
  try {
    response = await ctx.request(url, options);
  } catch {
    throw new Error(uncertain);
  }
  if (response.status !== expected) throw new Error(options.method + ' HTTP ' + response.status + '. ' + uncertain);
  return response;
}

async function verifyName(ctx, url, displayName) {
  try {
    const calendars = await ctx.client.fetchCalendars();
    const matches = calendars.filter(c => comparable(c.url) === comparable(url));
    if (matches.length === 1 && String(matches[0].displayName ?? '') === displayName && supportsEvents(matches[0])) {
      return { calendarUrl: matches[0].url, displayName };
    }
  } catch { /* The write may already have succeeded. */ }
  throw new Error(uncertain);
}

const contentType = 'application/xml; charset=utf-8';

async function create(ctx, args) {
  uniqueName(ctx, args.name);
  const base = home(ctx);
  // Allow applies to the requested resource, not to a prospective child.
  const caps = await capabilities(ctx, base);
  if (!caps.caldav && !caps.methods.includes('MKCALENDAR')) throw new Error('Calendar creation is not advertised.');
  const url = base + randomUUID() + '/';
  await write(ctx, url, {
    method: 'MKCALENDAR', headers: { 'Content-Type': contentType, 'If-None-Match': '*' },
    body: `<C:mkcalendar xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:set><D:prop>
<D:displayname>${xml(args.name)}</D:displayname>
<C:supported-calendar-component-set><C:comp name="VEVENT"/></C:supported-calendar-component-set>
</D:prop></D:set></C:mkcalendar>`
  }, 201);
  return verifyName(ctx, url, args.name);
}

// A 207 can report a failure for displayname. Require the single requested
// property and target, then verify the name independently via fresh discovery.
async function checkPatch(response, url) {
  try {
    const body = await response.text();
    if (body.length > 65536 || /<!DOCTYPE|<!ENTITY/i.test(body) || XMLValidator.validate(body) !== true) {
      throw new Error();
    }
    const parser = new XMLParser({ removeNSPrefix: true, parseTagValue: false, processEntities: false });
    const entry = parser.parse(body).multistatus.response;
    const result = entry.propstat;
    if (typeof entry.href === 'string' && new URL(entry.href, url).href === url &&
        Object.hasOwn(result.prop, 'displayname') && typeof result.status === 'string' &&
        /^HTTP\/\d+(?:\.\d+)? 200(?: |$)/.test(result.status)) return;
  } catch { /* Do not expose DAV bodies in errors. */ }
  throw new Error(uncertain);
}

async function rename(ctx, args) {
  const target = calendar(ctx, args.calendarUrl);
  await verifyOwner(ctx, target);
  const { url } = target;
  uniqueName(ctx, args.name);
  const caps = await capabilities(ctx, url);
  if (!caps.methods.includes('PROPPATCH')) throw new Error('PROPPATCH is not advertised.');
  const response = await write(ctx, url, {
    method: 'PROPPATCH', headers: { 'Content-Type': contentType, 'If-Match': '*' },
    body: `<D:propertyupdate xmlns:D="DAV:"><D:set><D:prop>
<D:displayname>${xml(args.name)}</D:displayname>
</D:prop></D:set></D:propertyupdate>`
  }, 207);
  await checkPatch(response, url);
  return verifyName(ctx, url, args.name);
}

async function move(ctx, args) {
  const target = calendar(ctx, args.destinationCalendarUrl);
  const source = await ctx.event(args.eventUrl);
  const origin = calendar(ctx, source.calendar.url);
  if (origin.url === target.url || new URL(source.url).origin !== new URL(target.url).origin) {
    throw new Error('Select a different calendar on the same server.');
  }
  if (typeof source.etag !== 'string' || !/^"[\x21\x23-\x7e\x80-\xff]*"$/.test(source.etag)) {
    throw new Error('A strong event ETag is required.');
  }
  let parts;
  try { parts = seriesParts(source.data); } catch { throw new Error('Cannot safely identify one event.'); }
  require('./itip-roster').requireUnmanaged(parts.event.component);
  if (parts.recurring && args.moveSeries !== true) throw new Error('Confirm moving the whole series with moveSeries.');
  if (parts.calendar.hasProperty('method') || parts.calendar.getAllSubcomponents().some(c =>
    !['vevent', 'vtimezone'].includes(c.name) || c.hasProperty('attendee') || c.hasProperty('organizer'))) {
    throw new Error('Only events without scheduling participants or methods can be moved.');
  }
  if (!args.confirmVisibility) throw new Error('Confirm who can see the event in the destination calendar.');
  await verifyOwner(ctx, origin);
  await verifyOwner(ctx, target);
  // iCloud rejects OPTIONS on .ics resources with HTTP 400.
  const caps = await Promise.all([origin, target].map(cal => capabilities(ctx, cal.url)));
  if (!caps.every(c => c.methods.includes('MOVE'))) throw new Error('Both calendars must advertise MOVE.');
  // Apple keeps the original basename even if MOVE requests a new one.
  const basename = new URL(source.url).pathname.split('/').pop();
  if (!basename || !parts.event.uid) throw new Error('Missing event identifier.');
  const destination = target.url.replace(/\/?$/, '/') + basename;
  await write(ctx, source.url, { method: 'MOVE',
    headers: { Destination: destination, Overwrite: 'F', 'If-Match': source.etag } }, 201);
  try {
    const saved = await ctx.event(destination);
    if (saved.calendar.url === target.url && saved.url === destination &&
        seriesParts(saved.data).event.uid === parts.event.uid) {
      return { eventUrl: saved.url, calendarUrl: target.url };
    }
  } catch { /* The move may already be committed. */ }
  throw new Error(uncertain);
}

const tools = [
  tool('get-calendar-details', 'Get Calendar Details',
    'CLOUD only. Inspect a collection from list-calendars without reading its events. Returns supported components and advertised HTTP methods. These do not guarantee write access.',
    { calendarUrl }, { ...collection, components: z.array(z.string()), supportsEvents: z.boolean(),
      methods: z.array(z.string()), caldav: z.boolean() }, details),
  tool('create-calendar', 'Create Calendar',
    'CLOUD only. Create a separate event calendar after checking list-calendars. Returns its verified calendarUrl and displayName. Check list-calendars before retrying an uncertain result.',
    { name, confirm }, collection, create),
  tool('rename-calendar', 'Rename Calendar',
    'CLOUD only. Change the visible name of an existing event calendar for everyone sharing it. Confirm the current ref with list-calendars first. Returns the unchanged URL and verified new name.',
    { calendarUrl, name, confirm }, collection, rename),
  tool('move-event', 'Move Event',
    'CLOUD only. Move an event without attendees or organizer to another calendar with a single server MOVE. Confirm sharing first. Destination viewers may see private notes and alarms. Returns a new eventUrl and invalidates the old ref. A recurring series moves in full.',
    { eventUrl: z.string().min(1).describe('Exact event ref from list-events'),
      destinationCalendarUrl: calendarUrl.describe('Different destination ref from list-calendars with supportsEvents true'),
      confirmVisibility: z.literal(true).describe('Only after the user approves visibility to destination viewers'),
      moveSeries: z.boolean().optional().describe('Only true when the user confirmed the entire series including overrides'), confirm },
    { eventUrl: z.string(), calendarUrl: z.string() }, move)
];

module.exports = { tools };
