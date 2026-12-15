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
 * One email of a list, as text.
 */
function emailLine(email, number, local) {
  const unread = email.unread ? '[UNREAD] ' : '';
  const date = formatRelative(new Date(email.date));
  return `${number}. ${unread}${email.subject}\n   From: ${email.from}${email.account ? `\n   Account: ${email.account}` : ''}${email.mailbox ? `\n   Folder: ${email.mailbox}` : ''}\n   Date: ${date}\n   ${local ? 'ID' : 'UID'}: ${email.ref}`;
}

// 2026-01-15T00:00:00 (the server's time zone), ...Z or ...-08:00. Not a bare date.
const pageDate = () => z.iso.datetime({ local: true, offset: true });
const pageInput = {
  allFolders: z.boolean().optional().describe('LOCAL only. true reads every folder instead of one: of the account passed or, with no account, of every account and the folders that belong to no account. Not with folder.'),
  start: pageDate().optional().describe('LOCAL only. Only emails received at or after this ISO 8601 date-time: 2026-01-15T00:00:00 is read in the server\'s time zone, 2026-01-15T08:00:00Z and 2026-01-15T00:00:00-08:00 are absolute (default: no limit).'),
  end: pageDate().optional().describe('LOCAL only. Only emails received before this date-time, in the same format (default: now; a later time is read as now). For the next page, pass the end the previous page reported.'),
  offset: z.number().int().min(0).optional().describe('LOCAL only. Emails of the window to skip (default 0). Above 0 it needs end. An offset holds while the emails that match stay the same: start again at 0 after marking or deleting.')
};

/**
 * The page a call asks for, or null for a call with none of the pageInput
 * arguments (allFolders: false asks for nothing).
 */
function pageOf(args) {
  if (!Object.keys(pageInput).some(name => args[name] !== undefined && args[name] !== false)) return null;
  if (!isLocalMode()) throw new Error(`${Object.keys(pageInput).join(', ')} require LOCAL mode.`);
  if (args.allFolders && args.folder) throw new Error('Pass folder or allFolders, not both');
  // New mail must not shift the pages: a window never ends later than now,
  // and a later page names the end that its first page reported.
  const now = Math.floor(Date.now() / 1000) * 1000;
  const end = args.end ? new Date(args.end).getTime() : now;
  const offset = args.offset || 0;
  if (offset > 0 && !(args.end && end <= now)) {
    throw new Error('offset needs the end reported with the previous page, so that every page reads the same window');
  }
  const start = args.start ? new Date(args.start).getTime() : null;
  if (start !== null && Math.min(end, now) <= start) throw new Error('end must be after start (and a window never ends later than now)');
  return { allFolders: !!args.allFolders, start, end: Math.min(end, now), offset };
}

/**
 * Handler: one page of list-emails or search-emails. Both run the local
 * search, which lists when it has no filter.
 */
async function handleEmailPage(args, page, title) {
  const { items, scope, hasMore } = await localClient.searchEmails({ ...args, page });
  const emails = items.map(e => normalizeEmail(e, true));
  const structured = { ...listResult(emails), scope, end: new Date(page.end).toISOString(), hasMore };
  if (hasMore) structured.nextOffset = page.offset + emails.length;

  const lines = emails.map((email, i) => emailLine(email, page.offset + i + 1, true));
  let text = emails.length
    ? `${title} (${emails.length}):\n\n${lines.join('\n\n')}`
    : `No ${title.toLowerCase()} in this window${page.offset ? ` from offset ${page.offset}` : ''}.`;
  text += `\n\n${describeScope(scope, false)}`;
  if (args.query) text += '\nIn a page, query matches subjects only: no body was searched.';
  if (hasMore) {
    text += `\n\nMore emails remain in this window. For the next page, repeat the call with end "${structured.end}" and offset ${structured.nextOffset}.`;
  }
  if (scope.some(s => s.error) && (hasMore || page.offset)) {
    text += '\n\nThis page left out mailboxes Mail could not read. Its offsets line up only with pages that left out the same ones: if the previous page did not, or the next one does not, start again at offset 0.';
  }
  return formatSuccess(text, structured);
}

