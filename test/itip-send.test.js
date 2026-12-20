const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const mailer = require('nodemailer');
const auth = require('../auth');
const config = require('../config');
const mode = require('../mode');
const { send } = require('../calendar/itip-send');

// The single-event #62 regression from calendar-invitations.test.js.
const owner = 'owner@example.com';
const guest = 'guest@example.com';
function invitation(method = 'REQUEST', sequence = 0) {
  const content = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//iCloud MCP//EN', 'METHOD:' + method, 'BEGIN:VEVENT',
    'UID:series-1', 'SEQUENCE:' + sequence, 'DTSTAMP:20260101T090000Z', 'DTSTART:20260105T090000Z',
    'DTEND:20260105T100000Z', 'SUMMARY:Weekly sync', 'ORGANIZER:mailto:' + owner,
    'ATTENDEE:mailto:' + guest, 'END:VEVENT', 'END:VCALENDAR', ''
  ].join('\r\n');
  return { to: method === 'REPLY' ? owner : guest, method, content, summary: 'Weekly sync', uid: 'series-1', sequence };
}

function setup(t) {
  const tmp = fs.mkdtempDisposableSync(path.join(os.tmpdir(), 'icloud-itip-'));
  t.after(() => tmp.remove());
  t.mock.method(os, 'homedir', () => tmp.path);
  t.mock.method(mode, 'isLocalMode', () => false);
  const previous = config.READ_ONLY;
  t.after(() => { config.READ_ONLY = previous; });
  config.READ_ONLY = false;
  const state = { from: owner, calls: [], dir: path.join(tmp.path, '.icloud-mcp', 'itip-submissions') };
  t.mock.method(auth, 'getCredentials', () => ({ email: state.from, password: 'unused' }));
  t.mock.method(mailer, 'createTransport', options => ({
    async sendMail(message) {
      state.calls.push({ options, message });
      if (state.failure) throw Error(state.from);
      return { accepted: [message.to], rejected: [] };
    }
  }));
  return state;
}

test('submit only to the selected address via authenticated STARTTLS, including REPLY', async t => {
  const state = setup(t);
  for (const method of ['REQUEST', 'CANCEL', 'REPLY']) {
    if (method === 'REPLY') state.from = guest;
    const data = invitation(method);
    assert.deepEqual(await send(data), { submitted: true, notificationDelivery: 'unverified' });
    const { options, message } = state.calls.at(-1);
    assert.equal(options.requireTLS, true);
    assert.equal(options.auth.user, state.from);
    assert.equal(message.from, state.from);
    assert.deepEqual(message.envelope, { from: state.from, to: [data.to] });
    assert.equal(message.icalEvent.method, method);
    assert.equal(message.icalEvent.content, data.content);
  }
});

test('an atomic private marker prevents concurrent and subsequent duplicate submissions', async t => {
  const state = setup(t);
  const results = await Promise.allSettled([send(invitation()), send(invitation())]);
  assert.equal(results.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(state.calls.length, 1);
  await assert.rejects(send({ ...invitation(), to: guest.toUpperCase() }), /already/);
  const names = fs.readdirSync(state.dir);
  assert.equal(names.length, 1);
  assert.match(names[0], /^[a-f0-9]{64}$/);
  assert.equal(fs.statSync(path.join(state.dir, names[0])).size, 0);
  if (process.platform !== 'win32') assert.equal(fs.statSync(state.dir).mode & 0o077, 0);
  await send(invitation('REQUEST', 1));
  assert.equal(state.calls.length, 2);
});

test('uncertain transport errors are private and cannot be retried after module reload', async t => {
  const state = setup(t);
  state.failure = true;
  await assert.rejects(send(invitation()), error => !error.message.includes(owner) && /unconfirmed/.test(error.message));
  delete require.cache[require.resolve('../calendar/itip-send')];
  await assert.rejects(require('../calendar/itip-send').send(invitation()), /already/);
  assert.equal(state.calls.length, 1);
});

test('reject injected headers, multiple recipients, invalid methods, LOCAL and read-only', async t => {
  const state = setup(t);
  for (const change of [{ to: guest + ',' + owner }, { summary: 'Weekly sync\r\nBcc: ' + owner },
    { to: guest + '\r\n' }, { method: 'PUBLISH' }, { sequence: -1 }]) {
    await assert.rejects(send({ ...invitation(), ...change }));
  }
  config.READ_ONLY = true;
  await assert.rejects(send(invitation()), /writable/);
  config.READ_ONLY = false;
  mode.isLocalMode.mock.mockImplementation(() => true);
  await assert.rejects(send(invitation()), /writable/);
  assert.equal(state.calls.length, 0);
  assert.equal(fs.existsSync(state.dir), false);
});
