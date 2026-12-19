const { isDeepStrictEqual } = require('node:util');
const { z } = require('zod');
const ICAL = require('ical.js');
const mode = require('../mode');
const { formatSuccess, formatError } = require('../utils/error-handler');
const { listOutput, listResult } = require('../utils/schemas');
const { readDetails } = require('./details');
const { seriesParts } = require('./occurrence');
const dav = require('./dav-access');
const { SchedulingError, check, address, identities, verifyCalendar } = require('./invitations-dav');

const email = z.email().max(254).regex(/^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+$/);
const eventRef = { eventUrl: z.string().min(1).describe('Exact cloud event ref from list-events or list-invitations.') };
const tag = z.string().regex(/^"[\x21\x23-\x7e]+"$/);
const change = {
  ...eventRef,
  etag: tag.describe('Current quoted strong ETag returned by get-attendee-status. Refresh after every change.'),
  confirmScheduling: z.literal(true).describe('Set true only after explicit approval of this change and possible server notifications to participants.')
};
const transport = z.enum(['caldav', 'email']).optional().describe('Default caldav. Choose email explicitly for iTIP over iCloud Mail. Never retry automatically using another transport.');
const messageUid = z.number().int().positive().max(4294967295).optional().describe('Inbox UID from search-emails, only with transport=email.');
const mailOrganizer = {
  transport,
  organizerEmail: email.optional().describe('Authenticated iCloud email, required for email mode and the first CalDAV invitation.'),
  confirmExternalMailbox: z.literal(true).optional().describe('Only when the user confirms the Apple alias belongs to a separate external mailbox.')
};
const attendees = z.array(email).min(1).max(50).describe('One to 50 distinct plain email addresses, without names or mailto prefixes.');
const date = z.iso.datetime({ offset: true }).describe('ISO 8601 date and time with Z or numeric UTC offset.');

function tool(name, title, description, inputSchema, run, { write = false, outputSchema } = {}) {
  const schema = z.strictObject(inputSchema);
  return {
    name, title, description, inputSchema, ...(outputSchema && { outputSchema }),
    annotations: { readOnlyHint: !write, destructiveHint: write, idempotentHint: !write, openWorldHint: true },
    async handler(input) {
      try {
        check(!mode.isLocalMode(), 'This tool requires cloud mode.');
        const args = schema.safeParse(input);
        check(args.success, 'Invalid parameters. Check the event reference, dates and any required confirmation or ETag.');
        const mail = args.data.transport === 'email';
        let result;
        if (mail && (name === 'get-attendee-status' || name === 'respond-invitation')) {
          check(args.data.messageUid && !args.data.eventUrl && !args.data.etag, 'Use only the Inbox messageUid for an email invitation.');
          const reply = require('./itip-reply');
          if (write) {
            check(args.data.requestToken && args.data.organizerEmail, 'Preview the invitation with get-attendee-status and confirm the organizer.');
            result = await reply.respond(args.data);
          } else result = await reply.inspect(args.data);
        } else {
          check(!args.data.messageUid && !args.data.requestToken &&
            (name === 'list-invitations' || (args.data.eventUrl && (!write || args.data.etag))),
          'Use the event URL and current ETag for calendar changes.');
          result = await run(await dav.connect(), args.data);
        }
        return formatSuccess(JSON.stringify(result, null, 2), outputSchema ? result : undefined);
      } catch (error) {
        return formatError(error instanceof SchedulingError ? error :
          new Error('CalDAV scheduling could not be verified. Refresh the event before retrying.'), name);
      }
    }
  };
}

function status(resource) {
  const { url, data, etag } = resource;
  const { uid, summary, start, timeZone, status, organizer, attendees, changedOccurrences, transport } = readDetails(data, url);
  return {
    eventUrl: url, etag, transport: transport || 'caldav', uid, summary, start, timeZone, status, organizer, attendees,
    changedOccurrences: changedOccurrences.map(({ start, organizer, attendees }) => ({ start, organizer, attendees }))
  };
}

