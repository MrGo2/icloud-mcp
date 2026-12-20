/**
 * IMAP client wrapper for iCloud Mail
 */

const Imap = require('aa-imap');
const utf7 = require('safe-utf7').imap;
const { HTML_MAX_BYTES, HTML_SIZE_ERROR, parseMessage, messageBody } = require('./mime');
const config = require('../config');
const { getCredentials } = require('../auth');
const { call, listPage, searchPage } = require('./imap-search');

/**
 * Create IMAP connection
 */
function createConnection() {
  const creds = getCredentials();

  return new Imap({
    user: creds.email,
    password: creds.password,
    host: config.IMAP.HOST,
    port: config.IMAP.PORT,
    tls: config.IMAP.TLS,
    authTimeout: config.IMAP.AUTH_TIMEOUT,
    connTimeout: config.IMAP.CONN_TIMEOUT
  });
}

/**
 * Execute IMAP operation with connection management
 */
function withImap(operation, timeoutMs) {
  let timer;
  return new Promise((resolve, reject) => {
    const imap = createConnection();
    let closed = false;
    function fail(error) {
      if (closed) return;
      closed = true;
      reject(error);
      imap.destroy();
    }
    // SMTP may already have succeeded when filing an optional Sent copy.
    if (timeoutMs) timer = setTimeout(() => fail(new Error('IMAP APPEND timed out')), timeoutMs);
    imap.once('close', () => {
      closed = true;
      reject(new Error('IMAP connection closed before the operation completed'));
    });
    imap.on('error', error => {
      fail(error.message?.includes('AUTHENTICATIONFAILED') ? new Error('UNAUTHORIZED') : error);
    });
    imap.once('ready', async () => {
      if (closed) return;
      try {
        resolve(await operation(imap));
      } catch (error) {
        reject(error);
      } finally {
        // LOGOUT only. closeBox() could expunge unrelated messages.
        if (!closed) {
          closed = true;
          imap.end();
        }
      }
    });
    try { imap.connect(); } catch (error) { fail(error); }
  }).finally(() => clearTimeout(timer));
}

function checkFolder(name) {
  if (typeof name !== 'string' || !name.trim() || /[\u0000-\u001f\u007f]/.test(name) ||
      name.split('/').some(part => !part.trim() || part === '.' || part === '..')) {
    throw new Error('Invalid IMAP folder name');
  }
  return name;
}

// A literal name can collide with a shortcut, e.g. "Sent" vs "Sent Messages".
// Escape it in listings so callers can round trip the exact mailbox and UID.
function getFolderName(folder = 'inbox') {
  checkFolder(folder);
  if (folder.startsWith('imap:')) return checkFolder(folder.slice(5));
  const lower = folder.toLowerCase();
  return Object.hasOwn(config.EMAIL_FOLDERS, lower) ? config.EMAIL_FOLDERS[lower] : folder;
}

function folderHandle(name) {
  return name.startsWith('imap:') || getFolderName(name) !== name ? 'imap:' + name : name;
}

function uidNumber(uid) {
  if (!['string', 'number'].includes(typeof uid) || !/^[1-9]\d{0,9}$/.test(String(uid)) ||
      Number(uid) > 4294967295) throw new Error('Expected a positive IMAP UID');
  return Number(uid);
}

function appendToFolder(message, folder = 'sent', flags = ['\\Seen']) {
  const mailbox = getFolderName(folder);
  return withImap(async imap => {
    await call(imap, 'append', message, { mailbox, flags });
    return true;
  }, 15000);
}

async function listEmailsPage(folder = 'inbox', count = 25, offset = 0) {
  const name = getFolderName(folder);
  return withImap(imap => listPage(imap, name, count, offset));
}

async function listEmails(folder = 'inbox', count = 25) {
  const { items } = await listEmailsPage(folder, count);
  return items.sort((a, b) => new Date(b.date) - new Date(a.date));
}

// Let mailparser decode each part using its declared MIME charset (#48).
function parseMessageChunks(chunks, html = false) {
  return parseMessage(Buffer.concat(chunks), html);
}

// iCloud can return a small message's UID for a UID + LARGER search.
// Fetch RFC822.SIZE without the body and require one unambiguous matching UID.
function checkHtmlSize(imap, id) {
  return new Promise((resolve, reject) => {
    let messages = 0;
    let rows = 0;
    let attrs;
    const request = imap.fetch(id, { size: true, markSeen: false });
    request.once('error', reject);
    request.on('message', msg => {
      messages++;
      msg.once('error', reject);
      msg.on('attributes', row => { rows++; attrs = row; });
    });
    request.once('end', () => {
      if (!messages) return reject(new Error('Email not found: ' + id));
      if (messages !== 1 || rows !== 1 || attrs?.uid !== id ||
          !Number.isSafeInteger(attrs.size) || attrs.size <= 0) {
        return reject(new Error('Cannot verify the message size. Use format "text" instead.'));
      }
      if (attrs.size > HTML_MAX_BYTES) return reject(new Error(HTML_SIZE_ERROR));
      resolve();
    });
  });
}

