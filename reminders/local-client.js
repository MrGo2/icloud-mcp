/**
 * Local Reminders Client
 * Accesses Reminders.app via AppleScript
 */

const { runAppleScript, runJXA, escapeAppleScript, escapeJXA, asInt, asBool, appleScriptDateStmts } = require('../utils/applescript');
const { pendingReminders } = require('./eventkit');

/**
 * List all reminder lists
 * @returns {Promise<Array>} - List of reminder lists
 */
async function listReminderLists() {
  // Names and ids only, fetched as two batch calls. Counting reminders per
  // list forces one Apple Event round-trip per reminder over the full
  // history (completed included) and hangs for minutes on a real database.
  const script = `
    const reminders = Application('Reminders');
    const lists = reminders.lists;
    const names = lists.name();
    const ids = lists.id();
    let result = [];

    for (let i = 0; i < names.length; i++) {
      result.push({ id: ids[i], name: names[i] });
    }

    JSON.stringify(result);
  `;

  const result = await runJXA(script);
  return result ? JSON.parse(result) : [];
}

/**
 * List reminders from a list
 * @param {string} listName - List name (optional, defaults to all)
 * @param {boolean} includeCompleted - Include completed reminders
 * @param {number} count - Max reminders to return
 * @returns {Promise<Array>} - List of reminders
 */
async function listReminders(listName = null, includeCompleted = false, count = 50) {
  const limit = asInt(count, 50);
  if (!listName && !asBool(includeCompleted)) {
    try {
      const source = `JSON.stringify((${pendingReminders})(${limit}));`;
      const rows = JSON.parse(await runJXA(source, { timeoutMs: 12000 }));
      if (Array.isArray(rows)) return rows;
    } catch {
      // The app can still work without EventKit or when the snapshot times out.
    }
  }

  const script = `
    const reminders = Application('Reminders');
    let allReminders = [];
    const includeCompleted = ${asBool(includeCompleted)};
    const targetListName = ${listName ? `"${escapeJXA(listName)}"` : 'null'};

    const lists = reminders.lists();
    for (let i = 0; i < lists.length; i++) {
      const list = lists[i];
      const name = list.name();
      if (targetListName && name !== targetListName) continue;

      // One Apple Event per property per list (issue #28).
      const rows = includeCompleted ? list.reminders : list.reminders.whose({ completed: false });
      const ids = rows.id();
      if (!ids.length) continue;
      const names = rows.name();
      const bodies = rows.body();
      const dates = rows.dueDate();
      const priorities = rows.priority();
      const completed = includeCompleted ? rows.completed() : null;
      if ([names, bodies, dates, priorities, completed].some(column => column && column.length !== ids.length)) {
        throw new Error('Reminders changed during the read. Please retry.');
      }
      for (let j = 0; j < ids.length; j++) {
        const due = dates[j];
        allReminders.push({
          id: ids[j],
          name: names[j],
          body: bodies[j] || '',
          completed: includeCompleted ? completed[j] : false,
          dueDate: due instanceof Date && !isNaN(due.getTime()) ? due.toISOString() : null,
          priority: priorities[j],
          list: name
        });
      }
    }

    // Sort by due date (nulls at end)
    allReminders.sort(function(a, b) {
      if (!a.dueDate && !b.dueDate) return 0;
      if (!a.dueDate) return 1;
      if (!b.dueDate) return -1;
      return new Date(a.dueDate) - new Date(b.dueDate);
    });

    JSON.stringify(allReminders.slice(0, ${limit}));
  `;

  const result = await runJXA(script, { timeoutMs: 60000 });
  return result ? JSON.parse(result) : [];
}

/**
 * Create a new reminder
 * @param {Object} options - Reminder options
 * @returns {Promise<Object>} - Created reminder info
 */
async function createReminder({ name, body, dueDate, listName = 'Reminders', priority = 0 }) {
  let properties = [`name:"${escapeAppleScript(name)}"`];

  if (body) properties.push(`body:"${escapeAppleScript(body)}"`);
  if (priority) properties.push(`priority:${asInt(priority, 0)}`);

  let script = `
    tell application "Reminders"
      tell list "${escapeAppleScript(listName)}"
        set newReminder to make new reminder with properties {${properties.join(', ')}}
  `;

  if (dueDate) {
    script += `
        ${appleScriptDateStmts('theDue', new Date(dueDate))}
        set due date of newReminder to theDue
    `;
  }

  script += `
        return id of newReminder
      end tell
    end tell
  `;

  const id = await runAppleScript(script);
  return { success: true, id, message: 'Reminder created successfully' };
}