async function list(ctx, args) {
  const start = new Date(args.start);
  const end = new Date(args.end);
  check(end > start && end - start <= 90 * 86400000, 'Choose a positive window of at most 90 days.');
  const self = await identities(ctx);
  const items = [];
  for (const calendar of ctx.calendars) {
    if (calendar.components?.length && !calendar.components.includes('VEVENT')) continue;
    for (const resource of await ctx.query(calendar, start, end)) {
      const { organizer, attendees, status: state, ...event } = status(resource);
      if (event.transport === 'email' || !organizer || self.has(address(organizer.address)) || state === 'cancelled') continue;
      const pending = attendees.filter(person => self.has(address(person.address)) &&
        (person.response || 'NEEDS-ACTION').toUpperCase() === 'NEEDS-ACTION');
      if (pending.length) {
        check(items.length < 100, 'More than 100 invitations. Choose a shorter window.');
        const { eventUrl, uid, summary, start, timeZone } = event;
        items.push({ eventUrl, uid, summary, start, timeZone, organizer, pending });
      }
    }
  }
  return listResult(items);
}

function participant(property) {
  const emailAddress = address(property.getFirstValue());
  check(email.safeParse(emailAddress).success && property.type === 'cal-address' &&
    (property.getParameter('schedule-agent') ?? 'SERVER').toUpperCase() === 'SERVER' &&
    property.getParameter('partstat')?.toUpperCase() !== 'DELEGATED' &&
    (property.getParameter('cutype') ?? 'INDIVIDUAL').toUpperCase() === 'INDIVIDUAL' &&
    !['member', 'schedule-force-send', 'sent-by', 'delegated-to', 'delegated-from'].some(p => property.getParameter(p) !== undefined),
  'Only direct, server-scheduled mailto participants are supported.');
  return emailAddress;
}

function editParticipants(component, self, args, action) {
  const organizer = component.getFirstProperty('organizer');
  const owner = organizer && participant(organizer);
  const guests = new Map();
  for (const property of component.getAllProperties('attendee')) {
    const key = participant(property);
    check(!guests.has(key), 'Duplicate attendee identities cannot be changed.');
    guests.set(key, property);
  }
  if (action === 'respond') {
    const key = args.attendeeEmail.toLowerCase();
    const guest = guests.get(key);
    check(owner && !self.has(owner) && self.has(key) && guest &&
      [...guests.keys()].filter(k => self.has(k)).length === 1, 'Expected exactly one matching invited account and another organizer.');
    check(guest.getParameter('partstat')?.toUpperCase() !== args.response.toUpperCase(), 'This response is already recorded.');
    guest.setParameter('partstat', args.response.toUpperCase());
    guest.removeParameter('rsvp');
    return;
  }

  if (owner) {
    check(self.has(owner) && (!args.organizerEmail || args.organizerEmail.toLowerCase() === owner),
      'Only the existing organizer can edit attendees.');
  } else {
    check(action === 'add' && !guests.size && self.has(args.organizerEmail?.toLowerCase()),
      'A first invitation requires organizerEmail matching the calendar principal and no existing participants.');
    component.addPropertyWithValue('organizer', 'mailto:' + args.organizerEmail);
  }
  const keys = args.attendees.map(s => s.toLowerCase());
  check(new Set(keys).size === keys.length && keys.every(key => !self.has(key)),
    'Attendees must be distinct and cannot include your own addresses.');
  for (const [i, key] of keys.entries()) {
    if (action === 'add') {
      check(!guests.has(key), 'An attendee is already invited. Refresh the attendee list.');
      const guest = component.addPropertyWithValue('attendee', 'mailto:' + args.attendees[i]);
      guest.setParameter('partstat', 'NEEDS-ACTION');
      guest.setParameter('rsvp', 'TRUE');
    } else {
      check(guests.has(key), 'An attendee was not found. Refresh the attendee list.');
      component.removeProperty(guests.get(key));
    }
  }
}

