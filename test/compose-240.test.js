// Real MIME round trips for #58/#59 with offline transport boundaries.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { z } = require('zod');
const { simpleParser } = require('mailparser');
const nodemailer = require('nodemailer');
const MailComposer = require('nodemailer/lib/mail-composer');
const config = require('../config');
const mode = require('../mode');
const imap = require('../email/imap-client');
const local = require('../email/local-client');
// Keep From and Sent behavior independent of the test runner's environment.
delete process.env.ICLOUD_FROM_ADDRESS;
delete process.env.ICLOUD_FROM_NAME;
process.env.ICLOUD_SAVE_TO_SENT = 'true';
const attachments = require('../email/attachments');
const { emailTools } = require('../email');

const handle = { uid: '30372', folder: 'Archive' };
const file = { filename: 'Résumé.txt', data: Buffer.from('Información').toString('base64'), contentType: 'text/plain' };
const message = { to: 'ada@example.com', subject: 'Test message', body: 'Hello' };
async function invoke(name, args) {
  const tool = emailTools.find(item => item.name === name);
  return tool.handler(z.object(tool.inputSchema).parse(args));
}

function offline(t) {
  const old = { IS_MACOS: config.IS_MACOS, ICLOUD_EMAIL: config.ICLOUD_EMAIL, ICLOUD_APP_PASSWORD: config.ICLOUD_APP_PASSWORD };
  const oldMode = mode.getMode();
  Object.assign(config, { IS_MACOS: true, ICLOUD_EMAIL: 'me@example.com', ICLOUD_APP_PASSWORD: 'offline' });
  mode.setMode('cloud');
  t.after(() => { mode.setMode(oldMode); Object.assign(config, old); });
  const sent = [], copies = [];
  t.mock.method(nodemailer, 'createTransport', () => ({
    sendMail: async data => { sent.push(data); return { accepted: data.envelope.to, rejected: [] }; }
  }));
  t.mock.method(imap, 'appendToFolder', async (...args) => { copies.push(args); return true; });
  return { sent, copies };
}

test('#59 SMTP sends only inline bytes and keeps the attachment in Sent', async t => {
  const { sent, copies } = offline(t);
  const result = await invoke('send-email', { ...message, bcc: 'private@example.com', attachments: [file] });
  assert.ok(!result.isError);
  assert.doesNotMatch(JSON.stringify(result), /private@example/);
  assert.equal(sent.length, 1);
  assert.equal(copies.length, 1);
  const tx = await simpleParser(sent[0].raw);
  const copy = await simpleParser(copies[0][0]);
  assert.equal(tx.bcc, undefined);
  assert.equal(copy.bcc.value[0].address, 'private@example.com');
  assert.equal(tx.messageId, copy.messageId);
  for (const mail of [tx, copy]) {
    assert.equal(mail.attachments[0].filename, file.filename);
    assert.equal(mail.attachments[0].content.toString(), 'Información');
  }
  for (const data of [{ filename: '../file' }, { data: 'invalid' }, { path: '/file' }, { contentType: 'bad mime' }]) {
    assert.throws(() => attachments.decodeAttachments([{ ...file, ...data }]));
  }
});

test('#59 LOCAL and CLOUD attachment numbers match parsed MIME order', async t => {
  offline(t);
  const source = await new MailComposer({ ...message, text: message.body, attachments: [
    ...attachments.decodeAttachments([file]),
    { filename: 'invoice.pdf', content: Buffer.from('%PDF-1.7') },
    { filename: 'photo.gif', content: Buffer.from('GIF89a') }
  ] }).compile().build();
  const parsed = await simpleParser(source);
  t.mock.method(imap, 'readParsedEmail', async (uid, folder) => { assert.deepEqual({ uid, folder }, handle); return parsed; });
  t.mock.method(local, 'readSource', async (uid, folder, account) => {
    assert.deepEqual({ uid, folder, account }, { ...handle, account: 'iCloud' });
    return source.toString();
  });
  for (const backend of ['cloud', 'local']) {
    mode.setMode(backend);
    const ref = backend === 'local' ? { ...handle, account: 'iCloud' } : handle;
    const get = async index => (await invoke('get-attachment', { ...ref, index })).content[0];
    assert.match((await get()).text, /invoice.pdf/);
    assert.equal((await get(1)).text, 'Información');
    assert.equal(Buffer.from((await get(2)).resource.blob, 'base64').toString(), '%PDF-1.7');
    assert.equal((await get(3)).type, 'image');
    assert.ok((await invoke('get-attachment', { ...ref, index: 4 })).isError);
  }
  assert.equal((await attachments.localAttachmentInfo('30372', 'Archive', 'iCloud'))[0].filename, file.filename);
});

test('#58 drafts are appended once, marked Draft and never submitted to SMTP', async t => {
  const { sent, copies } = offline(t);
  const result = await invoke('save-draft', { ...message, bcc: 'private@example.com', attachments: [file] });
  assert.ok(!result.isError);
  assert.deepEqual(sent, []);
  assert.equal(copies.length, 1);
  const [raw, folder, flags] = copies[0];
  assert.equal(folder, 'drafts');
  assert.ok(flags.includes('\\Draft'));
  const parsed = await simpleParser(raw);
  assert.equal(parsed.bcc.value[0].address, 'private@example.com');
  assert.equal(parsed.attachments[0].content.toString(), 'Información');
  assert.doesNotMatch(JSON.stringify(result), /private@example/);
});

