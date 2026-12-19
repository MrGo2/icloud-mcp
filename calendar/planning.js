'use strict';

const { z } = require('zod');
const config = require('../config');
const { formatSuccess, withErrorHandler } = require('../utils/error-handler');

const MINUTE = 60_000;
const instant = z.iso.datetime({ offset: true }).refine(value =>
  !/\.\d{4}/.test(value) && Number.isFinite(Date.parse(value)), 'Use millisecond precision or coarser');
const range = {
  start: instant.describe('Inclusive ISO timestamp with Z or explicit UTC offset.'),
  end: instant.describe('Exclusive ISO timestamp with offset. Maximum 32 elapsed days.'),
  calendarNames: z.array(z.string().min(1).max(512)).min(1).max(64).optional()
    .describe('Calendar names from list-calendars. Default: all calendars in the active connection.'),
  timeZone: z.string().min(1).max(80).optional()
    .describe('IANA zone for local scheduling, e.g. Europe/Madrid. Defaults to the configured server zone.')
};
const padding = {
  bufferMinutes: z.number().int().min(0).max(1440).optional()
    .describe('Leave this many minutes before and after each busy event, including events outside the window. Default 0.')
};
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const slots = {
  ...padding,
  durationMinutes: z.number().int().min(1).max(1440).describe('Required meeting length in elapsed minutes.'),
  limit: z.number().int().min(1).max(50).optional().describe('Maximum alternatives, default 3.'),
  weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7).optional()
    .describe('Allowed local ISO weekdays, Monday 1 through Sunday 7.'),
  workingHours: z.array(z.object({ start: clock, end: z.union([clock, z.literal('24:00')]) })).min(1).max(8).optional()
    .describe('Allowed same-day local HH:mm ranges. Split the day into two ranges to exclude lunch.')
};

const interval = z.object({ start: z.string(), end: z.string() });
const stamp = ms => new Date(ms).toISOString();
const pair = ({ start, end }) => ({ start: stamp(start), end: stamp(end) });
const minuteOfDay = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));

function wallClock(timeZone) {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone, weekday: 'short', hourCycle: 'h23', hour: '2-digit', minute: '2-digit'
  });
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  return ms => {
    const text = formatter.format(ms);
    return { weekday: days.indexOf(text.slice(0, 3)) + 1, minute: minuteOfDay(text.slice(-5)) };
  };
}

function merge(events) {
  const busy = [];
  for (const { start, end } of events) {
    const previous = busy.at(-1);
    if (!previous || start > previous.end) busy.push({ start, end });
    else previous.end = Math.max(previous.end, end);
  }
  return busy;
}

function gaps(start, end, busy) {
  const free = [];
  for (const block of busy) {
    if (start < block.start) free.push({ start, end: block.start });
    start = block.end;
  }
  if (start < end) free.push({ start, end });
  return free;
}

// Traverse actual elapsed minutes, never construct nonexistent local times.
// Each qualifying run lies wholly in one working block on one local day.
function chooseSlots({ free, args, clockAt, hours }, ranked) {
  const { durationMinutes, limit = 3, preferredStart = '10:00' } = args;
  const weekdays = args.weekdays || (ranked ? [1, 2, 3, 4, 5] : [1, 2, 3, 4, 5, 6, 7]);
  const blocks = hours || (ranked ? [[540, 1020]] : [[0, 1440]]);
  const duration = durationMinutes * MINUTE;
  const candidates = [];
  for (const gap of free) {
    let run = 0;
    let previous;
    for (let t = Math.ceil(gap.start / MINUTE) * MINUTE; t + MINUTE <= gap.end; t += MINUTE) {
      const { weekday, minute } = clockAt(t);
      const block = weekdays.includes(weekday) && blocks.find(([lo, hi]) => lo <= minute && minute < hi);
      if (!block || previous?.block !== block || previous.weekday !== weekday) run = 0;
      previous = { block, weekday };
      if (!block || ++run < durationMinutes) continue;
      const end = t + MINUTE;
      const start = end - duration;
      if (!ranked) {
        candidates.push({ start, end });
        if (candidates.length === limit) return candidates;
        run = 0;
      } else {
        const score = Math.abs(clockAt(start).minute - minuteOfDay(preferredStart));
        candidates.push({ start, end, score });
      }
    }
  }
  if (!ranked) return candidates;
  candidates.sort((a, b) => a.score - b.score || a.start - b.start);
  const chosen = [];
  for (const slot of candidates) {
    if (chosen.every(other => other.end <= slot.start || slot.end <= other.start)) chosen.push(slot);
    if (chosen.length === limit) break;
  }
  return chosen;
}

