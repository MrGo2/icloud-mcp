// Public reports #53, #57, #58 and #60. Exercise the real imap parser and
// mailparser with an offline transport. No Apple account or mailbox is used.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const Imap = require('aa-imap');
const config = require('../config');
const cloud = require('../email/imap-client');

const source = Buffer.from('From: a@example.invalid\r\nSubject: Zoë says hello\r\n\r\n');
function offline(t) {
  const { ICLOUD_EMAIL, ICLOUD_APP_PASSWORD } = config;
  Object.assign(config, { ICLOUD_EMAIL: 'a@example.invalid', ICLOUD_APP_PASSWORD: 'offline' });
  t.after(() => Object.assign(config, { ICLOUD_EMAIL, ICLOUD_APP_PASSWORD }));
  const state = { writes: [], searches: [], reads: [], closed: 0, canMove: true };
  t.mock.method(Imap.prototype, 'connect', function () {
    let folder;
    const fetch = (ids, options) => {
      const request = new EventEmitter();
      state.reads.push([folder, ids, options]);
      queueMicrotask(() => {
        if (state.fetchError) return request.emit('error', new Error('fetch failed'));
        if (typeof ids === 'string' && ids.includes(':')) {
          const [a, b] = ids.split(':').map(Number);
          ids = Array.from({ length: b - a + 1 }, (_, i) => i + a);
        }
        for (const uid of [].concat(ids).map(Number).sort((a, b) => a - b)) {
          if (state.missing === uid) continue;
          const msg = new EventEmitter();
          request.emit('message', msg, uid);
          if (options.bodies !== undefined) {
            const stream = new EventEmitter();
            msg.emit('body', stream);
            for (const chunk of state.chunks || [state.raw || source]) stream.emit('data', chunk);
            stream.emit('end');
          }
          const attrs = { uid, flags: [], date: new Date(1700000000000 + uid * 1000) };
          if (options.struct) {
            attrs.struct = [{ type: 'mixed' }, [{ type: 'text' }]];
            if (uid === 1) attrs.struct.push([{ disposition: { type: 'ATTACHMENT' } }]);
          }
          if (options.size) attrs.size = (state.raw || source).length;
          const rows = options.size && state.sizeRows ? state.sizeRows : [attrs];
          for (const row of rows) msg.emit('attributes', row);
          msg.emit('end');
        }
        request.emit('end');
      });
      return request;
    };
    const opened = new Set();
    this.openBox = (name, readOnly, done) => {
      folder = name;
      const uidvalidity = state.reset && opened.has(name) ? 2 : 1;
      opened.add(name);
      done(null, { messages: { total: 53 }, readOnly, uidvalidity });
    };
    this.getBoxes = done => done(null, state.boxes || {
      INBOX: { delimiter: '/' },
      Parent: { attribs: ['\\Noselect'], delimiter: '/', children: { Child: { delimiter: '/' } } },
      'Sent Messages': { delimiter: '/' }
    });
    this.search = (criteria, done) => {
      state.searches.push([folder, criteria]);
      // iCloud returned the UID even for small messages with UID + LARGER.
      done(null, criteria[0][0] === 'UID'
        ? criteria[0].slice(1).filter(id => id !== state.missing)
        : Array.from({ length: 53 }, (_, i) => i + 1));
    };
    this.fetch = fetch;
    Object.defineProperty(this, 'seq', { value: { fetch } });
    this.serverSupports = name => name === 'MOVE' && state.canMove;
    for (const method of ['move', 'addFlags', 'delFlags', 'addBox']) {
      this[method] = (...args) => {
        const done = args.pop();
        state.writes.push([folder, method, ...args]);
        done(state.writeError);
      };
    }
    this.end = () => { state.closed++; };
    this.emit('ready');
  });
  return state;
}

test('#57 list and search retain exact totals on the last and empty pages', async t => {
  const state = offline(t);
  for (const page of [cloud.listEmailsPage, cloud.searchEmailsPage.bind(null, {})]) {
    const { items, total } = await page('inbox', 50, 50);
    assert.equal(total, 53);
    assert.deepEqual(items.map(row => row.uid), [3, 2, 1]);
    assert.deepEqual(await page('inbox', 50, 53), { items: [], total: 53 });
  }
  assert.equal(state.reads.length, 2);
  assert.equal(state.closed, 4);
});

test('#60 date-only bounds, recipient, flagged, unread and attachment filters compose', async t => {
  const state = offline(t);
  const criteria = { since: '2026-03-08', before: '2026-03-09', to: 'a@example.invalid',
    text: 'Zoë', unseen: true, flaggedOnly: true, hasAttachment: true };
  const page = await cloud.searchEmailsPage(criteria, 'sent', 1, 0);
  assert.equal(page.total, 1);
  assert.deepEqual(page.items.map(row => row.uid), [1]);
  const [folder, terms] = state.searches[0];
  assert.equal(folder, 'Sent Messages');
  assert.ok(terms.includes('FLAGGED') && terms.includes('UNSEEN'));
  const term = name => terms.find(t => t[0] === name)[1];
  assert.equal(term('TO'), criteria.to);
  assert.equal(term('TEXT'), criteria.text);
  assert.equal(term('SINCE').getDate(), 8);
  assert.equal(term('BEFORE').getDate(), 9);
  assert.ok(state.reads.every(([, , opt]) => opt.bodies !== '' && !opt.markSeen));
  const other = await cloud.searchEmailsPage({ hasAttachment: false }, 'inbox', 1, 0);
  assert.equal(other.total, 52);
  await assert.rejects(cloud.searchEmailsPage({ since: '2026-02-29' }));
});

