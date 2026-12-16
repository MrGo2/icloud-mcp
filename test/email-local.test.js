#!/usr/bin/env node
/**
 * Local Mail.app scripts, run against a fake Mail object model.
 *
 * No osascript and no Mail.app: each generated JXA script is executed in a
 * Node vm with `Application('Mail')` stubbed. The fake mirrors what Mail does
 * on a real Mac (checked read-only on macOS 27):
 *   - `mail.messages` does not exist at application level (the -1728 bug);
 *   - `mailbox.messages.byId(n)` resolves by id alone, from any mailbox;
 *   - bulk reads (`messages.subject()`) are one event; index access is not
 *     modelled, so a script that walks messages by index fails here;
 *   - `mail.inbox`, `mail.sentMailbox` and `mail.trashMailbox` list each
 *     account's folder of that role, under whatever name the account uses.
 * Every property read is counted, so the tests also pin the cost.
 */

const path = require('path');
const vm = require('vm');
const lc = require(path.join(__dirname, '..', 'email', 'local-client'));

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); console.log('  PASS  ' + name); pass++; }
  catch (e) { console.log('  FAIL  ' + name + ' -> ' + e.message); fail++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }

function notFound() {
  const e = new Error("Can't get object.");
  e.errorNumber = -1728;
  return e;
}

/**
 * @param {Array} accounts - [{ name, mailboxes: [{ name, role, messages: [...] }] }],
 *   messages newest first: { id, subject, sender, date, read, content, to, cc }.
 *   `role` puts the mailbox under that role mailbox of Mail. `own: true` in
 *   place of a name makes the entry Mail's own mailboxes, which have no account.
 */
function fakeMail(accounts) {
  const stats = { events: 0, bulk: 0, byId: 0, whose: 0, bodies: 0, roles: 0 };
  const ev = (v) => { stats.events++; return v; };
  const all = [];
  const missing = { exists: () => ev(false) };

  function message(raw, mbObj) {
    // JXA reads with m.readStatus() and writes with m.readStatus = v.
    const target = {
      exists: () => ev(true),
      id: () => ev(raw.id),
      subject: () => ev(raw.subject),
      sender: () => ev(raw.sender),
      dateReceived: () => ev(new Date(raw.date)),
      readStatus: () => ev(raw.read),
      content: () => { stats.bodies++; return ev(raw.content || ''); },
      toRecipients: { address: () => ev(raw.to || []) },
      ccRecipients: { address: () => ev(raw.cc || []) },
      mailbox: () => mbObj
    };
    return new Proxy(target, {
      set(t, k, v) { if (k !== 'readStatus') throw new Error('unexpected write ' + String(k)); raw.read = v; return true; }
    });
  }

  function collection(list) {
    const bulk = (k) => () => { stats.bulk++; return ev(list.map(r => r[k])); };
    return {
      get length() { return ev(list.length); },
      id: bulk('id'),
      readStatus: bulk('read'),
      subject: bulk('subject'),
      sender: bulk('sender'),
      dateReceived: () => { stats.bulk++; return ev(list.map(r => new Date(r.date))); },
      byId(id) {
        stats.byId++;
        const hit = all.find(x => x.raw.id === id);
        return hit ? message(hit.raw, hit.mb) : { exists: () => ev(false), id: () => { throw notFound(); } };
      },
      whose(filter) {
        stats.whose++;
        const sub = list.filter(r => Object.keys(filter).every(k => (k === 'readStatus' ? r.read : r[k]) === filter[k]));
        const c = collection(sub);
        const f = () => sub.map(r => message(r, null));
        return Object.defineProperties(f, Object.getOwnPropertyDescriptors(c));
      }
    };
  }

  const roleBoxes = { inbox: [], sentMailbox: [], trashMailbox: [] };
  const accountObjs = accounts.map((a, n) => {
    const acct = { name: () => ev(a.name), id: () => ev('id-' + n), exists: () => ev(true) };
    const mbs = a.mailboxes.map(m => {
      const mbObj = { name: () => ev(m.name), exists: () => ev(true), account: () => a.own ? null : acct, messages: collection(m.messages) };
      for (const raw of m.messages) all.push({ raw, mb: mbObj });
      // A role mailbox hands out its own specifiers: same folder and account, other objects.
      if (m.role) roleBoxes[m.role].push({ ...mbObj, account: () => ev(a.own ? null : { id: () => ev('id-' + n) }) });
      return mbObj;
    });
    // `broken: true` models an account Mail cannot read right now (offline, rebuilding).
    const unreadable = () => { throw new Error('Mail got an error: AppleEvent handler failed.'); };
    acct.mailboxes = a.broken
      ? Object.assign(unreadable, { byName: unreadable })
      : Object.assign(() => mbs, { byName: (n) => mbs[a.mailboxes.findIndex(x => x.name === n)] || missing });
    return acct;
  });

  const own = accountObjs.find((x, i) => accounts[i].own);
  const mail = {
    mailboxes: own ? own.mailboxes : Object.assign(() => [], { byName: () => missing }),
    accounts: Object.assign(() => accountObjs.filter((x, i) => !accounts[i].own), {
      byName: (n) => accountObjs.find((x, i) => accounts[i].name === n) || missing
    }),
    delete: (m) => { stats.deleted = m.id(); }
  };
  for (const role of Object.keys(roleBoxes)) mail[role] = { mailboxes: () => { stats.roles++; return ev(roleBoxes[role]); } };
  return { mail, stats };
}

