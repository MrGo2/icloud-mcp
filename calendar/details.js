const ICAL = require('ical.js');
const { z } = require('zod');
const { seriesParts } = require('./occurrence');

const minutes = z.number().int().min(0).max(525600);
const cloudFields = {
  alertMinutes: z.union([minutes, z.array(minutes).max(20)]).optional()
    .describe('CLOUD only. Minutes before start for one display alert or up to 20 alerts (0 at start, [] clears display alerts).'),
  showAs: z.enum(['busy', 'free']).optional().describe('CLOUD only. Mark time busy or free.'),
  status: z.enum(['confirmed', 'tentative', 'cancelled']).optional().describe('CLOUD only. Set the event status.')
};
const optionsSchema = z.object(cloudFields);

function cloudOptions(args, local) {
  const values = optionsSchema.parse(args);
  if (local && Object.values(values).some(value => value !== undefined)) {
    throw new Error('alertMinutes, showAs and status require CLOUD mode');
  }
  return values;
}

function alarmLines(alertMinutes, escapedSummary) {
  if (alertMinutes === undefined) return [];
  return [...new Set([].concat(alertMinutes))].flatMap(value => [
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + (escapedSummary || 'Reminder'),
    value ? 'TRIGGER:-PT' + value + 'M' : 'TRIGGER:PT0M', 'END:VALARM'
  ]);
}

function person(property) {
  if (!property) return null;
  return {
    address: property.getFirstValue(),
    name: property.getParameter('cn') || null,
    role: property.getParameter('role') || null,
    response: property.getParameter('partstat') || null,
    rsvp: property.getParameter('rsvp') || null
  };
}

function details(event) {
  const component = event.component;
  const value = name => component.getFirstPropertyValue(name);
  const dates = name => component.getAllProperties(name).flatMap(p => p.getValues().map(String));
  const alarms = component.getAllSubcomponents('valarm').map(alarm => ({
    action: alarm.getFirstPropertyValue('action'),
    trigger: alarm.getFirstPropertyValue('trigger')?.toString(),
    related: alarm.getFirstProperty('trigger')?.getParameter('related') || 'START',
    description: alarm.getFirstPropertyValue('description'),
    repeat: alarm.getFirstPropertyValue('repeat'),
    duration: alarm.getFirstPropertyValue('duration')?.toString()
  }));
  return {
    uid: event.uid, summary: event.summary, location: event.location, description: event.description,
    start: event.startDate?.toString(), end: event.startDate ? event.endDate?.toString() : null,
    timeZone: component.getFirstProperty('dtstart')?.getParameter('tzid') || null,
    endTimeZone: component.getFirstProperty('dtend')?.getParameter('tzid') || null,
    isAllDay: event.startDate?.isDate, url: value('url'), status: value('status')?.toLowerCase(),
    showAs: value('transp') === 'TRANSPARENT' ? 'free' : 'busy',
    organizer: person(component.getFirstProperty('organizer')),
    attendees: component.getAllProperties('attendee').map(person), alarms,
    ...(require('./itip-roster').managed(component) ? require('./itip-roster').roster(component) : {}),
    recurrence: value('rrule')?.toString(), recurrenceId: event.recurrenceId?.toString(),
    skippedDates: dates('exdate'), addedDates: dates('rdate')
  };
}

function readDetails(data, ref) {
  const { event, overrides } = seriesParts(data);
  return { ref, ...details(event), changedOccurrences: overrides.map(c => details(new ICAL.Event(c))) };
}

module.exports = { cloudFields, cloudOptions, alarmLines, readDetails };
