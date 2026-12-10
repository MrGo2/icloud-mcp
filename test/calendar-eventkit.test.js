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
function resetStore() {
  EK_EVENTS = [
    { id: 'C', title: 'Third', start: now + 3 * DAY, cal: 'Work', location: 'Room 1' },
    { id: 'A', title: 'First', start: now + 1 * DAY, cal: 'Home' },
    { id: 'R', title: 'Weekly', start: now + 2 * DAY, cal: 'Home' },
    { id: 'R', title: 'Weekly', start: now + 9 * DAY, cal: 'Home' },
    { id: 'R', title: 'Weekly', start: now + 16 * DAY, cal: 'Home' },
    { id: 'P', title: 'In progress', start: now - DAY / 24, cal: 'Work' }
  ];
}

const EK_CALENDARS = ['Home', 'Work'];

// Fake EventKit: status starts at `initial` and becomes `afterRequest` once
// access is requested and `pollsToGrant` run-loop turns have passed.
// `ek.pred` keeps the last predicate: the window and calendars the store got.
let ek;
function setEventKit(initial, { afterRequest = initial, pollsToGrant = 1, legacy = false } = {}) {
  ek = { status: initial, afterRequest, pollsToGrant, legacy, requested: null, polls: 0 };
}

function nsDate(ms) {
  return { timeIntervalSince1970: String(ms / 1000), isNil: () => false };
}
function nsArray(items) {
  return { count: items.length, objectAtIndex: (i) => items[i] };
}
function fakeDollar() {
  const store = {
    respondsToSelector: (sel) => sel === 'requestFullAccessToEventsWithCompletion:' && !ek.legacy,
    requestFullAccessToEventsWithCompletion: () => { ek.requested = 'full'; },
    requestAccessToEntityTypeCompletion: () => { ek.requested = 'legacy'; },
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
      calendar: { title: ev.cal }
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
const realRequire = Module.prototype.require;
Module.prototype.require = function (id) {
  if (id === '../utils/applescript') {
    const real = realRequire.apply(this, arguments);
    return {
      ...real,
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
const KEYS = 'calendar,endDate,id,location,startDate,summary';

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
  const object = (folder, uid, hours) => ({
    url: `https://caldav.example/${folder}/${uid}.ics`,
    data: ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', `UID:${uid}`, `DTSTART:${stamp(at(hours))}`,
      `DTEND:${stamp(at(hours + 1))}`, `SUMMARY:${uid}`, 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')
  });
  // The server returns Work first: z and a start together.
  const setDav = (fail) => {
    dav = {
      reports: [],
      calendars: [
        { displayName: 'Work', objects: [object('work', 'z', 2), object('work', 'm', 1)], fail },
        { displayName: 'Home', objects: [object('home', 'a', 2)] },
        { objects: [object('none', 'u', 3)] },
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
    assert(ids(await quiet(() => cloud.listEvents(3, 30))) === 'm,z,a', 'default call changed');
    const { start, end } = dav.reports[dav.reports.length - 1];
    assert(end.slice(-5) === start.slice(-5), 'default call: the end lost its fraction');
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
