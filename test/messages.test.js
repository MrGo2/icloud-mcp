#!/usr/bin/env node
/**
 * Messages reads, cross-conversation search and sends.
 *
 * The imsg CLI is stubbed at child_process.execFile and AppleScript at
 * utils/applescript: no chat.db is read and nothing is sent.
 */

const path = require('path');
const Module = require('module');
const { deepStrictEqual, match } = require('node:assert/strict');
const { execFile } = require('node:child_process');

let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); console.log('  PASS  ' + name); pass++; }
  catch (e) { console.log('  FAIL  ' + name + ' -> ' + e.message); fail++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }

const DAY = 24 * 3600 * 1000;
const now = Date.now();
// 300 chats, newest first, one per 6 hours (as imsg returns them).
const CHATS = Array.from({ length: 300 }, (_, i) => ({
  id: i + 1, service: 'iMessage', identifier: '+3460000' + i, name: 'Chat ' + i,
  last_message_at: new Date(now - i * DAY / 4).toISOString()
}));

let calls = [];
let delayMs = 0;
let rpc;
let scripts = [];
let scriptError;
const realRequire = Module.prototype.require;
Module.prototype.require = function (id) {
  if (id === '../utils/applescript') {
    return { ...realRequire.apply(this, arguments), runAppleScript: async script => {
      scripts.push(script);
      if (scriptError) throw scriptError;
      return 'sent';
    } };
  }
  if (id === 'child_process') {
    return {
      ...realRequire.apply(this, arguments),
      execFile: (cmd, args, opts, cb) => {
        calls.push(args);
        if (args[0] === 'rpc') return rpc(opts, cb);
        const limit = Number(args[args.indexOf('--limit') + 1]);
        const out = args[0] === 'chats'
          ? CHATS.slice(0, limit).map(c => JSON.stringify(c)).join('\n')
          : JSON.stringify({ id: 1, text: 'x' });
        setTimeout(() => cb(null, out, ''), delayMs);
      }
    };
  }
  return realRequire.apply(this, arguments);
};

const mode = require(path.join(__dirname, '..', 'mode'));
const { messagesTools } = require(path.join(__dirname, '..', 'messages'));
const tool = (name) => messagesTools.find(t => t.name === name);

