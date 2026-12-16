/**
 * Email module for iCloud MCP
 * Provides email tools via IMAP/SMTP or Mail.app
 */

const { z } = require('zod');
const cloudClient = require('./imap-client');
const smtpClient = require('./smtp-client');
const localClient = require('./local-client');
const { isLocalMode } = require('../mode');
const { formatSuccess, formatError, withErrorHandler } = require('../utils/error-handler');
const { listOutput, listResult } = require('../utils/schemas');
const { formatDate, formatRelative } = require('../utils/date-utils');
const config = require('../config');

/**
 * Normalize a message summary to one shape regardless of mode.
 *
 * Cloud (IMAP) returns a uid plus a raw `flags` array; local (Mail.app)
 * returns an id plus a boolean `read`. Downstream sees `ref` (the handle you
 * pass back to read/mark) and `unread`.
 */
function normalizeEmail(email, local) {
  if (local) {
    return { ...email, ref: String(email.id), unread: email.read === false };
  }
  return { ...email, ref: String(email.uid), unread: !(email.flags || []).includes('\\Seen') };
}

// A Mail.app ID can coincide with an unrelated IMAP UID after a mode switch.
function useLocalMail(account) {
  const local = isLocalMode();
  if (!local && account !== undefined) {
    throw new Error('The account filter requires LOCAL mode. In CLOUD, use a UID from the current mailbox.');
  }
  return local;
}

/**
 * Handler: List emails
 */
async function handleListEmails(args) {
  const folder = args.folder || 'inbox';
  const count = Math.min(args.count || 25, config.DEFAULTS.MAX_RESULTS);

  const local = useLocalMail(args.account);
  const emails = (local
    ? await localClient.listEmails(folder, count, args.account)
    : await cloudClient.listEmails(folder, count)
  ).map(e => normalizeEmail(e, local));

  if (emails.length === 0) {
    return formatSuccess(`No emails found in ${folder}.`, listResult([]));
  }

  const lines = emails.map((email, i) => {
    const unread = email.unread ? '[UNREAD] ' : '';
    const date = formatRelative(new Date(email.date));
    return `${i + 1}. ${unread}${email.subject}\n   From: ${email.from}${email.account ? `\n   Account: ${email.account}` : ''}\n   Date: ${date}\n   ${local ? 'ID' : 'UID'}: ${email.ref}`;
  });

  return formatSuccess(`Emails in ${folder} (${emails.length}):\n\n${lines.join('\n\n')}`, listResult(emails));
}

/**
 * Handler: Read email
 */
async function handleReadEmail(args) {
  if (!args.uid) {
    return formatError(new Error('Email UID is required'));
  }

  const folder = args.folder || 'inbox';
  const local = useLocalMail(args.account);

  const email = local
    ? await localClient.readEmail(args.uid, folder, args.account)
    : await cloudClient.readEmail(args.uid, folder);

  // Mail.app returns the body as `body`; mailparser returns `text`.
  let body = email.text || email.body || '';
  if (body.length > config.DEFAULTS.EMAIL_BODY_MAX_LENGTH) {
    body = body.substring(0, config.DEFAULTS.EMAIL_BODY_MAX_LENGTH) + '\n... (truncated)';
  }

  const attachments = email.attachments || [];
  const attachmentInfo = attachments.length > 0
    ? `\n\nAttachments (${attachments.length}):\n${attachments.map(a => `- ${a.filename}${a.size ? ` (${Math.round(a.size / 1024)}KB)` : ''}`).join('\n')}`
    : '';

  return formatSuccess(
    `Subject: ${email.subject}
From: ${email.from}${email.account ? `\nAccount: ${email.account}` : ''}
To: ${email.to}${email.cc && email.cc.length ? `\nCC: ${email.cc}` : ''}
Date: ${formatDate(email.date)}
${local ? 'ID' : 'UID'}: ${email.uid || email.id}

---

${body}${attachmentInfo}`
  );
}

/**
 * Handler: Send email
 */
async function handleSendEmail(args) {
  if (!args.to) {
    return formatError(new Error('Recipient (to) is required'));
  }
  if (!args.subject) {
    return formatError(new Error('Subject is required'));
  }
  if (!args.body) {
    return formatError(new Error('Body is required'));
  }

  const result = await (isLocalMode() ? localClient : smtpClient).sendEmail({
    to: args.to,
    cc: args.cc,
    bcc: args.bcc,
    subject: args.subject,
    body: args.body,
    isHtml: args.isHtml || false
  });

  if (!result.success) return formatError(new Error('Failed to send email'));

  if (result.rejectedCount > 0) {
    const summary = `Partial SMTP delivery: ${result.acceptedCount} accepted, ${result.rejectedCount} rejected. Do not resend.`;
    return formatSuccess(result.savedToSent === false ? summary + '\nWARNING: Sent copy unconfirmed.' : summary);
  }

  const lines = ['Email sent successfully!', ''];
  if (result.from) lines.push('From: ' + result.from);
  lines.push('To: ' + args.to);
  if (args.cc) lines.push('CC: ' + args.cc);
  lines.push('Subject: ' + args.subject);
  if (result.messageId) lines.push('Message ID: ' + result.messageId);
  if (result.savedToSent) lines.push('Saved to Sent');
  if (result.savedToSent === false) {
    lines.push('WARNING: Sent copy unconfirmed. SMTP already accepted the message. Do not resend.');
  }
  return formatSuccess(lines.join('\n'));
}

