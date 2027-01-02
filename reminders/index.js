/**
 * Reminders Module
 * MCP tool definitions for Reminders.app
 * NOTE: Only available in LOCAL mode (AppleScript)
 */

const { z } = require('zod');
const localClient = require('./local-client');
const { formatError } = require('../utils/error-handler');
const { listOutput, listResult } = require('../utils/schemas');
const { isLocalMode } = require('../mode');

/**
 * Check if we're in local mode, return error if not
 */
function requireLocalMode(toolName) {
  if (!isLocalMode()) {
    return formatError(new Error(`${toolName} is only available in LOCAL mode. Use set-mode to switch.`));
  }
  return null;
}

const remindersTools = [
  {
    name: 'list-reminder-lists',
    outputSchema: listOutput('list-reminder-lists'),
    title: 'List Reminder Lists',
    description: 'Lists all reminder lists from Reminders.app (LOCAL mode only)',
    inputSchema: {},
    annotations: {"readOnlyHint":true,"idempotentHint":true,"openWorldHint":false},
    handler: async () => {
      const modeError = requireLocalMode('list-reminder-lists');
      if (modeError) return modeError;

      try {
        const lists = await localClient.listReminderLists();
        return {
          content: [{
            type: 'text',
            text: JSON.stringify(lists, null, 2)
          }],
          structuredContent: listResult(lists)
        };
      } catch (error) {
        return formatError(error, 'list-reminder-lists');
      }
    }
  },
  {
    name: 'list-reminders',
    outputSchema: listOutput('list-reminders'),
    title: 'List Reminders',
    description: 'Lists reminders from a specific list or all lists (LOCAL mode only)',
    inputSchema: {
      listName: z.string().optional().describe('Name of the reminder list (optional, lists all if not provided)'),
      includeCompleted: z.boolean().optional().describe('Include completed reminders (default: false)'),
      count: z.number().int().min(1).max(200).optional().describe('Maximum number of reminders to return (default: 50)')
    },
    annotations: {"readOnlyHint":true,"idempotentHint":true,"openWorldHint":false},
    handler: async ({ listName, includeCompleted = false, count = 50 }) => {
      const modeError = requireLocalMode('list-reminders');
      if (modeError) return modeError;

      try {
        const reminders = await localClient.listReminders(listName, includeCompleted, count);
        return {
          content: [{
            type: 'text',
            text: JSON.stringify(reminders, null, 2)
          }],
          structuredContent: listResult(reminders)
        };
      } catch (error) {
        return formatError(error, 'list-reminders');
      }
    }
  },
  {
    name: 'create-reminder',
    title: 'Create Reminder',
    description: 'Create a task in macOS Reminders (LOCAL) and return its ID. Choose a list with list-reminder-lists. Check search-reminders before retrying to avoid duplicates. Use update-reminder for an existing task.',
    inputSchema: {
      name: z.string().describe('Reminder title (required)'),
      body: z.string().optional().describe('Reminder notes/description'),
      dueDate: z.string().optional().describe('Due date in ISO format (e.g., 2026-01-15T10:00:00)'),
      listName: z.string().optional().describe('Name of the list to add to (default: Reminders)'),
      priority: z.number().int().min(0).max(9).optional().describe('Priority level (0=none, 1=high, 5=medium, 9=low)')
    },
    annotations: {"readOnlyHint":false,"destructiveHint":false,"idempotentHint":false,"openWorldHint":false},
    handler: async (args) => {
      const modeError = requireLocalMode('create-reminder');
      if (modeError) return modeError;

      try {
        const result = await localClient.createReminder(args);
        return {
          content: [{
            type: 'text',
            text: JSON.stringify(result, null, 2)
          }]
        };
      } catch (error) {
        return formatError(error, 'create-reminder');
      }
    }
  },
  {
    name: 'update-reminder',
    title: 'Update Reminder',
    description: 'Edit an existing Apple reminder on macOS (LOCAL). Get reminderId from list-reminders or search-reminders. Supplied values replace existing ones and omitted fields stay unchanged. An empty body clears notes. Use complete-reminder to mark it done. Returns confirmation.',
    inputSchema: {
      reminderId: z.string().describe('ID of the reminder to update (required)'),
      name: z.string().optional().describe('New title'),
      body: z.string().optional().describe('New notes/description'),
      dueDate: z.string().optional().describe('New due date in ISO format'),
      priority: z.number().int().min(0).max(9).optional().describe('New priority level')
    },
    annotations: {"readOnlyHint":false,"destructiveHint":true,"idempotentHint":true,"openWorldHint":false},
    handler: async ({ reminderId, ...updates }) => {
      const modeError = requireLocalMode('update-reminder');
      if (modeError) return modeError;

      try {
        const result = await localClient.updateReminder(reminderId, updates);
        return {
          content: [{
            type: 'text',
            text: JSON.stringify(result, null, 2)
          }]
        };
      } catch (error) {
        return formatError(error, 'update-reminder');
      }
    }
  },
  {
    name: 'complete-reminder',
    title: 'Complete Reminder',
    description: 'Marks a reminder as complete or incomplete (LOCAL mode only)',
    inputSchema: {
      reminderId: z.string().describe('ID of the reminder (required)'),
      completed: z.boolean().optional().describe('Set to true to complete, false to uncomplete (default: true)')
    },
    annotations: {"readOnlyHint":false,"destructiveHint":false,"idempotentHint":true,"openWorldHint":false},
    handler: async ({ reminderId, completed = true }) => {
      const modeError = requireLocalMode('complete-reminder');
      if (modeError) return modeError;

      try {
        const result = await localClient.completeReminder(reminderId, completed);
        return {
          content: [{
            type: 'text',
            text: JSON.stringify(result, null, 2)
          }]
        };
      } catch (error) {
        return formatError(error, 'complete-reminder');
      }
    }
  },
  {
    name: 'delete-reminder',
    title: 'Delete Reminder',
    description: 'Remove a task from macOS Reminders (LOCAL) by ID. Verify the target with list-reminders or search-reminders first. To keep a record of finished work, use complete-reminder instead. Check the returned success flag.',
    inputSchema: {
      reminderId: z.string().describe('ID of the reminder to delete (required)')
    },
    annotations: {"readOnlyHint":false,"destructiveHint":true,"idempotentHint":true,"openWorldHint":false},
    handler: async ({ reminderId }) => {
      const modeError = requireLocalMode('delete-reminder');
      if (modeError) return modeError;

      try {
        const result = await localClient.deleteReminder(reminderId);
        return {
          content: [{
            type: 'text',
            text: JSON.stringify(result, null, 2)
          }]
        };
      } catch (error) {
        return formatError(error, 'delete-reminder');
      }
    }
  },
  {
    name: 'search-reminders',
    title: 'Search Reminders',
    description: 'Search reminders by text in name or body (LOCAL mode only). Skips completed reminders unless includeCompleted is true. Results are sorted by due date.',
    inputSchema: {
      query: z.string().describe('Search text (required)'),
      listName: z.string().optional().describe('Name of the reminder list to search (optional, searches all if not provided)'),
      includeCompleted: z.boolean().optional().describe('Also search completed reminders (default: false). Can be slow in a long history, so set listName too.'),
      count: z.number().int().min(1).max(200).optional().describe('Maximum results to return (default: 25)')
    },
    annotations: {"readOnlyHint":true,"idempotentHint":true,"openWorldHint":false},
    handler: async ({ query, listName, includeCompleted = false, count = 25 }) => {
      const modeError = requireLocalMode('search-reminders');
      if (modeError) return modeError;

      try {
        const results = await localClient.searchReminders(query, count, { listName, includeCompleted });
        return {
          content: [{
            type: 'text',
            text: JSON.stringify(results, null, 2)
          }]
        };
      } catch (error) {
        return formatError(error, 'search-reminders');
      }
    }
  }
];

module.exports = { remindersTools };
