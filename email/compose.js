const { z } = require('zod');
const { getCredentials } = require('../auth');
const { isLocalMode } = require('../mode');
const { formatSuccess, withErrorHandler } = require('../utils/error-handler');
const { attachmentSchema, decodeAttachments, handleSchema, localHandle } = require('./attachments');
const local = require('./local-client');
const imap = require('./imap-client');
const smtp = require('./smtp-client');

function addresses(field) {
  return [field].flat().flatMap(item => item?.value || []).flatMap(item => item.group || item);
}

function replyRecipients(mail, replyAll) {
  const sender = smtp.resolveFrom();
  const seen = new Set([getCredentials().email, sender.address || sender].map(a => a.toLowerCase()));
  function unique(field) {
    return addresses(field).filter(({ address }) => {
      if (!address || seen.has(address.toLowerCase())) return false;
      seen.add(address.toLowerCase());
      return true;
    }).map(({ address, name }) => ({ address, name }));
  }

  const to = unique(mail.replyTo || mail.from);
  // A reply to a message in Sent should go to the original recipients.
  if (!to.length && addresses(mail.from).some(a => seen.has(a.address?.toLowerCase()))) {
    to.push(...unique(mail.to));
    // A note sent only to oneself loses its sole recipient during deduplication.
    const from = addresses(mail.from);
    const recipients = addresses(mail.to);
    if (!to.length && !mail.replyTo && from.length === 1 && recipients.length === 1 &&
        recipients[0].address?.toLowerCase() === from[0].address.toLowerCase()) {
      to.push({ address: from[0].address, name: from[0].name });
    }
  }
  if (!to.length) throw new Error('No reply recipient found. Review the message before replying.');
  const cc = replyAll ? [...unique(mail.to), ...unique(mail.cc)] : [];
  return { to, cc };
}

async function replyEmail({ uid, folder = 'inbox', account, body, replyAll = false, attachments }) {
  const localMode = localHandle(account);
  const files = decodeAttachments(attachments);
  let result;
  if (localMode) {
    result = await local.composeLocal({ body, attachments: files, replyTo: { uid, folder, account, replyAll } }, false);
  } else {
    const mail = await imap.readParsedEmail(uid, folder);
    if (!mail.messageId) throw new Error('A threaded reply requires the original Message-ID.');
    const subject = mail.subject || '';
    const history = mail.references || mail.inReplyTo || [];
    const references = [...new Set([history].flat().concat(mail.messageId))];
    const quote = (mail.text || '').replace(/\r\n?/g, '\n').replace(/^/gm, '> ');
    result = await smtp.sendEmail({
      ...replyRecipients(mail, replyAll),
      subject: /^\s*re\s*:/i.test(subject) ? subject : 'Re: ' + subject,
      body: mail.text ? body + '\n\n' + quote : body,
      inReplyTo: mail.messageId,
      references,
      attachments: files
    });
  }
  if (!result.success) throw new Error('Reply delivery unconfirmed. Check Sent before retrying.');
  const summary = result.rejectedCount
    ? 'Partial SMTP delivery: ' + result.acceptedCount + ' accepted, ' + result.rejectedCount + ' rejected. Do not resend.'
    : 'Reply sent.' + (result.messageId ? '\nMessage ID: ' + result.messageId : '');
  return formatSuccess(summary + (result.savedToSent === false ? '\nSent copy unconfirmed. Do not resend.' : ''));
}

async function saveDraft({ to, cc, bcc, subject, body, isHtml = false, attachments }) {
  const message = { to, cc, bcc, subject, body, isHtml, attachments: decodeAttachments(attachments) };
  const result = await (isLocalMode() ? local.composeLocal(message, true) : smtp.saveDraft(message));
  if (!result.success) throw new Error('Draft save unconfirmed. Check Drafts before retrying.');
  return formatSuccess('Draft saved. No email was sent.');
}

const tools = [
  {
    name: 'reply-email',
    title: 'Reply to Email',
    description: 'Immediately send a plain-text threaded reply to a message. Check the recipients before sending. LOCAL uses Mail’s native reply command and quotes the original text.',
    inputSchema: {
      ...handleSchema,
      body: z.string().min(1).describe('Reply text, without the original message'),
      replyAll: z.boolean().optional().describe('Also reply to visible recipients (default false)'),
      attachments: attachmentSchema
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    handler: withErrorHandler(replyEmail, 'reply-email')
  },
  {
    name: 'save-draft',
    title: 'Save Email Draft',
    description: 'Save a new draft for review without sending it. macOS Mail (LOCAL) uses plain text. iCloud (CLOUD) also supports HTML. Returns confirmation. Check Drafts before retrying to avoid duplicates. Use send-email for immediate delivery.',
    inputSchema: {
      to: z.string().optional().describe('Comma-separated recipients'),
      cc: z.string().optional().describe('Comma-separated CC recipients'),
      bcc: z.string().optional().describe('Comma-separated BCC recipients'),
      subject: z.string().describe('Subject line for the new draft'),
      body: z.string().describe('Draft message text or HTML when isHtml is true'),
      isHtml: z.boolean().optional().describe('HTML body in CLOUD mode only'),
      attachments: attachmentSchema
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    handler: withErrorHandler(saveDraft, 'save-draft')
  }
];

module.exports = { tools };