/**
 * Handler: Search emails
 */
async function handleSearchEmails(args) {
  const folder = args.folder || 'inbox';
  const count = Math.min(args.count || 25, config.DEFAULTS.MAX_RESULTS);

  const criteria = {};
  if (args.from) criteria.from = args.from;
  if (args.subject) criteria.subject = args.subject;
  if (args.query) criteria.text = args.query;
  if (args.unreadOnly) criteria.unseen = true;

  const local = useLocalMail(args.account);
  let raw;
  let scope;
  if (local) {
    ({ items: raw, scope } = await localClient.searchEmails({
      query: args.query,
      from: args.from,
      subject: args.subject,
      folder,
      count,
      account: args.account,
      unreadOnly: !!args.unreadOnly
    }));
  } else {
    raw = await cloudClient.searchEmails(criteria, folder, count);
  }
  const emails = raw.map(e => normalizeEmail(e, local));
  const coverage = scope ? `\n\n${describeScope(scope, !!args.query)}` : '';
  const structured = scope ? { ...listResult(emails), scope } : listResult(emails);

  if (emails.length === 0) {
    return formatSuccess(`No emails found matching your search criteria in ${folder}.${coverage}`, structured);
  }

  const lines = emails.map((email, i) => {
    const unread = email.unread ? '[UNREAD] ' : '';
    const date = formatRelative(new Date(email.date));
    return `${i + 1}. ${unread}${email.subject}\n   From: ${email.from}${email.account ? `\n   Account: ${email.account}` : ''}\n   Date: ${date}\n   ${local ? 'ID' : 'UID'}: ${email.ref}`;
  });

  return formatSuccess(`Search results in ${folder} (${emails.length}):\n\n${lines.join('\n\n')}${coverage}`, structured);
}

/**
 * One line per searched mailbox, saying what a local search covered, so a
 * caller can tell "no match" from "not searched".
 */
function describeScope(scope, bodySearch) {
  if (scope.length === 0) return 'Searched: no account has this mailbox.';
  return 'Searched: ' + scope.map(s => {
    if (s.error) return `${s.account}/${s.mailbox}: not searched (${s.error})`;
    const parts = [`${s.account}/${s.mailbox}: ${s.scanned}${s.messages !== undefined ? ` of ${s.messages}` : ''} messages checked`];
    if (bodySearch) {
      parts.push(s.bodiesRead + ' bodies read within the newest ' + s.bodyWindow + ' messages');
    }
    return parts.join(', ');
  }).join('; ') + '.';
}

/**
 * Handler: Mark as read
 */
async function handleMarkAsRead(args) {
  if (!args.uid) {
    return formatError(new Error('Email UID is required'));
  }

  const folder = args.folder || 'inbox';
  const isRead = args.isRead !== false;

  if (useLocalMail(args.account)) {
    await localClient.markAsRead(args.uid, isRead, folder, args.account);
  } else {
    await cloudClient.markAsRead(args.uid, folder, isRead);
  }

  return formatSuccess(`Email ${args.uid} marked as ${isRead ? 'read' : 'unread'}.`);
}

/**
 * Handler: List folders
 */
async function handleListFolders() {
  const folders = isLocalMode()
    ? await localClient.listFolders()
    : await cloudClient.listFolders();

  const lines = folders.map(f => `- ${f.name}${f.account ? ` (${f.account})` : ''}`);

  return formatSuccess(`Email folders:\n\n${lines.join('\n')}`, listResult(folders));
}

// Tool definitions
const LOCAL_FOLDER_NOTE = ' In local mode, an account that has no folder under iCloud\'s name for inbox, sent or trash gives its own folder for that purpose; any other name finds only a folder of that name.';

