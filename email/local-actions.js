const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const parseAddresses = require('nodemailer/lib/addressparser');

const READ_SOURCE = `
      const source = m.source();
      if (!source) throw new Error('Mail source unavailable. Download this message in Mail first.');
`;

function addressList(value) {
  if (!value) return [];
  const entries = [].concat(value).flatMap(line => parseAddresses(line, { flatten: true }));
  if (!entries.length || entries.some(entry => !entry.address)) throw new Error('Invalid recipient list');
  return entries.map(entry => entry.address);
}

// Mail imports attachments from paths. Never accept a path from the caller.
// A directory per file also permits two attachments with the same filename.
async function withFiles(attachments, operation) {
  if (!attachments.length) return operation([]);
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'icloud-mcp-mail-'));
  try {
    const files = [];
    for (const { filename, content } of attachments) {
      if (!filename || typeof filename !== 'string' || /[\\/:\x00-\x1f]/.test(filename) ||
          filename === '.' || filename === '..') throw new Error('Invalid attachment filename');
      if (!Buffer.isBuffer(content)) throw new Error('Expected decoded attachment data');
      const sub = path.join(dir, String(files.length));
      await fs.mkdir(sub, { mode: 0o700 });
      const file = path.join(sub, filename);
      await fs.writeFile(file, content, { mode: 0o600, flag: 'wx' });
      files.push(file);
    }
    return await operation(files);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

function folderName(value) {
  if (typeof value !== 'string' || !value.trim() || /[\x00-\x1f]/.test(value)) {
    throw new Error('Invalid mailbox name');
  }
  return value;
}

function localActions({ jxa, lookupArgs, runMailJSON, selectMessage }) {
  // Moving to a specific mailbox is reversible. Mail's delete command can
  // permanently remove a message, depending on account and folder settings.
  function moveScript(uid, folder, destination, account, trash) {
    const args = { ...lookupArgs(uid, folder, account), destination, trash };
    return jxa(args, selectMessage + `
      const source = m.mailbox();
      const owner = source.account();
      const boxes = owner.mailboxes();
      const trashNames = ['Deleted Messages', 'Trash', 'Deleted Items', '[Gmail]/Trash'];
      const matches = boxes.filter(box => ARGS.trash
        ? trashNames.includes(box.name())
        : box.name() === ARGS.destination);
      if (matches.length !== 1) throw new Error(ARGS.trash
        ? 'No unique Trash mailbox. Use move-email with an explicit destination.'
        : 'No unique destination mailbox on the source account.');
      const target = matches[0];
      if (source.name() === target.name()) throw new Error(ARGS.trash
        ? 'Message is already in Trash.' : 'Message is already in the destination mailbox.');
      if (target.account().id() !== owner.id()) throw new Error('Destination account mismatch');
      if (mail.move(m, { to: target }) === false) throw new Error('Mail rejected the move');
      return 'moved';
    `);
  }

  function buildDeleteScript(uid, folder = 'inbox', account = null) {
    return moveScript(uid, folder, null, account, true);
  }

  async function deleteEmail(uid, folder, account) {
    await runMailJSON(buildDeleteScript(uid, folder, account));
    return { success: true, message: 'Moved to Trash' };
  }

  async function moveEmail(uid, folder, destination, account) {
    await runMailJSON(moveScript(uid, folder, folderName(destination), account, false));
    return { success: true, message: 'Message moved' };
  }

  async function flagEmail(uid, folder, flagged, account) {
    if (typeof flagged !== 'boolean') throw new Error('Expected a boolean flag');
    await runMailJSON(jxa({ ...lookupArgs(uid, folder, account), flagged }, selectMessage + `
      m.flaggedStatus = ARGS.flagged;
      return 'done';
    `));
    return { success: true, message: flagged ? 'Message flagged' : 'Flag cleared' };
  }

  async function createFolder(name, account) {
    await runMailJSON(jxa({ name: folderName(name), account }, `
      const candidates = mail.accounts().filter(a => !ARGS.account || a.name() === ARGS.account);
      if (candidates.length !== 1) throw new Error('Specify a unique Mail account for this folder.');
      const owner = candidates[0];
      if (owner.mailboxes().some(b => b.name() === ARGS.name)) throw new Error('Mailbox already exists');
      owner.mailboxes.push(mail.Mailbox({ name: ARGS.name }));
      return 'created';
    `));
    return { success: true, message: 'Mailbox created' };
  }

  async function readSource(uid, folder, account) {
    return runMailJSON(jxa(lookupArgs(uid, folder, account), selectMessage + READ_SOURCE + 'return source;'));
  }

  async function composeLocal({ to, cc, bcc, body, subject, attachments = [], replyTo }, draft = false) {
    const args = { body, subject, to: addressList(to), cc: addressList(cc), bcc: addressList(bcc), draft };
    if (!draft && !replyTo && !args.to.length) throw new Error('Missing recipient');
    if (replyTo) Object.assign(args, lookupArgs(replyTo.uid, replyTo.folder, replyTo.account), { replyAll: !!replyTo.replyAll });
    const create = replyTo ? selectMessage + `
      const out = mail.reply(m, { openingWindow: false, replyToAll: ARGS.replyAll });
      // Mail ignores new content once a reply's content has been read.
      const original = String(m.content() || '').replace(/\\ufffc/g, '').trim(); // U+FFFC marks an image.
      out.content = ARGS.body + (original && '\\n\\n' + original.split('\\n').map(line => '> ' + line).join('\\n'));
      const plain = text => String(text || '').replace(/\\s+/g, '');
      if (!plain(out.content()).startsWith(plain(ARGS.body))) {
        mail.close(out, { saving: 'no' });
        throw new Error('Mail dropped the reply text');
      }
    ` : `
      const out = mail.OutgoingMessage({ subject: ARGS.subject, content: ARGS.body, visible: false });
      mail.outgoingMessages.push(out);
      for (const address of ARGS.to) out.toRecipients.push(mail.ToRecipient({ address }));
      for (const address of ARGS.cc) out.ccRecipients.push(mail.CcRecipient({ address }));
      for (const address of ARGS.bcc) out.bccRecipients.push(mail.BccRecipient({ address }));
    `;
    return withFiles(attachments, async files => {
      const script = jxa({ ...args, files }, create + `
        // Mail 16 can count the JXA collection but may fail to materialize its items.
        const existing = ARGS.files.length ? out.content.attachments.length : 0;
        for (const file of ARGS.files) {
          out.content.attachments.push(mail.Attachment({ fileName: Path(file) }));
        }
        if (ARGS.files.length && out.content.attachments.length !== existing + ARGS.files.length) {
          throw new Error('Mail did not confirm every attachment.');
        }
        if (ARGS.draft) {
          if (mail.save(out) === false) throw new Error('Mail did not confirm the draft');
          return 'saved';
        }
        if (!mail.send(out)) throw new Error('Mail did not confirm sending');
        return 'sent';
      `);
      try {
        const result = await runMailJSON(script);
        if (result !== (draft ? 'saved' : 'sent')) throw new Error('Unexpected Mail response');
      } catch {
        throw new Error(draft ? 'Draft save unconfirmed. Check Drafts before retrying.'
          : 'Mail send unconfirmed. Check Drafts, Outbox and Sent before retrying.');
      }
      return { success: true, messageId: null, message: draft ? 'Draft saved' : 'Email sent' };
    });
  }

  return { moveEmail, buildDeleteScript, deleteEmail, flagEmail, createFolder, readSource, composeLocal };
}

module.exports = { localActions, READ_SOURCE };
