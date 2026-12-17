/**
 * Local Email Client
 * Accesses Mail.app via JXA (send uses AppleScript)
 *
 * Mail has no application-level `messages` collection, so
 * `mail.messages.byId(n)` fails with -1728. `mailbox.messages.byId(n)` works,
 * and Mail resolves it by id alone: a few milliseconds per property, even on
 * a mailbox of thousands of messages. Index access (`messages[i]`) and
 * `whose` filters can be slow on large mailboxes, and
 * `mailbox.messages()` followed by per-message reads costs thousands.
 *
 * So every operation reads message ids in one bulk event (plus the
 * properties a search filters on), picks ids in this process, and reads
 * details through `byId`. Bodies are read one message at a time, and Mail
 * may fetch one from the server first (one took 35 s on a Gmail inbox), so a
 * text query searches the newest BODY_SCAN bodies and stops reading bodies
 * after BODY_BUDGET_MS; search reports what it covered.
 */

const { runAppleScript, runJXA, escapeAppleScript, asInt, asBool } = require('../utils/applescript');
const { localActions, READ_SOURCE } = require('./local-actions');
const { HTML_MAX_BYTES, HTML_SIZE_ERROR, parseMessage, messageBody } = require('./mime');

const BODY_SCAN = 20;
const BODY_BUDGET_MS = 10000;
const MAX_COUNT = 50;
// Mail runs Apple events one at a time and keeps working on an event after
// the client gives up, so calls are queued here and bounded in time.
const MAIL_TIMEOUT_MS = 90000;

let mailQueue = Promise.resolve();

/**
 * Run a Mail JXA script after any earlier Mail script has finished.
 * @param {string} script
 * @returns {Promise<string>}
 */
function runMail(script, execute = runJXA) {
  const deadline = Date.now() + MAIL_TIMEOUT_MS;
  const run = mailQueue.then(() => {
    const timeoutMs = deadline - Date.now();
    if (timeoutMs <= 0) throw new Error('Mail request expired in queue');
    return execute(script, { timeoutMs });
  });
  mailQueue = run.catch(() => {});
  return run;
}

/**
 * @param {number} count
 * @returns {number}
 */
function clampCount(count) {
  const n = asInt(count, 25);
  return Math.min(Math.max(n, 1), MAX_COUNT);
}

/**
 * Map folder names to Mail.app mailbox names
 */
function getMailboxName(folder) {
  const mapping = {
    'inbox': 'INBOX',
    'sent': 'Sent Messages',
    'drafts': 'Drafts',
    'trash': 'Deleted Messages',
    'archive': 'Archive',
    'junk': 'Junk'
  };
  const key = String(folder || 'inbox').toLowerCase();
  return Object.hasOwn(mapping, key) ? mapping[key] : folder;
}

function folderArgs(folder = 'inbox') {
  const roles = { inbox: 'inbox', sent: 'sentMailbox', trash: 'trashMailbox' };
  const key = String(folder || 'inbox').toLowerCase();
  return { literalFolder: folder, mailbox: getMailboxName(folder),
    role: Object.hasOwn(roles, key) ? roles[key] : null };
}

// Shared JXA helpers. User input reaches the script only as the JSON literal
// assigned to ARGS, never spliced into code.
const JXA_PRELUDE = `
  const mail = Application('Mail');
  function accountsFor(name) {
    if (!name) return mail.accounts();
    const a = mail.accounts.byName(name);
    if (!a.exists()) throw new Error('No Mail account named ' + JSON.stringify(name));
    return [a];
  }
  function accountOf(mb) {
    const owner = mb.account();
    return owner ? owner.name() : null;
  }
  function mailboxIn(acct, name) {
    const mb = acct.mailboxes.byName(name);
    if (mb.exists()) return mb;
    if (ARGS.literalFolder && ARGS.literalFolder !== name) {
      const literal = acct.mailboxes.byName(ARGS.literalFolder);
      if (literal.exists()) return literal;
    }
    return null;
  }
  // Match Mail's special folders by account ID, never by position.
  let roleBoxes = null;
  function roleMailboxIn(acct) {
    if (!ARGS.role) return null;
    roleBoxes = roleBoxes || mail[ARGS.role].mailboxes();
    const id = acct.id();
    let error = null;
    for (const box of roleBoxes) {
      try {
        const owner = box.account();
        if (owner && owner.id() === id) return box;
      } catch (e) { error = e; }
    }
    if (error) throw error;
    return null;
  }
  function iso(d) { return d ? d.toISOString() : ''; }
  function newestFirst(items, n) {
    return items.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)).slice(0, n);
  }
  function summary(m, acctName) {
    return { id: m.id(), subject: m.subject() || '', from: m.sender() || '',
      date: iso(m.dateReceived()), read: m.readStatus(), account: acctName };
  }
`;

