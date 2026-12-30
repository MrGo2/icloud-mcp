const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const example = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
const cloud = example.replace('USE_LOCAL_MODE=true', 'USE_LOCAL_MODE=false');

// Never import the checkout's config in place or inherit the caller's credentials.
function load(t, contents, env = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'icloud-env-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const dir = path.join(cwd, 'server');
  fs.mkdirSync(dir);
  fs.copyFileSync(path.join(root, 'config.js'), path.join(dir, 'config.js'));
  fs.writeFileSync(path.join(cwd, '.env'), 'READ_ONLY=true\nUSE_TEST_MODE=true\n');
  const file = path.join(dir, '.env');
  if (contents === null) fs.mkdirSync(file);
  else if (contents !== undefined) fs.writeFileSync(file, contents);

  return JSON.parse(execFileSync(process.execPath, ['-e', `
    const config = require('./server/config.js');
    console.log(JSON.stringify({
      local: config.USE_LOCAL_MODE, readOnly: config.READ_ONLY, mock: config.USE_TEST_MODE,
      email: config.ICLOUD_EMAIL, password: config.ICLOUD_APP_PASSWORD,
      name: process.env.ICLOUD_FROM_NAME, paths: process.env.ICLOUD_DRIVE_ALLOWED_PATHS
    }));
  `], { cwd, env: { NODE_PATH: path.join(root, 'node_modules'), ...env }, encoding: 'utf8' }));
}

test('issue #3 loads the module .env from an unrelated working directory', t => {
  assert.deepEqual(load(t, cloud), {
    local: false, readOnly: false, mock: false,
    email: 'your-email@icloud.com', password: 'xxxx-xxxx-xxxx-xxxx'
  });
});

test('launcher values take precedence, including empty strings', t => {
  const config = load(t, cloud, { USE_LOCAL_MODE: 'true', ICLOUD_EMAIL: '' });
  assert.equal(config.local, true);
  assert.equal(config.email, '');
  assert.equal(config.password, 'xxxx-xxxx-xxxx-xxxx');
});

for (const [reason, contents] of [['missing', undefined], ['a directory', null]]) {
  test(`module .env is ${reason} — keep defaults and ignore cwd`, t => {
    assert.deepEqual(load(t, contents), { local: true, readOnly: false, mock: false });
  });
}

test('quoted Drive paths, spaces, and inline comments survive loading', t => {
  const config = load(t, cloud.replace('# ICLOUD_DRIVE_ALLOWED_PATHS=', 'ICLOUD_DRIVE_ALLOWED_PATHS='));
  assert.equal(config.local, false);
  assert.deepEqual(JSON.parse(config.paths), [
    '/Users/yourname/Library/Mobile Documents/com~apple~CloudDocs/Documents'
  ]);
});

test('escaped quotes and a literal # in the SMTP display name survive loading', t => {
  const name = String.raw`\"your-email@icloud.com\" #3`;
  const config = load(t, example.replace('# ICLOUD_FROM_NAME=', `ICLOUD_FROM_NAME="${name}"`));
  assert.equal(config.name, name);
});

test('an unfinished SMTP display name cannot swallow the following READ_ONLY setting', t => {
  const contents = example.replace('# ICLOUD_FROM_NAME=', 'ICLOUD_FROM_NAME="your-email@icloud.com')
    .replace('# READ_ONLY=true', 'READ_ONLY=true');
  assert.equal(load(t, contents).readOnly, true);
});