function runScript(script, accounts) {
  const { mail, stats } = fakeMail(accounts);
  const ctx = { Application: (name) => { if (name !== 'Mail') throw new Error('wrong app'); return mail; }, JSON, Set, Math, String, Date, Error };
  const out = vm.runInNewContext(script, ctx, { timeout: 2000 });
  return { result: JSON.parse(out), stats };
}

function inbox(n, start, extra = {}) {
  const list = [];
  for (let i = 0; i < n; i++) {
    list.push({
      id: start - i, subject: `Message ${i}`, sender: `Person ${i} <p${i}@example.com>`,
      date: new Date(Date.UTC(2026, 9, 26) - i * 3600e3).toISOString(), read: true, content: `body ${i}`, to: ['me@example.com']
    });
  }
  Object.assign(list[0], extra);
  return list;
}

const BIG = 7378;
function world() {
  const sig = inbox(BIG, 97293);
  sig[3].subject = 'Re: Spotlight venue';
  sig[500].subject = 'Spotlight sponsorship';
  sig[6000].subject = 'Old SPOTLIGHT thread';
  sig[7].content = 'see the spotlight deck';
  sig[40].content = 'spotlight in a body outside the window';
  sig[10].read = false;
  sig[3000].read = false;
  sig[3000].sender = 'GitHub <noreply@github.com>';
  sig[11].sender = 'GitHub <noreply@github.com>';
  const icloud = inbox(1990, 60000);
  icloud[0] = { id: 30372, subject: 'Test message', sender: 'Ada <ada@example.com>',
    date: '2026-10-22T16:50:19.000Z', read: true, content: 'x'.repeat(3876) + '\n\n', to: ['me@example.com'], cc: [] };
  return [
    { name: 'iCloud', mailboxes: [{ name: 'INBOX', messages: icloud }, { name: 'Archive', messages: inbox(3, 500) }] },
    { name: 'Work', mailboxes: [{ name: 'INBOX', messages: sig }] },
    { name: 'Google', mailboxes: [{ name: 'All Mail', messages: inbox(2, 300) }, { name: 'INBOX', messages: inbox(2884, 40000) }] }
  ];
}

console.log('\nread-email: resolves by id inside a mailbox');
check('reads 30372 with account, body intact, real account reported', () => {
  const { result, stats } = runScript(lc.buildReadScript('30372', 'inbox', 'iCloud'), world());
  assert(result.id === 30372 && result.account === 'iCloud' && result.mailbox === 'INBOX', JSON.stringify(result).slice(0, 200));
  assert(result.body.length === 3878, 'body length ' + result.body.length);
  assert(result.date === '2026-10-22T16:50:19.000Z', 'date ' + result.date);
  assert(stats.bulk === 0 && stats.whose === 0, 'read must not scan: ' + JSON.stringify(stats));
});
check('no account: found without scanning, still reports iCloud', () => {
  const { result, stats } = runScript(lc.buildReadScript(30372), world());
  assert(result.account === 'iCloud');
  assert(stats.bulk === 0 && stats.whose === 0, JSON.stringify(stats));
});
check('paged Mail ranks before slicing and counts all filtered matches', () => {
  const accounts = world();
  const work = accounts[1].mailboxes[0].messages;
  [work[0], work[50]] = [work[50], work[0]];
  const page = args => runScript(lc.buildSearchScript({ account:'Work', count:2, ...args }), accounts).result;
  const later = page({offset:50});
  assert(later.total === BIG && later.items[0].id === 97293 - 50);
  const unread = page({offset:1, unreadOnly:true});
  assert(unread.total === 2 && unread.items.length === 1 && unread.items[0].id === 97293 - 3000);
  assert(page({offset:BIG}).items.length === 0);
});
check('message in another mailbox (Archive) is found', () => {
  const { result } = runScript(lc.buildReadScript(499, 'inbox', 'iCloud'), world());
  assert(result.id === 499 && result.mailbox === 'Archive', JSON.stringify(result).slice(0, 120));
});
check('an unreadable account does not stop a read from the others', () => {
  const accounts = world();
  accounts[1].broken = true;
  const { result } = runScript(lc.buildReadScript(30372), accounts);
  assert(result.id === 30372 && result.account === 'iCloud', JSON.stringify(result).slice(0, 120));
});
check('a message globally visible by id is inaccessible through another account', () => {
  const accounts = world();
  for (const script of [lc.buildReadScript(30372, 'inbox', 'Work'),
    lc.buildMarkAsReadScript(30372, false, 'inbox', 'Work'),
    lc.buildDeleteScript(30372, 'inbox', 'Work')]) {
    let msg = '';
    try { runScript(script, accounts); } catch (e) { msg = e.message; }
    assert(msg.includes('Email not found: 30372'), msg);
  }
  assert(accounts[0].mailboxes[0].messages[0].read === true);
});
check('unknown id is an error, not an empty result', () => {
  let msg = '';
  try { runScript(lc.buildReadScript(1, 'inbox'), world()); } catch (e) { msg = e.message; }
  assert(msg.includes('Email not found: 1'), msg);
});
check('unknown account is an error naming it', () => {
  let msg = '';
  try { runScript(lc.buildReadScript(30372, 'inbox', 'Nope'), world()); } catch (e) { msg = e.message; }
  assert(msg.includes('No Mail account named "Nope"'), msg);
});
check('non-numeric id is rejected before any script is built', () => {
  let threw = false;
  try { lc.buildReadScript('1); mail.delete(x); (1'); } catch (e) { threw = true; }
  assert(threw);
});