/**
 * @param {Object} args - Values passed to the script as JSON
 * @param {string} body - JXA statements using ARGS; must return a value
 * @returns {string}
 */
function jxa(args, body) {
  return `${JXA_PRELUDE}
  const ARGS = ${JSON.stringify(args)};
  function main() {
${body}
  }
  JSON.stringify(main());
`;
}

/**
 * @param {string} folder
 * @param {number} count
 * @param {string|null} account
 * @returns {string}
 */
function buildListScript(folder = 'inbox', count = 25, account = null) {
  return jxa({ ...folderArgs(folder), count: clampCount(count), account: account || null }, `
    const groups = [];
    let firstError = null;
    // One account that cannot be read (offline, rebuilding) must not hide the
    // others; fail only when no account could be read.
    for (const acct of accountsFor(ARGS.account)) {
      try {
        const mb = mailboxIn(acct, ARGS.mailbox) || roleMailboxIn(acct);
        if (mb) groups.push({ mb: mb, folder: mb.name(), acctName: acct.name(), ids: mb.messages.id().slice(0, ARGS.count) });
      } catch (e) {
        if (!firstError) firstError = e;
      }
    }
    if (!groups.length && firstError) throw firstError;
    let picks = [];
    for (const g of groups) for (const id of g.ids) picks.push({ g: g, id: id, date: '' });
    // Several accounts: read only the dates to pick the newest, then summaries.
    if (groups.length > 1) {
      for (const p of picks) p.date = iso(p.g.mb.messages.byId(p.id).dateReceived());
      picks = newestFirst(picks, ARGS.count);
    }
    return picks.map(p => Object.assign(summary(p.g.mb.messages.byId(p.id), p.g.acctName), { folder: p.g.folder }));
  `);
}

/**
 * Statements that set `m` to the message ARGS.id, or throw. The named mailbox
 * is tried first; Mail resolves `byId` by id alone, so the fallback over every
 * mailbox only runs for an id that does not exist.
 */
const FIND_MESSAGE = `
    let m = null;
    const accts = accountsFor(ARGS.account);
    if (!ARGS.account && mail.mailboxes) accts.push(mail);
    let firstError = null;
    // Skip an account Mail cannot read; report its error only if the id is
    // found nowhere else.
    const tryRead = (fn) => { try { return fn(); } catch (e) { if (!firstError) firstError = e; return null; } };
    function findIn(mb) {
      return tryRead(() => {
        const x = mb.messages.byId(ARGS.id);
        return x.exists() ? x : null;
      });
    }
    for (const acct of accts) {
      const mb = tryRead(() => mailboxIn(acct, ARGS.mailbox));
      if (mb) m = findIn(mb);
      if (m) break;
    }
    if (!m) {
      for (const acct of accts) {
        for (const mb of tryRead(() => acct.mailboxes()) || []) {
          m = findIn(mb);
          if (m) break;
        }
        if (m) break;
      }
    }
    // Mail can resolve an id even through a different account's mailbox.
    if (m && ARGS.account && accountOf(m.mailbox()) !== ARGS.account) m = null;
    if (!m && firstError) throw firstError;
    if (!m) throw new Error('Email not found: ' + ARGS.id);
`;