async function plan(args, readSchedule, output) {
  const start = Date.parse(args.start);
  const end = Date.parse(args.end);
  if (!(start < end && end - start <= 32 * 86400000)) {
    throw new Error('Use a positive planning window of at most 32 elapsed days.');
  }
  const timeZone = args.timeZone || config.DEFAULTS.TIMEZONE;
  const clockAt = wallClock(timeZone);
  const hours = args.workingHours?.map(h => [minuteOfDay(h.start), minuteOfDay(h.end)])
    .sort((a, b) => a[0] - b[0]);
  if (hours?.some(([a, b], i) => a >= b || (i && a < hours[i - 1][1]))) {
    throw new Error('Working hours must be positive, non-overlapping ranges within a day.');
  }
  const buffer = (args.bufferMinutes || 0) * MINUTE;
  let rows;
  try {
    rows = await readSchedule({
      start: new Date(start - buffer), end: new Date(end + buffer), calendarNames: args.calendarNames, timeZone
    });
  } catch {
    // Provider errors can include event titles, private URLs or credentials.
    throw new Error('Cannot verify the full schedule. Check calendar access, names and date range before retrying.');
  }
  const events = [];
  let allDayCount = 0;
  let eventCount = 0;
  for (const row of rows) {
    const a = row.start?.getTime();
    const b = row.end?.getTime();
    if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) {
      throw new Error('Incomplete event timing. Cannot determine availability.');
    }
    if (a < end && (b > start || (a === b && a === start))) {
      eventCount++;
      if (row.allDay) allDayCount++;
    }
    if (row.free === true || a === b || a - buffer >= end || b + buffer <= start) continue;
    events.push({ start: Math.max(start, a - buffer), end: Math.min(end, b + buffer) });
  }
  events.sort((a, b) => a.start - b.start);
  const busy = merge(events);
  const free = gaps(start, end, busy);
  return {
    ...pair({ start, end }), timeZone,
    ...output({ args, events, busy, free, eventCount, allDayCount, clockAt, hours })
  };
}

function tool(readSchedule, name, title, description, fields, result, output) {
  const inputSchema = { ...range, ...fields };
  const schema = z.object(inputSchema);
  return {
    name, title, description, inputSchema,
    outputSchema: { ...interval.shape, timeZone: z.string(), ...result },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    handler: withErrorHandler(async args => {
      const data = await plan(schema.parse(args), readSchedule, output);
      return formatSuccess(JSON.stringify(data), data);
    }, name)
  };
}

function createTools(readSchedule) {
  return [
    tool(readSchedule, 'get-free-busy', 'Get Free and Busy Intervals',
      'Return merged busy intervals and their free complement across selected calendars, without event details. Times are UTC. For duration and working hours use find-free-slots.',
      {}, { busy: z.array(interval), free: z.array(interval) }, ({ busy, free }) => {
        if (busy.length > 256) throw new Error('Too many busy intervals. Request a shorter window.');
        return { busy: busy.map(pair), free: free.map(pair) };
      }),
    tool(readSchedule, 'find-free-slots', 'Find Free Slots',
      'Return the earliest non-overlapping UTC slots fitting the requested duration and optional local hours. Defaults to all days, midnight to midnight. Does not book. Recheck availability before creating an event.',
      slots, { slots: z.array(interval) }, state => ({ slots: chooseSlots(state, false).map(pair) })),
    tool(readSchedule, 'check-conflicts', 'Check Calendar Conflicts',
      'Check a proposed start and end before booking. Count overlapping busy events across selected calendars, including any buffer. Back-to-back events are allowed without a buffer. No titles or attendee data are returned.',
      padding, { available: z.boolean(), conflictCount: z.number() },
      ({ events }) => ({ available: events.length === 0, conflictCount: events.length })),
    tool(readSchedule, 'suggest-meeting-times', 'Suggest Meeting Times',
      'Rank non-overlapping UTC alternatives by distance from the preferred local start, earliest first on ties. Defaults to Monday through Friday, 09:00–17:00. Only selected calendars are checked, not external invitees. Does not book.',
      { ...slots, preferredStart: clock.optional().describe('Preferred local HH:mm start, default 10:00.') },
      { slots: z.array(interval) }, state => ({ slots: chooseSlots(state, true).map(pair) })),
    tool(readSchedule, 'get-calendar-summary', 'Get Calendar Summary',
      'Return event and all-day counts plus busy and free minutes for the entire window. Overlaps count once toward busy time. Events marked free count only toward totals. Use list-events for titles.',
      {}, { eventCount: z.number(), allDayCount: z.number(), busyMinutes: z.number(), freeMinutes: z.number() },
      ({ eventCount, allDayCount, busy, free }) => {
        const total = rows => rows.reduce((ms, row) => ms + row.end - row.start, 0) / MINUTE;
        return { eventCount, allDayCount, busyMinutes: total(busy), freeMinutes: total(free) };
      })
  ];
}

const tools = createTools(args => require('./planning-source').readSchedule(args));
module.exports = { tools, createTools };
