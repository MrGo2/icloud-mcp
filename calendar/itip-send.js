const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const nodemailer = require('nodemailer');
const { z } = require('zod');
const auth = require('../auth');
const config = require('../config');
const mode = require('../mode');
const { SchedulingError, check } = require('./dav-xml');

const mailbox = z.email().max(254).regex(/^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+$/);
const fields = z.object({
  to: mailbox,
  method: z.enum(['REQUEST', 'CANCEL', 'REPLY']),
  content: z.string().min(1),
  summary: z.string().regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u),
  uid: z.string().min(1),
  sequence: z.number().int().nonnegative()
});

// Reserve before submission, even if SMTP later disconnects without an answer.
// O_EXCL protects simultaneous processes using the same home directory. No
// message, address, UID or password is stored in the empty marker file.
function reserve(account, { to, uid, sequence, method }) {
  const key = JSON.stringify([account.toLowerCase(), to.toLowerCase(), uid, sequence, method]);
  const marker = createHash('sha256').update(key).digest('hex');
  try {
    const parent = path.join(os.homedir(), '.icloud-mcp');
    const dir = path.join(parent, 'itip-submissions');
    for (const folder of [parent, dir]) {
      fs.mkdirSync(folder, { mode: 0o700, recursive: true });
      const stat = fs.lstatSync(folder);
      if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid()) ||
          (folder === dir && process.platform !== 'win32' && (stat.mode & 0o077))) {
        throw new Error();
      }
    }
    fs.writeFileSync(path.join(dir, marker), '', { mode: 0o600, flag: 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST') {
      throw new SchedulingError('Submission already attempted for this revision. Verify delivery before any further action.');
    }
    throw new SchedulingError('Cannot reserve submission. Check permissions on ~/.icloud-mcp/itip-submissions.');
  }
}

// The caller constructs the iCalendar content and verifies organizer and
// attendee identities. The SMTP envelope always contains just one mailbox.
async function send(input) {
  check(!config.READ_ONLY && !mode.isLocalMode(), 'Calendar mail requires writable CLOUD mode.');
  const parsed = fields.safeParse(input);
  check(parsed.success, 'Check the recipient, event summary and calendar revision.');
  const { to, summary, method, content } = parsed.data;
  let creds;
  try { creds = auth.getCredentials(); } catch { /* Report no credentials below. */ }
  check(mailbox.safeParse(creds?.email).success && creds.password, 'Check your iCloud credentials.');
  const from = creds.email;
  reserve(from, parsed.data);
  try {
    const smtp = nodemailer.createTransport({
      host: config.SMTP.HOST, port: config.SMTP.PORT, secure: config.SMTP.SECURE,
      requireTLS: true, auth: { user: from, pass: creds.password }
    });
    const result = await smtp.sendMail({
      from, to, envelope: { from, to: [to] },
      subject: method === 'CANCEL' ? 'Cancelled: ' + summary : summary,
      text: summary, icalEvent: { method, content },
      disableFileAccess: true, disableUrlAccess: true
    });
    if (result.accepted?.length === 1 && result.accepted[0].toLowerCase() === to.toLowerCase() &&
        !result.rejected?.length) return { submitted: true, notificationDelivery: 'unverified' };
  } catch { /* SMTP errors can include private addresses or server details. */ }
  throw new SchedulingError('Calendar mail submission unconfirmed. Check delivery before any further action.');
}

module.exports = { send };