console.log('\nscript arguments are data, never code');
const EXPLOITS = [
  'A" & (do shell script "id") & "',
  "x'); Application('Finder').delete(1); ('",
  'x"}); this.constructor.constructor("return process")(); ({"a":"',
  '  </script>${1+1}`',
  'line\nbreak\\'
];
check('account, folder and query values round-trip through ARGS unchanged', () => {
  for (const evil of EXPLOITS) {
    for (const script of [
      lc.buildListScript(evil, 5, evil),
      lc.buildReadScript(5, evil, evil),
      lc.buildSearchScript({ query: evil, from: evil, subject: evil, folder: evil, account: evil })
    ]) {
      const m = script.match(/const ARGS = ([^\n]*);\n/);
      assert(m, 'no ARGS line');
      const args = vm.runInNewContext('(' + m[1] + ')');
      const values = Object.values(args).map(String);
      assert(values.some(v => v === evil || v === evil.toLowerCase()), 'value changed: ' + m[1].slice(0, 120));
      let msg = '';
      try { runScript(script, world()); } catch (e) { msg = e.message; }
      assert(msg.startsWith('No Mail account named'), 'script did not treat the account as a name: ' + msg);
    }
  }
});

console.log('\nlist-emails: newest count, by id');
check('list 5 of a 7,378-message mailbox reads ids once and 5 summaries', () => {
  const { result, stats } = runScript(lc.buildListScript('inbox', 5, 'Work'), world());
  assert(result.length === 5 && result[0].id === 97293 && result[0].account === 'Work');
  assert(stats.bulk === 1 && stats.byId === 5, JSON.stringify(stats));
  assert(result[0].date.endsWith('Z'), 'dates are UTC ISO strings');
});
check('without account, accounts are merged newest first', () => {
  const accounts = world();
  accounts[2].mailboxes[1].messages[0].date = '2026-10-30T00:00:00.000Z';
  const { result } = runScript(lc.buildListScript('inbox', 3), accounts);
  assert(result.length === 3, result.length);
  assert(result[0].account === 'Google' && result[0].id === 40000, JSON.stringify(result[0]));
  assert(result.map(e => e.date).join() === result.map(e => e.date).sort().reverse().join(), 'not sorted');
});
check('an unreadable account is skipped; the others are still listed', () => {
  const accounts = world();
  accounts[1].broken = true;
  const { result } = runScript(lc.buildListScript('inbox', 3), accounts);
  assert(result.length === 3, result.length);
  assert(result.every(e => e.account !== 'Work'), JSON.stringify(result.map(e => e.account)));
});
check('list fails with the error when no account can be read', () => {
  const accounts = world();
  for (const a of accounts) a.broken = true;
  let msg = '';
  try { runScript(lc.buildListScript('inbox', 3), accounts); } catch (e) { msg = e.message; }
  assert(msg.includes('AppleEvent handler failed'), msg);
  msg = '';
  try { runScript(lc.buildListScript('inbox', 3, 'Work'), accounts); } catch (e) { msg = e.message; }
  assert(msg.includes('AppleEvent handler failed'), 'named account: ' + msg);
});
check('search without account returns the newest hits across accounts', () => {
  const accounts = world();
  accounts[0].mailboxes[0].messages[5].subject = 'spotlight in iCloud';
  const { result } = runScript(lc.buildSearchScript({ subject: 'spotlight', count: 2 }), accounts);
  assert(result.items.length === 2 && result.scope.length === 3, JSON.stringify(result.scope));
  assert(result.items[0].id === 97293 - 3, JSON.stringify(result.items));
});
check('count is clamped to 1..50', () => {
  assert(lc.buildListScript('inbox', 999).includes('"count":50'));
  assert(lc.buildListScript('inbox', 0).includes('"count":1'));
});

