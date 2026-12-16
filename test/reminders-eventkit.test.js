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
  return { calls, ids, list: require('../reminders/local-client').listReminders };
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
