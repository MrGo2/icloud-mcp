const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const executor = require('../utils/applescript');

// Reproduce the measured order mismatch with anonymous rows. EventKit returned
// 108 pending reminders, 41 dated, with a different order for tied dates.
function setup(t, { status = 3, change, timeout = false } = {}) {
  const ids = Array.from({ length: 108 }, (_, i) => 'x-apple-reminder:///' + i);
  const rows = ids.map((id, i) => ({
    calendarItemIdentifier: String(i), title: String(i), notes: null, priority: i % 2,
    calendar: { title: String(i % 9) }, isCompleted: false,
    dueDateComponents: i < 41 ? { timeIntervalSince1970: 86400 - i, isNil: () => false } : null
  })).reverse();
  change?.(rows);
  const calls = [];
  const store = {
    calendarsForEntityType: () => [],
    predicateForIncompleteRemindersWithDueDateStartingEndingCalendars: () => ({}),
    fetchRemindersMatchingPredicateCompletion(_, receive) {
      if (!timeout) receive({ count: rows.length, objectAtIndex: i => rows[i] });
    }
  };
  t.mock.method(executor, 'runJXA', async script => {
    if (!script.includes('EKEventStore')) {
      calls.push('app');
      return '[]';
    }
    calls.push('ek');
    if (timeout) throw new Error('Timed out');
    return vm.runInNewContext(script, {
      ObjC: { import() {}, unwrap: v => v }, Application: () => ({
        reminders: { whose: () => ({ id: () => ids }) }
      }),
      $: {
        EKEntityTypeReminder: 1,
        EKEventStore: { authorizationStatusForEntityType: () => status, alloc: { init: store } },
        NSCalendar: { currentCalendar: { dateFromComponents: v => v } }
      }
    });
  });
  delete require.cache[require.resolve('../reminders/local-client')];
  const client = require('../reminders/local-client');
  return { calls, ids, list: client.listReminders, search: client.searchReminders };
}

// Runs the app script against fake lists and counts the Apple Events.
function setupApp(t, lists) {
  const events = [];
  const timeouts = [];
  const query = (rows, label) => new Proxy({}, {
    get: (_, property) => (property === 'whose'
      ? filter => query(rows.filter(r => r.completed === filter.completed), label)
      : () => { events.push(`${label}.${property}`); return rows.map(r => r[property] ?? null); })
  });
  t.mock.method(executor, 'runJXA', async (script, options) => {
    timeouts.push(options?.timeoutMs);
    if (script.includes('EKEventStore')) return 'null';
    return vm.runInNewContext(script, {
      Application: () => ({
        lists: () => Object.entries(lists).map(([name, rows]) => ({ name: () => name, reminders: query(rows, name) }))
      })
    });
  });
  delete require.cache[require.resolve('../reminders/local-client')];
  return { events, timeouts, search: require('../reminders/local-client').searchReminders };
}

test('pending reminders preserve full IDs, date ordering, tie order and the limit', async t => {
  const { calls, ids, list } = setup(t);
  const result = await list(null, false, 50);
  assert.deepEqual(calls, ['ek']);
  assert.deepEqual(result.map(r => r.id), ids.slice(0, 41).reverse().concat(ids.slice(41, 50)));
  assert.equal(result[0].dueDate, new Date(86360000).toISOString());
  assert.equal(result[41].dueDate, null);
  assert.equal(result[41].completed, false);
  assert.equal(result[41].body, '');
});

test('named lists and completed reminders keep the original query', async t => {
  const { calls, list } = setup(t);
  await list('Notes');
  await list(null, true);
  assert.deepEqual(calls, ['app', 'app']);
});

for (const [label, options] of Object.entries({
  denied: { status: 2 }, undecided: { status: 0 }, timeout: { timeout: true },
  missing: { change: rows => rows.pop() },
  duplicate: { change: rows => { rows[0] = rows[1]; } },
  changed: { change: rows => { rows[0].calendarItemIdentifier = 'other'; } },
  completed: { change: rows => { rows[0].isCompleted = true; } }
})) {
  test('retry via Reminders.app on ' + label, async t => {
    const { calls, list } = setup(t, options);
    assert.deepEqual(await list(), []);
    assert.deepEqual(calls, ['ek', 'app']);
  });
}

test('search reads the EventKit snapshot and applies the limit to the matches', async t => {
  const { calls, search } = setup(t, { change: rows => {
    rows.find(r => r.title === '107').notes = 'Buy MILK';
    rows.find(r => r.title === '3').title = 'milk again';
    rows.find(r => r.title === '60').title = 'More milk';
  } });
  assert.deepEqual((await search('Milk')).map(r => r.name), ['milk again', 'More milk', '107']);
  assert.deepEqual((await search('milk', 2)).map(r => r.name), ['milk again', 'More milk']);
  assert.deepEqual(await search('"); throw 1; ("'), []);
  assert.deepEqual(calls, ['ek', 'ek', 'ek']);
});

test('search asks Reminders.app once per property and list, not once per reminder', async t => {
  const many = (prefix, completed) => Array.from({ length: 500 }, (_, i) => ({ id: prefix + i, name: prefix + i, completed, priority: 0 }));
  const milk = (id, completed) => ({ id, name: 'Milk', completed, priority: 0 });
  const { events, timeouts, search } = setupApp(t, {
    Home: [...many('a', true), milk('done', true), milk('open', false)],
    Work: [...many('b', false), milk('work', false)]
  });

  assert.deepEqual((await search('milk')).map(r => r.id), ['open', 'work']);
  assert.equal(events.length, 10);
  assert.ok(timeouts.every(ms => ms > 0) && timeouts.reduce((a, b) => a + b) < 60000, String(timeouts));

  assert.deepEqual((await search('milk', 25, { listName: 'Home' })).map(r => r.id), ['open']);
  assert.ok(events.slice(10).every(event => event.startsWith('Home.')));

  const all = await search('milk', 25, { includeCompleted: true });
  assert.deepEqual(all.map(r => [r.id, r.list, r.completed]), [['done', 'Home', true], ['open', 'Home', false], ['work', 'Work', false]]);
});

test('a search that times out says what to do, and other errors stay as they are', async t => {
  let message = 'Timed out after 40s';
  t.mock.method(executor, 'runJXA', async () => { throw new Error(message); });
  delete require.cache[require.resolve('../reminders/local-client')];
  const { searchReminders } = require('../reminders/local-client');
  await assert.rejects(searchReminders('milk'), { message: 'Search stopped: Reminders.app did not answer in 40s. To read less, set listName to search one list.' });
  await assert.rejects(searchReminders('milk', 25, { listName: 'Home', includeCompleted: true }), /To read less, leave out completed reminders\.$/);
  await assert.rejects(searchReminders('milk', 25, { listName: 'Home' }), { message: 'Search stopped: Reminders.app did not answer in 40s.' });
  message = 'Not allowed';
  await assert.rejects(searchReminders('milk'), { message });
});
