const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

// Cases from jvdutrag (#23) and tkolstee (#27), with the system defaults
// shipped in 2.2.3. Use UTC for relative days to avoid DST transitions.
function settings(zone, locale) {
  const script = `
    const { TIMEZONE } = require('./config').DEFAULTS;
    const { formatRelative } = require('./utils/date-utils');
    const today = Date.now();
    const labels = [0, 1, 3].map(days => formatRelative(new Date(today - days * 86400000)));
    process.stdout.write(JSON.stringify({ zone: TIMEZONE, labels }));
  `;
  return JSON.parse(execFileSync(process.execPath, ['-e', script], {
    cwd: path.join(__dirname, '..'),
    env: { TZ: 'America/Chicago', LANG: 'en_US.UTF-8', ICLOUD_TIMEZONE: zone, ICLOUD_LOCALE: locale }
  }));
}

test('#23 display zone follows the system unless explicitly overridden', () => {
  assert.equal(settings('', '').zone, 'America/Chicago');
  assert.equal(settings('Europe/Madrid', '').zone, 'Europe/Madrid');
  assert.equal(settings('UTC', '').zone, 'UTC');
});

test('#27 relative email dates follow the selected locale', () => {
  assert.deepEqual(settings('UTC', 'es-ES').labels, ['Hoy', 'Ayer', 'Hace 3 días']);
  assert.deepEqual(settings('UTC', 'en-US').labels, ['Today', 'Yesterday', '3 days ago']);
});
