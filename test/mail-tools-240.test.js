const test = require('node:test');
const assert = require('node:assert/strict');
const { z } = require('zod');
const { setMode } = require('../mode');
const cloud = require('../email/imap-client');
const local = require('../email/local-client');
const { emailTools } = require('../email');
const tool = name => emailTools.find(t => t.name === name);
const call = (name, args) => tool(name).handler(z.object(tool(name).inputSchema).parse(args));

test('#59 read-email pages text and HTML across a Unicode boundary', async t => {
  setMode('cloud');
  const body = 'a'.repeat(49999) + '🌍';
  const email = { uid: 1, date: new Date(), text: body + 'end', html: body + '<br>' };
  const fetch = t.mock.method(cloud, 'readEmail', async () => email);
  const read = (format, offset) => call('read-email', { uid: '1', format, offset });
  for (const format of [undefined, 'html']) {
    assert.match((await read(format)).content[0].text, /Next offset: 49999$/);
    assert.deepEqual(fetch.mock.calls.at(-1).arguments, ['1', 'inbox', format === 'html']);
    assert.ok((await read(format, 49999)).content[0].text.endsWith(format ? '🌍<br>' : '🌍end'));
    assert.equal((await read(format, 50000)).isError, true);
  }
  assert.deepEqual(await read('text'), await read());
  email.html = '';
  assert.match((await read('html', 49999)).content[0].text, /No HTML part.*\n\n---\n\n🌍end$/);
  assert.throws(() => read('raw'), z.ZodError);
});

test('#57 offset=0 opts into paging without changing total', async t => {
  setMode('cloud');
  t.mock.method(cloud, 'listEmailsPage', async (folder, count, offset) => {
    assert.equal(offset, 50);
    return { items: [{ uid: 5, date: new Date() }], total: 52 };
  });
  const result = await call('list-emails', { count: 1, offset: 50 });
  const { total, totalAvailable, nextOffset } = result.structuredContent;
  assert.deepEqual([total,totalAvailable,nextOffset],[1,52,51]);
});

test('#60 advanced filters reach CLOUD and folder is visible to text clients', async t => {
  setMode('cloud');
  t.mock.method(cloud, 'searchEmailsPage', async criteria => {
    assert.equal(criteria.flaggedOnly, true);
    assert.equal(criteria.since, '2026-11-01');
    assert.equal(criteria.allFolders, true);
    assert.equal(criteria.hasAttachment, true);
    return { items: [{ uid: 8, date: new Date(), folder: 'Sent Messages' }], total: 1 };
  });
  const args = { allFolders: true, since: '2026-11-01', before: '2026-12-01', flaggedOnly: true, hasAttachment: true };
  const result = await call('search-emails', args);
  assert.match(result.content[0].text, /Folder: Sent Messages/);
  assert.equal((await call('search-emails',{...args,folder:'inbox'})).isError,true);
  assert.equal((await call('search-emails',{...args,before:args.since})).isError,true);
});

test('#60 validate the entire batch before changing any message', async t => {
  setMode('cloud');
  const mark = t.mock.method(cloud,'markMany',async () => true);
  assert.equal((await call('mark-as-read',{uids:['1','2','1'],isRead:false})).isError,undefined);
  assert.deepEqual(mark.mock.calls[0].arguments,[['1','2'],'inbox',false]);
  assert.equal((await call('mark-as-read',{uid:'1',uids:['2']})).isError,true);
  assert.equal(mark.mock.callCount(),1);
});

test('#58 never route a LOCAL account to CLOUD writes', async t => {
  setMode('cloud');
  for (const [name, method] of [['delete-email','deleteEmail'],['flag-email','flagEmail'],['move-email','moveEmail'],['create-folder','createFolder']]) {
    const mutate = t.mock.method(cloud,method,async () => true);
    const result = await call(name,{ account:'Work', uid:'1',flagged:true,destination:'Archive',name:'Archive' });
    assert.equal(result.isError,true);
    assert.equal(mutate.mock.callCount(),0);
  }
});

test('folder names preserve spaces when acting on a CLOUD UID', async t => {
  setMode('cloud');
  const flag = t.mock.method(cloud, 'flagEmail', async () => ({success:true,message:'ok'}));
  assert.ok(!(await call('flag-email', { uid:'7', folder:'Archive ', flagged:true })).isError);
  assert.equal(flag.mock.calls[0].arguments[1], 'Archive ');
});

test('LOCAL batch stops on first failure and reports confirmed count', async t => {
  setMode('local');
  const mark = t.mock.method(local, 'markAsRead', async id => {
    if (id === '2') throw Error('missing');
  });
  const result = await call('mark-as-read', {uids:['1','2','3']});
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /1 of 3/);
  assert.equal(mark.mock.calls.length, 2);
});

test('#68 both LOCAL tools accept date and all-folder windows, returning a repeatable end', async t => {
  setMode('local');
  t.mock.method(Date, 'now', () => Date.UTC(2026, 9, 28));
  const fetch = t.mock.method(local, 'mailPage', async args => {
    return { items: [], total: 0, end: new Date(args.end).toISOString(), scope: [] };
  });
  const args = { allFolders: true, since: '2026-10-25', before: '2026-10-27', account: 'Work' };
  for (const name of ['list-emails', 'search-emails']) {
    const result = await call(name, args);
    const page = fetch.mock.calls.at(-1).arguments[0];
    assert.equal(page.start, Date.parse('2026-10-25T00:00:00'));
    assert.equal(page.end, Date.parse('2026-10-27T00:00:00'));
    assert.equal(page.account, 'Work');
    assert.equal(page.allFolders, true);
    assert.equal(result.structuredContent.end, new Date(page.end).toISOString());
    z.object(tool(name).outputSchema).parse(result.structuredContent);
    assert.match(result.content[0].text, /Repeat with end:/);
    assert.equal((await call(name, { ...args, folder: 'INBOX' })).isError, true);
    assert.equal((await call(name, { ...args, start: '2026-10-25T00:00:00Z' })).isError, true);
  }
  assert.equal(fetch.mock.callCount(), 2);
});

test('#68 preserve offset without end and reject unsupported mode combinations before I/O', async t => {
  setMode('local');
  t.mock.method(Date, 'now', () => Date.UTC(2026, 9, 28));
  const fetch = t.mock.method(local, 'mailPage', async () => ({ items: [], total: 0, scope: [] }));
  const time = { start: '2026-10-25T01:00:00+02:00', end: '2026-10-25T01:00:00Z' };
  for (const name of ['list-emails', 'search-emails']) {
    await call(name, { offset: 50 });
    assert.equal(fetch.mock.calls.at(-1).arguments[0].offset, 50);
    assert.equal(fetch.mock.calls.at(-1).arguments[0].end, undefined);
    await call(name, time);
    const page = fetch.mock.calls.at(-1).arguments[0];
    assert.equal(page.end - page.start, 7200000);
  }
  assert.equal((await call('search-emails', { hasAttachment: false })).isError, true);
  setMode('cloud');
  assert.equal((await call('list-emails', { allFolders: true })).isError, true);
  assert.equal((await call('search-emails', time)).isError, true);
  assert.equal(fetch.mock.callCount(), 4);
});