async function save(ctx, args, action) {
  const resource = await ctx.event(args.eventUrl);
  check(resource.etag === args.etag, 'Stale ETag. Refresh get-attendee-status and review the change again.');
  // ical.js keeps only the last value of a repeated parameter. Reject
  // ambiguous participants before that can hide scheduling restrictions.
  for (const line of resource.data.replace(/\r?\n[ \t]/g, '').split(/\r?\n/)) {
    if (!/^(?:ATTENDEE|ORGANIZER);/i.test(line)) continue;
    const params = [...line.matchAll(/;([\w-]+)=/g)].map(m => m[1].toLowerCase());
    check(new Set(params).size === params.length, 'Ambiguous participant parameters.');
  }
  const { calendar, event, recurring } = seriesParts(resource.data);
  const component = event.component;
  check(calendar.name === 'vcalendar' && !calendar.hasProperty('method') && !recurring &&
    calendar.getAllSubcomponents().every(c => ['vevent', 'vtimezone'].includes(c.name)) &&
    ['uid', 'dtstart'].every(p => component.getAllProperties(p).length === 1) &&
    ['organizer', 'status'].every(p => component.getAllProperties(p).length <= 1) &&
    component.getFirstPropertyValue('status')?.toUpperCase() !== 'CANCELLED',
  'Scheduling changes require a single active, non-recurring calendar event.');
  await verifyCalendar(ctx, resource.calendar);
  if (args.transport === 'email') {
    return require('./itip-organizer').saveEmail(ctx, resource, calendar, event, args, action);
  }
  require('./itip-roster').requireUnmanaged(component);
  editParticipants(component, await identities(ctx), args, action);
  // RFC 6638 §3.2.5 leaves scheduling revision management to the server.
  const body = calendar.toString() + '\r\n';
  check(isDeepStrictEqual(ICAL.parse(body), calendar.toJSON()), 'Cannot preserve calendar data during this edit.');
  const response = await ctx.request(resource.url, {
    method: 'PUT', headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'If-Match': resource.etag }, body
  });
  check(response.status !== 412, 'The event changed. Refresh get-attendee-status and review the change again.');
  check([200, 204].includes(response.status), 'CalDAV did not confirm the change. Refresh before retrying.');
  return { eventUrl: resource.url, action, saved: true, notificationDelivery: 'unverified' };
}

const tools = [
  tool('get-attendee-status', 'Get Attendee Status',
    'Reads organizer, attendee addresses, roles, RSVP requests and recorded responses for one cloud event, including changed occurrences. Returns the current ETag for scheduling changes. For an Inbox invitation use transport=email and messageUid instead of eventUrl to preview the sender, dates and requestToken without replying.',
    { transport, messageUid, eventUrl: eventRef.eventUrl.optional() }, async (ctx, args) => status(await ctx.event(args.eventUrl))),
  tool('list-invitations', 'List Invitations',
    'Lists pending invitations stored in cloud calendars for your CalDAV addresses in a window up to 90 days. Returns up to 100 event references and matching attendees. Checks the master event only and excludes cancelled meetings and invitations you organized. For email invitations use search-emails followed by get-attendee-status with the Inbox UID.',
    { start: date, end: date }, list, { outputSchema: listOutput('Pending cloud calendar invitations') }),
  tool('add-attendees', 'Add Attendees',
    'Invites new email addresses to one non-recurring cloud event you organize. Read get-attendee-status first. After confirmation the server may notify participants and share event details. For email mode use transport=email, one recipient and organizerEmail. The MCP tracks guests separately from native attendees. Confirm before sending.',
    { ...change, attendees, ...mailOrganizer },
    (ctx, args) => save(ctx, args, 'add'), { write: true }),
  tool('remove-attendees', 'Remove Attendees',
    'Removes selected invitees from one non-recurring cloud event you organize. Read get-attendee-status first. After confirmation the server may send cancellations or updates to participants. For email mode use transport=email, one recipient and organizerEmail. The MCP tracks guests separately from native attendees. Confirm before sending.',
    { ...change, attendees, ...mailOrganizer }, (ctx, args) => save(ctx, args, 'remove'), { write: true }),
  tool('respond-invitation', 'Respond to Invitation',
    'Respond to one cloud invitation after preview and user approval. CalDAV uses eventUrl and etag. For Inbox mail supply transport=email, messageUid, requestToken and organizerEmail. Sends a reply without changing your calendar.',
    { ...change, transport, messageUid, eventUrl: eventRef.eventUrl.optional(), etag: change.etag.optional(),
      organizerEmail: email.optional().describe('Confirmed email request organizer.'),
      requestToken: z.string().regex(/^[a-f0-9]{64}$/).optional().describe('Exact token from the email preview.'),
      attendeeEmail: email.describe('Your invited CalDAV email address.'),
      response: z.enum(['accepted', 'tentative', 'declined']).describe('Your new participation status.') },
    (ctx, args) => save(ctx, args, 'respond'), { write: true })
];

module.exports = { tools };
