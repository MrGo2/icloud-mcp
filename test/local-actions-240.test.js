const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const exec = require('../utils/applescript');

function setup(t, names = ['INBOX', 'Archive', 'Deleted Messages']) {
  const events = [];
  const msg = {
    id: () => 30372, exists: () => true, mailbox: () => boxes[0],
    source: () => 'Subject: Test message\r\n\r\nbody', content: () => 'original\nsecond line',
    set flaggedStatus(value) { events.push(['flag',value]); }
  };
  const boxes = names.map(name => ({
    account: () => acct, name: () => name, exists: () => true,
    messages: { byId: id => id === 30372 ? msg : { exists: () => false } }
  }));
  function account(name, id) {
    return {
      name: () => name, id: () => id, exists: () => true,
      mailboxes: Object.assign(() => boxes, {
        byName: n => boxes.find(b => b.name() === n) || { exists: () => false },
        push: b => { events.push(['folder', name, b.name]); boxes.push({name: () => b.name}); }
      })
    };
  }
  const acct = account('iCloud', '1'), other = account('Work','2');
  const accounts = [acct, other];
  function outgoing({content}, reply = false) {
    let text = content || '', cached = false;
    const files = [];
    // On Mail 16 the specifier exposes its length even when fetching the objects fails.
    const read = Object.assign(() => { cached = reply; return text; }, { attachments: {
      get length() { return files.length; },
      push(a) { files.push(a); events.push(['attachment', a.fileName, fs.readFileSync(a.fileName, 'utf8')]); }
    } });
    return {get content() {return read;}, set content(value) { if (!cached) text = value; }, // Mail drops this after a read.
      toRecipients: [], ccRecipients: [], bccRecipients: []};
  }
  const mail = {
    accounts: Object.assign(() => accounts, {byName: n => accounts.find(a => a.name() === n)}),
    move(m, args) { events.push(['move', m.id(), args.to.name()]); },
    Mailbox: x => x, outgoingMessages: [], OutgoingMessage: outgoing,
    ToRecipient: x => x, CcRecipient: x => x, BccRecipient: x => x, Attachment: x => x,
    reply(m, options) {events.push(['reply', m.id(),options.replyToAll]); return outgoing({content:'quoted'}, true);},
    close(m, options) {events.push(['close',options.saving]);},
    save(m) {events.push(['save',m.content()]);},
    send(m) {events.push(['send',m.content()]);return true;}
  };
  t.mock.method(exec,'runJXA',async script => vm.runInNewContext(script,{Application: () => mail,Path: f => f}));
  delete require.cache[require.resolve('../email/local-client')];
  return { mail, msg, events, local: require('../email/local-client') };
}

test('LOCAL move, trash and flag are scoped to the resolved account', async t => {
  const { local, events } = setup(t);
  await assert.rejects(local.deleteEmail(30372,'Archive','iCloud'), /requested folder/);
  await assert.rejects(local.flagEmail(30372,'missing',true,'iCloud'), /requested folder/);
  await local.moveEmail(30372,'inbox','Archive','iCloud');
  await local.deleteEmail(30372,'inbox','iCloud');
  await local.flagEmail(30372,'inbox',false,'iCloud');
  assert.match(await local.readSource(30372,'inbox','iCloud'),/Subject: Test message/);
  assert.deepEqual(events,[['move',30372,'Archive'],['move',30372,'Deleted Messages'],['flag',false]]);
  await assert.rejects(local.flagEmail(30372,'inbox',true,'Work'),/not found/i);
  await assert.rejects(local.moveEmail(30372,'inbox','unknown'),/mailbox|folder/i);
  assert.equal(events.length,3);
});

test('LOCAL delete refuses ambiguous or current Trash and never expunges', async t => {
  for (const names of [['Deleted Messages'],['INBOX','Trash','Deleted Items']]) {
    const { events, local } = setup(t,names);
    await assert.rejects(local.deleteEmail(30372, names[0]), /Trash/);
    assert.deepEqual(events,[]);
  }
});

test('LOCAL folder creation requires a single account and rejects duplicates', async t => {
  const { local, events } = setup(t);
  await assert.rejects(local.createFolder('Review'), /account/i);
  await assert.rejects(local.createFolder('Archive','iCloud'), /exist/i);
  await local.createFolder('Review','iCloud');
  assert.deepEqual(events,[['folder','iCloud','Review']]);
});

test('LOCAL draft saves without sending and cleans up the attachment', async t => {
  const { local, events } = setup(t);
  await local.composeLocal({subject:'Test message',to:'a@example.com',body:'body',
    attachments:[{filename:'mail.txt',content:Buffer.from('body')}]},true);
  assert.deepEqual(events.map(x=>x[0]),['attachment','save']);
  assert.equal(path.basename(events[0][1]),'mail.txt');
  assert.equal(events[0][2],'body');
  assert.equal(fs.existsSync(events[0][1]),false);
});

