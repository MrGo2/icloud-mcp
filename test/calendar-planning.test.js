'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { z } = require('zod');
const { tools, createTools } = require('../calendar/planning');
const { midnight } = require('../calendar/planning-time');

const timeZone = 'Europe/Madrid';
// Issue #44's moved Madrid occurrence after the spring DST change. See calendar-eventkit.test.js.
const moved = {
  start: new Date('2026-03-30T09:00Z'), end: new Date('2026-03-30T10:00Z'),
  calendarName: 'Work', ref: 'weekly-1.ics', summary: 'Weekly sync', free: false, allDay: false
};
const range = { start: '2026-03-30T09:00:00+02:00', end: '2026-03-30T17:00:00+02:00', timeZone };
async function invoke(name, args, events = [moved]) {
  const read = typeof events === 'function' ? events : async () => events;
  const tool = createTools(read).find(t => t.name === name);
  return tool.handler(args);
}
async function run(...args) {
  const result = await invoke(...args);
  assert.ok(!result.isError, result.content[0].text);
  assert.deepEqual(result.structuredContent, JSON.parse(result.content[0].text));
  assert.doesNotMatch(result.content[0].text, /weekly-1|Weekly sync|Work/);
  return z.object(tools.find(t => t.name === args[0]).outputSchema).parse(result.structuredContent);
}

test('all five definitions are read-only and cannot write or invite', () => {
  assert.equal(tools.length, 5);
  for (const t of tools) {
    assert.equal(t.annotations.readOnlyHint, true);
    assert.equal(t.annotations.destructiveHint, false);
    assert.ok(t.title && t.description);
  }
});

test('busy intervals merge overlap and adjacency, clip to the window and ignore free events', async () => {
  const events = [
    moved, { ...moved, start: new Date('2026-03-30T06:30Z'), end: moved.start },
    { ...moved, end: new Date('2026-03-30T10:30Z') },
    { ...moved, allDay: true, free: true, start: midnight('2026-03-30', timeZone), end: midnight('2026-03-31', timeZone) }
  ];
  const data = await run('get-free-busy', range, events);
  assert.deepEqual(data.busy, [{ start: '2026-03-30T07:00:00.000Z', end: '2026-03-30T10:30:00.000Z' }]);
  assert.deepEqual(data.free, [{ start: '2026-03-30T10:30:00.000Z', end: data.end }]);
  const { eventCount, allDayCount, busyMinutes, freeMinutes } = await run('get-calendar-summary', range, events);
  assert.deepEqual([eventCount, allDayCount, busyMinutes, freeMinutes], [4, 1, 210, 270]);
});

test('back-to-back appointments and padding across the boundary', async () => {
  const args = { ...range, start: moved.end.toISOString(), calendarNames: ['Work'] };
  assert.equal((await run('check-conflicts', args)).available, true);
  const result = await run('check-conflicts', { ...args, bufferMinutes: 15 }, async input => {
    assert.deepEqual(input.calendarNames, args.calendarNames);
    assert.equal(input.start.toISOString(), '2026-03-30T09:45:00.000Z');
    assert.equal(input.end.toISOString(), '2026-03-30T15:15:00.000Z');
    assert.equal(input.timeZone, timeZone);
    return [moved];
  });
  assert.equal(result.conflictCount, 1);
  assert.equal(result.available, false);
});

test('45-minute slots in Madrid with 15 minutes of padding and a lunch break', async () => {
  const data = await run('find-free-slots', {
    ...range, durationMinutes: 45, weekdays: [1], bufferMinutes: 15,
    workingHours: [{ start: '14:00', end: '17:00' }, { start: '09:00', end: '12:30' }]
  });
  assert.deepEqual(data.slots.map(s => s.start.slice(11, 16)), ['07:00', '07:45', '12:00']);
  assert.ok(data.slots.every(s => Date.parse(s.end) - Date.parse(s.start) === 45 * 60000));
});

test('rank suggestions by local preferred time then start, omit weekends by default', async () => {
  const data = await run('suggest-meeting-times', { ...range, durationMinutes: 60 });
  assert.deepEqual(data.slots.map(s => s.start.slice(11, 16)), ['08:00', '07:00', '10:00']);
  const sunday = { start: '2026-03-29T00:00:00Z', end: '2026-03-29T22:00:00Z', timeZone };
  assert.deepEqual((await run('suggest-meeting-times', { ...sunday, durationMinutes: 60 }, [])).slots, []);
});

test('Madrid spring forward and fall back use elapsed minutes and civil-day boundaries', async () => {
  for (const [day, next, hours, starts] of [
    ['2026-03-29', '2026-03-30', 23, []],
    ['2026-10-25', '2026-10-26', 25, ['00:00', '01:00']]
  ]) {
    const start = midnight(day, timeZone);
    const end = midnight(next, timeZone);
    const args = { start: start.toISOString(), end: end.toISOString(), timeZone };
    const summary = await run('get-calendar-summary', args, [{ ...moved, allDay: true, start, end }]);
    assert.equal(summary.busyMinutes, hours * 60);
    assert.equal(summary.freeMinutes, 0);
    const data = await run('find-free-slots', {
      ...args, durationMinutes: 60, workingHours: [{ start: '02:00', end: '03:00' }]
    }, []);
    assert.deepEqual(data.slots.map(s => s.start.slice(11, 16)), starts);
  }
  assert.throws(() => midnight('2026-02-30', timeZone));
  assert.throws(() => midnight('2011-12-30', 'Pacific/Apia'));
});

test('errors, missing timing and invalid requests cannot become free windows', async () => {
  const fail = async () => { throw new Error('Incomplete calendar page'); };
  for (const tool of tools) {
    const args = { ...range, durationMinutes: 60 };
    assert.equal((await invoke(tool.name, args, fail)).isError, true);
    assert.equal((await invoke(tool.name, args, [{ ...moved, end: null }])).isError, true);
  }
  for (const patch of [
    { start: range.end }, { end: '2026-05-30T12:00Z' }, { start: '2026-03-30T09:00:00' },
    { timeZone: 'Mars/Madrid' }, { durationMinutes: 0 }, { limit: 51 },
    { workingHours: [{ start: '14:00', end: '13:00' }] }
  ]) {
    let read = false;
    const result = await invoke('find-free-slots', { ...range, durationMinutes: 45, ...patch },
      async () => { read = true; return []; });
    assert.equal(result.isError, true);
    assert.equal(read, false);
  }
});
