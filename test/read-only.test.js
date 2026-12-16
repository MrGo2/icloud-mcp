// Adapted from David LaPorte's #47. Exercise the real MCP registry over stdio.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');

async function start(t, flag) {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'index.js')], {
    env: {
      USE_LOCAL_MODE: 'false', ICLOUD_EMAIL: '', ICLOUD_APP_PASSWORD: '',
      ...(flag === undefined ? {} : { READ_ONLY: flag })
    },
    timeout: 20000
  });
  t.after(() => child.kill());
  let log = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { log += chunk; });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let id = 0;
  function send(message) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  }
  async function request(method, params) {
    send({ id: ++id, method, params });
    while (true) {
      const line = await lines.next();
      assert.ok(!line.done, 'Server stopped: ' + log);
      const response = JSON.parse(line.value);
      if (response.id === id) return response; // skip list_changed notifications
    }
  }
  const { result } = await request('initialize', {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' }
  });
  send({ method: 'notifications/initialized' });
  assert.equal(result.instructions.includes('READ_ONLY=true'), flag === 'true');
  return {
    list: async () => (await request('tools/list', {})).result.tools,
    call: (name, args = {}) => request('tools/call', { name, arguments: args })
  };
}

const names = tools => tools.map(tool => tool.name).sort();

test('#47 default, false and yes keep the normal registry', async t => {
  const normal = await start(t);
  const all = names(await normal.list());
  assert.ok(all.includes('delete-event'));
  assert.ok(all.includes('update-contact'));
  // Missing eventUrl reaches validation without invoking the deletion handler.
  const response = await normal.call('delete-event');
  assert.equal(response.result.isError, true);
  assert.match(response.result.content[0].text, /eventUrl/);
  for (const flag of ['false', 'yes']) {
    const server = await start(t, flag);
    assert.deepEqual(names(await server.list()), all);
  }
});

test('#47 read-only registration survives set-mode', async t => {
  const normal = await start(t);
  const all = await normal.list();
  const expected = names(all.filter(tool =>
    tool.annotations?.readOnlyHint === true || tool.name === 'set-mode'));
  const server = await start(t, 'true');

  async function checkRegistry(mode) {
    const listed = names(await server.list());
    assert.deepEqual(listed, expected);
    for (const read of ['get-attachment', 'read-event', 'get-photo']) {
      assert.ok(listed.includes(read), read);
    }
    for (const write of ['reply-email','save-draft','move-email','delete-email','flag-email','create-folder']) {
      assert.ok(names(all).includes(write) && !listed.includes(write), write);
    }
    for (const name of ['send-email', 'delete-event', 'create-contact', 'update-contact', 'mark-as-read',
      'create-reminder', 'create-note', 'send-message', 'open-safari-url']) {
      assert.ok(!listed.includes(name), name);
    }
    const about = await server.call('about');
    assert.ok(about.result.content[0].text.includes('Mode: ' + mode));
    const denied = await server.call('delete-event');
    assert.match(denied.error.message, /Tool delete-event not found/i);
    const update = await server.call('update-contact');
    assert.match(update.error.message, /Tool update-contact not found/i);
  }

  await checkRegistry('CLOUD');
  const local = await server.call('set-mode', { mode: 'local' });
  if (process.platform === 'darwin') {
    assert.ok(!local.result.isError);
    await checkRegistry('LOCAL');
  } else {
    assert.match(local.result.content[0].text, /macOS/);
  }
  const cloud = await server.call('set-mode', { mode: 'cloud' });
  assert.match(cloud.result.content[0].text, /credentials/);
  await checkRegistry(process.platform === 'darwin' ? 'LOCAL' : 'CLOUD');
});