console.log('\nsearch-emails: whole mailbox for headers, bounded bodies, scope reported');
check('subject search covers the whole mailbox, not 30 days', () => {
  const { result } = runScript(lc.buildSearchScript({ subject: 'spotlight', account: 'Work', count: 25 }), world());
  const ids = result.items.map(e => e.id);
  assert(ids.includes(97293 - 6000), 'missed a message 6,000 deep: ' + ids);
  assert(result.items.length === 3, ids);
  assert(result.scope[0].scanned === BIG && result.scope[0].messages === BIG && result.scope[0].bodyWindow === 0, JSON.stringify(result.scope));
});
check('search stops at count and reports how far it got', () => {
  const { result } = runScript(lc.buildSearchScript({ subject: 'spotlight', account: 'Work', count: 1 }), world());
  assert(result.items.length === 1 && result.scope[0].scanned === 4, JSON.stringify(result.scope));
});
check('query matches subjects everywhere and bodies only in the newest BODY_SCAN', () => {
  const { result, stats } = runScript(lc.buildSearchScript({ query: 'spotlight', account: 'Work', count: 25 }), world());
  const ids = result.items.map(e => e.id);
  assert(ids.includes(97293 - 7), 'body hit in window missed');
  assert(!ids.includes(97293 - 40), 'body outside the window was read');
  assert(ids.includes(97293 - 6000), 'subject hit outside the window missed');
  assert(result.scope[0].bodiesRead === stats.bodies);
  assert(stats.bodies <= lc.BODY_SCAN, 'bodies read: ' + stats.bodies);
  assert(result.scope[0].bodyWindow === lc.BODY_SCAN, JSON.stringify(result.scope));
});
check('body reads stop at the time budget and the scope says so', () => {
  const script = lc.buildSearchScript({ query: 'nomatch', account: 'Work' });
  const { mail } = fakeMail(world());
  // Each clock read is 4 s later: the deadline is set at 4 s (budget to 14 s),
  // bodies 0 and 1 start at 8 s and 12 s, and the check at 16 s stops.
  let now = 0;
  const FakeDate = Object.assign(function (...a) { return new Date(...a); }, { now: () => (now += 4000) });
  const out = JSON.parse(vm.runInNewContext(script, { Application: () => mail, JSON, Set, Math, String, Date: FakeDate, Error }));
  assert(out.scope[0].bodyWindow === 2, JSON.stringify(out.scope));
});
check('from and unread combine as AND across the whole mailbox', () => {
  const { result, stats } = runScript(lc.buildSearchScript({ from: 'github', unreadOnly: true, account: 'Work' }), world());
  assert(stats.whose === 0 && stats.bulk === 4, JSON.stringify(stats));
  assert(result.items.length === 1 && result.items[0].id === 97293 - 3000, JSON.stringify(result.items));
});
check('unread only bulk-reads ids and flags, fetching just the matching summaries', () => {
  const { result, stats } = runScript(lc.buildSearchScript({ unreadOnly: true, account: 'Work' }), world());
  assert(result.items.length === 2 && result.items.every(e => e.read === false));
  assert(stats.bulk === 3 && stats.whose === 0 && stats.byId === 2, JSON.stringify(stats));
  assert(result.scope[0].scanned === 2 && result.scope[0].bodyWindow === 0, JSON.stringify(result.scope));
});
check('unread filters preserve subject, query, count, scope and the original body window', () => {
  const accounts = world();
  const messages = accounts[1].mailboxes[0].messages;
  messages[7].read = messages[40].read = false;
  const { result, stats } = runScript(lc.buildSearchScript({
    subject: 'message', query: 'spotlight', unreadOnly: true, count: 2
  }), accounts);
  assert(result.items.length === 1 && result.items[0].id === 97293 - 7);
  assert(result.scope.length === 3 && result.scope[1].scanned === BIG && stats.whose === 0);
});
check('unread search retries when a mailbox shifts without changing size', () => {
  for (const column of ['id', 'sender']) {
    const accounts = world();
    const rows = accounts[1].mailboxes[0].messages;
    rows[11].read = false;
    const { mail, stats } = fakeMail(accounts);
    const msgs = mail.accounts.byName('Work').mailboxes.byName('INBOX').messages;
    const read = msgs[column];
    msgs[column] = () => {
      const values = read();
      msgs[column] = read;
      rows.pop();
      rows.unshift({ ...rows[0], id: 97294, read: true });
      return values;
    };
    const filters = column === 'sender' ? { subject: 'message', from: 'person' } : {};
    const script = lc.buildSearchScript({ account: 'Work', unreadOnly: true, count: 1, ...filters });
    const result = JSON.parse(vm.runInNewContext(script, { Application: () => mail }));
    assert(result.items.length === 1 && result.items[0].id === 97283, JSON.stringify(result.items));
    assert(stats.bulk === (column === 'id' ? 6 : 10) && stats.byId === 1, JSON.stringify(stats));
  }
});
function searchWithFlags(args, transform) {
  const { mail } = fakeMail(world());
  const msgs = mail.accounts.byName('Work').mailboxes.byName('INBOX').messages;
  const flags = msgs.readStatus;
  let calls = 0;
  msgs.readStatus = () => transform(flags(), ++calls);
  const script = lc.buildSearchScript({ unreadOnly: true, ...args });
  const result = JSON.parse(vm.runInNewContext(script, { Application: () => mail }));
  return { result, calls };
}
check('a short flag vector or a stale unread hit triggers one retry', () => {
  for (const extra of [{}, { subject: 'message' }]) {
    for (const stale of [flags => flags.slice(1), flags => { flags[0] = false; return flags; }]) {
      const { result, calls } = searchWithFlags({ account: 'Work', count: 1, ...extra },
        (flags, n) => n === 1 ? stale(flags) : flags);
      assert(calls === 2 && result.items.length === 1 && result.items[0].id === 97293 - 10);
    }
  }
});
check('invalid flags never silently exclude an account or return a partial match', () => {
  const malformed = flags => { flags[3000] = null; return flags; };
  const { result, calls } = searchWithFlags({}, malformed);
  assert(calls === 2 && result.items.length === 0 && result.scope.length === 3);
  assert(result.scope[1].error.includes('kept changing'), JSON.stringify(result.scope));
  let msg = '';
  try { searchWithFlags({ account: 'Work' }, malformed); } catch (e) { msg = e.message; }
  assert(msg.includes('kept changing'), msg);
});
check('search with no filters returns the newest messages instead of throwing', () => {
  const { result } = runScript(lc.buildSearchScript({ account: 'Work', count: 3 }), world());
  assert(result.items.length === 3 && result.items[0].id === 97293, JSON.stringify(result.items[0]));
  assert(result.scope[0].scanned === BIG, JSON.stringify(result.scope));
  const all = runScript(lc.buildSearchScript({ count: 3 }), world()).result;
  assert(all.items.length === 3 && all.scope.length === 3, JSON.stringify(all.scope));
});
check('search skips an unreadable account and reports it in scope', () => {
  const accounts = world();
  accounts[0].broken = true;
  const { result } = runScript(lc.buildSearchScript({ subject: 'spotlight', count: 2 }), accounts);
  assert(result.items.length === 2 && result.items.every(e => e.account === 'Work'), JSON.stringify(result.items));
  const bad = result.scope.find(s => s.account === 'iCloud');
  assert(bad && bad.error.includes('AppleEvent handler failed'), JSON.stringify(result.scope));
});
check('search fails with the error when no account can be searched', () => {
  const accounts = world();
  for (const a of accounts) a.broken = true;
  let msg = '';
  try { runScript(lc.buildSearchScript({ subject: 'spotlight' }), accounts); } catch (e) { msg = e.message; }
  assert(msg.includes('AppleEvent handler failed'), msg);
});
check('a search in a mailbox no account has returns an empty scope', () => {
  const { result } = runScript(lc.buildSearchScript({ subject: 'x', folder: 'Nowhere' }), world());
  assert(result.items.length === 0 && result.scope.length === 0);
});
check('mail arriving between bulk reads is detected, not misreported', () => {
  const accounts = world();
  const sig = accounts[1].mailboxes[0].messages;
  const script = lc.buildSearchScript({ subject: 'spotlight', account: 'Work', count: 1 });
  const { mail } = fakeMail(accounts);
  const coll = mail.accounts.byName('Work').mailboxes.byName('INBOX').messages;
  const realIds = coll.id;
  let shifted = false;
  coll.id = () => {
    const r = realIds();
    if (!shifted) { shifted = true; sig.unshift({ id: 99999, subject: 'new', sender: 'n', date: '2026-10-27T00:00:00Z', read: false }); }
    return r;
  };
  const out = JSON.parse(vm.runInNewContext(script, { Application: () => mail, JSON, Set, Math, String, Date, Error }));
  assert(shifted, 'test did not shift the mailbox');
  assert(out.items.length === 1 && out.items[0].id === 97293 - 3 && /spotlight/i.test(out.items[0].subject), JSON.stringify(out.items));
});

