#!/usr/bin/env node
/**
 * READ_ONLY=true must leave the write tools unregistered: not in tools/list
 * and not callable. Runs the real server over stdio, in cloud mode with no
 * credentials, so nothing on the machine or the network is touched.
 *
 * The negative control matters as much as the positive one: without the
 * variable, the same write tool must still be registered, or a filter that
 * dropped everything would pass.
 *
 * Run: node test/read-only.test.js
 */

const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');

let pass = 0, fail = 0;

function check(name, fn) {
  try { fn(); console.log('  PASS  ' + name); pass++; }
  catch (e) { console.log('  FAIL  ' + name + ' -> ' + e.message); fail++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }

function runServer(env, requests) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'index.js')], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, USE_LOCAL_MODE: 'false', ICLOUD_EMAIL: '', ICLOUD_APP_PASSWORD: '', ...env }
    });
    let out = '', err = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('server timed out')); }, 20000);
    child.stdout.on('data', c => { out += c; });
    child.stderr.on('data', c => { err += c; });
    child.on('error', reject);
    child.on('close', () => {
      clearTimeout(timer);
      resolve({ responses: out.trim().split('\n').filter(Boolean).map(l => JSON.parse(l)), stderr: err });
    });
    child.stdin.write(requests.map(r => JSON.stringify(r)).join('\n') + '\n');
    child.stdin.end();
  });
}

// A write tool with valid arguments: registered, it reaches its handler (and
// fails there, for want of credentials); unregistered, the server rejects it.
const WRITE_CALL = { name: 'delete-event', arguments: { eventUrl: 'https://example.invalid/none.ics' } };

const REQUESTS = [
  { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
  { jsonrpc: '2.0', method: 'notifications/initialized' },
  { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'about', arguments: {} } },
  { jsonrpc: '2.0', id: 4, method: 'tools/call', params: WRITE_CALL }
];

const byId = (responses, id) => responses.find(r => r.id === id);
const notRegistered = r => !!r && (!!r.error || (r.result && r.result.isError === true
  && /not found|unknown tool/i.test(JSON.stringify(r.result.content))));

(async () => {
  console.log('\nRead-only mode over stdio');
  let on, off, typo;
  try {
    on = await runServer({ READ_ONLY: 'true' }, REQUESTS);
    off = await runServer({ READ_ONLY: 'false' }, REQUESTS);
    typo = await runServer({ READ_ONLY: 'yes' }, REQUESTS);
  } catch (e) {
    console.log('  FAIL  server did not run -> ' + e.message);
    process.exit(1);
  }

  const toolsOf = run => byId(run.responses, 2).result.tools;
  const all = toolsOf(off);
  const kept = toolsOf(on);

  check('without READ_ONLY every tool is listed, writes included', () => {
    assert(all.length === 41, 'expected 41 tools, got ' + all.length);
    assert(all.some(t => t.name === 'delete-event'), 'delete-event missing');
  });

  check('READ_ONLY=true lists only read tools, plus set-mode', () => {
    const writes = kept.filter(t => t.name !== 'set-mode' && !(t.annotations && t.annotations.readOnlyHint === true));
    assert(writes.length === 0, 'write tools listed: ' + writes.map(t => t.name).join(', '));
    assert(kept.some(t => t.name === 'set-mode'), 'set-mode missing');
  });

  check('READ_ONLY=true drops exactly the tools not annotated read-only', () => {
    const expected = all.filter(t => t.name === 'set-mode' || (t.annotations && t.annotations.readOnlyHint === true)).map(t => t.name).sort();
    const got = kept.map(t => t.name).sort();
    assert(JSON.stringify(got) === JSON.stringify(expected), 'got ' + got.join(','));
    assert(got.length === 25, 'expected 25 tools, got ' + got.length);
    for (const name of ['send-email', 'create-event', 'update-event', 'delete-event', 'create-contact', 'delete-contact',
      'mark-as-read', 'create-reminder', 'delete-reminder', 'create-note', 'send-message', 'open-safari-url']) {
      assert(!got.includes(name), name + ' still listed');
    }
  });

  check('READ_ONLY=true still answers a read tool', () => {
    const r = byId(on.responses, 3);
    assert(r && r.result && r.result.isError !== true, 'about failed: ' + JSON.stringify(r));
  });

  check('READ_ONLY=true refuses a write tool as not registered', () => {
    assert(notRegistered(byId(on.responses, 4)), 'delete-event was not refused: ' + JSON.stringify(byId(on.responses, 4)));
  });

  check('without READ_ONLY the same call reaches its handler', () => {
    assert(!notRegistered(byId(off.responses, 4)), 'delete-event is not registered: ' + JSON.stringify(byId(off.responses, 4)));
  });

  check('only the exact value "true" turns it on', () => {
    assert(toolsOf(typo).length === 41, 'READ_ONLY=yes changed the tool list');
  });

  check('the startup log says the server is read-only', () => {
    assert(/READ-ONLY/.test(on.stderr), 'no READ-ONLY line on stderr');
    assert(!/READ-ONLY/.test(off.stderr), 'READ-ONLY line without the variable');
  });

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
})();