test('LOCAL draft allows no recipients and preserves quoted display-name boundaries', async t => {
  const { local, mail, events } = setup(t);
  await local.composeLocal({ subject: 'Test message', body: 'body' }, true);
  assert.equal(mail.outgoingMessages[0].toRecipients.length, 0);
  await local.composeLocal({ subject: 'Test message', body: 'body',
    to: '"Last, First" <name@example.org>, other@example.org' }, true);
  assert.deepEqual(mail.outgoingMessages[1].toRecipients.map(r => r.address), ['name@example.org', 'other@example.org']);
  assert.deepEqual(events.map(x => x[0]), ['save', 'save']);
});

test('LOCAL failed attachment import or draft save never falls through to send', async t => {
  const { local, mail, events } = setup(t);
  const input = { to: 'a@example.com', subject: 'Test message', body: 'body' };
  mail.save = () => false;
  await assert.rejects(local.composeLocal(input, true), /Draft save unconfirmed/);
  const create = mail.OutgoingMessage;
  mail.OutgoingMessage = options => {
    const m = create(options);
    m.content.attachments.push = () => {};
    return m;
  };
  await assert.rejects(local.composeLocal({ ...input,
    attachments: [{ filename: 'mail.txt', content: Buffer.from('body') }] }), /Mail send unconfirmed/);
  assert.deepEqual(events, []);
});

test('LOCAL native reply-all preserves the quoted text and sends once', async t => {
  const { local, events } = setup(t);
  await local.composeLocal({body:'body',replyTo:{uid:30372,account:'iCloud',replyAll:true}});
  assert.deepEqual(events[0],['reply',30372,true]);
  assert.equal(events.length,2);
  assert.equal(events[1][0],'send');
  assert.equal(events[1][1],'body\n\n> original\n> second line');
});

test('LOCAL reply with a file keeps the text and counts the attachment without fetching it', async t => {
  const { local, msg, events } = setup(t);
  const body = 'Segunda línea con acentos para comprobar la recepción.';
  await local.composeLocal({ body, replyTo: { uid: msg.id(), account: 'iCloud' },
    attachments: [{ filename: 'pr-99.txt', content: Buffer.from(body) }] });
  assert.deepEqual(events.map(event => event[0]), ['reply', 'attachment', 'send']);
  assert.equal(events[1][2], body);
  assert.equal(events[2][1], body + '\n\n> original\n> second line');
  assert.equal(fs.existsSync(events[1][1]), false);
});

test('LOCAL reply leaves image placeholders and blank originals out of the quote', async t => {
  for (const [content, sent] of [['\n\ufffc\ntext\ufffc\n\nend\n', 'body\n\n> text\n> \n> end'], ['\n\ufffc\n \n', 'body']]) {
    const { local, msg, events } = setup(t);
    msg.content = () => content;
    await local.composeLocal({body:'body',replyTo:{uid:30372,account:'iCloud'}});
    assert.equal(events[1][1], sent);
  }
});

test('LOCAL reply refuses to send when Mail drops the body', async t => {
  const { local, mail, events } = setup(t);
  const reply = mail.reply;
  mail.reply = (...args) => { const out = reply(...args); out.content(); return out; };
  await assert.rejects(local.composeLocal({body:'body',replyTo:{uid:30372,account:'iCloud'}}), /unconfirmed/);
  assert.deepEqual(events.map(x => x[0]),['reply','close']);
  assert.equal(events[1][1],'no');
});

test('LOCAL reply accepts whitespace that Mail trims from the body', async t => {
  const { local, mail, events } = setup(t);
  const reply = mail.reply;
  mail.reply = (...args) => {
    const out = reply(...args), set = Object.getOwnPropertyDescriptor(out, 'content').set;
    Object.defineProperty(out, 'content', { set: value => set(value.replace(/^ +/gm, '')) });
    return out;
  };
  await local.composeLocal({body:'one\r\n  two',replyTo:{uid:30372,account:'iCloud'}});
  assert.deepEqual(events.map(x => x[0]),['reply','send']);
});

test('LOCAL rejects path components and cleans temp files on failure', async t => {
  const { local, events, mail } = setup(t);
  const input = {to:'a@example.com',body:'body',attachments:[{filename:'../mail.txt',content:Buffer.from('body')}]};
  await assert.rejects(local.composeLocal(input), /filename/i);
  assert.equal(events.length,0);
  input.attachments[0].filename='mail.txt';
  mail.send=()=>false;
  await assert.rejects(local.composeLocal(input), /unconfirmed/i);
  assert.equal(fs.existsSync(events[0][1]),false);
});

for (const name of ['Inbox', 'Sent', 'Trash']) {
  test('LOCAL accepts the literal source folder ' + name, async t => {
    const { events, local } = setup(t, [name]);
    await local.flagEmail(30372, name, true, 'iCloud');
    assert.deepEqual(events, [['flag', true]]);
  });
}