test('#60 allFolders keeps equal UIDs distinct and skips nonselectable parents', async t => {
  const state = offline(t);
  const result = await cloud.searchEmailsPage({ allFolders: true }, 'inbox', 3, 1);
  assert.equal(result.total, 159);
  assert.deepEqual(result.items.map(x => [x.folder, x.uid]), [
    ['Parent/Child', 53], ['Sent Messages', 53], ['INBOX', 52]
  ]);
  assert.equal(state.closed, 1);
  assert.equal(state.searches.length, 3);
});

test('#58 and #60 use only requested UIDs, atomic MOVE and explicit Trash', async t => {
  const state = offline(t);
  await cloud.markMany(['1', 2, 1], 'inbox', false);
  await cloud.flagEmail(1, 'sent', true);
  await cloud.moveEmail(1, 'inbox', 'Parent/Child');
  await cloud.deleteEmail(1, 'archive');
  await cloud.createFolder('Parent/Child');
  assert.deepEqual(state.writes, [
    ['INBOX', 'delFlags', [1, 2], ['\\Seen']],
    ['Sent Messages', 'addFlags', 1, ['\\Flagged']],
    ['INBOX', 'move', 1, 'Parent/Child'],
    ['Archive', 'move', 1, 'Deleted Messages'],
    [undefined, 'addBox', 'Parent/Child']
  ]);
  assert.equal(state.closed, 5);
});

test('#58 missing MOVE, invalid folders, missing UIDs and STORE failures never silently succeed', async t => {
  const state = offline(t);
  state.canMove = false;
  const commands = [];
  t.mock.method(Imap.prototype, '_enqueue', (cmd, done) => {
    commands.push(cmd);
    done(commands.length === 1 ? null : Error('MOVE rejected'));
  });
  await cloud.moveEmail(1, 'inbox', 'A & "B"');

  await assert.rejects(cloud.deleteEmail(1, 'inbox'), /MOVE/);
  assert.deepEqual(commands, ['UID MOVE 1 "A &- \\"B\\""', 'UID MOVE 1 "Deleted Messages"']);
  await assert.rejects(cloud.createFolder(' '));
  await assert.rejects(cloud.moveEmail(1, 'inbox', 'bad\r\nfolder'));
  await assert.rejects(cloud.deleteEmail(1, 'trash'));
  await assert.rejects(cloud.markMany(['1:*'], 'inbox', true));
  state.missing = 2;
  await assert.rejects(cloud.markMany([1, 2], 'inbox', true));
  assert.deepEqual(state.writes, []);
  state.writeError = new Error('STORE rejected');
  await assert.rejects(cloud.flagEmail(1, 'inbox', false), /STORE rejected/);
});

test('#59 parsed mail preserves threading and binary attachment, readEmail returns metadata only', async t => {
  const state = offline(t);
  state.raw = Buffer.from([
    'Message-ID: <a@example.invalid>', 'References: <b@example.invalid>',
    'Content-Type: multipart/mixed; boundary=part', '', '--part', 'Content-Type: text/plain', '',
    'Zoë says hello', '--part', 'Content-Type: application/octet-stream',
    'Content-Disposition: attachment; filename=test.bin', 'Content-Transfer-Encoding: base64',
    '', 'AP8=', '--part--', ''
  ].join('\r\n'));
  const parsed = await cloud.readParsedEmail(1, 'inbox');
  assert.equal(parsed.messageId, '<a@example.invalid>');
  assert.equal(parsed.references, '<b@example.invalid>');
  assert.deepEqual(parsed.attachments[0].content, Buffer.from([0, 255]));
  const email = await cloud.readEmail('1', 'inbox');
  assert.equal(email.uid, '1');
  assert.equal(email.attachments[0].size, 2);
  assert.equal(email.attachments[0].content, undefined);
  state.missing = 1;
  await assert.rejects(cloud.readParsedEmail(1, 'inbox'), /not found/i);
  state.fetchError = true;
  await assert.rejects(cloud.listEmailsPage('inbox', 1, 0), /fetch failed/);
  assert.equal(state.closed, 4);
});

