/**
 * SMTP client wrapper for sending iCloud Mail
 */

const nodemailer = require('nodemailer');
const MailComposer = require('nodemailer/lib/mail-composer');
const config = require('../config');
const { getCredentials } = require('../auth');
const imapClient = require('./imap-client');

const fromAddress = process.env.ICLOUD_FROM_ADDRESS?.trim();
const fromName = process.env.ICLOUD_FROM_NAME?.trim();
const saveToSent = process.env.ICLOUD_SAVE_TO_SENT?.trim().toLowerCase() !== 'false';

/**
 * Resolve the From: header. Defaults to the authenticating Apple ID; an
 * override must be an address verified on that same account or iCloud's
 * SMTP rejects the message at submission time.
 */
function resolveFrom() {
  const address = fromAddress || getCredentials().email;
  // A string is parsed as an address list, but the SMTP envelope has one sender.
  return fromName ? { name: fromName, address } : { address };
}

/**
 * Create SMTP transporter
 */
function createTransporter() {
  const creds = getCredentials();

  return nodemailer.createTransport({
    host: config.SMTP.HOST,
    port: config.SMTP.PORT,
    secure: config.SMTP.SECURE,
    requireTLS: true,
    auth: {
      user: creds.email,
      pass: creds.password
    }
  });
}

function messageOptions({ to, cc, bcc, subject, body, isHtml, attachments, inReplyTo, references }) {
  return {
    from: resolveFrom(),
    disableFileAccess: true,
    disableUrlAccess: true,
    // Fixed here so the Sent copy, built separately when there is a Bcc, gets
    // the identical Date header.
    date: new Date(),
    to,
    cc,
    bcc,
    subject,
    attachments,
    inReplyTo,
    references,
    [isHtml ? 'html' : 'text']: body
  };
}

// Raw SMTP submission and IMAP APPEND bypass Nodemailer's sendMail validation.
// Check the original headers before building MIME drops refused addresses.
function checkedEnvelope(compiled) {
  const envelope = compiled.getEnvelope();
  const refused = compiled.getRefusedAddresses();
  if (refused.from || !envelope.from) throw new Error('Invalid sender address.');
  return { envelope, refusedCount: refused.to.length };
}

async function saveDraft(message) {
  const draft = new MailComposer(messageOptions(message)).compile();
  if (checkedEnvelope(draft).refusedCount) {
    throw new Error('Invalid recipient address. Draft was not saved.');
  }
  draft.keepBcc = true;
  const raw = await draft.build();
  try {
    await imapClient.appendToFolder(raw, 'drafts', ['\\Draft', '\\Seen']);
  } catch (error) {
    if (error.message === 'UNAUTHORIZED') throw error;
    throw new Error('Draft save unconfirmed. Check Drafts before retrying.');
  }
  return { success: true };
}

/**
 * Send an email
 */
async function sendEmail(message) {
  const mailOptions = messageOptions(message);

  // Compile the MIME message once and transmit exactly those bytes. A raw
  // message carries no envelope, so take it from the compiled node: MailComposer
  // has already parsed the address lists (quoted display names containing
  // commas included) and folded Bcc into the envelope without leaving a Bcc:
  // header in the transmitted bytes.
  const compiled = new MailComposer(mailOptions).compile();
  const { envelope, refusedCount } = checkedEnvelope(compiled);
  if (!envelope.to.length) throw new Error('At least one valid recipient is required.');
  const blindRecipients = saveToSent && mailOptions.bcc ? compiled.getAddresses().bcc || [] : [];
  const messageId = compiled.messageId();
  const raw = await compiled.build();
  const transporter = createTransporter();

  try {
    const info = await transporter.sendMail({ envelope, raw });

    // Best-effort: a failed APPEND must not be reported as a failed send,
    // because the message has already left. Surface it instead.
    let savedToSent = null;
    if (saveToSent) {
      try {
        // Keep only accepted blind recipients, sharing the original Date and
        // Message-ID. A copy failure after SMTP acceptance must never trigger a retry.
        let sentCopy = raw;
        const accepted = new Set(info.accepted);
        const bcc = blindRecipients.filter(entry => accepted.has(entry.address));
        if (bcc.length) {
          const withBcc = new MailComposer({ ...mailOptions, messageId, bcc }).compile();
          withBcc.keepBcc = true;
          sentCopy = await withBcc.build();
        }
        await imapClient.appendToFolder(sentCopy, 'sent');
        savedToSent = true;
      } catch {
        // Server diagnostics can include addresses. Report only the copy status.
        savedToSent = false;
      }
    }

    const delivery = {
      success: true,
      acceptedCount: info.accepted?.length ?? 0,
      rejectedCount: refusedCount + (info.rejected?.length ?? 0),
      savedToSent
    };
    if (delivery.rejectedCount) return delivery;
    return { ...delivery, messageId: messageId || info.messageId, from: envelope.from };
  } catch (error) {
    if (error.message?.includes('auth') || error.code === 'EAUTH') {
      throw new Error('UNAUTHORIZED');
    }
    // Transport errors can quote rejected envelope recipients, including Bcc.
    throw new Error('SMTP delivery unconfirmed. Check delivery before retrying.');
  }
}

/**
 * Verify SMTP connection
 */
async function verifyConnection() {
  const transporter = createTransporter();

  try {
    await transporter.verify();
    return true;
  } catch (error) {
    if (error.message?.includes('auth') || error.code === 'EAUTH') {
      throw new Error('UNAUTHORIZED');
    }
    throw error;
  }
}

module.exports = {
  sendEmail,
  saveDraft,
  resolveFrom,
  verifyConnection
};
