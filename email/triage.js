const { z } = require('zod');
const { isLocalMode } = require('../mode');
const { withErrorHandler, formatSuccess } = require('../utils/error-handler');
const local = require('./local-client');
const cloud = require('./imap-client');

const mailbox = z.string().refine(s => s.trim().length > 0 && !/[\r\n\0]/.test(s), 'Invalid folder name');
const account = z.string().min(1).optional().describe('LOCAL only. Use the account from the message summary.');
const handle = z.string().regex(/^[1-9]\d*$/).refine(v => Number.isSafeInteger(Number(v)), 'Invalid message ID');
const message = {
  uid: handle.describe('Use the ref from the current mode, account and folder.'),
  folder: mailbox.optional().describe('Source folder from the search result. Defaults to inbox.'),
  account
};

function tool(name, title, description, inputSchema, action, idempotentHint = false) {
  return {
    name, title, description, inputSchema,
    annotations: { readOnlyHint: false, destructiveHint: name !== 'create-folder', idempotentHint, openWorldHint: true },
    handler: withErrorHandler(async args => {
      const useLocal = isLocalMode();
      if (!useLocal && args.account !== undefined) throw new Error('The account filter requires LOCAL mode.');
      const client = useLocal ? local : cloud;
      const result = await action(client, { folder: 'inbox', ...args }, useLocal ? [args.account] : []);
      if (result !== true && !result?.success) throw new Error('Mail operation was not confirmed. Check the mailbox before retrying.');
      return formatSuccess(result.message || title + ' succeeded.');
    }, name)
  };
}

const tools = [
  tool('move-email', 'Move Email',
    'Move one message to an existing folder in the same account. Search the destination for its new ref.',
    { ...message, destination: mailbox },
    (c, a, extra) => c.moveEmail(a.uid, a.folder, a.destination, ...extra)),
  tool('delete-email', 'Move Email to Trash',
    'Move a message to Trash. Does not permanently delete or empty a mailbox.',
    message, (c, a, extra) => c.deleteEmail(a.uid, a.folder, ...extra)),
  tool('flag-email', 'Set Email Flag', 'Set or clear the flag on a message without moving it or changing its read state. Use the ref and folder from list-emails or search-emails in the same mode. Include the account for macOS Mail if needed. Replaces the previous flag state and returns confirmation.',
    { ...message, flagged: z.boolean().describe('True to flag the message, false to remove its flag') },
    (c, a, extra) => c.flagEmail(a.uid, a.folder, a.flagged, ...extra), true),
  tool('create-folder', 'Create Mail Folder', 'Create an empty mailbox and return confirmation. Check list-folders first to avoid duplicate names. macOS Mail (LOCAL) requires a unique account and rejects existing names. iCloud IMAP (CLOUD) uses the authenticated account. Use move-email separately to file messages.',
    { name: mailbox.describe('New mailbox name in the target account'), account },
    (c, a, extra) => c.createFolder(a.name, ...extra))
];

module.exports = { tools, mailbox, handle };
