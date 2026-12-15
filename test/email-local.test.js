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
 *   - Mail's own mailboxes (`mail.mailboxes`, "On My Mac") have no account;
 *   - `account.mailboxes()` is flat: it lists nested mailboxes as well.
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
 * @param {Array} accounts - [{ name, mailboxes: [{ name, messages: [...] }] }],
 *   messages newest first: { id, subject, sender, date, read, content, to, cc }
 * @param {Array} [own] - Mail's own mailboxes: [{ name, messages: [...] }]
 */
function fakeMail(accounts, own = []) {
  const stats = { events: 0, bulk: 0, byId: 0, whose: 0, bodies: 0 };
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
      subject: bulk('subject'),
      sender: bulk('sender'),
      readStatus: bulk('read'),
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

  // What `owner.mailboxes` is: a call lists the mailboxes, byName finds one.
  function mailboxesOf(source, acct) {
    const mbs = source.map(m => {
      const mbObj = { name: () => ev(m.name), exists: () => ev(true), account: () => acct, messages: collection(m.messages) };
      for (const raw of m.messages) all.push({ raw, mb: mbObj });
      return mbObj;
    });
    return Object.assign(() => mbs, { byName: (n) => mbs[source.findIndex(x => x.name === n)] || missing });
  }
  const accountObjs = accounts.map(a => {
    const acct = { name: () => ev(a.name), exists: () => ev(true) };
    // `broken: true` models an account Mail cannot read right now (offline, rebuilding).
    const unreadable = () => { throw new Error('Mail got an error: AppleEvent handler failed.'); };
    acct.mailboxes = a.broken ? Object.assign(unreadable, { byName: unreadable }) : mailboxesOf(a.mailboxes, acct);
    return acct;
  });

  const mail = {
    accounts: Object.assign(() => accountObjs, {
      byName: (n) => accountObjs.find((x, i) => accounts[i].name === n) || missing
    }),
    mailboxes: mailboxesOf(own, null),
    delete: (m) => { stats.deleted = m.id(); }
  };
  return { mail, stats };
}

function evaluate(script, mail) {
  const ctx = { Application: (name) => { if (name !== 'Mail') throw new Error('wrong app'); return mail; }, JSON, Set, Math, String, Date, Error };
  return JSON.parse(vm.runInNewContext(script, ctx, { timeout: 2000 }));
}

