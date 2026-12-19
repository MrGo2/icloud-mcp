'use strict';

const { createHash } = require('node:crypto');
const ICAL = require('ical.js');
const { z } = require('zod');
const auth = require('../auth');
const mail = require('../email/imap-client');
const smtp = require('./itip-send');
const { SchedulingError } = require('./invitations-dav');

function requireRequest(condition) {
  if (!condition) throw new SchedulingError('Expected one valid, non-recurring Inbox invitation addressed to the signed-in iCloud email, with matching sender and organizer.');
}

function single(component, key, optional = false) {
  const properties = component.getAllProperties(key);
  if (optional && !properties.length) return null;
  requireRequest(properties.length === 1);
  return properties[0];
}

function mailbox(header) {
  requireRequest(header?.value?.length === 1);
  const address = header.value[0].address;
  requireRequest(z.email().max(254).regex(/^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+$/).safeParse(address).success);
  return address.toLowerCase();
}

function verifyParticipant(property, email) {
  const uri = property.getFirstValue();
  requireRequest(typeof uri === 'string' && uri.toLowerCase() === 'mailto:' + email);
  for (const key of ['sent-by', 'delegated-to', 'delegated-from', 'member']) {
    requireRequest(property.getParameter(key) == null);
  }
}

function eventTime(property) {
  const value = property.getFirstValue();
  requireRequest(value instanceof ICAL.Time && value.toString() === property.toJSON()[3]);
  if (value.isDate) return value.toString();
  requireRequest(value.zone !== ICAL.Timezone.localTimezone);
  return value.toJSDate().toISOString();
}

function parseRequest(message, messageUid, account) {
  const organizerEmail = mailbox(message.from);
  const attendeeEmail = mailbox(message.to);
  requireRequest(attendeeEmail === account.toLowerCase() && organizerEmail !== attendeeEmail);
  if (message.replyTo) requireRequest(mailbox(message.replyTo) === organizerEmail);
  const headers = message.headerLines || [];
  for (const key of ['from', 'to', 'reply-to']) {
    requireRequest(headers.filter(h => h.key === key).length <= 1);
  }
  requireRequest(!headers.some(h => h.key === 'authentication-results' && /\bdmarc\s*=\s*fail\b/i.test(h.line)));
  const files = message.attachments.filter(a =>
    a.contentType === 'text/calendar' || a.contentType === 'application/ics' || /\.ics$/i.test(a.filename || ''));
  requireRequest(files.length === 1 && files[0].content.length <= 512 * 1024);
  const raw = new TextDecoder('utf-8', { fatal: true }).decode(files[0].content);
  const cal = new ICAL.Component(ICAL.parse(raw));
  requireRequest(cal.name === 'vcalendar' && single(cal, 'method').getFirstValue() === 'REQUEST'
    && single(cal, 'version').getFirstValue() === '2.0'
    && cal.getAllSubcomponents().every(c => ['vevent', 'vtimezone'].includes(c.name)));
  const events = cal.getAllSubcomponents('vevent');
  requireRequest(events.length === 1);
  const component = events[0];
  for (const key of ['recurrence-id', 'rrule', 'rdate', 'exdate', 'exrule', 'duration']) {
    requireRequest(!component.hasProperty(key));
  }
  const status = single(component, 'status', true)?.getFirstValue();
  requireRequest(!status || ['CONFIRMED', 'TENTATIVE'].includes(status.toUpperCase()));
  verifyParticipant(single(component, 'organizer'), organizerEmail);
  verifyParticipant(single(component, 'attendee'), attendeeEmail);
  const uid = single(component, 'uid').getFirstValue();
  const summary = single(component, 'summary').getFirstValue();
  for (const text of [uid, summary]) {
    requireRequest(typeof text === 'string' && text.trim() && text.length <= 1024 && !/\p{Cc}/u.test(text));
  }
  const sequenceProperty = single(component, 'sequence', true);
  const sequence = sequenceProperty ? sequenceProperty.getFirstValue() : 0;
  requireRequest(Number.isInteger(sequence) && sequence >= 0 && sequence <= 2147483647);
  const start = eventTime(single(component, 'dtstart'));
  const end = eventTime(single(component, 'dtend'));
  requireRequest(start.length === end.length && end > start);
  const requestToken = createHash('sha256').update(JSON.stringify([
    messageUid, message.messageId, organizerEmail, attendeeEmail, raw
  ])).digest('hex');
  return { messageUid, organizerEmail, attendeeEmail, summary, start, end, uid, sequence, requestToken };
}

async function inspect({ messageUid }) {
  requireRequest(Number.isSafeInteger(messageUid) && messageUid > 0 && messageUid <= 4294967295);
  try {
    const message = await mail.readParsedEmail(messageUid, 'inbox');
    return parseRequest(message, messageUid, auth.getCredentials().email);
  } catch (error) {
    if (error instanceof SchedulingError) throw error;
    throw new SchedulingError('Cannot read or verify the Inbox calendar request.');
  }
}

// Rebuild only the scheduling fields. Never forward untrusted MIME content,
// private notes, alarms, links, or participant parameters from the sender.
function replyContent(request, response) {
  const calendar = new ICAL.Component('vcalendar');
  calendar.addPropertyWithValue('version', '2.0');
  calendar.addPropertyWithValue('prodid', '-//iCloud MCP//EN');
  calendar.addPropertyWithValue('method', 'REPLY');
  const event = new ICAL.Component('vevent');
  calendar.addSubcomponent(event);
  event.addPropertyWithValue('uid', request.uid);
  event.addPropertyWithValue('sequence', request.sequence);
  event.addPropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(), true));
  for (const [key, stamp] of [['dtstart', request.start], ['dtend', request.end]]) {
    const time = stamp.length === 10 ? ICAL.Time.fromDateString(stamp) : ICAL.Time.fromJSDate(new Date(stamp), true);
    event.addPropertyWithValue(key, time);
  }
  event.addPropertyWithValue('summary', request.summary);
  event.addPropertyWithValue('organizer', 'mailto:' + request.organizerEmail);
  const attendee = event.addPropertyWithValue('attendee', 'mailto:' + request.attendeeEmail);
  attendee.setParameter('partstat', response.toUpperCase());
  return calendar.toString() + '\r\n';
}

async function respond(args) {
  requireRequest(args.confirmScheduling === true && ['accepted', 'tentative', 'declined'].includes(args.response));
  const request = await inspect(args);
  if (request.requestToken !== args.requestToken || request.organizerEmail !== args.organizerEmail?.toLowerCase()
      || request.attendeeEmail !== args.attendeeEmail?.toLowerCase()) {
    throw new SchedulingError('Review the Inbox request again and confirm both addresses and the current request token.');
  }
  const result = await smtp.send({
    to: request.organizerEmail, method: 'REPLY', content: replyContent(request, args.response),
    summary: request.summary, uid: request.uid, sequence: request.sequence
  });
  return { ...result, response: args.response, calendarUpdated: false };
}

module.exports = { inspect, respond };
