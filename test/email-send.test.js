#!/usr/bin/env node
/**
 * send-email in CLOUD mode: From override, envelope, Sent copy.
 *
 * No network. `nodemailer` (the transport) and the IMAP client are stubbed at
 * Module.prototype.require; MailComposer is real, so the MIME and the envelope
 * are exactly what would go on the wire.
 */

const path = require('path');
const Module = require('module');
const { Console } = require('node:console');
const { Writable } = require('node:stream');
const { inspect } = require('node:util');
const { rejects } = require('node:assert/strict');
const { simpleParser } = require('mailparser');

let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); console.log('  PASS  ' + name); pass++; }
  catch (e) { console.log('  FAIL  ' + name + ' -> ' + e.message); fail++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function eq(actual, expected, msg) {
  const a = JSON.stringify(actual), b = JSON.stringify(expected);
  if (a !== b) throw new Error((msg || 'mismatch') + ': got ' + a + ', expected ' + b);
}

const SMTP_CLIENT = path.join(__dirname, '..', 'email', 'smtp-client.js');

/**
 * Load a fresh smtp-client with the given FROM / SAVE_TO_SENT config and an
 * IMAP append that either succeeds or throws. Returns the module plus what the
 * stubs recorded.
 */
function load({ from = {}, saveToSent = true, appendError = null, rejectBcc = false, transportError = false } = {}) {
  const rec = { sends: 0, appends: 0, sent: null, appended: null };
  const config = require('../config');
  const env = {
    ICLOUD_FROM_ADDRESS: from.address,
    ICLOUD_FROM_NAME: from.name,
    ICLOUD_SAVE_TO_SENT: String(saveToSent)
  };
  const old = {};
  for (const [key, value] of Object.entries(env)) {
    old[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  const stubs = {
    '../config': config,
    '../auth': { getCredentials: () => ({ email: 'apple-id@icloud.com', password: 'pw' }) },
    './imap-client': {
      appendToFolder: async (message, folder) => {
        rec.appends++;
        if (appendError) throw new Error(appendError);
        rec.appended = { message, folder };
        return true;
      }
    },
    nodemailer: {
      createTransport: (options) => ({
        verify: async () => { rec.verifyTLS = options.requireTLS; },
        sendMail: async (msg) => {
          rec.sendTLS = options.requireTLS;
          rec.sends++;
          rec.sent = msg;
          if (transportError) throw new Error('Rejected hidden@x.com');
          if (rejectBcc) {
            return { accepted: msg.envelope.to.filter(a => a !== 'hidden@x.com'), rejected: ['hidden@x.com'],
              response: 'Rejected hidden@x.com', rejectedErrors: [new Error('Rejected hidden@x.com')] };
          }
          return { messageId: '<transport@x>', accepted: msg.envelope.to, rejected: [] };
        }
      })
    }
  };
  const realRequire = Module.prototype.require;
  Module.prototype.require = function (request) {
    if (this.filename === SMTP_CLIENT && Object.prototype.hasOwnProperty.call(stubs, request)) {
      return stubs[request];
    }
    return realRequire.apply(this, arguments);
  };
  try {
    delete require.cache[SMTP_CLIENT];
    const mod = require(SMTP_CLIENT);
    return { mod, rec, restore: () => { Module.prototype.require = realRequire; delete require.cache[SMTP_CLIENT]; } };
  } catch (e) {
    Module.prototype.require = realRequire;
    throw e;
  } finally {
    for (const key of Object.keys(env)) {
      if (old[key] === undefined) delete process.env[key];
      else process.env[key] = old[key];
    }
  }
}

const header = (raw, name) => {
  const m = raw.toString().match(new RegExp('^' + name + ':\\s*(.*)$', 'im'));
  return m ? m[1].trim() : null;
};

(async () => {
  console.log('send-email (cloud) tests');

  await check('sending and verifying CLOUD mail both require STARTTLS', async () => {
    const { mod, rec, restore } = load({ saveToSent: false });
    try {
      await mod.sendEmail({ to: 'a@x.com', subject: 's', body: 'b' });
      await mod.verifyConnection();
      eq([rec.sendTLS, rec.verifyTLS], [true, true]);
    } finally { restore(); }
  });

  await check('quoted display name containing a comma stays one recipient', async () => {
    const { mod, rec, restore } = load();
    try {
      await mod.sendEmail({ to: '"Doe, John" <j@x.com>, b@y.com', subject: 's', body: 'b' });
      eq(rec.sent.envelope.to, ['j@x.com', 'b@y.com']);
      assert(!rec.sent.envelope.to.some((a) => a.includes('"')), 'a fragment of the display name leaked into the envelope');
    } finally { restore(); }
  });

  await check('a blind recipient refused by MailComposer counts as rejected without leaking its address', async () => {
    const { mod, rec, restore } = load();
    try {
      const delivery = await mod.sendEmail({
        to: 'a@x.com', bcc: 'hidden@x.com trailing', subject: 's', body: 'b'
      });
      eq(rec.sent.envelope.to, ['a@x.com']);
      eq(delivery.acceptedCount, 1);
      eq(delivery.rejectedCount, 1);
      assert(!rec.appended.message.toString().includes('hidden@x.com'), 'Sent includes refused Bcc');
      assert(!inspect(delivery, { depth: null }).includes('hidden@x.com'), 'delivery exposed Bcc');
    } finally { restore(); }
  });

  await check('Sent keeps only accepted Bcc and delivery combines parser and SMTP rejections', async () => {
    const { mod, rec, restore } = load({ rejectBcc: true });
    try {
      const delivery = await mod.sendEmail({
        to: 'a@x.com', bcc: '"Doe, Jane" <ok@x.com>, hidden@x.com, bad@x.com trailing',
        subject: 's', body: 'b'
      });
      eq(delivery, { success: true, acceptedCount: 2, rejectedCount: 2, savedToSent: true });
      eq(rec.sends, 1);
      eq(rec.appends, 1);
      const sent = await simpleParser(rec.appended.message);
      eq(sent.bcc.value.map(a => [a.name, a.address]), [['Doe, Jane', 'ok@x.com']]);
      assert(!(await simpleParser(rec.sent.raw)).bcc);
    } finally { restore(); }
  });

  await check('invalid sender, no usable recipient and refused draft addresses fail before SMTP or APPEND', async () => {
    for (const [action, from, fields] of [
      ['sendEmail', { address: 'bad@x.com trailing' }, { to: 'a@x.com' }],
      ['sendEmail', {}, { to: 'bad@x.com trailing' }],
      ['sendEmail', {}, {}],
      ['saveDraft', { address: 'bad@x.com trailing' }, {}],
      ['saveDraft', {}, { to: 'a@x.com', bcc: 'bad@x.com trailing' }],
      ['saveDraft', {}, { cc: 'bad@x.com trailing' }]
    ]) {
      const { mod, rec, restore } = load({ from });
      try {
        await rejects(mod[action]({ ...fields, subject: 's', body: 'b' }),
          error => !error.message.includes('@') && /sender|recipient/i.test(error.message));
        eq([rec.sends, rec.appends], [0, 0]);
      } finally { restore(); }
    }
  });

  for (const action of ['sendEmail', 'saveDraft']) {
    await check(action + ' rejects multiple sender addresses without a display name', async () => {
      const { mod, rec, restore } = load({ from: { address: 'a@x.com, b@x.com' } });
      try {
        await rejects(mod[action]({ to: 'a@x.com', subject: 's', body: 'b' }),
          error => error.message === 'Invalid sender address.');
        eq([rec.sends, rec.appends], [0, 0]);
      } finally { restore(); }
    });
  }

  await check('a draft without any recipients is saved once without sending', async () => {
    const { mod, rec, restore } = load();
    try {
      eq(await mod.saveDraft({ subject: 'Review', body: 'b' }), { success: true });
      eq([rec.sends, rec.appends, rec.appended.folder], [0, 1, 'drafts']);
      const draft = await simpleParser(rec.appended.message);
      assert(!draft.to && !draft.cc && !draft.bcc);
      eq(draft.subject, 'Review');
    } finally { restore(); }
  });

  await check('cc and bcc are in the envelope, bcc is not in the transmitted bytes', async () => {
    const { mod, rec, restore } = load();
    try {
      await mod.sendEmail({ to: 'a@x.com', cc: 'c@x.com', bcc: 'hidden@x.com', subject: 's', body: 'b' });
      eq(rec.sent.envelope.to, ['a@x.com', 'c@x.com', 'hidden@x.com']);
      assert(header(rec.sent.raw, 'Bcc') === null, 'Bcc header present in transmitted message');
      assert(!rec.sent.raw.toString().includes('hidden@x.com'), 'bcc address present in transmitted message');
    } finally { restore(); }
  });

  await check('From defaults to the Apple ID when no override is set', async () => {
    const { mod, rec, restore } = load();
    try {
      const res = await mod.sendEmail({ to: 'a@x.com', subject: 's', body: 'b' });
      eq(rec.sent.envelope.from, 'apple-id@icloud.com');
      assert(header(rec.sent.raw, 'From').includes('apple-id@icloud.com'), 'From header: ' + header(rec.sent.raw, 'From'));
      eq(res.from, 'apple-id@icloud.com');
    } finally { restore(); }
  });

  await check('ICLOUD_FROM_ADDRESS and ICLOUD_FROM_NAME reach the From header and envelope', async () => {
    const { mod, rec, restore } = load({ from: { address: 'me@my-domain.example', name: 'Me Myself' } });
    try {
      const res = await mod.sendEmail({ to: 'a@x.com', subject: 's', body: 'b' });
      const from = header(rec.sent.raw, 'From');
      assert(from.includes('Me Myself') && from.includes('<me@my-domain.example>'), 'From header: ' + from);
      eq(rec.sent.envelope.from, 'me@my-domain.example');
      eq(res.from, 'me@my-domain.example');
    } finally { restore(); }
  });

  await check('ICLOUD_FROM_ADDRESS alone (no name) sets a bare address', async () => {
    const { mod, rec, restore } = load({ from: { address: 'me@my-domain.example' } });
    try {
      await mod.sendEmail({ to: 'a@x.com', subject: 's', body: 'b' });
      assert(header(rec.sent.raw, 'From').includes('me@my-domain.example'), 'From header: ' + header(rec.sent.raw, 'From'));
    } finally { restore(); }
  });

  await check('the Sent copy is the transmitted message: same Message-ID and bytes without a bcc', async () => {
    const { mod, rec, restore } = load();
    try {
      const res = await mod.sendEmail({ to: 'a@x.com', subject: 's', body: 'b' });
      eq(rec.appended.folder, 'sent');
      assert(Buffer.compare(rec.appended.message, rec.sent.raw) === 0, 'Sent copy differs from the transmitted bytes');
      eq(res.messageId, header(rec.sent.raw, 'Message-ID'));
      eq(res.savedToSent, true);
    } finally { restore(); }
  });

  await check('with a bcc the Sent copy keeps Bcc: and shares Message-ID and Date', async () => {
    const { mod, rec, restore } = load();
    try {
      const res = await mod.sendEmail({ to: 'a@x.com', bcc: 'hidden@x.com', subject: 's', body: 'b' });
      assert(header(rec.sent.raw, 'Bcc') === null, 'transmitted message has a Bcc header');
      assert((header(rec.appended.message, 'Bcc') || '').includes('hidden@x.com'), 'Sent copy lost the Bcc header');
      eq(header(rec.appended.message, 'Message-ID'), header(rec.sent.raw, 'Message-ID'), 'Message-ID differs');
      eq(header(rec.appended.message, 'Date'), header(rec.sent.raw, 'Date'), 'Date differs');
      eq(res.messageId, header(rec.sent.raw, 'Message-ID'));
    } finally { restore(); }
  });

  await check('a failed APPEND is a warning, not a failed send', async () => {
    const { mod, rec, restore } = load({ appendError: 'Mailbox does not exist' });
    try {
      const res = await mod.sendEmail({ to: 'a@x.com', subject: 's', body: 'b' });
      eq(rec.sends, 1);
      eq(res.success, true);
      eq(res.savedToSent, false);
      assert(!JSON.stringify(res).includes('Mailbox does not exist'));
    } finally { restore(); }
  });

  await check('ICLOUD_SAVE_TO_SENT=false skips the APPEND', async () => {
    const { mod, rec, restore } = load({ saveToSent: false });
    try {
      const res = await mod.sendEmail({ to: 'a@x.com', subject: 's', body: 'b' });
      eq(rec.appended, null);
      eq(res.success, true);
      eq(res.savedToSent, null);
    } finally { restore(); }
  });

  async function checkDelivery({ appendError, saveToSent = true, transportError = false, mixed = false } = {}) {
    const mode = require('../mode');
    const previous = mode.getMode();
    const { mod, rec, restore } = load({ rejectBcc: true, appendError, saveToSent, transportError });
    const send = mod.sendEmail;
    let delivery, smtpError;
    mod.sendEmail = async args => {
      try { return (delivery = await send(args)); }
      catch (error) { smtpError = error; throw error; }
    };
    const originalConsole = global.console;
    let logs = '';
    global.console = new Console(new Writable({
      write(chunk, encoding, done) { logs += chunk; done(); }
    }));
    try {
      mode.setMode('cloud');
      const tool = require('../email').emailTools.find(t => t.name === 'send-email');
      const bcc = mixed ? 'hidden@x.com, bad@x.com trailing' : 'hidden@x.com';
      const result = await tool.handler({ to: 'a@x.com', bcc, subject: 's', body: 'b' });
      eq(rec.sends, 1);
      eq(rec.appends, saveToSent && !transportError ? 1 : 0);
      assert(rec.sent.envelope.to.includes('hidden@x.com'), 'missing blind recipient in test envelope');
      assert(!JSON.stringify(result).includes('hidden@x.com'), 'handler exposed Bcc');
      assert(!inspect({ delivery, smtpError }, { depth: null }).includes('hidden@x.com'), 'SMTP exposed Bcc');
      assert(!logs.includes('hidden@x.com'), 'logs exposed Bcc');
      assert(!inspect({ result, delivery, logs }, { depth: null }).includes('bad@x.com'), 'exposed refused Bcc');
      if (rec.appended) assert(!header(rec.appended.message, 'Bcc'), 'Sent includes rejected Bcc');
      const text = result.content[0].text;
      assert(!/message[- ]id/i.test(text), 'unexpected Message-ID');
      if (transportError) {
        assert(result.isError && smtpError && !delivery);
        assert(/delivery unconfirmed.*before retrying/i.test(text));
        assert(/delivery unconfirmed/i.test(logs), 'expected sanitized handler log');
        return;
      }
      assert(!result.isError);
      const rejectedCount = mixed ? 2 : 1;
      eq(delivery, { success: true, acceptedCount: 1, rejectedCount, savedToSent: saveToSent ? !appendError : null });
      assert(!text.includes('@') && text.includes(`1 accepted, ${rejectedCount} rejected`), text);
      assert(/do not resend/i.test(text), text);
      eq(/sent copy unconfirmed/i.test(text), !!appendError);
    } finally {
      global.console = originalConsole;
      delete require.cache[require.resolve('../email')];
      mode.setMode(previous);
      restore();
    }
  }
  await check('partial SMTP delivery exposes only counts and warns against resending',
    () => checkDelivery());
  await check('mixed local and SMTP refusals give one private warning with both rejections',
    () => checkDelivery({ mixed: true }));
  await check('partial delivery with failed APPEND keeps both warnings private',
    () => checkDelivery({ appendError: 'Rejected hidden@x.com' }));
  await check('partial delivery with Sent disabled submits once and skips APPEND',
    () => checkDelivery({ saveToSent: false }));
  await check('transport failure submits once and redacts Bcc from errors, responses and logs',
    () => checkDelivery({ transportError: true }));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
