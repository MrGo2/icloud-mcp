#!/usr/bin/env node
/**
 * read-email, mark-as-read and delete in LOCAL mode (issue #15).
 *
 * The generated JXA runs in a Node vm against a fake Mail that, like the real
 * one, has no application-level `messages` and resolves `mailbox.messages.byId`.
 * osascript is never called.
 */

const path = require('path');
const { rejects } = require('node:assert/strict');
const vm = require('vm');
const Module = require('module');

let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); console.log('  PASS  ' + name); pass++; }
  catch (e) { console.log('  FAIL  ' + name + ' -> ' + e.message); fail++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }

function fakeMail() {
  const store = [
    { id: 30372, subject: 'Test message', sender: 'Ada <ada@example.com>', read: true, mailbox: 'INBOX' },
    { id: 499, subject: 'Old', sender: 'a@example.com', read: true, mailbox: 'Archive' }
  ];
  const state = { deleted: null, sizes: 0, sources: 0, bodies: 0 };
  let byId;
  const message = (raw) => new Proxy({
    mailbox: () => mailbox(raw.mailbox),
    exists: () => true, id: () => raw.id, subject: () => raw.subject, sender: () => raw.sender,
    // Both forms work in JXA: per-element (r.address()) and bulk (.address()).
    toRecipients: Object.assign(() => [{ address: () => 'me@example.com' }], { address: () => ['me@example.com'] }),
    ccRecipients: Object.assign(() => [], { address: () => [] }),
    dateReceived: () => new Date('2026-10-22T16:50:19Z'), readStatus: () => raw.read,
    content: () => { state.bodies++; return 'body'; },
    messageSize: () => { state.sizes++; return raw.size; },
    source: () => { state.sources++; return raw.source; }
  }, { set(t, k, v) { assert(k === 'readStatus'); raw.read = v; return true; } });
  byId = (id) => { const raw = store.find(m => m.id === id); return raw ? message(raw) : { exists: () => false }; };
  const mailbox = (name) => ({
    name: () => name,
    account: () => account,
    exists: () => name !== 'Missing',
    messages: { byId: (id) => { const raw = store.find(m => m.id === id); return raw ? message(raw) : { exists: () => false }; } }
  });
  const account = {
    name: () => 'iCloud',
    mailboxes: Object.assign(() => [mailbox('INBOX'), mailbox('Archive')], { byName: (n) => mailbox(n) })
  };
  const mail = {
    // No `messages` here: mail.messages.byId(...) throws, as on a real Mac.
    accounts: () => [account],
    delete: (m) => { state.deleted = m.id(); }
  };
  return { mail, store, state };
}

let fake;
const realRequire = Module.prototype.require;
Module.prototype.require = function (id) {
  if (id === '../utils/applescript') {
    const real = realRequire.apply(this, arguments);
    const run = async (script) => {
      const out = vm.runInNewContext(script, { Application: () => fake.mail, JSON, Date, Error });
      return typeof out === 'string' ? out : String(out);
    };
    return { ...real, runJXA: run, runAppleScript: async () => { throw new Error('AppleScript not expected'); } };
  }
  return realRequire.apply(this, arguments);
};
const local = require(path.join(__dirname, '..', 'email', 'local-client'));

