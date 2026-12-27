'use strict';

if (process.platform !== 'darwin') throw new Error('Daybook requires macOS.');

// Keep only macOS runtime settings. Do not pass account credentials to the server.
const runtime = new Set(['HOME', 'PATH', 'USER', 'LOGNAME', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', '__CF_USER_TEXT_ENCODING']);
for (const key of Object.keys(process.env)) {
  if (!runtime.has(key)) delete process.env[key];
}
process.env.USE_LOCAL_MODE = 'true';
process.env.READ_ONLY = 'true';
process.env.ICLOUD_PHOTOS_ENABLED = 'false';
process.env.ICLOUD_DRIVE_ENABLED = 'false';
process.env.ICLOUD_DRIVE_READ_TEXT = 'false';

require('mcp-icloud');