console.log('\nshort folder names: each account\'s folder of that role, under any name');
const at = (id, date, extra) => ({ id, subject: 'Message ' + id, sender: 'p@example.com', date: date + 'T12:00:00.000Z', read: true, content: 'body', ...extra });
// The fixture lists the accounts that use other names first, so a search has to reach past them.
function named() {
  return [
    { name: 'Work', mailboxes: [
      { name: 'Inbox', role: 'inbox', messages: [at(400, '2026-10-29'), at(399, '2026-10-20')] },
      { name: 'Sent Items', role: 'sentMailbox', messages: [at(500, '2026-10-28')] },
      { name: 'Deleted Items', role: 'trashMailbox', messages: [at(600, '2026-10-27')] }] },
    { name: 'School', mailboxes: [{ name: 'Inbox', role: 'inbox', messages: [at(700, '2026-10-21', { read: false })] }] },
    { name: 'iCloud', mailboxes: [
      { name: 'INBOX', role: 'inbox', messages: [at(200, '2026-10-25'), at(199, '2026-10-24')] },
      { name: 'Sent Messages', role: 'sentMailbox', messages: [at(300, '2026-10-23')] }] },
    { own: true, mailboxes: [{ name: 'Trash', role: 'trashMailbox', messages: [at(800, '2026-10-22')] }] }
  ];
}
const listed = (folder, account) => runScript(lc.buildListScript(folder, 10, account), named());
check('list: inbox reaches every account, newest first, and reads Mail\'s inboxes once', () => {
  const { result, stats } = listed('inbox');
  assert(result.map(e => e.id).join() === '400,200,199,700,399', JSON.stringify(result.map(e => e.id)));
  assert(result[0].account === 'Work' && result[3].account === 'School' && stats.roles === 1, JSON.stringify(stats));
});
check('list: sent and trash too, in any letter case; a folder of no account is not an account\'s', () => {
  assert(listed('Sent').result.map(e => e.id).join() === '500,300');
  assert(listed('TRASH').result.map(e => e.id).join() === '600');
  assert(listed('Inbox', 'School').result.map(e => e.id).join() === '700');
});
check('a name typed in full, and junk, drafts and archive, are looked up by name only', () => {
  assert(listed('Sent Messages').result.map(e => e.id).join() === '300');
  for (const folder of ['junk', 'drafts', 'archive', 'Deleted Messages']) {
    const { result, stats } = runScript(lc.buildSearchScript({ folder }), named());
    assert(result.scope.length === 0 && stats.roles === 0, folder + ' ' + JSON.stringify(stats));
  }
});
check('an account that has the fixed name is read as before: no role mailbox is read', () => {
  assert(runScript(lc.buildListScript('inbox', 5), world()).stats.roles === 0);
  assert(runScript(lc.buildSearchScript({ folder: 'sent', account: 'iCloud' }), named()).stats.roles === 0);
});
check('search: mailboxes found by name first, then by role, each under its own name', () => {
  const { result, stats } = runScript(lc.buildSearchScript({ unreadOnly: true }), named());
  assert(result.scope.map(s => s.account + '/' + s.mailbox).join() === 'iCloud/INBOX,Work/Inbox,School/Inbox', JSON.stringify(result.scope));
  assert(result.items.length === 1 && result.items[0].id === 700 && stats.roles === 1, JSON.stringify(result.items));
  const trash = runScript(lc.buildSearchScript({ folder: 'trash' }), named()).result.scope;
  assert(trash.length === 1 && trash[0].mailbox === 'Deleted Items' && !trash[0].error, JSON.stringify(trash));
});
check('search: a mailbox found by role gets what is left of the body budget', () => {
  const { mail } = fakeMail(named());
  // As above, each clock read is 4 s later: iCloud's two bodies start at 8 s and 12 s, inside the budget.
  let now = 0;
  const FakeDate = Object.assign(function (...a) { return new Date(...a); }, { now: () => (now += 4000) });
  const out = JSON.parse(vm.runInNewContext(lc.buildSearchScript({ query: 'nomatch' }), { Application: () => mail, JSON, Set, Math, String, Date: FakeDate, Error }));
  assert(out.scope.map(s => s.bodyWindow).join() === '2,0,0', JSON.stringify(out.scope));
});
check('paged results preserve the actual folder for follow-up operations', () => {
  const accounts = named();
  const { result } = runScript(lc.buildSearchScript({ folder: 'sent', offset: 0 }), accounts);
  const first = result.items[0];
  assert(first.folder === 'Sent Items' && first.account === 'Work' && result.total === 2);
  runScript(lc.buildMarkAsReadScript(first.id, false, first.folder, first.account), accounts);
  assert(accounts[0].mailboxes[1].messages[0].read === false);
});
check('one unreadable role owner does not hide another account', () => {
  const { mail } = fakeMail(named());
  mail.inbox.mailboxes()[0].account = () => { throw new Error('AppleEvent handler failed'); };
  const out = JSON.parse(vm.runInNewContext(lc.buildSearchScript({ folder: 'inbox', offset: 0 }), { Application: () => mail }));
  assert(out.scope.some(s => s.account === 'Work' && s.error));
  assert(out.items.some(m => m.account === 'School' && m.folder === 'Inbox'));
});
check('search: role mailboxes that cannot be read are those accounts\' errors', () => {
  const { mail } = fakeMail(named());
  mail.inbox.mailboxes = () => { throw new Error('Mail got an error: AppleEvent handler failed.'); };
  const out = JSON.parse(vm.runInNewContext(lc.buildSearchScript({ subject: 'message' }), { Application: () => mail, JSON, Set, Math, String, Date, Error }));
  assert(out.items.length === 2 && out.scope.filter(s => s.error).map(s => s.account).join() === 'Work,School', JSON.stringify(out.scope));
});