(async () => {
  console.log('\nLOCAL read-email resolves the message inside a mailbox');
  await check('reads a message by the id list-emails returns', async () => {
    fake = fakeMail();
    const email = await local.readEmail('30372');
    assert(email.id === 30372 && email.subject === 'Test message', JSON.stringify(email));
    assert(email.date === '2026-10-22T16:50:19.000Z');
  });
  await check('finds a message outside the requested folder', async () => {
    fake = fakeMail();
    const email = await local.readEmail('499', 'inbox');
    assert(email.id === 499);
  });
  await check('HTML keeps the Mail envelope and reads MIME once, only on request', async () => {
    fake = fakeMail();
    const source = [
      'Content-Type: multipart/related; boundary=part', '', '--part', 'Content-Type: text/html', '',
      '<img src="cid:photo">', '--part', 'Content-Type: image/png', 'Content-ID: <photo>',
      'Content-Disposition: inline; filename=photo.png', 'Content-Transfer-Encoding: base64',
      '', 'AP8=', '--part--', ''
    ].join('\r\n');
    Object.assign(fake.store[1], { source, size: Buffer.byteLength(source) });
    const text = await local.readEmail('499');
    assert(text.body === 'body' && !fake.state.sizes && !fake.state.sources);
    const { handler } = require('../email').emailTools.find(tool => tool.name === 'read-email');
    const config = require('../config');
    const mode = require('../mode');
    const previous = mode.getMode();
    const mac = config.IS_MACOS;
    const read = () => handler({ uid: '499', format: 'html' });
    try {
      config.IS_MACOS = true;
      mode.setMode('local');
      const html = (await read()).content[0].text;
      assert(html.includes('Folder: Archive') && html.includes('Account: ' + text.account));
      assert(html.includes('<img src="cid:photo">') && html.includes('1. photo.png'));
      assert(fake.state.sources === 1 && fake.state.bodies === 1);
      fake.store[1].source = 'Content-Type: text/plain\r\n\r\njust text';
      const fallback = (await read()).content[0].text;
      assert(fallback.includes('No HTML part') && fallback.endsWith('just text'));
    } finally {
      mode.setMode(previous);
      config.IS_MACOS = mac;
    }
  });
  await check('HTML checks the whole message size before asking Mail for source', async () => {
    fake = fakeMail();
    const read = () => local.readEmail('30372', 'inbox', null, true);
    for (const size of [undefined, 0]) {
      fake.store[0].size = size;
      await rejects(read(), /cannot verify/);
    }
    fake.store[0].size = 1048577;
    await rejects(read(), /1 MiB/);
    assert(!fake.state.sources && !fake.state.bodies);
    fake.store[0].size = 100;
    await rejects(read(), /Download this message in Mail/);
    fake.store[0].source = 'é'.repeat(524289);
    await rejects(read(), /1 MiB/);
  });
  await check('an unknown id is an error', async () => {
    fake = fakeMail();
    let msg = '';
    try { await local.readEmail('1'); } catch (e) { msg = e.message; }
    assert(msg.includes('Email not found: 1'), msg);
  });
  await check('mark-as-read sets the flag on the resolved message', async () => {
    fake = fakeMail();
    await local.markAsRead('30372', false);
    assert(fake.store[0].read === false);
  });
  await check('delete refuses a missing Trash folder without deleting any message', async () => {
    fake = fakeMail();
    let error;
    try { await local.deleteEmail('499', 'Archive'); } catch (e) { error = e; }
    assert(error && /Trash/.test(error.message));
    assert(fake.state.deleted === null);
  });
  await check('a non-numeric id never reaches the script', async () => {
    fake = fakeMail();
    let threw = false;
    try { await local.readEmail('1); mail.delete(x); (1'); } catch (e) { threw = true; }
    assert(threw && fake.state.deleted === null);
  });

  await check('switching LOCAL to CLOUD rejects account before any IMAP call', async () => {
    const config = require('../config');
    const mode = require('../mode');
    const { emailTools } = require('../email');
    const imap = require('../email/imap-client');
    const previous = mode.getMode();
    const mac = config.IS_MACOS;
    const calls = [];
    const originals = {};
    const handler = name => emailTools.find(tool => tool.name === name).handler;
    try {
      for (const method of ['listEmails', 'readEmail', 'searchEmails', 'markAsRead']) {
        originals[method] = imap[method];
        imap[method] = async () => { calls.push(method); return []; };
      }
      config.IS_MACOS = true;
      mode.setMode('local');
      fake = fakeMail();
      const read = await handler('read-email')({ uid: '30372' });
      assert(!read.isError && read.content[0].text.includes('Test message'));
      mode.setMode('cloud');
      const results = [];
      for (const name of ['mark-as-read', 'read-email', 'list-emails', 'search-emails']) {
        for (const account of ['Work', '']) {
          results.push(await handler(name)({ uid: '30372', account }));
        }
      }
      assert(!calls.length, 'unexpected IMAP calls: ' + calls.join(', '));
      assert(results.every(r => r.isError && /account.*local/i.test(r.content[0].text)));
      const unscoped = await handler('list-emails')({});
      assert(!unscoped.isError && calls.join() === 'listEmails');
    } finally {
      Object.assign(imap, originals);
      mode.setMode(previous);
      config.IS_MACOS = mac;
    }
  });

  await check('CLOUD list and search keep a split UTF-8 header intact (#53)', async () => {
    const { EventEmitter } = require('node:events');
    const Imap = require('aa-imap');
    const config = require('../config');
    const { listEmails, searchEmails } = require('../email/imap-client');
    const { ICLOUD_EMAIL, ICLOUD_APP_PASSWORD } = config;
    const connect = Imap.prototype.connect;
    // The reporter's exact header and split inside ë. Only the transport is stubbed.
    const raw = Buffer.from('From: a@example.invalid\r\nSubject: Zoë says hello\r\n\r\n');
    const cut = raw.indexOf(0xc3) + 1;
    function fetchHeaders() {
      const request = new EventEmitter();
      queueMicrotask(() => {
        const msg = new EventEmitter();
        const body = new EventEmitter();
        request.emit('message', msg, 1);
        msg.emit('body', body);
        body.emit('data', raw.subarray(0, cut));
        body.emit('data', raw.subarray(cut));
        body.emit('end');
        msg.emit('attributes', { uid: 1 });
        msg.emit('end');
        request.emit('end');
      });
      return request;
    }
    try {
      Object.assign(config, { ICLOUD_EMAIL: 'a@example.invalid', ICLOUD_APP_PASSWORD: 'offline' });
      Imap.prototype.connect = function () {
        this.openBox = (_name, _readOnly, done) => done(null, { messages: { total: 1 } });
        this.search = (_criteria, done) => done(null, [1]);
        this.fetch = fetchHeaders;
        Object.defineProperty(this, 'seq', { value: { fetch: fetchHeaders } });
        this.end = () => {};
        this.emit('ready');
      };
      const [listed, found] = await Promise.all([listEmails(), searchEmails({})]);
      const subjects = [listed[0].subject, found[0].subject];
      assert(subjects.every(s => s === 'Zoë says hello'), 'list/search: ' + subjects.join(' / '));
    } finally {
      Imap.prototype.connect = connect;
      Object.assign(config, { ICLOUD_EMAIL, ICLOUD_APP_PASSWORD });
    }
  });

  console.log('\n' + '='.repeat(56));
  console.log(fail === 0 ? 'ALL PASS (' + pass + ')' : 'PASS ' + pass + '  FAIL ' + fail);
  process.exit(fail === 0 ? 0 : 1);
})();