(async () => {
  mode.setMode('local');
  console.log('\nMessages reads and search');

  await check('list-chats without since keeps the old behaviour', async () => {
    calls = [];
    const r = await tool('list-chats').handler({ limit: 20 });
    assert(r.structuredContent.items.length === 20, JSON.stringify(r.structuredContent).slice(0, 80));
    assert(calls[0].includes('20'));
  });

  await check('since returns every chat active in the window, beyond 200', async () => {
    const since = new Date(now - 60 * DAY).toISOString(); // 240 chats in window
    const r = await tool('list-chats').handler({ limit: 1000, since });
    const items = r.structuredContent.items;
    assert(items.length === 241, 'got ' + items.length);
    assert(items.every(c => Date.parse(c.last_message_at) >= Date.parse(since)));
  });

  await check('since still honours limit', async () => {
    const r = await tool('list-chats').handler({ limit: 5, since: new Date(now - 7 * DAY).toISOString() });
    assert(r.structuredContent.items.length === 5);
  });

  await check('an invalid since is rejected by the schema', async () => {
    const { z } = require('zod');
    const schema = z.object(tool('list-chats').inputSchema);
    assert(!schema.safeParse({ since: 'last week' }).success);
    assert(schema.safeParse({ since: '2026-11-01T00:00:00Z' }).success);
  });

  await check('imsg calls run concurrently (no blocking exec)', async () => {
    delayMs = 200;
    const t = Date.now();
    await Promise.all([1, 2, 3, 4, 5].map(id => tool('read-messages').handler({ chatId: id })));
    const elapsed = Date.now() - t;
    delayMs = 0;
    assert(elapsed < 600, 'took ' + elapsed + 'ms for 5 x 200ms calls');
  });

  const search = tool('search-messages');
  const call = (args, ctx) => search.handler(search.inputSchema.parse(args), ctx);
  await check('search is LOCAL only and rejects invalid inputs before launching imsg', async () => {
    calls = [];
    for (const query of [undefined, 1, '', ' \u0085\ufeff\u3000\n', 'a\0b', '\ud800', '\udfff']) {
      assert(!search.inputSchema.safeParse({ query }).success);
    }
    for (const extra of [{ match: 'prefix' }, { chatId: 1 }, { method: 'send' },
      { limit: 0 }, { limit: 101 }, { limit: 1.5 }, { limit: '50' }]) {
      assert(!search.inputSchema.safeParse({ query: 'hello', ...extra }).success);
    }
    mode.setMode('cloud');
    match((await call({ query: 'hello' })).content[0].text, /LOCAL/);
    mode.setMode('local');
    const cancelled = await call({ query: 'hello' }, { mcpReq: { signal: AbortSignal.abort() } });
    match(cancelled.content[0].text, /cancelled/);
    deepStrictEqual(calls, []);
  });

  const row = { id: 9, chat_id: 0, sender: '', is_from_me: true,
    created_at: '2026-01-01T12:00:00.000Z', text: 'Hello\0🌙' };
  const rows = [row, { ...row, id: 4, chat_id: 7, sender: 'test@example.org', is_from_me: false, text: 'hello' }];
  const reply = body => JSON.stringify({ jsonrpc: '2.0', id: 1, ...body });
  let request, requests;
  function respond(...stdouts) {
    requests = [];
    // Echo stdin through a real pipe. The callback waits for EOF.
    rpc = (opts, cb) => execFile(process.execPath, ['-e', 'process.stdin.pipe(process.stdout)'], opts, (err, data) => {
      request = { input: data.toString(), env: Object.keys(opts.env).sort() };
      requests.push({ ...JSON.parse(data), timeout: opts.timeout });
      cb(err, Buffer.from(stdouts.shift()));
    });
  }

  await check('search sends one literal request and projects the ordered page', async () => {
    const query = '--limit %_\\\n"🌙"';
    calls = [];
    const hits = rows.map(r => ({ ...r, text: query + ' ' + r.text }));
    const messages = hits.map(r => ({ ...r, participants: ['private'], attachments: [], reply_to_text: 'private' }));
    respond(reply({ result: { messages, extra: 'private' } }));
    const result = await call({ query: '\u0085\ufeff ' + query + '\u3000\n' });
    deepStrictEqual(calls, [['rpc']]);
    deepStrictEqual(request.env, ['HOME', 'PATH']);
    assert(request.input.endsWith('\n') && request.input.split('\n').length === 2);
    deepStrictEqual(JSON.parse(request.input), { jsonrpc: '2.0', id: 1, method: 'messages.search',
      params: { query, match: 'contains', limit: 50 } });
    deepStrictEqual(result.structuredContent, { messages: hits, mayHaveMore: false });
    deepStrictEqual(JSON.parse(result.content[0].text), result.structuredContent);
    respond(reply({ result: { messages: [rows[1]] } }));
    deepStrictEqual((await call({ query: 'HELLO', match: 'exact', limit: 1 })).structuredContent,
      { messages: [rows[1]], mayHaveMore: true });
    deepStrictEqual(JSON.parse(request.input).params, { query: 'HELLO', match: 'exact', limit: 1 });
    respond(reply({ result: { messages: [] } }));
    deepStrictEqual((await call({ query: 'absent', limit: 100 })).structuredContent, { messages: [], mayHaveMore: false });
  });

  await check('search fails closed on invalid replies and never forwards diagnostics', async () => {
    const result = { messages: [] };
    const badUtf8 = Buffer.from(reply({ result: { messages: [row] } }));
    badUtf8[badUtf8.indexOf('Hello')] = 0xff;
    const data = { path: 'private', detail: 'private', retryable: true };
    for (const [stdout, expected] of [
      [badUtf8, /invalid/],
      ['private', /invalid/], [reply({ id: 2, result }), /invalid/], [reply({ jsonrpc: '1.0', result }), /invalid/],
      [reply({ result, error: { code: -32601, message: 'private' } }), /invalid/],
      [reply({ result: { messages: [{ ...row, text: null }] } }), /invalid/],
      [reply({ result: { messages: rows } }), /limit/],
      [reply({ error: { code: -32002, message: 'Database unavailable', data } }), /Full Disk Access/],
      ...[[-32601, /support/], [-32602, /parameters/], [-32603, /imsg search failed\.$/]]
        .map(([code, re]) => [reply({ error: { code, message: 'private', data: 'private' } }), re])
    ]) {
      respond(stdout);
      const r = await call({ query: 'private', limit: 1 });
      assert(r.isError && !JSON.stringify(r).includes('private'));
      match(r.content[0].text, expected);
    }
  });

  await check('search handles missing imsg, timeout and both output limits without leaking diagnostics', async () => {
    rpc = (opts, cb) => {
      process.nextTick(cb, Object.assign(new Error('private'), { code: 'ENOENT' }));
      return {};
    };
    const missing = await call({ query: 'private' });
    assert(missing.isError && !JSON.stringify(missing).includes('private'));
    match(missing.content[0].text, /not found.*ICLOUD_MCP_IMSG_PATH/);
    for (const stream of ['stdout', 'stderr', null]) {
      let child;
      rpc = (opts, cb) => {
        const script = stream ? `process.${stream}.write('private'.repeat(750000))` : 'setTimeout(() => {}, 2000)';
        if (!stream) opts.timeout = Math.min(opts.timeout, 100);
        child = execFile(process.execPath, ['-e', script], opts, cb);
        return child;
      };
      const r = await call({ query: 'private' });
      assert(child.killed && r.isError && !JSON.stringify(r).includes('private'));
      match(r.content[0].text, stream ? /output limit/ : /timed out/);
    }
    respond(reply({ result: { messages: [] } }));
    assert(!(await call({ query: 'hello' })).isError);
  });

  await check('search survives early stdin closure, cancellation and a subsequent request', async () => {
    rpc = (opts, cb) => execFile(process.execPath, ['-e', 'process.stdin.resume(); process.exitCode = 1'], opts, cb);
    match((await call({ query: 'hello' })).content[0].text, /exited unsuccessfully/);
    rpc = (opts, cb) => execFile(process.execPath, ['-e', 'process.exit(1)'], opts, cb);
    assert((await call({ query: 'x'.repeat(1024 * 1024) })).isError);
    const controller = new AbortController();
    let child;
    rpc = (opts, cb) => {
      child = execFile(process.execPath, ['-e', 'setTimeout(() => {}, 2000)'], opts, cb);
      return child;
    };
    const pending = call({ query: 'hello' }, { mcpReq: { signal: controller.signal } });
    controller.abort();
    const cancelled = await pending;
    assert(cancelled.isError && child.killed);
    match(cancelled.content[0].text, /cancelled/);
    respond(reply({ result: { messages: [] } }));
    assert(!(await call({ query: 'hello' })).isError);
  });

  const send = tool('send-message');
  const sendCall = args => send.handler(require('zod').z.object(send.inputSchema).parse(args));
  const to = '+15555550100', guid = '6F2E1C3A-0000-4000-8000-000000000001';
  const probe = reply({ result: { version: '0.22.0', database: { ready: true } } });

  await check('send-message without service, or with auto, sends once through imsg, file included', async () => {
    assert(!send.inputSchema.service.safeParse('SMS').success);
    for (const service of [undefined, 'auto']) {
      calls = []; scripts = [];
      respond(probe, reply({ result: { ok: true, guid } }), reply({ result: { guid, service: 'iMessage', send_state: 'sent' } }));
      const r = await sendCall({ to, body: 'hi', file: '/tmp/sample.png', service });
      assert(!r.isError && scripts.length === 0);
      match(r.content[0].text, new RegExp(`^The newest outgoing iMessage message with this text, ${guid}, is sent\\. Delivery is not confirmed\\. The attachment is not confirmed separately\\.$`));
      deepStrictEqual(requests.map(q => [q.method, q.params]), [
        ['status', {}],
        ['send', { to, text: 'hi', file: '/tmp/sample.png', service: 'auto', transport: 'applescript' }],
        ['message.send_status', { guid }]]);
    }
    respond(probe, reply({ result: { guid } }), reply({ result: { guid, service: 'SMS', send_state: 'delivered' } }));
    match((await sendCall({ to, body: '', file: '/tmp/sample.png' })).content[0].text, /^The newest outgoing SMS message with this attachment, .*, is delivered\.$/);
    respond(probe, reply({ result: { guid } }), reply({ result: { guid, service: 'SMS', send_state: 'failed' } }));
    match((await sendCall({ to, body: 'hi' })).content[0].text, /SMS message as failed\. Check Messages before sending again\.$/);
    respond(reply({ result: { version: '0.14.0', database: { ready: false } } }), reply({ result: { ok: true, transport: 'applescript' } }));
    const unconfirmed = await sendCall({ to, body: 'hi', file: '/tmp/sample.png' });
    assert(!unconfirmed.isError && scripts.length === 0);
    match(unconfirmed.content[0].text, /^Messages accepted the message, but imsg could not confirm it\.$/);
    deepStrictEqual(requests.map(q => q.method), ['status', 'send']);
    respond(reply({ result: { version: '0.15.9', database: { ready: true } } }), reply({ result: { ok: true, transport: 'applescript' } }));
    match((await sendCall({ to, body: '', file: '/tmp/sample.png' })).content[0].text, /^Messages accepted the message, but imsg could not confirm it\.$/);
    respond(probe);
    const answerProbe = rpc;
    let launches = 0;
    rpc = (opts, cb) => launches++ ? execFile(process.execPath, ['-e', 'process.exit(1)'], opts, cb) : answerProbe(opts, cb);
    match((await sendCall({ to, body: 'hi' })).content[0].text, /may have been sent/);
    assert(scripts.length === 0);
    calls = [];
    mode.setMode('cloud');
    match((await sendCall({ to, body: 'hi', service: 'sms' })).content[0].text, /LOCAL/);
    mode.setMode('local');
    assert(scripts.length === 0 && calls.length === 0);
  });

  await check('without a usable imsg, send-message sends text once with AppleScript and refuses a file', async () => {
    const missing = (opts, cb) => { process.nextTick(cb, Object.assign(new Error('x'), { code: 'ENOENT' })); return {}; };
    for (const run of [missing, (opts, cb) => execFile(process.execPath, ['-e', 'process.exit(1)'], opts, cb), reply({ error: { code: -32601, message: 'Method not found' } })]) {
      calls = []; scripts = [];
      const answer = () => typeof run === 'string' ? respond(run) : rpc = run;
      answer();
      const r = await sendCall({ to, body: 'hi' });
      assert(!r.isError && scripts.length === 1);
      match(r.content[0].text, /Messages accepted the message to .*\. Delivery is not confirmed\./);
      answer();
      const f = await sendCall({ to, body: 'hi', file: '/tmp/sample.png' });
      assert(f.isError && scripts.length === 1);
      match(f.content[0].text, /^Error: Sending a file needs a working imsg 0\.14\.0 or later; nothing was sent\.$/);
      deepStrictEqual(calls, [['rpc'], ['rpc']]);
    }
    calls = []; scripts = [];
    rpc = missing;
    scriptError = new Error('Messages got an error\n');
    const r = await sendCall({ to, body: 'hi' });
    scriptError = undefined;
    assert(r.isError && scripts.length === 1);
    deepStrictEqual(calls, [['rpc']]);
    match(r.content[0].text, /Messages got an error\. The message may have been sent\. Check Messages before sending again\.$/);
  });

  await check('an explicit service sends once through imsg and reports the recorded state', async () => {
    for (const [service, recorded] of [['sms', 'RCS'], ['imessage', 'iMessage'], ['sms', 'sms']]) {
      calls = []; scripts = [];
      respond(probe, reply({ result: { ok: true, guid } }), reply({ result: { guid, service: recorded, send_state: 'sent' } }));
      const r = await sendCall({ to, body: 'hi', service });
      assert(!r.isError && scripts.length === 0);
      match(r.content[0].text, new RegExp(`^The newest outgoing ${recorded} message with this text, ${guid}, is sent\\. Delivery is not confirmed\\.$`));
      deepStrictEqual(requests.map(q => [q.method, q.params, q.timeout]), [
        ['status', {}, 30000],
        ['send', { to, text: 'hi', service, transport: 'applescript' }, 180000],
        ['message.send_status', { guid }, 30000]]);
    }
    respond(probe, reply({ result: { guid } }), reply({ result: { guid, service: 'SMS', send_state: 'delivered' } }));
    match((await sendCall({ to, body: 'hi', service: 'sms' })).content[0].text, /, is delivered\.$/);
    respond(probe, reply({ result: { guid } }), reply({ result: { guid, service: 'SMS', send_state: 'sent' } }));
    match((await sendCall({ to, body: 'hi', file: '/tmp/sample.png', service: 'sms' })).content[0].text, /is sent\. Delivery is not confirmed\. The attachment is not confirmed separately\.$/);
    deepStrictEqual(requests[1].params, { to, text: 'hi', file: '/tmp/sample.png', service: 'sms', transport: 'applescript' });
    respond(probe, reply({ result: { guid } }), reply({ result: { guid, service: 'SMS', send_state: 'sent' } }));
    match((await sendCall({ to, body: '', file: '/tmp/sample.png', service: 'sms' })).content[0].text, /^The newest outgoing SMS message with this attachment, .*, is sent\. Delivery is not confirmed\.$/);
  });

  await check('an explicit service errors without a retry unless Messages records it there', async () => {
    for (const [replies, expected] of [
      [[{ result: { guid } }, { result: { guid, service: 'iMessage', send_state: 'sent' } }], /on iMessage, not sms/],
      [[{ result: { guid } }, { result: { guid, service: 'SMS', send_state: 'failed' } }], /SMS message as failed/],
      [[{ result: { guid } }, { error: { code: -32002, message: 'Database unavailable' } }], /could not read the status of message .*: Database unavailable\. The message may have been sent/],
      [[{ result: { guid } }, { result: { guid, service: null, send_state: 'pending', status_fields: null } }], /could not read the status of message [^:]*\. The message may/],
      [[{ result: { ok: true, transport: 'applescript', service: 'SMS' } }], /no message ID, so the sms send could not be confirmed and the message may have been sent/],
      [[{ error: { code: -32001, message: 'Delivery outcome unknown', data: { detail: 'no receipt' } } }], /did not confirm the sms send: Delivery outcome unknown \(no receipt\)\./],
      [[{ error: { code: -32602, message: 'Invalid params', data: 'text or file is required' } }], /: Invalid params \(text or file is required\)\./]
    ]) {
      calls = []; scripts = [];
      respond(probe, ...replies.map(reply));
      const r = await sendCall({ to, body: 'hi', service: 'sms' });
      assert(r.isError && scripts.length === 0 && calls.every(c => c[0] === 'rpc'));
      assert(requests.filter(q => q.method === 'send').length === 1);
      match(r.content[0].text, expected);
      match(r.content[0].text, /Check Messages before sending again\.$/);
    }
    respond(probe);
    const answerProbe = rpc;
    let launches = 0;
    rpc = (opts, cb) => launches++ ? execFile(process.execPath, ['-e', 'process.exit(1)'], opts, cb) : answerProbe(opts, cb);
    calls = [];
    match((await sendCall({ to, body: 'hi', service: 'imessage' })).content[0].text, /may have been sent/);
    deepStrictEqual(calls, [['rpc'], ['rpc']]);
  });

  await check('an explicit service sends nothing unless imsg 0.21.0 or later can read the Messages database', async () => {
    for (const [run, expected] of [
      [reply({ result: { version: '0.22.0', database: { ready: false } } }), /^Error: Full Disk Access is required to confirm an explicit-service send; nothing was sent\.$/],
      [reply({ result: { version: '0.20.0', database: { ready: true } } }), /^Error: An explicit service needs imsg 0\.21\.0 or later; nothing was sent\.$/],
      [reply({ error: { code: -32601, message: 'Method not found' } }), /needs imsg 0\.21\.0 or later; nothing was sent\.$/],
      [(opts, cb) => execFile(process.execPath, ['-e', 'process.exit(1)'], opts, cb), /could not run the pre-send check; nothing was sent\.$/],
      [(opts, cb) => { process.nextTick(cb, Object.assign(new Error('x'), { code: 'ENOENT' })); return {}; }, /not found/]
    ]) {
      calls = []; scripts = [];
      if (typeof run === 'string') respond(run);
      else rpc = run;
      const r = await sendCall({ to, body: 'hi', service: 'sms' });
      assert(r.isError && scripts.length === 0);
      deepStrictEqual(calls, [['rpc']]);
      match(r.content[0].text, expected);
    }
  });

  console.log('\n' + '='.repeat(56));
  console.log(fail === 0 ? 'ALL PASS (' + pass + ')' : 'PASS ' + pass + '  FAIL ' + fail);
  process.exit(fail === 0 ? 0 : 1);
})();
