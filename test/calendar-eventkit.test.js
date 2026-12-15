#!/usr/bin/env node
/**
 * list-events in LOCAL mode reads EventKit, falling back to Calendar.app (issue #11).
 *
 * runJXA is stubbed: the generated EventKit script runs in a Node vm against a
 * fake `$` whose authorization status is scripted per case. osascript is never
 * called.
 *
 * The second half covers a window the caller chooses (start, end, offset,
 * calendarNames) in the three backends: EventKit, the Calendar.app script run
 * against a fake Application, and CalDAV with tsdav stubbed.
 */

const path = require('path');
const vm = require('vm');
const Module = require('module');
const { z } = require('zod');

// The CalDAV client asks for credentials before it reaches the stubbed tsdav.
process.env.ICLOUD_EMAIL = 'someone@example.com';
process.env.ICLOUD_APP_PASSWORD = 'not-a-real-password';

let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); console.log('  PASS  ' + name); pass++; }
  catch (e) { console.log('  FAIL  ' + name + ' -> ' + e.message); fail++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }

const DAY = 24 * 3600 * 1000;
const now = Date.now();

// EKEvents in the store, deliberately unsorted. The recurring one appears as
// three occurrences sharing the series id, as EventKit expands them.
let EK_EVENTS = [];
const NIL = { isNil: () => true };
// EKRecurrenceRule fakes: frequency 0 daily, 1 weekly, 2 monthly, 3 yearly;
// dayOfTheWeek 1 = Sunday; nil arrays are NIL, as the bridge returns them.
function ekRule({ frequency, interval = 1, days = null, monthDays = null, months = null, end = NIL, wkst = 0 }) {
  return {
    frequency, interval, firstDayOfTheWeek: wkst,
    daysOfTheWeek: days ? nsArray(days.map(([dayOfTheWeek, weekNumber]) => ({ dayOfTheWeek, weekNumber }))) : NIL,
    daysOfTheMonth: monthDays ? nsArray(monthDays) : NIL,
    monthsOfTheYear: months ? nsArray(months) : NIL,
    weeksOfTheYear: NIL, daysOfTheYear: NIL, setPositions: NIL,
    recurrenceEnd: end
  };
}
const WEEKLY_MONDAY = ekRule({ frequency: 1, days: [[2, 0]] });

function resetStore() {
  EK_EVENTS = [
    { id: 'C', title: 'Third', start: now + 3 * DAY, cal: 'Work', location: 'Room 1' },
    { id: 'A', title: 'First', start: now + 1 * DAY, cal: 'Home', allDay: true },
    { id: 'R', title: 'Weekly', start: now + 2 * DAY, cal: 'Home', rule: WEEKLY_MONDAY },
    { id: 'R', title: 'Weekly', start: now + 9 * DAY, cal: 'Home', rule: WEEKLY_MONDAY },
    { id: 'R', title: 'Weekly', start: now + 16 * DAY, cal: 'Home', rule: WEEKLY_MONDAY },
    { id: 'P', title: 'In progress', start: now - DAY / 24, cal: 'Work' }
  ];
}

const EK_CALENDARS = ['Home', 'Work'];

// Fake EventKit: status starts at `initial` and becomes `afterRequest` once
// access is requested and `pollsToGrant` run-loop turns have passed.
// `ek.pred` keeps the last predicate: the window and calendars the store got.
let ek;
function setEventKit(initial, { afterRequest = initial, pollsToGrant = 1, legacy = false } = {}) {
  ek = { status: initial, afterRequest, pollsToGrant, legacy, requested: null, polls: 0, calls: [] };
}

// Series the fake store can fetch by calendarItemIdentifier (update/delete).
let ekItems = new Map();
function ekItem(id, rules) {
  return {
    id, rules: [...rules], isNil: () => false,
    get recurrenceRules() { return nsArray(this.rules); },
    get hasRecurrenceRules() { return this.rules.length > 0; },
    removeRecurrenceRule(rule) { this.rules = this.rules.filter(r => r !== rule); }
  };
}

function nsDate(ms) {
  return { timeIntervalSince1970: String(ms / 1000), isNil: () => false };
}
function nsArray(items) {
  return { count: items.length, objectAtIndex: (i) => items[i], isNil: () => false };
}
function fakeDollar() {
  const store = {
    respondsToSelector: (sel) => sel === 'requestFullAccessToEventsWithCompletion:' && !ek.legacy,
    requestFullAccessToEventsWithCompletion: () => { ek.requested = 'full'; },
    requestAccessToEntityTypeCompletion: () => { ek.requested = 'legacy'; },
    calendarItemWithIdentifier: (id) => ekItems.get(id) || { isNil: () => true },
    removeEventSpanCommitError: (ev, span, commit) => { ek.calls.push(['remove', span, commit]); if (ek.refuse) return false; ekItems.delete(ev.id); return true; },
    saveEventSpanCommitError: (ev, span, commit) => { ek.calls.push(['save', span, commit]); return true; },
    calendarsForEntityType: () => nsArray(EK_CALENDARS.map(title => ({ title }))),
    predicateForEventsWithStartDateEndDateCalendars: (s, e, cals) => (ek.pred = { s, e, cals }),
    // Like the store, only the predicate's calendars (nil: all of them).
    eventsMatchingPredicate: (pred) => nsArray(EK_EVENTS.filter(ev =>
      !pred.cals || pred.cals.items.some(cal => cal.title === ev.cal)).map(ev => ({
      calendarItemIdentifier: ev.id,
      title: ev.title,
      location: ev.location,
      startDate: nsDate(ev.start),
      endDate: nsDate(ev.start + 3600 * 1000),
      calendar: { title: ev.cal },
      // EKEvent's allDay property has the getter isAllDay; that is what the
      // bridge exposes. No `allDay` key here, so reading it would fail the test.
      isAllDay: ev.allDay === true,
      hasRecurrenceRules: !!ev.rule,
      recurrenceRules: ev.rule ? nsArray([ev.rule]) : NIL
    })))
  };
  return Object.assign(() => undefined, {
    EKEntityTypeEvent: 0,
    EKEventStore: {
      alloc: { init: store },
      // EventKit hands the status back as a string through the bridge.
      authorizationStatusForEntityType: () => String(ek.status)
    },
    NSMutableArray: {
      alloc: { get init() { const items = []; return { items, addObject: (o) => items.push(o) }; } }
    },
    NSDate: {
      dateWithTimeIntervalSince1970: (s) => nsDate(s * 1000),
      dateWithTimeIntervalSinceNow: (s) => nsDate(Date.now() + s * 1000)
    },
    NSRunLoop: {
      currentRunLoop: {
        runUntilDate: () => {
          ek.polls++;
          if (ek.requested && ek.polls >= ek.pollsToGrant) ek.status = ek.afterRequest;
        }
      }
    }
  });
}