// Writes go through a specifier rooted in the message's own mailbox rather
// than the one the lookup happened to use.
const ANCHOR_MESSAGE = `
    const actualMailbox = m.mailbox();
    const sourceName = actualMailbox.name();
    if (sourceName !== ARGS.mailbox && sourceName !== ARGS.literalFolder) throw new Error('Email not found in the requested folder.');
    m = actualMailbox.messages.byId(ARGS.id);
    if (m.id() !== ARGS.id) throw new Error('Email not found: ' + ARGS.id);
`;

function lookupArgs(emailId, folder, account) {
  if (!/^\d+$/.test(String(emailId)) || !Number.isSafeInteger(Number(emailId)) || Number(emailId) < 1) {
    throw new Error('Expected a positive numeric email ID');
  }
  return { id: Number(emailId), literalFolder: folder, mailbox: getMailboxName(folder || 'inbox'), account: account || null };
}

function buildReadScript(emailId, folder = 'inbox', account = null, html = false) {
  const args = lookupArgs(emailId, folder, account);
  if (html) Object.assign(args, { maxBytes: HTML_MAX_BYTES, sizeError: HTML_SIZE_ERROR });
  return jxa(args, `${FIND_MESSAGE}
    const where = m.mailbox();
    const email = summary(m, accountOf(where));
    email.mailbox = where.name();
    email.to = m.toRecipients.address();
    email.cc = m.ccRecipients.address();
    if (ARGS.maxBytes) {
      const size = m.messageSize();
      if (!(size > 0)) throw new Error('Mail cannot verify the message size. Use format "text" instead.');
      if (size > ARGS.maxBytes) throw new Error(ARGS.sizeError);
      ${READ_SOURCE}
      email.source = source;
    } else {
      email.body = m.content() || '';
      try { email.attachmentCount = m.mailAttachments().length; } catch (_) {}
    }
    return email;
  `);
}

function buildMarkAsReadScript(emailId, isRead = true, folder = 'inbox', account = null) {
  const args = { ...lookupArgs(emailId, folder, account), isRead: asBool(isRead, true) };
  return jxa(args, `${FIND_MESSAGE}${ANCHOR_MESSAGE}
    m.readStatus = ARGS.isRead;
    return 'done';
  `);
}

/**
 * One script per search. For each account's mailbox: bulk-read ids plus the
 * properties the filters need, match in JS, then read summaries of up to
 * `count` hits by id. Hits from all accounts are merged newest first. A hit
 * whose read flag, subject or sender no longer matches its bulk row can
 * indicate a mailbox change. Read that mailbox again once.
 */
