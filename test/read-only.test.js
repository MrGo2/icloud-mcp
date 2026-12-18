// Adapted from David LaPorte's #47. Exercise the real MCP registry over stdio.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const path = require('node:path');

async function start(t, flag, driveEnv = {}) {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'index.js')], {
    env: {
      USE_LOCAL_MODE: 'false', ICLOUD_EMAIL: '', ICLOUD_APP_PASSWORD: '',
      ICLOUD_DRIVE_ENABLED: 'false', ICLOUD_DRIVE_READ_TEXT: 'false', ...driveEnv,
      ...(flag === undefined ? {} : { READ_ONLY: flag })
    },
    timeout: driveEnv.ICLOUD_DRIVE_ENABLED ? 90000 : 20000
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

test('Drive stays disabled without explicit directory grants', async t => {
  const server = await start(t, 'true', { ICLOUD_DRIVE_ENABLED: 'true', ICLOUD_DRIVE_ALLOWED_PATHS: '[]' });
  assert.ok(!(await server.list()).some(tool => tool.name.includes('-drive-')));
});

// Set this only to a real, authorized iCloud folder containing multiple indexed PDFs.
test('Drive over stdio with a real grant, mode change, pagination and search', {
  skip: process.platform !== 'darwin' || !process.env.DRIVE_TEST_ROOT
}, async t => {
  const granted = process.env.DRIVE_TEST_ROOT;
  const server = await start(t, 'true', {
    HOME: require('node:os').homedir(), PATH: '/usr/bin:/bin',
    ICLOUD_DRIVE_ENABLED: 'true', ICLOUD_DRIVE_ALLOWED_PATHS: JSON.stringify([granted])
  });
  const tools = (await server.list()).filter(tool => tool.name.includes('-drive-'));
  assert.equal(tools.length, 4);
  assert.ok(tools.every(tool => tool.annotations.readOnlyHint));
  assert.ok((await server.call('get-drive-status')).result.isError);
  assert.ok(!(await server.call('set-mode', { mode: 'local' })).result.isError);
  async function call(name, args) {
    const { result } = await server.call(name, args);
    assert.ok(result && !result.isError, name);
    assert.ok(!JSON.stringify(result).includes(granted));
    return result.structuredContent;
  }
  const status = await call('get-drive-status');
  assert.ok((await server.call('about')).result.content[0].text.includes('iCloud Drive'));
  assert.equal(status.contentReading, false);
  const root = status.roots[0];
  const page = await call('list-drive-files', { root, limit: 1 });
  assert.ok(page.nextCursor);
  const next = await call('list-drive-files', { root, limit: 1, cursor: page.nextCursor });
  assert.ok(next.items[0].path !== page.items[0].path);
  assert.ok((await server.call('list-drive-files', { root, limit: 2, cursor: page.nextCursor })).result.isError);
  for (const directory of [granted, '..', '../' + path.basename(granted)]) {
    assert.ok((await server.call('list-drive-files', { root, directory })).result.isError);
  }
  const hits = await call('search-drive-files', { root, query: '.pdf', limit: 10 });
  const pdf = hits.items.find(item => item.type === 'file' && /\.pdf$/i.test(item.path));
  assert.ok(pdf && pdf.availability !== 'unknown');
  const info = await call('get-drive-file-info', { root, path: pdf.path });
  assert.ok(info.path === pdf.path && info.size === pdf.size);
  const content = await call('search-drive-files', { root, field: 'content', query: 'documento' });
  assert.ok(content.warning && Array.isArray(content.items));
});

test('Drive detects directory and symlink replacements between grant checks', async t => {
  const fs = require('node:fs');
  const { verify } = require('../drive/scope');
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'drive-scope-')));
  const root = path.join(scratch, 'grant');
  const moved = path.join(scratch, 'moved');
  fs.mkdirSync(root);
  fs.copyFileSync(path.join(__dirname, '..', 'README.md'), path.join(root, 'README.md'));
  const fd = fs.openSync(root, fs.constants.O_RDONLY);
  t.after(() => {
    fs.closeSync(fd);
    fs.rmSync(scratch, { recursive: true });
  });
  const grant = { root, fd };
  const pinned = verify(grant);
  fs.renameSync(root, moved);
  fs.mkdirSync(root);
  assert.throws(() => verify(grant));
  fs.rmdirSync(root);
  fs.symlinkSync(moved, root, 'dir');
  assert.throws(() => verify(grant));
  fs.unlinkSync(root);
  fs.renameSync(moved, root);
  assert.deepEqual(verify(grant), pinned);
});

test('Drive reads only current text and refuses remote files and traversal over stdio', {
  skip: process.platform !== 'darwin' || !process.env.DRIVE_TEST_LOCAL || !process.env.DRIVE_TEST_REMOTE
}, async t => {
  const files = [process.env.DRIVE_TEST_LOCAL, process.env.DRIVE_TEST_REMOTE];
  const roots = [...new Set(files.map(file => path.dirname(file)))];
  const args = file => ({ root: 'drive-' + (roots.indexOf(path.dirname(file)) + 1), path: path.basename(file) });
  const server = await start(t, 'true', {
    HOME: require('node:os').homedir(), PATH: '/usr/bin:/bin',
    ICLOUD_DRIVE_ENABLED: 'true', ICLOUD_DRIVE_READ_TEXT: 'true',
    ICLOUD_DRIVE_ALLOWED_PATHS: JSON.stringify(roots)
  });
  const tool = (await server.list()).find(t => t.name === 'read-drive-file');
  assert.equal(tool?.annotations.readOnlyHint, true);
  const read = async input => (await server.call('read-drive-file', input)).result;
  assert.ok((await read(args(files[0]))).isError);
  assert.ok(!(await server.call('set-mode', { mode: 'local' })).result.isError);
  const state = async file => (await server.call('get-drive-file-info', args(file))).result.structuredContent;
  const info = await state(files[0]);
  assert.equal(info.availability, 'current');
  assert.equal((await state(files[1])).availability, 'remote');
  const local = await read(args(files[0]));
  assert.ok(!local.isError);
  assert.equal(Buffer.byteLength(local.structuredContent.text), info.size);
  const remote = await read(args(files[1]));
  assert.ok(remote.isError && remote.content[0].text.startsWith('NOT_LOCAL:'));
  assert.equal((await state(files[1])).availability, 'remote');
  for (const relative of [files[0], '../' + path.basename(files[0])]) {
    const denied = await read({ root: 'drive-1', path: relative });
    assert.ok(denied.isError && denied.content[0].text.startsWith('DENIED:'));
  }
});
