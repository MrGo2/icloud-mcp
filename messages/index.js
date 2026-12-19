/**
 * Messages Module
 * MCP tool definitions for Messages.app
 * Send via AppleScript, read via imsg CLI
 */

const { z } = require('zod');
const localClient = require('./local-client');
const { formatError, formatSuccess, withErrorHandler } = require('../utils/error-handler');
const { listOutput, listResult } = require('../utils/schemas');
const { isLocalMode } = require('../mode');
const { execFile } = require('child_process');
const fs = require('fs');

// Homebrew's prefix differs between Apple Silicon and Intel, and an MCP server
// launched by a GUI client often has a minimal PATH, so probe both.
const IMSG_CANDIDATES = [
  process.env.ICLOUD_MCP_IMSG_PATH,
  process.env.IMSG_PATH,
  '/opt/homebrew/bin/imsg',
  '/usr/local/bin/imsg'
].filter(Boolean);

function resolveImsg() {
  for (const candidate of IMSG_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  // Last resort: let the OS search PATH.
  return 'imsg';
}

// Chats scanned when `since` is set; listing 5,000 takes well under a second.
const SINCE_FETCH_LIMIT = 5000;

function requireLocalMode(toolName) {
  if (!isLocalMode()) {
    return formatError(new Error(`${toolName} is only available in LOCAL mode. Use set-mode to switch.`));
  }
  return null;
}

// Async on purpose: a synchronous call blocks the whole server, so parallel
// reads from a client queue behind each other until they time out (#17).
function execImsg(args) {
  return new Promise((resolve, reject) => {
    execFile(resolveImsg(), args, {
      timeout: 30000,
      encoding: 'utf-8',
      maxBuffer: 64 * 1024 * 1024
    }, (error, stdout, stderr) => {
      if (error) {
        error.stderr = stderr;
        reject(error);
      } else {
        resolve(stdout);
      }
    });
  });
}

async function runImsg(args) {
  let output;
  try {
    output = await execImsg(args);
  } catch (error) {
    const detail = (error.stderr || error.message || '').toString();
    if (detail.includes('permissionDenied')) {
      throw new Error('Full Disk Access required. Grant it to the terminal in System Settings > Privacy & Security > Full Disk Access.');
    }
    if (error.code === 'ENOENT') {
      throw new Error('The imsg CLI was not found. Install it (brew install imsg) or set ICLOUD_MCP_IMSG_PATH.');
    }
    if (error.killed) {
      throw new Error('imsg timed out after 30s');
    }
    throw new Error(detail.trim() || 'imsg failed');
  }

  try {
    return JSON.parse(output);
  } catch {
    // imsg outputs JSONL (one JSON object per line)
    const lines = output.trim().split('\n').filter(Boolean);
    const parsed = lines.map(l => { try { return JSON.parse(l); } catch { return { raw: l }; } });
    return parsed.length === 1 ? parsed[0] : parsed;
  }
}

const messagesTools = [
  {
    name: 'list-chats',
    outputSchema: listOutput('Recent conversations'),
    title: 'List Chats',
    description: 'List recent iMessage and SMS conversations on macOS (LOCAL, requires imsg), newest first. Use since to restrict results to chats active on or after a date. Pass a chat ID to read-messages for its history.',
    inputSchema: {
      limit: z.number().int().min(1).max(1000).optional().describe('Maximum number of conversations to return (default 20)'),
      since: z.string().refine(v => !Number.isNaN(Date.parse(v)), 'since must be an ISO 8601 date')
        .optional().describe('Only conversations with a message at or after this date (ISO 8601, optional)')
    },
    annotations: {"readOnlyHint":true,"idempotentHint":true,"openWorldHint":false},
    handler: withErrorHandler(async ({ limit = 20, since }) => {
      const modeError = requireLocalMode('list-chats');
      if (modeError) return modeError;
      // imsg has no date filter, but returns chats newest first, so fetch a
      // wide window and cut it at `since` here.
      const fetchLimit = since ? Math.max(limit, SINCE_FETCH_LIMIT) : limit;
      const result = await runImsg(['chats', '--limit', String(fetchLimit), '--json']);
      // imsg emits JSONL, and runImsg unwraps a single line to a bare object.
      let chats = Array.isArray(result) ? result : (result ? [result] : []);
      if (since) {
        const cutoff = Date.parse(since);
        chats = chats.filter(c => Date.parse(c.last_message_at) >= cutoff).slice(0, limit);
      }
      return formatSuccess(JSON.stringify(chats, null, 2), listResult(chats));
    }, 'list-chats')
  },
  {
    name: 'read-messages',
    title: 'Read Messages',
    description: 'Read recent iMessage or SMS history on macOS (LOCAL). Get the chat ID from list-chats first. Requires imsg and Full Disk Access to read the Messages database.',
    inputSchema: {
      chatId: z.number().int().describe('Chat ID (rowid from list-chats)'),
      limit: z.number().int().min(1).max(500).optional().describe('Number of messages (default 20)'),
      start: z.string().optional().describe('Start date (ISO 8601, optional)'),
      end: z.string().optional().describe('End date (ISO 8601, optional)'),
      attachments: z.boolean().optional().describe('Include attachment info (default false)')
    },
    annotations: {"readOnlyHint":true,"idempotentHint":true,"openWorldHint":false},
    handler: withErrorHandler(async ({ chatId, limit = 20, start, end, attachments }) => {
      const modeError = requireLocalMode('read-messages');
      if (modeError) return modeError;
      const args = ['history', '--chat-id', String(chatId), '--limit', String(limit), '--json'];
      if (start) args.push('--start', start);
      if (end) args.push('--end', end);
      if (attachments) args.push('--attachments');
      const result = await runImsg(args);
      return formatSuccess(JSON.stringify(result, null, 2));
    }, 'read-messages')
  },
  {
    name: 'send-message',
    title: 'Send Message',
    description: 'Sends an iMessage or SMS to a phone number or email handle, with an optional file attachment. The message is delivered as soon as the tool runs; there is no draft step and no recall.',
    inputSchema: {
      to: z.string().describe('Recipient phone number (with country code) or email'),
      body: z.string().describe('Message content'),
      file: z.string().optional().describe('Path to file attachment (optional)')
    },
    annotations: {"readOnlyHint":false,"destructiveHint":true,"idempotentHint":false,"openWorldHint":true},
    handler: withErrorHandler(async ({ to, body, file }) => {
      const modeError = requireLocalMode('send-message');
      if (modeError) return modeError;
      try {
        const result = await localClient.sendMessage({ to, body });
        return formatSuccess(JSON.stringify(result, null, 2));
      } catch (error) {
        // Fallback to imsg CLI
        try {
          const args = ['send', '--to', to, '--text', body];
          if (file) args.push('--file', file);
          const result = await runImsg(args);
          return formatSuccess(JSON.stringify(result, null, 2));
        } catch (e) {
          throw new Error(`${error.message} (imsg fallback also failed: ${e.message})`);
        }
      }
    }, 'send-message')
  },
  {
    name: 'react-message',
    title: 'React To Message',
    description: 'Send a Tapback in Messages on macOS (LOCAL, requires imsg). Get chatId from list-chats and check recent context with read-messages. imsg selects the target within the chat. You cannot specify a message ID. The reaction is visible to others and repeating it can change the reaction. Use send-message for a text reply.',
    inputSchema: {
      chatId: z.number().int().describe('Conversation ID from list-chats'),
      type: z.enum(['love', 'like', 'dislike', 'laugh', 'emphasis', 'question']).describe('Reaction type')
    },
    annotations: {"readOnlyHint":false,"destructiveHint":true,"idempotentHint":false,"openWorldHint":true},
    handler: withErrorHandler(async ({ chatId, type }) => {
      const modeError = requireLocalMode('react-message');
      if (modeError) return modeError;
      const result = await runImsg(['react', '--chat-id', String(chatId), '--type', type]);
      return formatSuccess(JSON.stringify(result, null, 2));
    }, 'react-message')
  }
];

module.exports = { messagesTools };