/**
 * Update a reminder
 * @param {string} reminderId - Reminder ID
 * @param {Object} updates - Fields to update
 * @returns {Promise<Object>} - Result
 */
async function updateReminder(reminderId, { name, body, dueDate, priority }) {
  let updateCommands = [];

  if (name) updateCommands.push(`set name of theReminder to "${escapeAppleScript(name)}"`);
  if (body !== undefined) updateCommands.push(`set body of theReminder to "${escapeAppleScript(body || '')}"`);
  if (priority !== undefined) updateCommands.push(`set priority of theReminder to ${asInt(priority, 0)}`);
  let dateSetup = [];
  if (dueDate) {
    dateSetup.push(appleScriptDateStmts('theDue', new Date(dueDate)));
    updateCommands.push('set due date of theReminder to theDue');
  }
  if (dueDate === null) updateCommands.push(`set due date of theReminder to missing value`);

  const script = `
    tell application "Reminders"
      ${dateSetup.join('\n      ')}
      set allLists to lists
      repeat with theList in allLists
        try
          set theReminder to reminder id "${escapeAppleScript(reminderId)}" of theList
          ${updateCommands.join('\n          ')}
          return "updated"
        end try
      end repeat
      return "not found"
    end tell
  `;

  const result = await runAppleScript(script);
  if (result === 'not found') {
    return { success: false, message: 'Reminder not found' };
  }
  return { success: true, message: 'Reminder updated successfully' };
}

/**
 * Mark a reminder as complete/incomplete
 * @param {string} reminderId - Reminder ID
 * @param {boolean} completed - Completion status
 * @returns {Promise<Object>} - Result
 */
async function completeReminder(reminderId, completed = true) {
  const script = `
    tell application "Reminders"
      set allLists to lists
      repeat with theList in allLists
        try
          set theReminder to reminder id "${escapeAppleScript(reminderId)}" of theList
          set completed of theReminder to ${asBool(completed, true)}
          return "done"
        end try
      end repeat
      return "not found"
    end tell
  `;

  const result = await runAppleScript(script);
  if (result === 'not found') {
    return { success: false, message: 'Reminder not found' };
  }
  return { success: true, message: `Reminder marked as ${completed ? 'complete' : 'incomplete'}` };
}

/**
 * Delete a reminder
 * @param {string} reminderId - Reminder ID
 * @returns {Promise<Object>} - Result
 */
async function deleteReminder(reminderId) {
  const script = `
    tell application "Reminders"
      set allLists to lists
      repeat with theList in allLists
        try
          set theReminder to reminder id "${escapeAppleScript(reminderId)}" of theList
          delete theReminder
          return "deleted"
        end try
      end repeat
      return "not found"
    end tell
  `;

  const result = await runAppleScript(script);
  if (result === 'not found') {
    return { success: false, message: 'Reminder not found' };
  }
  return { success: true, message: 'Reminder deleted successfully' };
}

/**
 * Search reminders
 * @param {string} query - Search query
 * @param {number} count - Max results
 * @returns {Promise<Array>} - Matching reminders
 */
async function searchReminders(query, count = 25) {
  const searchTerm = escapeJXA(query.toLowerCase());
  const limit = asInt(count, 25);

  const script = `
    const reminders = Application('Reminders');
    const lists = reminders.lists();
    let results = [];

    for (let list of lists) {
      const rems = list.reminders();
      for (let r of rems) {
        if (results.length >= ${limit}) break;

        const name = (r.name() || '').toLowerCase();
        const body = (r.body() || '').toLowerCase();

        if (name.includes("${searchTerm}") || body.includes("${searchTerm}")) {
          results.push({
            id: r.id(),
            name: r.name(),
            body: r.body() || '',
            completed: r.completed(),
            dueDate: r.dueDate() ? r.dueDate().toISOString() : null,
            priority: r.priority(),
            list: list.name()
          });
        }
      }
    }

    JSON.stringify(results);
  `;

  const result = await runJXA(script);
  return result ? JSON.parse(result) : [];
}

module.exports = {
  listReminderLists,
  listReminders,
  createReminder,
  updateReminder,
  completeReminder,
  deleteReminder,
  searchReminders
};
