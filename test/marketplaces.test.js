// Check what clients will install without starting an MCP server or accessing Apple data.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { existsSync, readFileSync, readdirSync } = require('node:fs');
const { resolve } = require('node:path');

const root = resolve(__dirname, '..');
const json = path => JSON.parse(readFileSync(resolve(root, path), 'utf8'));
const daybook = 'plugins/daybook-by-mrgo2';
const runtime = json(daybook + '/package.json').dependencies['mcp-icloud'];
const skills = readdirSync(resolve(root, daybook, 'skills')).sort();

test('Daybook uses an exact, locked runtime and five skills', () => {
  assert.match(runtime, /^\d+\.\d+\.\d+$/);
  const { packages } = json(daybook + '/package-lock.json');
  assert.equal(packages[''].dependencies['mcp-icloud'], runtime);
  const locked = packages['node_modules/mcp-icloud'];
  assert.equal(locked.version, runtime);
  assert.equal(locked.resolved, 'https://registry.npmjs.org/mcp-icloud/-/mcp-icloud-' + runtime + '.tgz');
  assert.match(locked.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
  assert.equal(skills.length, 5);
});

function checkPlugin(client, name, path, config) {
  const manifest = json(path + (client === 'claude' ? '/.claude-plugin/plugin.json' : '/plugin.json'));
  assert.equal(manifest.name, name);
  assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
  assert.ok(manifest.description.trim());

  if (name === 'icloud-mcp') {
    assert.equal(manifest.version, runtime, path);
    assert.ok(!existsSync(resolve(root, path, 'skills')));
  } else {
    if (name === 'daybook') {
      assert.equal(manifest.version, json(daybook + '/.claude-plugin/plugin.json').version, path);
    }
    assert.deepEqual(readdirSync(resolve(root, path, 'skills')).sort(), skills);
    for (const skill of skills) {
      const file = '/skills/' + skill + '/SKILL.md';
      assert.equal(readFileSync(resolve(root, path + file), 'utf8'),
        readFileSync(resolve(root, daybook + file), 'utf8'), path + file);
    }
  }

  if (name === 'daybook-skills') {
    assert.ok(!manifest.mcpServers);
    for (const file of [config, 'package.json', 'server.cjs']) {
      assert.ok(!existsSync(resolve(root, path, file)), path + '/' + file);
    }
    return;
  }

  const servers = Object.values(json(path + '/' + config).mcpServers);
  assert.equal(servers.length, 1);
  const [server] = servers;
  if (path === daybook) {
    assert.equal(server.command, 'node');
    assert.deepEqual(server.args, ['${CLAUDE_PLUGIN_ROOT}/server.cjs']);
    return;
  }
  assert.equal(server.command, 'npx');
  assert.deepEqual(server.args, ['-y', 'mcp-icloud@' + runtime]);
  assert.deepEqual(server.env, {
    USE_LOCAL_MODE: 'true', READ_ONLY: String(name !== 'icloud-mcp'),
    ICLOUD_EMAIL: '', ICLOUD_APP_PASSWORD: '',
    ICLOUD_DRIVE_ENABLED: 'false', ICLOUD_DRIVE_READ_TEXT: 'false', ICLOUD_PHOTOS_ENABLED: 'false'
  });
}

for (const [client, file, config] of [
  ['claude', '.claude-plugin/marketplace.json', '.mcp.json'],
  ['codex', '.agents/plugins/marketplace.json', 'mcp.json']
]) {
  test(client + ' catalog resolves all three editions with the intended permissions', () => {
    const catalog = json(file);
    assert.equal(catalog.name, 'icloud-mcp');
    const bundled = client === 'claude' ? 'daybook-by-mrgo2' : 'daybook';
    assert.deepEqual(catalog.plugins.map(p => p.name).sort(), [bundled, 'daybook-skills', 'icloud-mcp']);
    for (const { name, source } of catalog.plugins) {
      const path = name === 'daybook-by-mrgo2' ? daybook : 'plugins/' + client + '-' + name;
      if (client === 'codex') assert.equal(source.source, 'local');
      assert.equal(client === 'claude' ? source : source.path, './' + path);
      checkPlugin(client, name, path, config);
    }
  });
}

test('Antigravity editions match the same skills, runtime and permissions', () => {
  for (const name of ['daybook', 'daybook-skills', 'icloud-mcp']) {
    checkPlugin('antigravity', name, 'plugins/antigravity-' + name, 'mcp_config.json');
  }
});

test('Raycast imports only the pinned read-only Daybook server configuration', () => {
  const { command, args, env } = json('plugins/codex-daybook/mcp.json').mcpServers.daybook;
  assert.deepEqual(json('docs/raycast-icloud.json').mcpServers, { icloud: { command, args, env } });
});

test('Cursor uses the same pinned Agent Plugins and permissions as Codex', () => {
  const catalog = json('.cursor-plugin/marketplace.json');
  assert.equal(catalog.name, 'icloud-mcp');
  assert.deepEqual(catalog.plugins.map(p => p.name).sort(), ['daybook', 'icloud-mcp']);
  for (const { name, source } of catalog.plugins) {
    assert.equal(source, './plugins/codex-' + name);
    const manifest = json(source + '/.cursor-plugin/plugin.json');
    assert.equal(manifest.name, name);
    assert.equal(manifest.version, json(source + '/plugin.json').version);
    assert.equal(manifest.mcpServers, './mcp.json');
    assert.equal(manifest.skills, name === 'daybook' ? './skills/' : undefined);
    assert.ok(existsSync(resolve(root, source, manifest.logo)));
    checkPlugin('codex', name, source, 'mcp.json');
  }
});
