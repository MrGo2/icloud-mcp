'use strict';

const ICAL = require('ical.js');
const { isDeepStrictEqual } = require('node:util');
const auth = require('../auth');
const { ownerKey, guestKey } = require('./itip-roster');
const { check, identities, SchedulingError } = require('./invitations-dav');
const { seriesParts } = require('./occurrence');

function participants(component, owner) {
  check(!component.hasProperty('attendee') && !component.hasProperty('organizer'),
    'Cannot mix automatic scheduling and email invitations.');
  const organizer = component.getFirstProperty(ownerKey);
  const guests = component.getAllProperties(guestKey);
  check(!organizer ? !guests.length : component.getAllProperties(ownerKey).length === 1 &&
    organizer.getFirstValue() === owner && guests.length, 'Unverified email organizer.');
  const emails = guests.map(p => p.getFirstValue());
  check(new Set(emails).size === emails.length, 'Ambiguous participants.');
  return { organizer, guests, emails };
}

function instant(time) {
  check(time && (time.isDate || time.zone !== ICAL.Timezone.localTimezone),
    'Use a resolved time zone or UTC for invitations.');
  return time.isDate ? time.clone() : time.convertToZone(ICAL.Timezone.utcTimezone);
}

// Construct a fresh message. Never send private notes, alarms or the other guests.
function message(event, owner, to, method, sequence) {
  const cal = new ICAL.Component('vcalendar');
  cal.addPropertyWithValue('version', '2.0');
  cal.addPropertyWithValue('prodid', '-//iCloud MCP//EN');
  cal.addPropertyWithValue('method', method);
  const item = new ICAL.Component('vevent');
  cal.addSubcomponent(item);
  const summary = event.summary;
  check(summary && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(summary) && !/[\r\n\0]/.test(event.uid),
    'Use a single-line title and UID.');
  const start = instant(event.startDate);
  const end = instant(event.endDate);
  check(start.isDate === end.isDate && end.compare(start) > 0, 'Invalid meeting interval.');
  const values = { uid: event.uid, summary, sequence, dtstart: start, dtend: end,
    dtstamp: ICAL.Time.fromJSDate(new Date(), true), organizer: 'mailto:' + owner,
    status: method === 'REQUEST' ? 'CONFIRMED' : 'CANCELLED' };
  for (const [key, value] of Object.entries(values)) item.addPropertyWithValue(key, value);
  const guest = item.addPropertyWithValue('attendee', 'mailto:' + to);
  if (method === 'REQUEST') {
    guest.setParameter('partstat', 'NEEDS-ACTION');
    guest.setParameter('rsvp', 'TRUE');
  }
  const content = cal.toString() + '\r\n';
  check(isDeepStrictEqual(ICAL.parse(content), cal.toJSON()), 'Cannot safely encode the invitation.');
  return { to, method, content, summary, uid: event.uid, sequence };
}

async function saveEmail(ctx, resource, calendar, event, args, action) {
  check(args.attendees.length === 1, 'Email mode requires one recipient per confirmed change.');
  const owner = auth.getCredentials().email.toLowerCase();
  const to = args.attendees[0].toLowerCase();
  const self = await identities(ctx);
  check(self.has(owner) && args.organizerEmail?.toLowerCase() === owner && to !== owner,
    'Confirm the authenticated iCloud address as organizer and a different recipient.');
  check(!self.has(to) || args.confirmExternalMailbox === true,
    'Apple lists this address as yours. Confirm it is a separate external mailbox first.');
  const component = event.component;
  const { organizer, guests, emails } = participants(component, owner);
  const index = emails.indexOf(to);
  const add = action === 'add';
  check(add ? index < 0 : index >= 0, 'Attendee already added or absent. Refresh get-attendee-status.');
  const sequence = (component.getFirstPropertyValue('sequence') ?? 0) + 1;
  check(Number.isSafeInteger(sequence) && sequence > 0 && sequence <= 2147483647, 'Invalid event sequence.');
  const outgoing = message(event, owner, to, add ? 'REQUEST' : 'CANCEL', sequence);
  if (add) {
    if (!organizer) component.addPropertyWithValue(ownerKey, owner);
    component.addPropertyWithValue(guestKey, to);
    emails.push(to);
  } else {
    component.removeProperty(guests[index]);
    emails.splice(index, 1);
    if (!emails.length) component.removeProperty(organizer);
  }
  component.updatePropertyWithValue('sequence', sequence);
  const body = calendar.toString() + '\r\n';
  check(isDeepStrictEqual(ICAL.parse(body), calendar.toJSON()), 'Cannot preserve calendar data during this edit.');
  const response = await ctx.request(resource.url, {
    method: 'PUT', headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'If-Match': resource.etag }, body
  });
  check(response.status !== 412, 'Event changed. Refresh get-attendee-status.');
  check([200, 204].includes(response.status), 'Calendar change not confirmed. No SMTP attempt. Refresh before retrying.');
  try {
    const saved = await ctx.event(resource.url);
    const actual = seriesParts(saved.data).event;
    const roster = participants(actual.component, owner).emails;
    check(actual.uid === event.uid && actual.summary === event.summary &&
      instant(actual.startDate).compare(instant(event.startDate)) === 0 &&
      instant(actual.endDate).compare(instant(event.endDate)) === 0 &&
      actual.component.getFirstPropertyValue('sequence') === sequence &&
      isDeepStrictEqual(roster.sort(), emails.sort()));
  } catch {
    throw new SchedulingError('Calendar changed but the email roster could not be verified. No SMTP attempt. Inspect the event before retrying.');
  }
  try {
    const result = await require('./itip-send').send(outgoing);
    return { eventUrl: resource.url, action, saved: true, transport: 'email', ...result };
  } catch {
    throw new SchedulingError('Calendar saved. Email submission unconfirmed. Check the recipient and event before taking further action. Do not repeat automatically.');
  }
}

module.exports = { saveEmail };