test('CLOUD HTML reads use RFC822.SIZE and reject oversized messages before fetching bodies', async t => {
  const state = offline(t);
  state.raw = Buffer.from('Content-Type: text/html; charset=iso-8859-1\r\n\r\n<table>café</table>', 'latin1');
  const email = await cloud.readEmail('7', 'inbox', true);
  assert.equal(email.html, '<table>café</table>');
  const sizeRead = ['INBOX', 7, { size: true, markSeen: false }];
  assert.deepEqual(state.reads, [sizeRead, ['INBOX', 7, { bodies: '', markSeen: false }]]);
  state.raw = Buffer.alloc(1048577);
  await assert.rejects(cloud.readEmail('7', 'inbox', true), /1 MiB/);
  assert.deepEqual(state.searches, []);
  assert.deepEqual(state.reads.slice(2), [sizeRead]);
  assert.equal(state.closed, 2);
  state.missing = 8;
  await assert.rejects(cloud.readEmail('8', 'inbox', true), /not found/i);
  state.raw = Buffer.from('Content-Type: text/plain\r\n\r\nplain only');
  const plain = await cloud.readEmail('7', 'inbox', true);
  assert.equal(plain.text, 'plain only');
  assert.equal(plain.html, '');
  await assert.rejects(cloud.parseMessageChunks([Buffer.alloc(1048577)], true), /1 MiB/);
});

test('CLOUD HTML reads fail closed on unverifiable size and limit actual bytes across chunks', async t => {
  const state = offline(t);
  const row = { uid: 7, size: source.length };
  for (const rows of [[], [row, row], [{ ...row, uid: 8 }], [{ uid: 7 }], [{ ...row, size: 0 }]]) {
    state.sizeRows = rows;
    await assert.rejects(cloud.readEmail('7', 'inbox', true), /verify.*size/i);
  }
  state.fetchError = true;
  await assert.rejects(cloud.readEmail('7', 'inbox', true), /fetch failed/);
  assert.ok(state.reads.every(([, , options]) => options.size && options.bodies === undefined));
  state.fetchError = false;
  state.sizeRows = [row];
  const large = Buffer.alloc(1048577);
  state.chunks = [large.subarray(0, 1048576), large.subarray(1048576)];
  await assert.rejects(cloud.readEmail('7', 'inbox', true), /1 MiB/);
});

test('HTML reads do not turn a separate plain-text footer into markup', async t => {
  const state = offline(t);
  state.raw = Buffer.from(['Content-Type: multipart/mixed; boundary=x', '', '--x', 'Content-Type: text/html',
    '', '<b>example</b>', '--x', 'Content-Type: text/plain', '', 'footer', '--x--', ''].join('\r\n'));
  const { html, text } = await cloud.readEmail('7', 'inbox', true);
  assert.ok(html.includes('<b>example</b>') && !html.includes('footer'));
  assert.ok(text.includes('footer'));
});

test('#60 literal folders survive alias collisions and omitted LIST parents', async t => {
  const state = offline(t);
  state.boxes = {
    Sent: { delimiter: '/' },
    Parent: { children: { Child: { delimiter: '/' } } }
  };
  const page = await cloud.searchEmailsPage({ allFolders: true }, 'inbox', 2, 0);
  assert.deepEqual(page.items.map(row => row.folder), ['Parent/Child', 'imap:Sent']);
  const literal = page.items[1];
  await cloud.markAsRead(literal.uid, literal.folder);
  assert.equal(state.writes[0][0], 'Sent');
  state.reset = true;
  await assert.rejects(cloud.searchEmailsPage({ allFolders: true }), /identity changed/);
});

test('#57 an incomplete FETCH cannot produce a short page with a stale total', async t => {
  const state = offline(t);
  state.missing = 53;
  await assert.rejects(cloud.listEmailsPage('inbox', 2, 0), /Incomplete/);
  await assert.rejects(cloud.searchEmailsPage({}, 'inbox', 2, 0), /Incomplete/);
  assert.equal(state.closed, 2);
});

test('RFC 3501 section 5.1.3 mailbox names round trip and use modified UTF-7 for UID MOVE', async t => {
  const state = offline(t);
  state.canMove = false;
  const folder = '~peter/mail/台北/日本語';
  const wire = '~peter/mail/&U,BTFw-/&ZeVnLIqe-';
  assert.equal(require('safe-utf7').imap.decode(wire), folder);
  const commands = [];
  t.mock.method(Imap.prototype, '_enqueue', (cmd, done) => {
    commands.push(cmd);
    done(null);
  });
  await cloud.moveEmail(1, 'inbox', folder);
  assert.deepEqual(commands, [`UID MOVE 1 "${wire}"`]);
});

test('Draft and Sent use real IMAP APPEND without a client-generated date', async t => {
  offline(t);
  const commands = [];
  t.mock.method(Imap.prototype, '_enqueue', function (cmd, done) {
    commands.push(cmd);
    this._queue.push({});
    queueMicrotask(() => done(null));
  });
  await cloud.appendToFolder(Buffer.from('body'), 'drafts', ['\\Draft']);
  await cloud.appendToFolder(Buffer.from('body'));
  assert.deepEqual(commands, ['APPEND "Drafts" (\\Draft) {4}', 'APPEND "Sent Messages" (\\Seen) {4}']);
});