async function readParsedEmail(uid, folder = 'inbox', html = false) {
  const id = uidNumber(uid);
  const mailbox = getFolderName(folder);
  const chunks = await withImap(async imap => {
    await call(imap, 'openBox', mailbox, true);
    if (html) await checkHtmlSize(imap, id);
    return new Promise((resolve, reject) => {
      const parts = [];
      let bytes = 0;
      const request = imap.fetch(id, { bodies: '', markSeen: false });
      request.once('error', reject);
      request.on('message', msg => {
        msg.once('error', reject);
        msg.on('body', stream => {
          stream.once('error', reject);
          stream.on('data', chunk => {
            if (html) {
              // Drain but never retain bytes beyond the cap if the advertised size was wrong.
              if (bytes > HTML_MAX_BYTES) return;
              bytes += chunk.length;
              if (bytes > HTML_MAX_BYTES) return reject(new Error(HTML_SIZE_ERROR));
            }
            parts.push(chunk);
          });
        });
      });
      request.once('end', () => {
        if (!parts.length) return reject(new Error('Email not found: ' + uid));
        resolve(parts);
      });
    });
  });
  return parseMessageChunks(chunks, html);
}

async function readEmail(uid, folder = 'inbox', html = false) {
  const parsed = await readParsedEmail(uid, folder, html);
  return {
    uid,
    from: parsed.from?.text || '',
    to: parsed.to?.text || '',
    cc: parsed.cc?.text || '',
    subject: parsed.subject || '(No subject)',
    date: parsed.date,
    ...messageBody(parsed)
  };
}

async function foldersFor(imap) {
  const folders = [];
  function visit(boxes, prefix = '') {
    for (const [name, box] of Object.entries(boxes)) {
      const full = prefix + name;
      // node-imap may synthesize intermediate nodes for nested mailboxes
      // whose parent was absent from LIST. Those nodes cannot be selected.
      const synthetic = box.children && box.delimiter === undefined && !box.attribs;
      const delimiter = box.delimiter || imap.delimiter || '/';
      if (!synthetic) folders.push({ name: full, delimiter: box.delimiter, flags: box.attribs || [] });
      if (box.children) visit(box.children, full + delimiter);
    }
  }
  visit(await call(imap, 'getBoxes') || {});
  return folders;
}

async function listFolders() {
  const folders = await withImap(foldersFor);
  return folders.map(box => ({ ...box, name: folderHandle(box.name) }));
}

async function searchEmailsPage(criteria = {}, folder = 'inbox', count = 25, offset = 0) {
  const name = getFolderName(folder);
  return withImap(async imap => {
    const folders = criteria.allFolders
      ? (await foldersFor(imap))
        .filter(box => !box.flags.some(flag => /^\\(noselect|nonexistent)$/i.test(flag)))
        .map(box => checkFolder(box.name))
      : [name];
    const page = await searchPage(imap, criteria, folders, count, offset);
    if (criteria.allFolders) {
      for (const row of page.items) row.folder = folderHandle(row.folder);
    }
    return page;
  });
}

async function searchEmails(criteria = {}, folder = 'inbox', count = 25) {
  const { items } = await searchEmailsPage(criteria, folder, count);
  return criteria.allFolders ? items : items.sort((a, b) => new Date(b.date) - new Date(a.date));
}

// IMAP can return OK for nonexistent UIDs. Preflight every requested UID in
// the selected folder before submitting a single STORE or MOVE.
async function mutate(folder, uids, operation) {
  const mailbox = getFolderName(folder);
  return withImap(async imap => {
    const box = await call(imap, 'openBox', mailbox, false);
    if (box.readOnly) throw new Error('IMAP folder is read-only');
    const present = new Set(await call(imap, 'search', [['UID', ...uids]]));
    if (uids.some(id => !present.has(id))) throw new Error('Email not found in ' + mailbox);
    await operation(imap);
    return true;
  });
}

async function markMany(uids, folder = 'inbox', isRead = true) {
  if (!Array.isArray(uids) || !uids.length) throw new Error('Expected one or more IMAP UIDs');
  const ids = [...new Set(uids.map(uidNumber))];
  return mutate(folder, ids, imap => call(imap, isRead ? 'addFlags' : 'delFlags', ids, ['\\Seen']));
}

async function markAsRead(uid, folder = 'inbox', isRead = true) {
  return markMany([uid], folder, isRead);
}

async function flagEmail(uid, folder = 'inbox', flagged = true) {
  const id = uidNumber(uid);
  return mutate(folder, [id], imap => call(imap, flagged ? 'addFlags' : 'delFlags', id, ['\\Flagged']));
}

async function moveEmail(uid, folder, destination) {
  const id = uidNumber(uid);
  const target = getFolderName(checkFolder(destination));
  if (target.toLowerCase() === getFolderName(folder).toLowerCase()) {
    throw new Error('Source and destination folders must be different');
  }
  return mutate(folder, [id], imap => {
    if (imap.serverSupports('MOVE')) return call(imap, 'move', id, target);
    // iCloud may accept UID MOVE without advertising it (#58). The pinned
    // imap 0.8.19 move() would otherwise emulate it with COPY and EXPUNGE.
    // Send only the atomic command and propagate rejection without retrying.
    const encoded = utf7.encode(target).replace(/["\\]/g, '\\$&');
    return call(imap, '_enqueue', 'UID MOVE ' + id + ' "' + encoded + '"');
  });
}

async function deleteEmail(uid, folder = 'inbox') {
  return moveEmail(uid, folder, 'trash');
}

async function createFolder(name) {
  checkFolder(name);
  return withImap(async imap => {
    await call(imap, 'addBox', name);
    return true;
  });
}

module.exports = {
  parseMessageChunks,
  listEmails,
  listEmailsPage,
  readEmail,
  readParsedEmail,
  searchEmails,
  searchEmailsPage,
  markAsRead,
  markMany,
  moveEmail,
  deleteEmail,
  flagEmail,
  createFolder,
  listFolders,
  getFolderName,
  appendToFolder
};