function buildSearchScript({ query, from, subject, unreadOnly = false, folder = 'inbox', count = 25, account = null, offset, allFolders = false, start = null, end = null } = {}) {
  const args = {
    ...folderArgs(folder),
    account: account || null,
    count: clampCount(count),
    offset: offset === undefined ? null : asInt(offset, 0),
    allFolders, start, end,
    query: query ? String(query).toLowerCase() : '',
    from: from ? String(from).toLowerCase() : '',
    subject: subject ? String(subject).toLowerCase() : '',
    unreadOnly: !!unreadOnly,
    bodyScan: BODY_SCAN,
    bodyBudgetMs: BODY_BUDGET_MS
  };
  return jxa(args, `
    const items = [];
    let total = 0;
    const paged = ARGS.offset !== null;
    const scope = [];
    const lc = (v) => String(v || '').toLowerCase();
    const bodyDeadline = Date.now() + ARGS.bodyBudgetMs;
    function scan(mb, acctName, want, s) {
      const msgs = mb.messages;
      s.bodiesRead = 0;
      // Mail can spend minutes evaluating a readStatus predicate. Read the
      // parallel columns once instead, and reject incomplete snapshots.
      let ids;
      try {
        ids = msgs.id();
      } catch (error) {
        // Mail can reject a bulk ID read on an existing, empty mailbox.
        // Keep reporting partial coverage unless all independent checks agree.
        if (error.errorNumber !== -1728 || !mb.exists() || msgs.length !== 0 ||
            msgs[0].exists() || mb.unreadCount() !== 0) throw error;
        s.messages = 0;
        s.bodyWindow = 0;
        return [];
      }
      const flags = ARGS.unreadOnly ? msgs.readStatus() : null;
      const subjects = (ARGS.query || ARGS.subject) ? msgs.subject() : null;
      const senders = ARGS.from ? msgs.sender() : null;
      if ((subjects && subjects.length !== ids.length) || (senders && senders.length !== ids.length)) return null;
      // Paged searches rank lightweight candidates across accounts. Only the
      // requested page needs full summaries from Mail.app.
      const dates = paged ? msgs.dateReceived() : null;
      if (paged && (!dates || dates.length !== ids.length)) return null;
      function inWindow(i) {
        if (ARGS.start === null && ARGS.end === null) return true;
        const time = dates[i] && dates[i].getTime();
        return Number.isFinite(time) && (ARGS.start === null || time >= ARGS.start) &&
          (ARGS.end === null || time < ARGS.end);
      }
      function candidate(i) {
        return { id: ids[i], date: iso(dates[i]), account: acctName, msgs: msgs,
          subject: subjects && subjects[i], sender: senders && senders[i] };
      }
      if (ARGS.unreadOnly || paged) {
        if (ARGS.unreadOnly && (!Array.isArray(flags) || flags.length !== ids.length)) return null;
        // Arrival plus removal can shift the flags without changing the count.
        // Confirm the same ID order after reading every requested column.
        const currentIds = msgs.id();
        if (currentIds.length !== ids.length) return null;
        for (let i = 0; i < ids.length; i++) {
          if (currentIds[i] !== ids[i] || (flags && typeof flags[i] !== 'boolean')) return null;
        }
      }
      if (!ARGS.query && !ARGS.from && !ARGS.subject) {
        // No text filter: the newest (unread) messages, like list-emails.
        s.messages = ids.length;
        s.bodyWindow = 0;
        if (paged) {
          const pending = [];
          for (let i = 0; i < ids.length; i++) if ((!flags || !flags[i]) && inWindow(i)) pending.push(candidate(i));
          s.scanned = ids.length;
          return pending;
        }
        const pool = flags ? ids.filter((id, i) => !flags[i]) : ids;
        s.scanned = pool.length;
        const rows = pool.slice(0, want).map(id => summary(msgs.byId(id), acctName));
        return flags && rows.some(e => e.read !== false) ? null : rows;
      }
      const hits = [];
      // A changing body budget cannot define repeatable cross-folder pages.
      let bodyEnd = ARGS.end === null ? Math.min(ARGS.bodyScan, ids.length) : 0;
      let i = 0;
      for (; i < ids.length && (paged || hits.length < want); i++) {
        if ((flags && flags[i]) || !inWindow(i)) continue;
        const subj = subjects ? lc(subjects[i]) : '';
        if (ARGS.from && lc(senders[i]).indexOf(ARGS.from) === -1) continue;
        if (ARGS.subject && subj.indexOf(ARGS.subject) === -1) continue;
        if (ARGS.query && subj.indexOf(ARGS.query) === -1) {
          if (i >= bodyEnd) continue;
          if (Date.now() > bodyDeadline) { bodyEnd = i; continue; }
          s.bodiesRead++;
          if (lc(msgs.byId(ids[i]).content()).indexOf(ARGS.query) === -1) continue;
        }
        hits.push(i);
      }
      s.messages = ids.length;
      s.scanned = i;
      s.bodyWindow = ARGS.query ? Math.min(i, bodyEnd) : 0;
      if (paged) return hits.map(candidate);
      const out = [];
      for (const i of hits) {
        const e = summary(msgs.byId(ids[i]), acctName);
        if (flags && e.read !== false) return null;
        if (subjects && lc(e.subject) !== lc(subjects[i])) return null;
        if (senders && lc(e.from) !== lc(senders[i])) return null;
        out.push(e);
      }
      return out;
    }
    let firstError = null;
    const noSuchName = [];
    function failed(account, mailbox, e) {
      if (!firstError) firstError = e;
      scope.push({ account: account, mailbox: mailbox, scanned: 0, error: String(e.message || e) });
    }
    function rank(a, b) {
      return a.date < b.date ? 1 : a.date > b.date ? -1 : b.id - a.id;
    }
    function searchBox(mb, account) {
      let name = '?';
      try {
        name = mb.name();
        const s = { account: account, mailbox: name, scanned: 0 };
        let found = scan(mb, account, ARGS.count, s);
        if (found === null) found = scan(mb, account, ARGS.count, s);
        if (found === null) throw new Error('Mailbox ' + account + '/' + name + ' kept changing during the search; try again');
        total += found.length;
        for (const hit of found) { hit.folder = name; items.push(hit); }
        // Keep only candidates that can still reach this page across mailboxes.
        if (paged && items.length > ARGS.offset + ARGS.count) {
          items.sort(rank);
          items.length = ARGS.offset + ARGS.count;
        }
        scope.push(s);
      } catch (e) {
        failed(account, name, e);
      }
    }
    function searchIn(acct, byRole) {
      let account = '?';
      try {
        account = acct === mail ? null : acct.name();
        if (ARGS.allFolders) {
          for (const mb of acct.mailboxes()) searchBox(mb, account);
          return;
        }
        const mb = byRole ? roleMailboxIn(acct) : mailboxIn(acct, ARGS.mailbox);
        if (mb) searchBox(mb, account);
        else if (!byRole && ARGS.role && acct !== mail) noSuchName.push(acct);
      } catch (e) {
        failed(account, ARGS.allFolders ? '*' : ARGS.mailbox, e);
      }
    }
    // Preserve the body scan budget for mailboxes found by name.
    for (const acct of accountsFor(ARGS.account)) searchIn(acct, false);
    for (const acct of noSuchName) searchIn(acct, true);
    if (!ARGS.account && (ARGS.allFolders || ARGS.end !== null)) searchIn(mail, false);
    if (firstError && scope.every(s => s.error)) throw firstError;
    if (paged) {
      const start = ARGS.offset;
      const selected = items.sort(rank).slice(start, start + ARGS.count);
      const summaries = selected.map(hit => {
        const row = summary(hit.msgs.byId(hit.id), hit.account);
        if (row.id !== hit.id || row.date !== hit.date || (ARGS.unreadOnly && row.read !== false) ||
            ((ARGS.query || ARGS.subject) && lc(row.subject) !== lc(hit.subject)) ||
            (ARGS.from && lc(row.from) !== lc(hit.sender))) {
          throw new Error('Mailbox changed during paging. Restart at offset 0.');
        }
        row.folder = hit.folder;
        if (hit.account === null) row.onMyMac = true;
        return row;
      });
      const page = { items: summaries, scope: scope, total: total };
      if (ARGS.end !== null) page.end = new Date(ARGS.end).toISOString();
      return page;
    }
    return { items: newestFirst(items, ARGS.count), scope: scope };
  `);
}