const emailTools = [
  {
    name: 'list-emails',
    outputSchema: listOutput('Emails'),
    title: 'List Emails',
    description: 'Lists the newest emails in a folder (default: inbox). In local mode, that folder in every account is merged newest first; pass account to list one Mail account.',
    inputSchema: {
      folder: z.string().optional().describe('Email folder (inbox, sent, drafts, trash, archive, junk).' + LOCAL_FOLDER_NOTE),
      account: z.string().optional().describe('Mail account name (from list-folders). Omit to merge all local accounts. CLOUD rejects this filter.'),
      count: z.number().int().min(1).max(50).optional().describe('Number of emails to retrieve (default: 25, max: 50)')
    },
    annotations: {"readOnlyHint":true,"idempotentHint":true,"openWorldHint":true},
    handler: withErrorHandler(handleListEmails, 'list-emails')
  },
  {
    name: 'read-email',
    title: 'Read Email',
    description: 'Reads the full content of an email by UID (the ref from list-emails or search-emails).',
    inputSchema: {
      uid: z.string().describe('Email handle: the UID from list-emails in cloud mode, or the message ID in local mode'),
      folder: z.string().optional().describe('Email folder (default: inbox)'),
      account: z.string().optional().describe('Mail account name. Restricts local lookup to this account. CLOUD rejects this filter.')
    },
    annotations: {"readOnlyHint":true,"idempotentHint":true,"openWorldHint":true},
    handler: withErrorHandler(handleReadEmail, 'read-email')
  },
  {
    name: 'send-email',
    title: 'Send Email',
    description: 'Sends an email immediately from the user\'s account to one or more comma-separated recipients, with optional CC, BCC and HTML body. Cloud mode returns a Message-ID only when SMTP accepts all recipients. Partial delivery reports only recipient counts and any Sent copy warning. Do not resend after partial acceptance. Local mode sends plain text through Mail.app and returns no ID. There is no draft step, so the message goes out as soon as the tool runs.',
    inputSchema: {
      to: z.string().describe('Recipient email address(es), comma-separated'),
      cc: z.string().optional().describe('CC recipient(s), comma-separated'),
      bcc: z.string().optional().describe('BCC recipient(s), comma-separated'),
      subject: z.string().describe('Email subject'),
      body: z.string().describe('Email body content'),
      isHtml: z.boolean().optional().describe('Whether the body is HTML (default: false)')
    },
    annotations: {"readOnlyHint":false,"destructiveHint":true,"idempotentHint":false,"openWorldHint":true},
    handler: withErrorHandler(handleSendEmail, 'send-email')
  },
  {
    name: 'search-emails',
    outputSchema: {
      ...listOutput('Matching emails'),
      scope: z.array(z.looseObject({})).optional().describe('Local mode: per mailbox, how many messages were checked and how many bodies were searched')
    },
    title: 'Search Emails',
    description: `Searches one mail folder (inbox by default) by free text, sender, subject and unread state; the filters combine as AND. Results carry the same summary fields as list-emails, including the ref handle that read-email and mark-as-read take. In local mode, from, subject and unreadOnly cover the whole mailbox; query checks subjects and, within a time budget, bodies among the newest ${localClient.BODY_SCAN}. The result says what was searched. Pass account to search one Mail account.`,
    inputSchema: {
      query: z.string().optional().describe('Text to search in email content'),
      from: z.string().optional().describe('Filter by sender'),
      subject: z.string().optional().describe('Filter by subject'),
      folder: z.string().optional().describe('Email folder to search (default: inbox).' + LOCAL_FOLDER_NOTE),
      account: z.string().optional().describe('Local Mail account name from list-folders. CLOUD rejects this filter.'),
      unreadOnly: z.boolean().optional().describe('Only show unread emails'),
      count: z.number().int().min(1).max(50).optional().describe('Max results (default: 25, max: 50)')
    },
    annotations: {"readOnlyHint":true,"idempotentHint":true,"openWorldHint":true},
    handler: withErrorHandler(handleSearchEmails, 'search-emails')
  },
  {
    name: 'mark-as-read',
    title: 'Mark Email Read/Unread',
    description: 'Marks an email as read or unread',
    inputSchema: {
      uid: z.string().describe('Email handle: the UID from list-emails in cloud mode, or the message ID in local mode'),
      folder: z.string().optional().describe('Email folder (default: inbox)'),
      account: z.string().optional().describe('Local Mail account name. CLOUD rejects this filter.'),
      isRead: z.boolean().optional().describe('Mark as read (true) or unread (false). Default: true')
    },
    annotations: {"readOnlyHint":false,"destructiveHint":false,"idempotentHint":true,"openWorldHint":true},
    handler: withErrorHandler(handleMarkAsRead, 'mark-as-read')
  },
  {
    name: 'list-folders',
    outputSchema: listOutput('Mail folders'),
    title: 'List Mail Folders',
    description: 'Lists all email folders',
    inputSchema: {},
    annotations: {"readOnlyHint":true,"idempotentHint":true,"openWorldHint":true},
    handler: withErrorHandler(handleListFolders, 'list-folders')
  }
];

module.exports = {
  emailTools,
  handleListEmails,
  handleReadEmail,
  handleSendEmail,
  handleSearchEmails,
  handleMarkAsRead,
  handleListFolders
};