// Fake Calendar.app for the fallback script: each calendar answers the `whose`
// on startDate. `log` keeps which calendars were queried and with which bounds.
let calendarApp = null;
function setCalendarApp(cals) {
  const log = { queried: [], ops: [] };
  const calendars = cals.map(cal => ({
    events: {
      whose: ({ _and }) => {
        log.queried.push(cal.name);
        if (cal.broken) throw new Error('unreadable');
        const tests = _and.map(({ startDate }) => Object.entries(startDate)[0]);
        log.ops.push(tests.map(([op]) => op).join());
        const rows = cal.events.filter(ev => tests.every(([op, bound]) =>
          op === '_greaterThan' ? ev.start > bound : op === '_greaterThanEquals' ? ev.start >= bound : ev.start < bound));
        const column = (f) => () => rows.map(f);
        return {
          uid: column(r => r.id), summary: column(r => r.title), location: column(() => ''),
          startDate: column(r => new Date(r.start)), endDate: column(r => new Date(r.start + 3600 * 1000))
        };
      }
    }
  }));
  calendars.name = () => cals.map(cal => cal.name);
  calendarApp = { calendars };
  return log;
}

// Fake tsdav: the REPORT is recorded, not evaluated (the server filters).
let dav;
class FakeDAVClient {
  async login() {}
  async fetchCalendars() { return dav.calendars; }
  async fetchCalendarObjects({ calendar, timeRange }) {
    dav.reports.push({ calendar: calendar.displayName, ...timeRange });
    if (calendar.fail) throw new Error('503 Service Unavailable');
    return calendar.objects;
  }
}

let scripts = [];
let appleScriptEvents = [];
let appleScriptReply = 'deleted:direct';
const realRequire = Module.prototype.require;
Module.prototype.require = function (id) {
  if (id === '../utils/applescript') {
    const real = realRequire.apply(this, arguments);
    return {
      ...real,
      runAppleScript: async (script) => { scripts.push(script); return appleScriptReply; },
      runJXA: async (script) => {
        scripts.push(script);
        if (script.includes("ObjC.import('EventKit')")) {
          const ObjC = { import: () => {}, unwrap: (v) => v };
          return vm.runInNewContext(script, { ObjC, $: fakeDollar(), Date, Number, JSON });
        }
        if (calendarApp) {
          return vm.runInNewContext(script, { Application: () => calendarApp, Date, JSON, console: { log: () => {} } });
        }
        return JSON.stringify(appleScriptEvents);
      }
    };
  }
  if (id === 'tsdav') return { DAVClient: FakeDAVClient };
  return realRequire.apply(this, arguments);
};

const client = require(path.join(__dirname, '..', 'calendar', 'local-client'));

let logs = [];
const realError = console.error;
async function quiet(fn) {
  logs = [];
  scripts = [];
  console.error = (...a) => logs.push(a.join(' '));
  try { return await fn(); }
  finally { console.error = realError; }
}
const run = (count, days, page) => quiet(() => (page ? client.listEvents(count, days, page) : client.listEvents(count, days)));
async function rejects(fn, pattern) {
  let message = null;
  try { await quiet(fn); } catch (e) { message = e.message; }
  assert(message !== null, 'expected an error, got none');
  assert(pattern.test(message), 'wrong error: ' + message);
}
const calendarAppCalls = () => scripts.filter(s => s.includes("Application('Calendar')")).length;
const KEYS = 'allDay,calendar,endDate,id,location,recurrence,startDate,summary';