/**
 * Send an email
 * @param {Object} options - Email options
 * @returns {Promise<Object>} - Send result
 */
async function sendEmail({ to, cc, bcc, subject, body }) {
  const toRecipients = Array.isArray(to) ? to : [to];
  const ccRecipients = cc ? (Array.isArray(cc) ? cc : [cc]) : [];
  const bccRecipients = bcc ? (Array.isArray(bcc) ? bcc : [bcc]) : [];

  let script = `
    tell application "Mail"
      set newMessage to make new outgoing message with properties {subject:"${escapeAppleScript(subject)}", content:"${escapeAppleScript(body)}", visible:false}
      tell newMessage
  `;

  // Add To recipients
  for (const recipient of toRecipients) {
    script += `\n        make new to recipient with properties {address:"${escapeAppleScript(recipient)}"}`;
  }

  // Add CC recipients
  for (const recipient of ccRecipients) {
    script += `\n        make new cc recipient with properties {address:"${escapeAppleScript(recipient)}"}`;
  }

  // Add BCC recipients
  for (const recipient of bccRecipients) {
    script += `\n        make new bcc recipient with properties {address:"${escapeAppleScript(recipient)}"}`;
  }

  script += `
        send
      end tell
    end tell
    return "sent"
  `;

  try {
    await runMail(script, runAppleScript);
  } catch (error) {
    throw new Error('Mail send unconfirmed. Check Outbox and Sent before retrying. ' + error.message);
  }
  return { success: true, message: 'Email sent successfully' };
}