// Two accounts and one mailbox of Mail's own. Message `id` was received `hoursAgo`
// before FOLDERS_END; 45, 41 and 40 share a second, as do 51 and 50.
const FOLDERS_END = Date.UTC(2026, 9, 27);
const hoursAgo = (h) => FOLDERS_END - h * 3600e3;
function folders() {
  const msg = (id, h, extra) => ({ id, subject: `Message ${id}`, sender: `Person ${id} <p${id}@example.com>`,
    date: new Date(hoursAgo(h)).toISOString(), read: true, content: 'an invoice in the body', ...extra });
  return {
    accounts: [
      { name: 'iCloud', mailboxes: [
        { name: 'INBOX', messages: [msg(11, 1), msg(10, 5)] },
        { name: 'Sent Messages', messages: [msg(20, 3)] }] },
      { name: 'Work', mailboxes: [
        { name: 'Inbox', messages: [msg(31, 2, { read: false }), msg(30, 6, { subject: 'Invoice 30' })] },
        { name: 'Archived', messages: [msg(41, 4, { subject: 'Invoice 41', read: false }), msg(40, 4)] },
        { name: 'Empty', messages: [] }] }
    ],
    own: [{ name: 'Import', messages: [msg(45, 4), msg(51, 7, { subject: 'Invoice 51' }), msg(50, 7)] }]
  };
}
const NEWEST_FIRST = [11, 31, 20, 45, 41, 40, 10, 30, 51, 50];
const pageOf = (extra) => ({ allFolders: true, start: null, end: FOLDERS_END, offset: 0, ...extra });
function page(options, world = folders()) {
  const { page: window, ...filters } = options;
  const script = lc.buildSearchScript({ count: 50, ...filters, ...window });
  const { result, stats } = runScript(script, [...world.accounts, { own: true, mailboxes: world.own }]);
  const { hasMore } = require('../utils/paging').pageResult(result.items, window?.offset, window && result);
  return { ...result, hasMore, ids: result.items.map(e => e.id), stats };
}
function failure(fn) { try { fn(); return ''; } catch (e) { return e.message; } }