(async () => {
  console.log('\nLOCAL list-events via EventKit');
  resetStore();
  appleScriptEvents = [{ id: 'as-1', summary: 'From Calendar.app', startDate: new Date(now + DAY).toISOString(),
    endDate: null, location: '', calendar: 'Home' }];

  await check('full access (3): EventKit is used, Calendar.app is never scripted', async () => {
    setEventKit(3);
    const r = await run(25, 30);
    assert(calendarAppCalls() === 0, 'Calendar.app was scripted');
    assert(ek.requested === null, 'requested access although already granted');
    assert(r.length === 5, 'got ' + r.length);
    assert(logs.length === 0, 'unexpected log: ' + logs.join('|'));
  });

  await check('output shape matches the Calendar.app path, ISO dates, sorted', async () => {
    setEventKit(3);
    const r = await run(25, 30);
    for (const e of r) {
      assert(Object.keys(e).sort().join(',') === KEYS, 'keys: ' + Object.keys(e));
      assert(new Date(e.startDate).toISOString() === e.startDate, 'not ISO: ' + e.startDate);
      assert(typeof e.summary === 'string' && typeof e.location === 'string');
    }
    for (let i = 1; i < r.length; i++) assert(r[i - 1].startDate <= r[i].startDate, 'not sorted');
    assert(r[0].id === 'A' && r[0].calendar === 'Home');
    assert(r.find(e => e.id === 'C').location === 'Room 1');
    assert(r.find(e => e.id === 'A').location === '', 'nil location must become ""');
  });

  await check('events that started before now are excluded, as before', async () => {
    setEventKit(3);
    assert(!(await run(25, 30)).some(e => e.id === 'P'));
  });

  await check('count slices after sorting; daysAhead bounds the window', async () => {
    setEventKit(3);
    const two = await run(2, 30);
    assert(two.map(e => e.id).join() === 'A,R', two.map(e => e.id).join());
    const week = await run(25, 7);
    assert(week.length === 3, 'got ' + week.length);
  });

  await check('recurring occurrences share the series id and all come back', async () => {
    setEventKit(3);
    const r = await run(25, 30);
    assert(r.filter(e => e.id === 'R').length === 3);
  });

  await check('recurrence comes back as an RRULE on every occurrence; others are null', async () => {
    setEventKit(3);
    const r = await run(25, 30);
    const weekly = r.filter(e => e.id === 'R');
    assert(weekly.length === 3 && weekly.every(e => e.recurrence === 'FREQ=WEEKLY;BYDAY=MO'), JSON.stringify(weekly[0]));
    assert(r.filter(e => e.id !== 'R').every(e => e.recurrence === null), 'non-recurring event has a rule');
  });

  await check('allDay is reported', async () => {
    setEventKit(3);
    const r = await run(25, 30);
    assert(r.find(e => e.id === 'A').allDay === true && r.find(e => e.id === 'C').allDay === false);
  });

  await check('rules with interval, positions, month days, UNTIL, COUNT and WKST round-trip', async () => {
    setEventKit(3);
    const until = Date.UTC(2027, 11, 31, 23, 59, 59);
    const cases = [
      [ekRule({ frequency: 2, interval: 2, days: [[6, -1]], end: { isNil: () => false, endDate: nsDate(until), occurrenceCount: 0 } }),
        'FREQ=MONTHLY;INTERVAL=2;BYDAY=-1FR;UNTIL=20271231T235959Z'],
      [ekRule({ frequency: 3, months: [12], monthDays: [25], end: { isNil: () => false, endDate: NIL, occurrenceCount: 5 } }),
        'FREQ=YEARLY;BYMONTHDAY=25;BYMONTH=12;COUNT=5'],
      [ekRule({ frequency: 0, wkst: 2 }), 'FREQ=DAILY;WKST=MO'],
      [ekRule({ frequency: 1, days: [[2, 0], [4, 0], [9, 0]] }), 'FREQ=WEEKLY;BYDAY=MO,WE'],
      [ekRule({ frequency: 9 }), null]
    ];
    for (const [rule, expected] of cases) {
      EK_EVENTS = [{ id: 'X', title: 'Rule', start: now + DAY, cal: 'Home', rule }];
      const r = await run(25, 30);
      assert(r[0].recurrence === expected, 'got ' + r[0].recurrence + ', want ' + expected);
    }
    resetStore();
  });

  await check('an all-day series reports UNTIL as a date, matching its DATE start', async () => {
    setEventKit(3);
    const until = new Date(2027, 11, 31, 23, 59, 59).getTime();
    const rule = ekRule({ frequency: 3, end: { isNil: () => false, endDate: nsDate(until), occurrenceCount: 0 } });
    EK_EVENTS = [{ id: 'Y', title: 'Yearly', start: now + DAY, cal: 'Home', allDay: true, rule }];
    const r = await run(25, 30);
    resetStore();
    assert(r[0].recurrence === 'FREQ=YEARLY;UNTIL=20271231', 'got ' + r[0].recurrence);
  });

  await check('the Calendar.app fallback reads the all-day flag and the rule too', async () => {
    setEventKit(2);
    await run(25, 30);
    const s = scripts.find(x => x.includes("Application('Calendar')"));
    assert(s && s.includes('evts.alldayEvent()') && s.includes('evts.recurrence()'), 'fallback does not read them');
    assert(/try \{ alldays = evts\.alldayEvent\(\); \} catch/.test(s), 'a calendar without the property would be skipped');
  });

  await check('delete-event with full access: EventKit removes the whole series', async () => {
    setEventKit(3);
    ekItems = new Map([['S', ekItem('S', [WEEKLY_MONDAY])]]);
    scripts = [];
    const r = await client.deleteEvent('S');
    assert(r.success === true && r.method === 'eventkit', JSON.stringify(r));
    assert(ek.calls.length === 1 && ek.calls[0].join() === 'remove,1,true', 'not EKSpanFutureEvents: ' + JSON.stringify(ek.calls));
    assert(!scripts.some(s => s.includes('tell application "Calendar"')), 'Calendar.app scripted anyway');
  });

  await check('a refused EventKit delete leaves the monthly series intact without fallback', async () => {
    setEventKit(3);
    const rule = ekRule({ frequency: 2, end: { isNil: () => false, endDate: NIL, occurrenceCount: 12 } });
    ekItems = new Map([['weekly-1', ekItem('weekly-1', [rule])]]);
    ek.refuse = true;
    scripts = [];
    try {
      const result = await client.deleteEvent('weekly-1');
      assert(!result.success && ekItems.get('weekly-1').rules[0] === rule);
      assert(ek.calls.length === 1 && scripts.length === 1);
    } finally { ek.refuse = false; }
  });

  await check('clearing a recurrence with full access: EventKit strips the rules and saves the series', async () => {
    setEventKit(3);
    const item = ekItem('S', [WEEKLY_MONDAY]);
    ekItems = new Map([['S', item]]);
    scripts = [];
    const r = await client.updateEvent('S', { recurrence: '' });
    assert(r.success === true, JSON.stringify(r));
    assert(item.rules.length === 0 && ek.calls.some(c => c.join() === 'save,1,true'), JSON.stringify(ek.calls));
    assert(!scripts.some(s => s.includes('tell application "Calendar"')), 'Calendar.app scripted anyway');
  });

  await check('write-only (4) or unknown id: EventKit is left alone, Calendar.app does it', async () => {
    setEventKit(4);
    ekItems = new Map([['S', ekItem('S', [WEEKLY_MONDAY])]]);
    scripts = [];
    let r = await client.deleteEvent('S');
    assert(r.method === 'direct' && ek.calls.length === 0 && ek.requested === null, JSON.stringify(r));
    setEventKit(3);
    r = await client.deleteEvent('missing-id');
    assert(r.method === 'direct' && ek.calls.length === 0, 'EventKit acted on an id it could not fetch');
    assert(scripts.some(s => s.includes('tell application "Calendar"')));
  });

  await check('the series id reaches the EventKit script as a JSON string', async () => {
    setEventKit(2);
    scripts = [];
    await client.deleteEvent('x"); $.NSFileManager; ("');
    assert(scripts[0].includes('const id = "x\\"); $.NSFileManager; (\\"";'), scripts[0].split('\n').find(l => l.includes('const id')));
  });

  await check('denied (2): falls back to Calendar.app and says so on stderr', async () => {
    setEventKit(2);
    const r = await run(25, 30);
    assert(ek.requested === null, 'must not request when denied');
    assert(calendarAppCalls() === 1, 'Calendar.app not scripted');
    assert(r.length === 1 && r[0].id === 'as-1');
    assert(logs.some(l => /EventKit unavailable \(status 2\)/.test(l)), 'no fallback log: ' + logs);
  });

  await check('restricted (1): falls back without requesting', async () => {
    setEventKit(1);
    const r = await run(25, 30);
    assert(ek.requested === null && r[0].id === 'as-1' && calendarAppCalls() === 1);
  });

  await check('an EventKit script error falls back too', async () => {
    setEventKit(3);
    EK_EVENTS = null; // eventsMatchingPredicate throws
    const r = await run(25, 30);
    resetStore();
    assert(r[0].id === 'as-1' && logs.some(l => /EventKit unavailable/.test(l)));
  });

  await check('script interpolation is coerced: dates via JSON, timeout via asInt', async () => {
    setEventKit(3);
    await run('5', '10');
    const s = scripts[0];
    assert(/new Date\("\d{4}-\d\d-\d\dT[\d:.]+Z"\)/.test(s), 'dates not JSON-quoted ISO');
    assert(/Date\.now\(\) \+ \d+ \* 1000/.test(s), 'deadline not a bare integer');
    let threw = false;
    try { await run(5, '1; do shell script "x"'); } catch { threw = true; }
    assert(threw, 'non-numeric daysAhead reached the script');
  });

  // Request path. Order matters: access is requested once per process.
  await check('not determined (0): requests full access, polls, then uses EventKit', async () => {
    setEventKit(0, { afterRequest: 3, pollsToGrant: 3 });
    const r = await run(25, 30);
    assert(ek.requested === 'full', 'requested: ' + ek.requested);
    assert(ek.polls >= 3, 'polled ' + ek.polls);
    assert(calendarAppCalls() === 0 && r.length === 5);
  });

  await check('after one request, a still-undecided status falls back without asking again', async () => {
    setEventKit(0, { afterRequest: 3 });
    const r = await run(25, 30);
    assert(ek.requested === null, 'asked twice in one process');
    assert(r[0].id === 'as-1' && logs.some(l => /status 0/.test(l)));
  });

  // Fresh module for the remaining request-path cases.
  const freshClient = () => {
    delete require.cache[require.resolve(path.join(__dirname, '..', 'calendar', 'local-client'))];
    return require(path.join(__dirname, '..', 'calendar', 'local-client'));
  };

  await check('write-only (4) on macOS < 14 API: legacy request, denial ends polling early', async () => {
    const c = freshClient();
    setEventKit(4, { afterRequest: 2, legacy: true });
    logs = []; scripts = [];
    console.error = (...a) => logs.push(a.join(' '));
    let r;
    try { r = await c.listEvents(25, 30); } finally { console.error = realError; }
    assert(ek.requested === 'legacy', 'requested: ' + ek.requested);
    assert(ek.polls === 1, 'kept polling after denial: ' + ek.polls);
    assert(r[0].id === 'as-1' && logs.some(l => /status 2/.test(l)));
  });

  // A window the caller chooses. T0 is in the past on purpose.
  const T0 = Date.UTC(2020, 0, 6, 9);
  const at = (hours) => T0 + hours * 3600 * 1000;
  const iso = (ms) => new Date(ms).toISOString();
  const page = (from, to, extra) => ({ start: new Date(at(from)), end: new Date(at(to)), offset: 0, ...extra });
  const ids = (events) => events.map(e => e.id || e.uid).join();
  // Z and A start together, and every store hands Z back first.
  const windowEvents = () => [
    { id: 'Z', title: 'Tie Z', start: at(2), cal: 'Work' },
    { id: 'A', title: 'Tie A', start: at(2), cal: 'Home' },
    { id: 'S', title: 'At the start', start: at(0), cal: 'Home' },
    { id: 'M', title: 'Middle', start: at(1), cal: 'Work' },
    { id: 'E', title: 'At the end', start: at(4), cal: 'Work' },
    { id: 'B', title: 'Before', start: at(-1), cal: 'Home' }
  ];

  console.log('\nA call without window arguments is left alone');

  await check('events that start together keep the store order, also at the count cut', async () => {
    setEventKit(3);
    EK_EVENTS = [
      { id: 'Z', title: 'Tie Z', start: now + DAY, cal: 'Work' },
      { id: 'A', title: 'Tie A', start: now + DAY, cal: 'Home' }
    ];
    assert(ids(await run(2, 30)) === 'Z,A', 'order changed');
    assert(ids(await run(1, 30)) === 'Z', 'cut changed');
    assert(ek.pred.cals === undefined, 'calendars passed to the predicate');
  });

  console.log('\nLOCAL window via EventKit');

  await check('a past window reaches the predicate; start inclusive, end exclusive', async () => {
    setEventKit(3);
    EK_EVENTS = windowEvents();
    const r = await run(25, 30, page(0, 4));
    assert(ids(r) === 'S,M,A,Z', ids(r));
    assert(Number(ek.pred.s.timeIntervalSince1970) * 1000 === at(0), 'predicate start');
    assert(Number(ek.pred.e.timeIntervalSince1970) * 1000 === at(4), 'predicate end');
    assert(calendarAppCalls() === 0);
  });

  await check('without end, the window runs daysAhead days from its start', async () => {
    setEventKit(3);
    EK_EVENTS = windowEvents();
    await run(25, 7, { start: new Date(at(0)), offset: 0 });
    assert(Number(ek.pred.e.timeIntervalSince1970) * 1000 === at(0) + 7 * DAY, 'predicate end');
  });

  await check('calendarNames reach the predicate as calendars', async () => {
    setEventKit(3);
    EK_EVENTS = windowEvents();
    const r = await run(25, 30, page(0, 4, { calendarNames: ['Work'] }));
    assert(ek.pred.cals.items.map(cal => cal.title).join() === 'Work', 'predicate calendars');
    assert(ids(r) === 'M,Z' && r.every(e => e.calendar === 'Work'), ids(r));
  });

  await check('an unknown calendar is an error, and Calendar.app is not scripted', async () => {
    setEventKit(3);
    EK_EVENTS = windowEvents();
    await rejects(() => client.listEvents(25, 30, page(0, 4, { calendarNames: ['Work', 'Wrok'] })),
      /^Calendar not found: Wrok\./);
    assert(calendarAppCalls() === 0, 'Calendar.app was scripted');
    assert(ek.pred === undefined, 'the store was queried');
  });

  await check('offset pages a window in one order, whatever order the store returns', async () => {
    setEventKit(3);
    EK_EVENTS = windowEvents();
    const first = await run(2, 30, page(0, 4));
    EK_EVENTS.reverse();
    const second = await run(2, 30, page(0, 4, { offset: 2 }));
    const third = await run(2, 30, page(0, 4, { offset: 4 }));
    assert(ids(first) + '|' + ids(second) + '|' + ids(third) === 'S,M|A,Z|', ids(first) + '|' + ids(second) + '|' + ids(third));
  });

  await check('same UID, calendar and start keep the same order across pages', async () => {
    setEventKit(3);
    const [z, a] = windowEvents();
    EK_EVENTS = [z, { ...z, title: a.title }];
    const first = await run(1, 30, page(0, 4));
    EK_EVENTS.reverse();
    const next = await run(1, 30, page(0, 4, { offset: 1 }));
    assert(first[0].summary === a.title && next[0].summary === z.title);
  });

  await check('calendar names are data in the script, never code', async () => {
    setEventKit(3);
    EK_EVENTS = windowEvents();
    const hostile = ['"); throw new Error("injected"); ("', "a'b\\c\nd", 'x\u2028y'];
    let message = '';
    try { await run(25, 30, page(0, 4, { calendarNames: hostile })); } catch (e) { message = e.message; }
    assert(message === `Calendar not found: ${hostile.join(', ')}. list-calendars shows the names.`, message);
    assert(!scripts[0].includes('\u2028'), 'raw line separator in the script');
  });

  console.log('\nLOCAL window via the Calendar.app fallback');
  const appCalendars = (broken) => [
    { name: 'Work', events: windowEvents().filter(e => e.cal === 'Work') },
    { name: 'Home', events: windowEvents().filter(e => e.cal === 'Home') },
    { name: 'Feed', events: [], broken }
  ];

  await check('the window is filtered in Calendar.app: start inclusive, end exclusive', async () => {
    setEventKit(2);
    const log = setCalendarApp(appCalendars());
    const r = await run(25, 30, page(0, 4));
    assert(ids(r) === 'S,M,A,Z', ids(r));
    assert(log.ops.every(op => op === '_greaterThanEquals,_lessThan'), log.ops.join('|'));
    assert(Object.keys(r[0]).sort().join(',') === KEYS, 'keys: ' + Object.keys(r[0]));
  });

  await check('only the named calendars are queried; an unknown name queries none', async () => {
    setEventKit(2);
    let log = setCalendarApp(appCalendars());
    const r = await run(25, 30, page(0, 4, { calendarNames: ['Home'] }));
    assert(ids(r) === 'S,A' && log.queried.join() === 'Home', ids(r) + ' / ' + log.queried);
    log = setCalendarApp(appCalendars());
    await rejects(() => client.listEvents(25, 30, page(0, 4, { calendarNames: ['Home', 'Hmoe'] })),
      /Calendar not found: Hmoe/);
    assert(log.queried.length === 0, 'queried: ' + log.queried);
  });

  await check('an unreadable calendar fails a window, and is still skipped without one', async () => {
    setEventKit(2);
    setCalendarApp(appCalendars(true));
    await rejects(() => client.listEvents(25, 30, page(0, 4)), /Calendar could not be read: Feed/);
    const r = await run(25, 30, page(0, 4, { calendarNames: ['Work', 'Home'] }));
    assert(ids(r) === 'S,M,A,Z', 'not selected, so not read: ' + ids(r));

    const log = setCalendarApp([
      { name: 'Feed', events: [], broken: true },
      { name: 'Work', events: [{ id: 'Z', title: 'Tie Z', start: now + DAY }] },
      { name: 'Home', events: [{ id: 'A', title: 'Tie A', start: now + DAY }] }
    ]);
    assert(ids(await run(25, 30)) === 'Z,A', 'default call changed');
    assert(log.ops.every(op => op === '_greaterThan,_lessThan'), log.ops.join('|'));
  });
  calendarApp = null;

  console.log('\nCLOUD window via CalDAV');
  const cloud = require(path.join(__dirname, '..', 'calendar', 'caldav-client'));
  const stamp = (ms) => iso(ms).replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const object = (folder, uid, hours, base = T0) => ({
    url: `https://caldav.example/${folder}/${uid}.ics`,
    data: ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', `UID:${uid}`, `DTSTART:${stamp(base + hours * 3600000)}`,
      `DTEND:${stamp(base + (hours + 1) * 3600000)}`, `SUMMARY:${uid}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')
  });
  // The server returns Work first: z and a start together.
  const setDav = (fail, upcoming = false) => {
    const base = upcoming ? now : T0;
    dav = {
      reports: [],
      calendars: [
        { displayName: 'Work', objects: [object('work', 'z', 2, base), object('work', 'm', 1, base)], fail },
        { displayName: 'Home', objects: [object('home', 'a', 2, base)] },
        { objects: [object('none', 'u', 3, base)] },
        { displayName: 2026, objects: [] },
        { displayName: 0, objects: [] },
        { displayName: false, objects: [] }
      ]
    };
  };

  await check('the window and the named calendars reach the REPORT', async () => {
    setDav();
    const r = await quiet(() => cloud.listEvents(25, 30, page(0, 4, { calendarNames: ['Home', 'Unnamed Calendar', '2026'] })));
    assert(ids(r) === 'a,u', ids(r));
    assert(dav.reports.map(q => q.calendar).join() === 'Home,,2026', 'queried: ' + dav.reports.map(q => q.calendar));
    // tsdav hands the names "0" and "False" over as 0 and false: still names, not a missing one.
    await quiet(() => cloud.listEvents(25, 30, page(0, 4, { calendarNames: ['0', 'false'] })));
    assert(dav.reports.slice(3).map(q => String(q.calendar)).join() === '0,false', 'queried: ' + dav.reports.slice(3).map(q => q.calendar));
    assert(dav.reports.every(q => q.start === iso(at(0)) && q.end === iso(at(4))), JSON.stringify(dav.reports[0]));
    assert(JSON.stringify((await cloud.getCalendars()).map(cal => cal.displayName)) === '["Work","Home","Unnamed Calendar","2026","0","false"]');
  });

  await check('tsdav cuts the end to whole seconds, so a fraction is rounded up', async () => {
    setDav();
    await quiet(() => cloud.listEvents(25, 30, { start: new Date(at(0)), end: new Date(at(4) + 345), offset: 0 }));
    assert(dav.reports[0].end === iso(at(4) + 1000), dav.reports[0].end);
  });

  await check('without end, the window runs daysAhead days from its start', async () => {
    setDav();
    await quiet(() => cloud.listEvents(25, 7, { start: new Date(at(0)), offset: 0 }));
    const end = new Date(at(0));
    end.setDate(end.getDate() + 7);
    assert(dav.reports[0].start === iso(at(0)) && dav.reports[0].end === end.toISOString(), JSON.stringify(dav.reports[0]));
  });

  await check('offset pages a window in URL order for ties; without one the server order stays', async () => {
    setDav();
    const pages = [];
    for (const offset of [0, 2, 4]) pages.push(ids(await quiet(() => cloud.listEvents(2, 30, page(0, 4, { offset })))));
    assert(pages.join('|') === 'm,a|z,u|', pages.join('|'));
    setDav(false, true);
    assert(ids(await quiet(() => cloud.listEvents(3, 30))) === 'm,z,a', 'default call changed');
    const { start, end } = dav.reports[dav.reports.length - 1];
    assert(end.slice(-5) === start.slice(-5), 'default call: the end lost its fraction');
  });

  // #44 and #50, from the reported-issues reproduction.
  const zone = [
    'BEGIN:VTIMEZONE', 'TZID:Europe/Madrid',
    'BEGIN:DAYLIGHT', 'TZOFFSETFROM:+0100', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
    'DTSTART:19810329T020000', 'TZNAME:CEST', 'TZOFFSETTO:+0200', 'END:DAYLIGHT',
    'BEGIN:STANDARD', 'TZOFFSETFROM:+0200', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
    'DTSTART:19961027T030000', 'TZNAME:CET', 'TZOFFSETTO:+0100', 'END:STANDARD',
    'END:VTIMEZONE'
  ].join('\r\n');

  function calendar(...lines) {
    return ['BEGIN:VCALENDAR', 'VERSION:2.0', zone, 'BEGIN:VEVENT', ...lines,
      'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  }

  function weeklyMeeting() {
    const data = calendar('UID:weekly-1', 'DTSTAMP:20220301T000000Z',
      'DTSTART;TZID=Europe/Madrid:20220307T100000', 'DTEND;TZID=Europe/Madrid:20220307T110000',
      'RRULE:FREQ=WEEKLY', 'SUMMARY:Weekly sync');

    // The skipped and individually rescheduled occurrences described in #44.
    const changed = data.replace('END:VEVENT', [
      'EXDATE;TZID=Europe/Madrid:20260323T100000', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:weekly-1', 'RECURRENCE-ID;TZID=Europe/Madrid:20260330T100000',
      'DTSTART;TZID=Europe/Madrid:20260330T110000', 'DTEND;TZID=Europe/Madrid:20260330T120000',
      'SUMMARY:Weekly sync', 'END:VEVENT'
    ].join('\r\n'));
    return { data, changed };
  }

  await check('page Madrid occurrences after exclusions, moves and DST, with an exclusive end', async () => {
    setDav();
    const { changed } = weeklyMeeting();
    dav.calendars[0].objects = [{ url: 'weekly-1.ics', data: changed }];
    const window = { start: new Date('2026-03-16T09:00Z'), end: new Date('2026-04-13T08:00Z'), calendarNames: ['Work'] };
    const read = offset => quiet(() => cloud.listEvents(2, 30, { ...window, offset }));
    const first = await read(0);
    const second = await read(2);
    const times = [...first, ...second].map(e => e.start.toISOString()).join();
    assert(times === '2026-03-16T09:00:00.000Z,2026-03-30T09:00:00.000Z,2026-04-06T08:00:00.000Z', times);
    assert((await read(3)).length === 0);
  });

  await check('CalDAV ties on one resource are stable if VEVENT order changes', async () => {
    setDav();
    const { changed } = weeklyMeeting();
    const moved = changed.match(/BEGIN:VEVENT[^]*?END:VEVENT/g)[1];
    const other = moved.replace('20260330T100000', '20260323T100000').replace('Weekly sync', 'Moved sync');
    const obj = { url: 'weekly-1.ics', data: changed.replace(moved, moved + '\r\n' + other) };
    dav.calendars[0].objects = [obj];
    const args = { start: new Date('2026-03-30T09:00Z'), end: new Date('2026-03-30T10:00Z'), calendarNames: ['Work'] };
    const read = offset => quiet(() => cloud.listEvents(1, 30, { ...args, offset }));
    const first = await read(0);
    obj.data = changed.replace(moved, other + '\r\n' + moved);
    const next = await read(1);
    assert(first[0].summary === 'Moved sync' && next[0].summary === 'Weekly sync');
  });

  await check('same title and start: page by original RECURRENCE-ID, not attendee or VEVENT order', async () => {
    setDav();
    const { changed } = weeklyMeeting();
    const moved = changed.match(/BEGIN:VEVENT[^]*?END:VEVENT/g)[1];
    const other = moved.replace('20260330T100000', '20260323T100000');
    const withGuest = moved.replace('END:VEVENT', 'ATTENDEE:mailto:user@example.com\r\nEND:VEVENT');
    const obj = { url: 'weekly-1.ics', data: changed.replace(moved, other + '\r\n' + withGuest) };
    dav.calendars[0].objects = [obj];
    const args = { start: new Date('2026-03-30T09:00Z'), end: new Date('2026-03-30T10:00Z'), calendarNames: ['Work'] };
    const read = (offset, count) => quiet(() => cloud.listEvents(count, 30, { ...args, offset }));
    const all = await read(0, 2);
    const first = await read(0, 1);
    obj.data = changed.replace(moved, withGuest + '\r\n' + other);
    const rows = first.concat(await read(1, 1));
    const guests = events => events.map(e => e.attendees.length).join();
    assert(guests(rows) === guests(all), guests(rows) + ' vs ' + guests(all));
    assert(guests(rows) === '0,1' && rows.every(e => e.recurrenceTimeZone === 'Europe/Madrid'));
    assert(rows.map(e => e.recurrenceId).join() === '2026-03-23T10:00:00,2026-03-30T10:00:00');
  });

  await check('an unknown calendar is an error', async () => {
    setDav();
    await rejects(() => cloud.listEvents(25, 30, page(0, 4, { calendarNames: ['Work', 'Wrok'] })),
      /^Calendar not found: Wrok\./);
    assert(dav.reports.length === 0, 'the server was queried');
  });

  await check('a calendar that fails to load fails a window, and is still skipped without one', async () => {
    setDav(true);
    await rejects(() => cloud.listEvents(25, 30, page(0, 4, { calendarNames: ['Work', 'Home'] })),
      /^Calendar could not be read: Work \(503/);
    setDav(true, true);
    assert(ids(await quiet(() => cloud.listEvents(25, 30))) === 'a,u', 'default call changed');
    dav.calendars[2].fail = true;
    await rejects(() => cloud.listEvents(25, 30, page(0, 4, { calendarNames: ['Unnamed Calendar'] })),
      /^Calendar could not be read: Unnamed Calendar \(503/);
  });

  await check('no calendar at all, which is how a failed discovery looks, fails a window', async () => {
    dav = { reports: [], calendars: [] };
    await rejects(() => cloud.listEvents(25, 30, page(0, 4)), /^No calendar found$/);
    assert((await quiet(() => cloud.listEvents(25, 30))).length === 0, 'default call changed');
  });

  console.log('\nlist-events tool');
  const mode = require(path.join(__dirname, '..', 'mode'));
  await quiet(async () => mode.setMode('local'));
  const tool = require(path.join(__dirname, '..', 'calendar')).calendarTools.find(t => t.name === 'list-events');
  const call = (args) => quiet(() => tool.handler(args));
  const conforms = (result) => z.object(tool.outputSchema).safeParse(result.structuredContent).success;

  await check('start and end take ISO 8601 date-times, not bare dates', async () => {
    const schema = z.object(tool.inputSchema);
    for (const start of ['2020-01-06T09:00:00', '2020-01-06T09:00:00Z', '2020-01-06T09:00:00.000Z', '2020-01-06T01:00:00-08:00']) {
      assert(schema.safeParse({ start }).success, 'rejected ' + start);
    }
    for (const bad of [{ start: '2020-01-06' }, { end: 'next week' }, { calendarNames: [] }, { calendarNames: [''] }, { offset: -1 }]) {
      assert(!schema.safeParse(bad).success, 'accepted ' + JSON.stringify(bad));
    }
  });

  await check('a call without window arguments: same text, same structuredContent', async () => {
    setEventKit(3);
    resetStore();
    const r = await call({ count: 2, daysAhead: 30 });
    const text = r.content[0].text;
    assert(/^Upcoming events \(2\):\n\n1\. First\n {3}/.test(text) && /\n\n2\. Weekly\n/.test(text), text);
    assert(/\n {3}ID: R$/.test(text), 'something follows the list: ' + text.slice(-80));
    assert(Object.keys(r.structuredContent).join() === 'items,total' && r.structuredContent.total === 2);
    assert(conforms(r));
    EK_EVENTS = [];
    const none = await call({ daysAhead: 7 });
    assert(none.content[0].text === 'No upcoming events in the next 7 days.', none.content[0].text);
    assert(JSON.stringify(none.structuredContent) === '{"items":[],"total":0}');
  });

  await check('a window is paged to its end: every event once, hasMore and nextOffset', async () => {
    setEventKit(3);
    EK_EVENTS = windowEvents();
    const args = { start: iso(at(0)), end: iso(at(4)), count: 3 };
    const one = await call(args);
    assert(!one.isError && conforms(one), one.content[0].text);
    const s1 = one.structuredContent;
    assert(s1.hasMore === true && s1.nextOffset === 3 && s1.start === iso(at(0)) && s1.total === 3, JSON.stringify(s1));
    assert(s1.source === 'EventKit' && /^Events from EventKit \(3\):\n\n1\. At the start\n/.test(one.content[0].text), one.content[0].text);
    assert(one.content[0].text.endsWith(`repeat the call with start "${iso(at(0))}" and offset 3.`), one.content[0].text.slice(-90));

    EK_EVENTS.reverse();
    const two = await call({ ...args, start: s1.start, offset: s1.nextOffset });
    const s2 = two.structuredContent;
    assert(conforms(two) && s2.hasMore === false && !('nextOffset' in s2) && s2.total === 1, JSON.stringify(s2));
    assert(/^Events from EventKit \(1\):\n\n4\. Tie Z\n/.test(two.content[0].text) && !/More events remain/.test(two.content[0].text));
    assert([...s1.items, ...s2.items].map(e => e.ref).join() === 'S,M,A,Z');

    const exact = await call({ ...args, count: 4 });
    assert(exact.structuredContent.hasMore === false && exact.structuredContent.total === 4, 'a full last page has more');
  });

  await check('an empty page still says which window it read and that nothing remains', async () => {
    setEventKit(3);
    EK_EVENTS = windowEvents();
    const args = { start: iso(at(0)), end: iso(at(4)) };
    const expected = (start) => JSON.stringify({ items: [], total: 0, start, source: 'EventKit', hasMore: false });
    const past = await call({ ...args, offset: 9 });
    assert(past.content[0].text === 'No events in this window from offset 9 (source: EventKit).', past.content[0].text);
    assert(conforms(past) && JSON.stringify(past.structuredContent) === expected(iso(at(0))), JSON.stringify(past.structuredContent));
    const empty = await call({ start: iso(at(10)), end: iso(at(11)) });
    assert(empty.content[0].text === 'No events in this window (source: EventKit).', empty.content[0].text);
    assert(conforms(empty) && JSON.stringify(empty.structuredContent) === expected(iso(at(10))), JSON.stringify(empty.structuredContent));
  });

  await check('calendarNames alone reads from now, and reports the start to page from', async () => {
    setEventKit(3);
    resetStore();
    const before = Date.now();
    const r = await call({ calendarNames: ['Work'], count: 1 });
    const s = r.structuredContent;
    assert(s.items.length === 1 && s.items[0].ref === 'C' && s.hasMore === false, JSON.stringify(s));
    assert(Date.parse(s.start) >= before && Date.parse(s.start) <= Date.now(), s.start);
    assert(z.object(tool.inputSchema).safeParse({ start: s.start, offset: 1 }).success, 'start cannot be passed back');
  });

  await check('the result names the backend that answered, so a caller can see it change', async () => {
    setEventKit(2);
    setCalendarApp(appCalendars());
    const r = await call({ start: iso(at(0)), end: iso(at(4)) });
    calendarApp = null;
    assert(conforms(r) && r.structuredContent.source === 'Calendar.app', JSON.stringify(r.structuredContent));
    assert(/^Events from Calendar\.app \(4\):\n/.test(r.content[0].text), r.content[0].text.slice(0, 60));
  });

  await check('refused: offset without start, end not after start, more than four years', async () => {
    setEventKit(3);
    resetStore();
    const refused = async (args, pattern) => {
      const r = await call(args);
      assert(r.isError && pattern.test(r.content[0].text), JSON.stringify(args) + ' -> ' + r.content[0].text);
      assert(scripts.length === 0, 'the store was read');
    };
    await refused({ offset: 25 }, /offset needs start/);
    await refused({ start: iso(at(4)), end: iso(at(4)) }, /end must be after start$/);
    await refused({ end: iso(at(0)) }, /end must be after start \(start defaults to now\)/);
    await refused({ start: iso(at(0)), end: iso(at(0) + 1461 * DAY) }, /longer than 1460 days/);
    assert(!(await call({ start: iso(at(0)), end: iso(at(0) + 1460 * DAY) })).isError, 'four years refused');
  });

  await check('#50 the lookahead and next page cross occurrence 100000', async () => {
    setDav();
    const data = weeklyMeeting().data.replace('FREQ=WEEKLY', 'FREQ=MINUTELY;INTERVAL=10');
    dav.calendars[0].objects = [{ url: 'weekly-1.ics', data }];
    const args = { start: '2026-03-23T00:00:00Z', end: '2028-02-29T00:00:00Z', offset: 99950, count: 50, calendarNames: ['Work'] };
    await quiet(async () => mode.setMode('cloud'));
    try {
      const schema = z.object(tool.inputSchema);
      const first = await call(schema.parse(args));
      assert(!first.isError, first.content[0].text.slice(0, 100));
      assert(conforms(first) && first.structuredContent.nextOffset === 100000);
      const next = await call(schema.parse({ ...args, offset: first.structuredContent.nextOffset }));
      assert(!next.isError && conforms(next) && next.structuredContent.nextOffset === 100050);
      const rows = [...first.structuredContent.items, ...next.structuredContent.items];
      assert(rows.length === 100 && rows.every((e, i) => !i || new Date(e.start) - new Date(rows[i - 1].start) === 600000));
    } finally { await quiet(async () => mode.setMode('local')); }
  });

  await check('#50 dense 1460-day window keeps its last permitted page', async () => {
    setDav();
    const data = weeklyMeeting().data.replace('FREQ=WEEKLY', 'FREQ=MINUTELY;INTERVAL=10');
    dav.calendars[0].objects = [{ url: 'weekly-1.ics', data }];
    const start = '2026-03-23T00:00:00Z';
    const args = { start, end: iso(Date.parse(start) + 1460 * DAY), count: 50, calendarNames: ['Work'] };
    await quiet(async () => mode.setMode('cloud'));
    try {
      const first = await call({ ...args, offset: 199950 });
      assert(conforms(first) && first.structuredContent.nextOffset === 200000);
      const last = await call({ ...args, offset: first.structuredContent.nextOffset });
      assert(!last.isError && conforms(last), last.content[0].text.slice(0, 100));
      const page = last.structuredContent;
      assert(page.items.length === 50 && page.hasMore && page.truncated && page.nextOffset === undefined);
      assert(/shorter date window/.test(last.content[0].text) && !last.content[0].text.includes('offset undefined'));
      assert(new Date(page.items[0].start) - new Date(first.structuredContent.items.at(-1).start) === 600000);
    } finally { await quiet(async () => mode.setMode('local')); }
  });

  await check('two dense resources share the global page, including ties across pages', async () => {
    setDav();
    const data = weeklyMeeting().data.replace('FREQ=WEEKLY', 'FREQ=MINUTELY;INTERVAL=10');
    const objects = ['work/z.ics', 'home/a.ics'].map(url => ({ url, data }));
    dav.calendars[0].objects = objects;
    const start = new Date('2026-03-23T00:00:00Z');
    const args = { start, end: new Date(+start + 1460 * DAY), calendarNames: ['Work'] };
    const read = offset => quiet(() => cloud.listEvents(3, 30, { ...args, offset }));
    const first = await read(999);
    objects.reverse();
    const rows = first.concat(await read(1002));
    assert(rows.map(e => e.url).join() === 'work/z.ics,home/a.ics,work/z.ics,home/a.ics,work/z.ics,home/a.ics');
    assert(rows[1].start - rows[0].start === 600000 && rows[1].start - rows[2].start === 0);
  });

  await check('schema and handler reject invalid paging before reading calendars', async () => {
    const schema = z.object(tool.inputSchema);
    assert(schema.safeParse({ start: iso(at(0)), offset: 200000 }).success);
    for (const bad of [{ count: 51 }, { offset: -1 }, { offset: 1.5 }, { offset: 200001 }, { offset: Number.MAX_SAFE_INTEGER }, { count: 0 }]) {
      const args = { start: iso(at(0)), ...bad };
      assert(!schema.safeParse(args).success, 'schema accepted ' + JSON.stringify(bad));
      assert((await call(args)).isError, 'handler accepted ' + JSON.stringify(bad));
    }
  });

  await check('at the offset limit a final page works, an unusable continuation is never advertised', async () => {
    const original = cloud.listEvents;
    const rows = cloud.eventsInWindow(weeklyMeeting().data, 'weekly-1.ics', new Date('2026-03-23'), new Date('2026-04-06'));
    await quiet(async () => mode.setMode('cloud'));
    try {
      cloud.listEvents = async (count, days, page) => {
        page.source = 'CalDAV';
        return rows.slice(0, count);
      };
      const args = { start: '2026-03-23T00:00:00Z', offset: 200000 };
      const last = await call({ ...args, count: 2 });
      assert(conforms(last) && !last.structuredContent.hasMore);
      const overflow = await call({ ...args, count: 1 });
      assert(conforms(overflow) && overflow.structuredContent.items.length === 1 && overflow.structuredContent.truncated && /shorter date window/.test(overflow.content[0].text));
    } finally {
      cloud.listEvents = original;
      await quiet(async () => mode.setMode('local'));
    }
  });

  await check('#44 a single weekly master spans the 50-event page limit', async () => {
    setDav();
    dav.calendars[0].objects = [{ url: 'weekly-1.ics', data: weeklyMeeting().data }];
    const args = { start: '2026-03-16T09:00:00Z', end: '2027-03-15T09:00:00Z', count: 50, calendarNames: ['Work'] };
    await quiet(async () => mode.setMode('cloud'));
    try {
      const first = (await call(args)).structuredContent;
      assert(first.items.length === 50 && first.hasMore && first.nextOffset === 50);
      const last = (await call({ ...args, offset: first.nextOffset })).structuredContent;
      assert(last.items.length === 2 && !last.hasMore && last.nextOffset === undefined);
      const starts = [...first.items, ...last.items].map(e => new Date(e.start).toISOString());
      assert(new Set(starts).size === 52 && starts[51] === '2027-03-08T09:00:00.000Z', starts[51]);
    } finally {
      await quiet(async () => mode.setMode('local'));
    }
  });

  await check('cloud mode pages the same way', async () => {
    setDav();
    await quiet(async () => mode.setMode('cloud'));
    try {
      const one = await call({ start: iso(at(0)), end: iso(at(4)), count: 3 });
      const two = await call({ start: iso(at(0)), end: iso(at(4)), count: 3, offset: one.structuredContent.nextOffset });
      assert(conforms(one) && conforms(two) && one.structuredContent.hasMore && !two.structuredContent.hasMore);
      assert([...one.structuredContent.items, ...two.structuredContent.items].map(e => e.uid).join() === 'm,a,z,u');
      assert(one.structuredContent.source === 'CalDAV' && /^Events from CalDAV \(1\):\n\n4\. u\n/.test(two.content[0].text), two.content[0].text);
    } finally {
      await quiet(async () => mode.setMode('local'));
    }
  });

  console.log('\n' + '='.repeat(56));
  console.log(fail === 0 ? 'ALL PASS (' + pass + ')' : 'PASS ' + pass + '  FAIL ' + fail);
  process.exit(fail === 0 ? 0 : 1);
})();
