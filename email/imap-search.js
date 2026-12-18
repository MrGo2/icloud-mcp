// Read-only IMAP pagination. UIDs are scoped to a mailbox, never an account.
const Imap = require('aa-imap');
const { promisify } = require('node:util');

function call(imap, method, ...args) {
  return promisify(imap[method]).call(imap, ...args);
}

function checkPage(count, offset) {
  if (!Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(offset) || offset < 0) {
    throw new Error('Invalid mail count or offset');
  }
}

// node-imap builds SINCE/BEFORE from local calendar fields. Parsing a bare
// ISO date in UTC shifts those fields in time zones west of Greenwich.
function day(value) {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) throw new Error('Expected YYYY-MM-DD');
  const [year, month, date] = value.split('-').map(Number);
  const local = new Date(year, month - 1, date, 12);
  if (local.getFullYear() !== year || local.getMonth() !== month - 1 || local.getDate() !== date) {
    throw new Error('Invalid calendar date');
  }
  return local;
}

function searchTerms(criteria) {
  const terms = [];
  for (const key of ['from', 'to', 'subject', 'text']) {
    if (criteria[key]) terms.push([key.toUpperCase(), criteria[key]]);
  }
  const since = criteria.since && day(criteria.since);
  const before = criteria.before && day(criteria.before);
  if (since && before && since >= before) throw new Error('since must be earlier than before');
  if (since) terms.push(['SINCE', since]);
  if (before) terms.push(['BEFORE', before]);
  if (criteria.unseen) terms.push('UNSEEN');
  if (criteria.flaggedOnly) terms.push('FLAGGED');
  return terms.length ? terms : ['ALL'];
}

// Inspect MIME metadata without downloading bodies. Nested multipart sections
// use arrays. A named part can omit Content-Disposition entirely.
function attachment(part) {
  if (Array.isArray(part)) return part.some(attachment);
  const disposition = part?.disposition;
  return String(disposition?.type).toLowerCase() === 'attachment' ||
    Boolean(disposition?.params?.filename || part?.params?.name);
}

function fetchRows(source, ids, options, expected) {
  return new Promise((resolve, reject) => {
    const rows = [];
    const request = source.fetch(ids, options);
    request.once('error', reject);
    request.on('message', (message, seqno) => {
      const row = { seqno };
      message.once('error', reject);
      message.once('attributes', attrs => {
        row.uid = attrs.uid;
        row.flags = attrs.flags || [];
        if (!options.bodies) row.received = Number(attrs.date);
        if (options.struct) {
          if (!Array.isArray(attrs.struct)) return reject(new Error('Missing IMAP message structure'));
          row.hasAttachment = attachment(attrs.struct);
        }
      });
      message.on('body', stream => {
        // #53: a UTF-8 character may straddle two chunks.
        const chunks = [];
        stream.once('error', reject);
        stream.on('data', chunk => chunks.push(chunk));
        stream.once('end', () => {
          try {
            const headers = Imap.parseHeader(Buffer.concat(chunks).toString('utf8'));
            row.from = headers.from?.[0] || '';
            row.to = headers.to?.[0] || '';
            row.subject = headers.subject?.[0] || '(No subject)';
            row.date = headers.date?.[0] || '';
          } catch (error) { reject(error); }
        });
      });
      message.once('end', () => rows.push(row));
    });
    request.once('end', () => {
      const seen = new Set(rows.map(row => row.uid));
      if (seen.size !== expected || rows.length !== expected || seen.has(undefined) ||
          (Array.isArray(ids) && ids.some(id => !seen.has(id))) ||
          (options.bodies && rows.some(row => row.subject === undefined))) {
        return reject(new Error('Incomplete IMAP results. The mailbox may have changed. Try again.'));
      }
      resolve(rows);
    });
  });
}

const headers = { bodies: ['HEADER.FIELDS (FROM TO SUBJECT DATE)'], markSeen: false };

async function listPage(imap, folder, count, offset) {
  checkPage(count, offset);
  const box = await call(imap, 'openBox', folder, true);
  const total = box.messages.total;
  const last = total - offset;
  if (last <= 0) return { items: [], total };
  const first = Math.max(1, last - count + 1);
  const items = await fetchRows(imap.seq, first + ':' + last, headers, last - first + 1);
  return { items: items.sort((a, b) => b.seqno - a.seqno), total };
}

function byReceipt(a, b) {
  return b.received - a.received || (a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : b.uid - a.uid);
}

async function searchPage(imap, criteria, folders, count, offset) {
  checkPage(count, offset);
  const terms = searchTerms(criteria);
  const filterParts = typeof criteria.hasAttachment === 'boolean';
  const all = criteria.allFolders;
  let total = 0;
  let candidates = [];
  const validity = new Map();
  for (const folder of folders) {
    const box = await call(imap, 'openBox', folder, true);
    validity.set(folder, box.uidvalidity);
    const ids = await call(imap, 'search', terms);
    ids.sort((a, b) => b - a);
    if (!all && !filterParts) {
      total = ids.length;
      candidates = ids.slice(offset, offset + count).map(uid => ({ uid, folder }));
      break;
    }
    // Count exact matches, keeping only the best offset + count metadata
    // records. Download actual headers only for the requested page.
    for (let i = 0; i < ids.length; i += 100) {
      const batch = ids.slice(i, i + 100);
      const rows = await fetchRows(imap, batch, { struct: filterParts }, batch.length);
      for (const row of rows) {
        if (filterParts && row.hasAttachment !== criteria.hasAttachment) continue;
        if (all && !Number.isFinite(row.received)) throw new Error('Missing IMAP receipt date');
        total++;
        candidates.push({ uid: row.uid, received: row.received, folder });
      }
      candidates.sort(all ? byReceipt : (a, b) => b.uid - a.uid);
      if (candidates.length > offset + count) candidates.length = offset + count;
    }
  }
  const page = all || filterParts ? candidates.slice(offset) : candidates;
  const grouped = new Map();
  for (const row of page) {
    if (!grouped.has(row.folder)) grouped.set(row.folder, []);
    grouped.get(row.folder).push(row.uid);
  }
  const results = new Map();
  for (const [folder, ids] of grouped) {
    if (all) {
      const current = await call(imap, 'openBox', folder, true);
      if (current.uidvalidity !== validity.get(folder)) {
        throw new Error('Mailbox identity changed during the search. Try again.');
      }
    }
    const rows = await fetchRows(imap, ids, headers, ids.length);
    results.set(folder, new Map(rows.map(row => [row.uid, row])));
  }
  const items = page.map(({ folder, uid }) => {
    const row = results.get(folder).get(uid);
    return all ? { ...row, folder } : row;
  });
  return { items, total };
}

module.exports = { call, listPage, searchPage };