check('all folders: every mailbox of every account and Mail\'s own, newest first, the same second by id', () => {
  const all = page({ page: pageOf() });
  assert(all.ids.join() === NEWEST_FIRST.join(), all.ids.join());
  assert(all.hasMore === false && all.end === new Date(FOLDERS_END).toISOString());
  const first = all.items[0];
  assert(first.account === 'iCloud' && first.folder === 'INBOX' && first.subject === 'Message 11', JSON.stringify(first));
  const mine = all.items[3];
  assert(mine.id === 45 && mine.onMyMac === true && mine.folder === 'Import', JSON.stringify(mine));
  assert(all.scope.map(s => `${s.account}/${s.mailbox}:${s.messages}`).join() ===
    'iCloud/INBOX:2,iCloud/Sent Messages:1,Work/Inbox:2,Work/Archived:2,Work/Empty:0,null/Import:3', JSON.stringify(all.scope));
});
check('a page costs IDs twice and receipt dates per mailbox and reads by id only the rows it returns', () => {
  const { stats, ids } = page({ count: 3, page: pageOf() });
  assert(ids.join() === '11,31,20');
  assert(stats.bulk === 18 && stats.byId === 3 && stats.whose === 0 && stats.bodies === 0, JSON.stringify(stats));
});
check('pages reach the end with no duplicate and no gap, and only the last says no more remain', () => {
  const seen = [];
  const more = [];
  for (let offset = 0; offset < 12; offset += 3) {
    const one = page({ count: 3, page: pageOf({ offset }) });
    seen.push(...one.ids);
    more.push(one.hasMore);
  }
  assert(seen.join() === NEWEST_FIRST.join(), seen.join());
  assert(more.join() === 'true,true,true,false', more.join());
  assert(page({ count: 5, page: pageOf({ offset: 5 }) }).hasMore === false, 'a page that ends with the last email');
});
check('start is inclusive and end exclusive', () => {
  const { ids } = page({ page: pageOf({ start: hoursAgo(6), end: hoursAgo(2) }) });
  assert(ids.join() === '20,45,41,40,10,30', ids.join());
});
check('account narrows a page to that account; the label of Mail\'s own mailboxes is not an account', () => {
  assert(page({ account: 'Work', page: pageOf() }).ids.join() === '31,41,40,30');
  assert(failure(() => page({ account: 'On My Mac', page: pageOf() })).includes('No Mail account named "On My Mac"'));
  // A real account of that name is an account like any other.
  const named = folders();
  named.accounts[0].name = 'On My Mac';
  assert(page({ account: 'On My Mac', page: pageOf() }, named).ids.join() === '11,20,10');
  assert(failure(() => runScript(lc.buildReadScript(45, 'inbox', 'On My Mac'), [...named.accounts, { own: true, mailboxes: named.own }])).includes('Email not found: 45'));
});
check('a page of one folder finds it among Mail\'s own too; a call without a page does not', () => {
  const one = page({ folder: 'Import', page: pageOf({ allFolders: false }) });
  assert(one.ids.join() === '45,51,50' && one.items[0].onMyMac === true && one.items[0].folder === 'Import');
  const plain = page({ folder: 'Import' });
  assert(plain.items.length === 0 && plain.scope.length === 0 && plain.hasMore === undefined, JSON.stringify(plain.scope));
  assert(page({ folder: 'inbox', page: pageOf({ allFolders: false }) }).ids.join() === '11,10');
});
check('filters apply to a page: subject, and unread from the column, not a whose', () => {
  assert(page({ subject: 'invoice', page: pageOf() }).ids.join() === '41,30,51');
  const unread = page({ unreadOnly: true, page: pageOf() });
  assert(unread.ids.join() === '31,41' && unread.items.every(e => e.read === false), unread.ids.join());
  assert(unread.stats.whose === 0 && unread.stats.bulk === 24, JSON.stringify(unread.stats));
  assert(page({ subject: 'invoice', unreadOnly: true, page: pageOf({ start: hoursAgo(5) }) }).ids.join() === '41');
});
check('in a page a query matches subjects only', () => {
  const found = page({ query: 'invoice', page: pageOf() });
  assert(found.ids.join() === '41,30,51', found.ids.join());
  assert(found.stats.bodies === 0 && found.scope.every(s => s.bodiesRead === 0 && s.bodyWindow === 0), JSON.stringify(found.scope));
});
check('repeating the window excludes later arrivals and still returns the next page', () => {
  const data = folders();
  const first = page({ count: 3, page: pageOf() }, data);
  data.accounts[0].mailboxes[0].messages.unshift(at(32, '2026-10-28'));
  const next = page({ count: 3, page: pageOf({ end: Date.parse(first.end), offset: 3 }) }, data);
  assert(next.ids.join() === '45,41,40' && next.total === first.total);
});
check('Mail -1728 on an empty folder is distinguished from inaccessible messages', () => {
  const { mail } = fakeMail(folders().accounts);
  const box = mail.accounts.byName('Work').mailboxes()[0];
  const scan = () => JSON.parse(vm.runInNewContext(lc.buildSearchScript(pageOf()), { Application: () => mail }));
  box.messages.id = () => { throw Object.assign(new Error("Can't get object."), { errorNumber: -1728 }); };
  assert(scan().scope.some(s => s.error));
  box.messages = { id: box.messages.id, length: 0, 0: { exists: () => false } };
  box.unreadCount = () => 0;
  const empty = scan().scope.find(s => s.mailbox === box.name() && s.account === 'Work');
  assert(!empty.error && empty.messages === 0 && empty.scanned === 0);
  box.unreadCount = () => 1;
  assert(scan().scope.some(s => s.error));
});
check('unreadable mailbox names do not hide other folders of the same account', () => {
  const { mail } = fakeMail(folders().accounts);
  mail.accounts.byName('Work').mailboxes()[0].name = () => { throw notFound(); };
  const out = JSON.parse(vm.runInNewContext(lc.buildSearchScript(pageOf()), { Application: () => mail }));
  assert(out.scope.filter(s => s.error).length === 1);
  assert(out.items.some(m => m.folder === 'Archived' && m.account === 'Work'));
});
check('On My Mac supports read and mark by actual folder and ID, even without accounts', () => {
  const accounts = [{ own: true, mailboxes: folders().own }];
  const { result } = runScript(lc.buildReadScript(45, 'Import'), accounts);
  assert(result.id === 45 && result.account === null);
  runScript(lc.buildMarkAsReadScript(45, false, 'Import'), accounts);
  assert(!accounts[0].mailboxes[0].messages[0].read);
});

console.log('\nmark-as-read and delete use the same lookup (fake Mail only)');
check('mark-as-read sets the flag on the resolved message', () => {
  const accounts = world();
  runScript(lc.buildMarkAsReadScript(30372, false, 'inbox', 'iCloud'), accounts);
  assert(accounts[0].mailboxes[0].messages[0].read === false);
});
check('delete refuses a missing Trash folder without deleting any message', () => {
  const { mail, stats } = fakeMail(world());
  let error;
  try { vm.runInNewContext(lc.buildDeleteScript(30372), { Application: () => mail, JSON, Set, Math, String, Date, Error }); }
  catch (e) { error = e; }
  assert(error && /Trash/.test(error.message));
  assert(stats.deleted == null);
});

console.log('\n' + '='.repeat(56));
console.log(fail === 0 ? 'ALL PASS (' + pass + ')' : 'PASS ' + pass + '  FAIL ' + fail);
process.exit(fail === 0 ? 0 : 1);