function runScript(script, accounts, own) {
  const { mail, stats } = fakeMail(accounts, own);
  return { result: evaluate(script, mail), stats };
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
  const { result } = runScript(lc.buildSearchScript({ from: 'github', unreadOnly: true, account: 'Work' }), world());
  assert(result.items.length === 1 && result.items[0].id === 97293 - 3000, JSON.stringify(result.items));
});
check('unread only uses the read-status whose, no full scan', () => {
  const { result, stats } = runScript(lc.buildSearchScript({ unreadOnly: true, account: 'Work' }), world());
  assert(result.items.length === 2 && result.items.every(e => e.read === false && e.mailbox === undefined));
  assert(stats.bulk === 1 && stats.whose === 1, JSON.stringify(stats));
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

console.log('\nmark-as-read and delete use the same lookup (fake Mail only)');
check('mark-as-read sets the flag on the resolved message', () => {
  const accounts = world();
  runScript(lc.buildMarkAsReadScript(30372, false, 'inbox', 'iCloud'), accounts);
  assert(accounts[0].mailboxes[0].messages[0].read === false);
});
check('delete targets the resolved message', () => {
  const { mail, stats } = fakeMail(world());
  vm.runInNewContext(lc.buildDeleteScript(30372), { Application: () => mail, JSON, Set, Math, String, Date, Error });
  assert(stats.deleted === 30372);
});

console.log('\na page: every folder, a date window, paging');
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
  const { result, stats } = runScript(lc.buildSearchScript({ count: 50, ...options }), world.accounts, world.own);
  return { ...result, ids: result.items.map(e => e.id), stats };
}
function failure(fn) { try { fn(); return ''; } catch (e) { return e.message; } }

check('all folders: every mailbox of every account and Mail\'s own, newest first, the same second by id', () => {
  const all = page({ page: pageOf() });
  assert(all.ids.join() === NEWEST_FIRST.join(), all.ids.join());
  assert(all.hasMore === false);
  const first = all.items[0];
  assert(first.account === 'iCloud' && first.mailbox === 'INBOX' && first.subject === 'Message 11', JSON.stringify(first));
  const mine = all.items[3];
  assert(mine.id === 45 && mine.account === 'On My Mac' && mine.mailbox === 'Import', JSON.stringify(mine));
  assert(all.scope.map(s => `${s.account}/${s.mailbox}:${s.messages}`).join() ===
    'iCloud/INBOX:2,iCloud/Sent Messages:1,Work/Inbox:2,Work/Archived:2,Work/Empty:0,On My Mac/Import:3', JSON.stringify(all.scope));
});
check('a page costs two columns per mailbox and reads by id only the rows it returns', () => {
  const { stats, ids } = page({ count: 3, page: pageOf() });
  assert(ids.join() === '11,31,20');
  assert(stats.bulk === 12 && stats.byId === 3 && stats.whose === 0 && stats.bodies === 0, JSON.stringify(stats));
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
  assert(failure(() => runScript(lc.buildReadScript(45, 'inbox', 'On My Mac'), named.accounts, named.own)).includes('Email not found: 45'));
});
check('a page of one folder finds it among Mail\'s own too; a call without a page does not', () => {
  const one = page({ folder: 'Import', page: pageOf({ allFolders: false }) });
  assert(one.ids.join() === '45,51,50' && one.items[0].account === 'On My Mac' && one.items[0].mailbox === 'Import');
  const plain = page({ folder: 'Import' });
  assert(plain.items.length === 0 && plain.scope.length === 0 && plain.hasMore === undefined, JSON.stringify(plain.scope));
  assert(page({ folder: 'inbox', page: pageOf({ allFolders: false }) }).ids.join() === '11,10');
});
check('filters apply to a page: subject, and unread from the column, not a whose', () => {
  assert(page({ subject: 'invoice', page: pageOf() }).ids.join() === '41,30,51');
  const unread = page({ unreadOnly: true, page: pageOf() });
  assert(unread.ids.join() === '31,41' && unread.items.every(e => e.read === false), unread.ids.join());
  assert(unread.stats.whose === 0 && unread.stats.bulk === 18, JSON.stringify(unread.stats));
  assert(page({ subject: 'invoice', unreadOnly: true, page: pageOf({ start: hoursAgo(5) }) }).ids.join() === '41');
});
check('in a page a query matches subjects only', () => {
  const found = page({ query: 'invoice', page: pageOf() });
  assert(found.ids.join() === '41,30,51', found.ids.join());
  assert(found.stats.bodies === 0 && found.scope.every(s => s.bodiesRead === 0 && s.bodyWindow === 0), JSON.stringify(found.scope));
});
check('a mailbox or account Mail cannot read is reported in scope; the others are still returned', () => {
  const world = folders();
  world.accounts[0].broken = true;
  const { mail } = fakeMail(world.accounts, world.own);
  mail.accounts.byName('Work').mailboxes.byName('Archived').messages.id = () => { throw notFound(); };
  const out = evaluate(lc.buildSearchScript({ count: 50, page: pageOf() }), mail);
  assert(out.items.map(e => e.id).join() === '31,45,30,51,50', out.items.map(e => e.id).join());
  const errors = out.scope.filter(s => s.error).map(s => `${s.account}/${s.mailbox}: ${s.error}`);
  // The account whose folders could not be listed is one entry, for all of them.
  assert(errors.length === 2 && errors[0].startsWith('iCloud/*: ') && errors[0].includes('AppleEvent handler failed') &&
    errors[1].startsWith('Work/Archived: Can\'t get object'), JSON.stringify(errors));
  // Without allFolders it is still the named mailbox that was not searched.
  const inboxes = folders();
  inboxes.accounts[1].broken = true;
  const named = page({ page: pageOf({ allFolders: false }) }, inboxes);
  assert(named.ids.join() === '11,10' && named.scope[1].mailbox === 'INBOX' && named.scope[1].error, JSON.stringify(named.scope));
  for (const a of world.accounts) a.broken = true;
  assert(failure(() => page({ account: 'Work', page: pageOf() }, world)).includes('AppleEvent handler failed'));
});
check('a mailbox that changes while a page is read is read again, or fails the page', () => {
  const run = (change) => {
    const world = folders();
    const list = world.accounts[0].mailboxes[0].messages;
    const { mail } = fakeMail(world.accounts, world.own);
    const coll = mail.accounts.byName('iCloud').mailboxes.byName('INBOX').messages;
    const realIds = coll.id;
    let changed = false;
    coll.id = () => { const r = realIds(); if (!changed) { changed = true; change(list); } return r; };
    return evaluate(lc.buildSearchScript({ account: 'iCloud', page: pageOf({ allFolders: false }) }), mail);
  };
  const arrival = { id: 32, subject: 'new', sender: 'n', date: new Date(hoursAgo(-1)).toISOString(), read: false };
  // Mail arrives between two columns: their lengths differ, and the mailbox is read again.
  // The arrival is later than the end of the window, so the page is what it was.
  assert(run(list => list.unshift(arrival)).items.map(e => e.id).join() === '11,10');
  // One message leaves and another arrives: same length, but row 11 now carries another date.
  const swapped = failure(() => run(list => { list.shift(); list.push({ ...arrival, id: 29, date: new Date(hoursAgo(9)).toISOString() }); }));
  assert(swapped === 'Mail changed while the page was read; try again', swapped);
  // A row Mail cannot read by id (the fake does not know this arrival): the page fails with Mail's error.
  const gone = failure(() => run(list => list.unshift({ ...arrival, date: new Date(hoursAgo(0.5)).toISOString() })));
  assert(gone === 'Mail changed while the page was read; try again (Can\'t get object.)', gone);
});

console.log('\nwhat a page lists can be read: messages in Mail\'s own mailboxes');
check('read-email finds one by id with no account, and never through an account', () => {
  const { accounts, own } = folders();
  const read = runScript(lc.buildReadScript(45), accounts, own).result;
  assert(read.id === 45 && read.account === 'On My Mac' && read.mailbox === 'Import', JSON.stringify(read).slice(0, 160));
  assert(failure(() => runScript(lc.buildReadScript(45, 'inbox', 'Work'), accounts, own)).includes('Email not found: 45'));
  assert(failure(() => runScript(lc.buildMarkAsReadScript(45, false, 'inbox', 'Work'), accounts, own)).includes('Email not found: 45'));
  assert(own[0].messages[0].read === true);
});
check('a Mail with no account reads and marks them', () => {
  const { own } = folders();
  assert(runScript(lc.buildReadScript(51), [], own).result.account === 'On My Mac');
  runScript(lc.buildMarkAsReadScript(51, false), [], own);
  assert(own[0].messages[1].read === false);
});

(async () => {
  console.log('\nlist-emails and search-emails: a page through the handlers');
  const config = require(path.join(__dirname, '..', 'config'));
  const mode = require(path.join(__dirname, '..', 'mode'));
  const { emailTools } = require(path.join(__dirname, '..', 'email'));
  const { z } = require('zod');
  const tool = (name) => emailTools.find(t => t.name === name);
  const strict = (name, result) => z.strictObject(tool(name).outputSchema).safeParse(result.structuredContent).success;
  async function checkAsync(name, fn) {
    try { await fn(); console.log('  PASS  ' + name); pass++; }
    catch (e) { console.log('  FAIL  ' + name + ' -> ' + e.message); fail++; }
  }
  // The handlers reach Mail only through these two: run the search in the fake, and count plain lists.
  const real = { searchEmails: lc.searchEmails, listEmails: lc.listEmails, mac: config.IS_MACOS, mode: mode.getMode() };
  let plainLists = 0;
  let offline = false;
  lc.searchEmails = async (options) => {
    const w = folders();
    w.accounts[1].broken = offline;
    return runScript(lc.buildSearchScript(options), w.accounts, w.own).result;
  };
  lc.listEmails = async () => { plainLists++; return []; };
  config.IS_MACOS = true;
  mode.setMode('local');
  try {
    await checkAsync('list-emails { allFolders }: emails with their place, what was read, and the next page', async () => {
      const result = await tool('list-emails').handler({ allFolders: true, count: 3 });
      const sc = result.structuredContent;
      assert(!result.isError && strict('list-emails', result), result.content[0].text);
      assert(sc.total === 3 && sc.hasMore === true && sc.nextOffset === 3 && sc.scope.length === 6, JSON.stringify(sc).slice(0, 200));
      assert(sc.items[0].ref === '11' && sc.items[0].mailbox === 'INBOX' && sc.items[0].unread === false);
      assert(new Date(sc.end) <= new Date() && sc.end.endsWith('.000Z'), sc.end);
      const text = result.content[0].text;
      assert(text.startsWith('Emails (3):') && text.includes('1. Message 11') && text.includes('Account: iCloud\n   Folder: INBOX'), text);
      assert(text.includes('Searched: iCloud/INBOX: 2 of 2 messages checked') && text.includes('On My Mac/Import: 3 of 3'), text);
      assert(text.endsWith(`repeat the call with end "${sc.end}" and offset 3.`), text);

      const input = z.object(tool('list-emails').inputSchema);
      assert(input.safeParse({ allFolders: true, end: sc.end, offset: sc.nextOffset }).success && !input.safeParse({ start: '2026-10-26' }).success);
      const next = await tool('list-emails').handler({ allFolders: true, count: 3, end: sc.end, offset: sc.nextOffset });
      assert(next.structuredContent.items.map(e => e.ref).join() === '45,41,40' && next.content[0].text.includes('4. Message 45'));
      const last = await tool('list-emails').handler({ allFolders: true, count: 3, end: sc.end, offset: 9 });
      assert(last.structuredContent.total === 1 && last.structuredContent.hasMore === false && !('nextOffset' in last.structuredContent));
    });
    await checkAsync('search-emails pages the same way; an empty page keeps its fields', async () => {
      const result = await tool('search-emails').handler({ allFolders: true, subject: 'invoice', count: 2 });
      const sc = result.structuredContent;
      assert(strict('search-emails', result) && sc.items.map(e => e.ref).join() === '41,30' && sc.nextOffset === 2);
      assert(result.content[0].text.startsWith('Search results (2):'), result.content[0].text);
      const query = await tool('search-emails').handler({ allFolders: true, query: 'invoice', count: 2 });
      assert(query.structuredContent.items.length === 2 && /checked\.\nIn a page, query matches subjects only/.test(query.content[0].text), query.content[0].text);
      assert(!query.content[0].text.includes('bodies read') && !result.content[0].text.includes('In a page'), result.content[0].text);
      const none = await tool('search-emails').handler({ start: '2026-10-26T00:00:00Z', end: '2026-10-26T00:00:01Z' });
      assert(!none.isError && strict('search-emails', none), none.content[0].text);
      assert(none.structuredContent.total === 0 && none.structuredContent.hasMore === false && none.structuredContent.end === '2026-10-26T00:00:01.000Z');
      assert(none.content[0].text.startsWith('No search results in this window.\n\nSearched: iCloud/INBOX'), none.content[0].text);
    });
    await checkAsync('a page that left a mailbox out says so, and when its offsets stop lining up', async () => {
      offline = true;
      try {
        const result = await tool('list-emails').handler({ allFolders: true, count: 2 });
        const text = result.content[0].text;
        assert(result.structuredContent.items.map(e => e.ref).join() === '11,20' && result.structuredContent.nextOffset === 2);
        assert(text.includes('Work/*: not searched (Mail got an error: AppleEvent handler failed.)'), text);
        const hint = 'if the previous page did not, or the next one does not, start again at offset 0.';
        assert(text.includes('and offset 2.') && text.endsWith(hint), text);
        // A last page that left a mailbox out after earlier pages says so too; a first and only page does not.
        const last = await tool('list-emails').handler({ allFolders: true, count: 50, end: result.structuredContent.end, offset: 2 });
        assert(last.structuredContent.hasMore === false && last.content[0].text.endsWith(hint), last.content[0].text);
        const only = await tool('list-emails').handler({ allFolders: true, count: 50 });
        assert(only.structuredContent.hasMore === false && !only.content[0].text.includes('start again'), only.content[0].text);
      } finally {
        offline = false;
      }
    });
    await checkAsync('a page refuses what would break it; allFolders: false asks for no page', async () => {
      const refused = async (args) => { const r = await tool('list-emails').handler(args); return r.isError ? r.content[0].text : ''; };
      assert(/offset needs the end/.test(await refused({ offset: 3 })));
      assert(/offset needs the end/.test(await refused({ offset: 3, end: '2999-01-01T00:00:00Z' })), 'an end after now pins nothing');
      assert(/folder or allFolders, not both/.test(await refused({ allFolders: true, folder: 'inbox' })));
      assert(/end must be after start/.test(await refused({ start: '2026-10-02T00:00:00Z', end: '2026-10-01T00:00:00Z' })));
      assert(/end must be after start/.test(await refused({ start: '2999-01-01T00:00:00Z' })), 'a window that starts after now');
      const future = await tool('list-emails').handler({ end: '2999-01-01T00:00:00Z' });
      assert(new Date(future.structuredContent.end) <= new Date(), 'a later end is read as now');
      assert(plainLists === 0);
      const plain = await tool('list-emails').handler({ allFolders: false });
      assert(plainLists === 1 && Object.keys(plain.structuredContent).join() === 'items,total');
    });
  } finally {
    lc.searchEmails = real.searchEmails;
    lc.listEmails = real.listEmails;
    mode.setMode(real.mode);
    config.IS_MACOS = real.mac;
  }

  console.log('\n' + '='.repeat(56));
  console.log(fail === 0 ? 'ALL PASS (' + pass + ')' : 'PASS ' + pass + '  FAIL ' + fail);
  process.exit(fail === 0 ? 0 : 1);
})();