test('#58 threaded replies respect Reply-To, deduplicate visible recipients, exclude self and Bcc', async t => {
  const { sent } = offline(t);
  const original = await simpleParser([
    'From: ada@example.com', 'Reply-To: team@example.com', 'To: me@example.com, first@example.com',
    'Cc: FIRST@example.com, other@example.com', 'Bcc: private@example.com',
    'Subject: Re: Test message', 'Message-ID: <message@example.com>',
    'References: <prior@example.com>', '', 'Original', 'Next line'
  ].join('\r\n'));
  t.mock.method(imap, 'readParsedEmail', async () => original);
  for (const replyAll of [false, true]) {
    assert.ok(!(await invoke('reply-email', { ...handle, body: 'Thanks!', replyAll })).isError);
    const { raw, envelope } = sent.at(-1);
    const reply = await simpleParser(raw);
    assert.deepEqual(envelope.to, replyAll ? ['team@example.com', 'first@example.com', 'other@example.com'] : ['team@example.com']);
    assert.equal(reply.subject, 'Re: Test message');
    assert.equal(reply.inReplyTo, original.messageId);
    assert.deepEqual(reply.references, ['<prior@example.com>', '<message@example.com>']);
    assert.match(reply.text, /Thanks![\s\S]*> Original\n> Next line/);
  }
});

test('#58 LOCAL replies use native threading, drafts use save; CLOUD rejects LOCAL handles', async t => {
  const { sent } = offline(t);
  const args = { ...handle, account: 'iCloud', body: 'Reply', replyAll: true };
  const calls = [];
  t.mock.method(local, 'composeLocal', async (mail, draft) => { calls.push({ mail, draft }); return { success: true }; });
  t.mock.method(imap, 'readParsedEmail', async () => assert.fail('CLOUD lookup'));
  for (const name of ['reply-email', 'get-attachment']) {
    assert.ok((await invoke(name, args)).isError);
  }
  assert.equal(imap.readParsedEmail.mock.callCount(), 0);
  mode.setMode('local');
  assert.ok(!(await invoke('reply-email', args)).isError);
  assert.ok(!(await invoke('save-draft', { ...message, attachments: [file] })).isError);
  assert.equal(calls[0].draft, false);
  assert.deepEqual(calls[0].mail.replyTo, { ...handle, account: 'iCloud', replyAll: true });
  assert.equal(calls[1].draft, true);
  assert.equal(calls[1].mail.attachments[0].content.toString(), 'Información');
  assert.ok(!(await invoke('send-email', { ...message, attachments: [file] })).isError);
  assert.equal(calls[2].draft, false);
  assert.equal(calls[2].mail.attachments[0].content.toString(), 'Información');
  assert.deepEqual(sent, []);
});

test('#58 unconfirmed drafts and partial replies do not resend or expose addresses', async t => {
  const { sent } = offline(t);
  imap.appendToFolder.mock.mockImplementation(async () => { throw new Error('Rejected private@example.com'); });
  const result = await invoke('save-draft', { subject: 'Review', body: 'Hello', bcc: 'private@example.com' });
  assert.ok(result.isError);
  assert.doesNotMatch(JSON.stringify(result), /private@example/);
  assert.equal(sent.length, 0);
  const original = await simpleParser('From: ada@example.com\r\nMessage-ID: <message@example.com>\r\n\r\nHello');
  t.mock.method(imap, 'readParsedEmail', async () => original);
  nodemailer.createTransport.mock.mockImplementation(() => ({
    sendMail: async data => {
      sent.push(data);
      return { accepted: ['ada@example.com'], rejected: ['private@example.com'] };
    }
  }));
  const partial = await invoke('reply-email', { ...handle, body: 'Thanks!' });
  assert.equal(sent.length, 1);
  assert.match(partial.content[0].text, /Partial SMTP delivery.*Do not resend.*\nSent copy unconfirmed/);
  nodemailer.createTransport.mock.mockImplementation(() => ({
    sendMail: async () => { throw Error('Rejected private@example.com'); }
  }));
  const failure = await invoke('reply-email', { ...handle, body: 'Thanks!' });
  assert.equal(failure.isError, true);
  assert.doesNotMatch(JSON.stringify(failure), /private@example/);
  assert.doesNotMatch(JSON.stringify(partial), /private@example|message@example/);
});

test('#58 a missing Message-ID leaves the original message untouched', async t => {
  const { sent, copies } = offline(t);
  const original = await simpleParser('From: ada@example.com\r\n\r\nHello');
  t.mock.method(imap, 'readParsedEmail', async () => original);
  const result = await invoke('reply-email', { ...handle, body: 'Thanks!' });
  assert.ok(result.isError);
  assert.match(result.content[0].text, /Message-ID/);
  assert.deepEqual(sent, []);
  assert.deepEqual(copies, []);
});

test('#58 a self-addressed note has exactly one reply recipient', async t => {
  const { sent } = offline(t);
  const original = await simpleParser('From: Me <me@example.com>\r\nTo: me@example.com\r\nMessage-ID: <note@example.com>\r\n\r\nNote');
  t.mock.method(imap, 'readParsedEmail', async () => original);
  for (const replyAll of [false, true]) {
    const result = await invoke('reply-email', { ...handle, body: 'Follow up', replyAll });
    assert.ok(!result.isError);
    assert.deepEqual(sent.at(-1).envelope.to, ['me@example.com']);
    assert.equal((await simpleParser(sent.at(-1).raw)).inReplyTo, original.messageId);
  }
  original.to = undefined;
  assert.ok((await invoke('reply-email', { ...handle, body:'Missing recipient' })).isError);
  assert.equal(sent.length, 2);
});