/**
 * Run a Mail script and parse its JSON output. osascript reports a thrown
 * error as "execution error: Error: Error: <message> (-2700)"; keep the message.
 * @param {string} script
 * @returns {Promise<*>}
 */
async function runMailJSON(script) {
  let result;
  try {
    result = await runMail(script);
  } catch (e) {
    // Keep the Apple event code for diagnostics (for example -1708 in #29).
    e.message = e.message.replace(/^[^\n]*?execution error: (?:Error: )*/, '').trim();
    throw e;
  }
  return parseResult(result);
}

/**
 * Parse a Mail script's JSON output.
 * @param {string} result
 * @returns {*}
 */
function parseResult(result) {
  if (!result) throw new Error('Mail returned no output');
  return JSON.parse(result);
}

/**
 * List emails from a mailbox, newest first
 * @param {string} folder - Folder name (inbox, sent, drafts, etc.)
 * @param {number} count - Number of emails to retrieve
 * @param {string} [account] - Mail account name; omit to fill count from accounts in Mail's order
 * @returns {Promise<Array>} - List of emails
 */
async function listEmails(folder = 'inbox', count = 25, account = null) {
  return runMailJSON(buildListScript(folder, count, account));
}

/**
 * Read a specific email
 * @param {string} emailId - Email ID
 * @param {string} [folder] - Mailbox to look in first
 * @param {string} [account] - Mail account name
 * @param {boolean} [html] - Read the MIME source instead of Mail's rendered text
 * @returns {Promise<Object>} - Email content
 */
async function readEmail(emailId, folder = 'inbox', account = null, html = false) {
  const { source, ...email } = await runMailJSON(buildReadScript(emailId, folder, account, html));
  if (!html) return email;
  return { ...email, ...messageBody(await parseMessage(source, true)) };
}

/**
 * Search emails
 * @param {Object} options - Search options
 * @returns {Promise<{items: Array, scope: Array}>} - Matching emails and what was searched
 */
async function searchEmails({ query, from, subject, unreadOnly, folder = 'inbox', count = 25, account = null } = {}) {
  return runMailJSON(buildSearchScript({ query, from, subject, unreadOnly, folder, count, account }));
}

/**
 * Mark email as read/unread
 * @param {string} emailId - Email ID
 * @param {boolean} isRead - Read status
 * @param {string} [folder] - Mailbox to look in first
 * @param {string} [account] - Mail account name
 * @returns {Promise<Object>} - Result
 */
async function markAsRead(emailId, isRead = true, folder = 'inbox', account = null) {
  await runMailJSON(buildMarkAsReadScript(emailId, isRead, folder, account));
  return { success: true, message: `Email marked as ${isRead ? 'read' : 'unread'}` };
}

/**
 * List mail folders/mailboxes
 * @returns {Promise<Array>} - List of folders
 */
async function listFolders() {
  const script = `
    const mail = Application('Mail');
    const accounts = mail.accounts();
    let folders = [];

    for (let account of accounts) {
      const mailboxes = account.mailboxes();
      for (let mb of mailboxes) {
        folders.push({
          name: mb.name(),
          account: account.name(),
          unreadCount: mb.unreadCount()
        });
      }
    }

    JSON.stringify(folders);
  `;

  const result = await runMail(script);
  return result ? JSON.parse(result) : [];
}

async function mailPage(args) {
  return runMailJSON(buildSearchScript(args));
}

module.exports = {
  mailPage,
  listEmails,
  readEmail,
  sendEmail,
  searchEmails,
  markAsRead,
  listFolders,
  ...localActions({
    jxa, lookupArgs, runMailJSON, selectMessage: FIND_MESSAGE + ANCHOR_MESSAGE
  }),
  buildListScript,
  buildReadScript,
  buildSearchScript,
  buildMarkAsReadScript,
  BODY_SCAN,
  BODY_BUDGET_MS
};