/**
 * Handler: List emails
 */
async function handleListEmails(args) {
  const page = pageOf(args);
  if (page) return handleEmailPage(args, page, 'Emails');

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

  const lines = emails.map((email, i) => emailLine(email, i + 1, local));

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
  const page = pageOf(args);
  if (page) return handleEmailPage(args, page, 'Search results');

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

  const lines = emails.map((email, i) => emailLine(email, i + 1, local));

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

const scopeOutput = z.array(z.looseObject({})).optional().describe('Local mode: per mailbox, how many messages were checked and how many bodies were searched, or the error that kept Mail from reading it (mailbox "*": none of that account\'s folders could be listed). A mailbox with an error is left out of the result');
const pageOutput = {
  end: z.string().optional().describe('For a page: the end of the window that was read (ISO 8601). Pass it back as end to read the next page'),
  hasMore: z.boolean().optional().describe('For a page: whether emails remain in the window after it'),
  nextOffset: z.number().int().min(1).optional().describe('The offset of the next page, present when hasMore is true. Pages line up only over the same mailboxes: if scope reports a different set of mailboxes with an error than the previous page did (none is a different set too), start again at offset 0')
};
const PAGE_NOTE = 'allFolders: true, start, end or offset make the result one page of a window, in local mode: emails received in [start, end), newest first, each with its account and mailbox; scope names every mailbox that was read or could not be; and the result reports end, hasMore and nextOffset. With no account, a page also covers the folders that belong to no account. Their emails carry the label "On My Mac", which is not an account value: read or mark one by its ID with no account. The next page is the same call with that end and with offset set to nextOffset. Every page reads its mailboxes in full again, whatever the offset or window, so on large mailboxes narrow it with account or folder.';

// Tool definitions
const emailTools = [
  {
    name: 'list-emails',
    outputSchema: { ...listOutput('Emails'), scope: scopeOutput, ...pageOutput },
    title: 'List Emails',
    description: `Lists the newest emails in a folder (default: inbox). In local mode, the mailbox of that name in every account is merged newest first; pass account to list one Mail account. To reach every email Mail holds, pass allFolders: true. ${PAGE_NOTE}`,
    inputSchema: {
      folder: z.string().optional().describe('Email folder (inbox, sent, drafts, trash, archive, junk)'),
      account: z.string().optional().describe('Mail account name (from list-folders). Omit to merge all local accounts. CLOUD rejects this filter.'),
      count: z.number().int().min(1).max(50).optional().describe('Number of emails to retrieve (default: 25, max: 50)'),
      ...pageInput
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
    outputSchema: { ...listOutput('Matching emails'), scope: scopeOutput, ...pageOutput },
    title: 'Search Emails',
    description: `Searches one mail folder (inbox by default) by free text, sender, subject and unread state; the filters combine as AND. Results carry the same summary fields as list-emails, including the ref handle that read-email and mark-as-read take. In local mode, from, subject and unreadOnly cover the whole mailbox; query checks subjects and, within a time budget, bodies among the newest ${localClient.BODY_SCAN}. The result says what was searched. Pass account to search one Mail account. To search every email Mail holds, pass allFolders: true. ${PAGE_NOTE} In a page, query matches subjects only.`,
    inputSchema: {
      query: z.string().optional().describe('Text to search in email content (in a page: in subjects)'),
      from: z.string().optional().describe('Filter by sender'),
      subject: z.string().optional().describe('Filter by subject'),
      folder: z.string().optional().describe('Email folder to search (default: inbox)'),
      account: z.string().optional().describe('Local Mail account name from list-folders. CLOUD rejects this filter.'),
      unreadOnly: z.boolean().optional().describe('Only show unread emails'),
      count: z.number().int().min(1).max(50).optional().describe('Max results (default: 25, max: 50)'),
      ...pageInput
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
