'use strict';

if (process.platform !== 'darwin') throw new Error('Daybook requires macOS.');

// Apply the read-only policy before the server reads its configuration.
Object.assign(process.env, {
  USE_LOCAL_MODE: 'true',
  READ_ONLY: 'true',
  ICLOUD_DRIVE_ENABLED: 'false',
  ICLOUD_DRIVE_READ_TEXT: 'false',
  ICLOUD_EMAIL: '',
  ICLOUD_APP_PASSWORD: ''
});

require('mcp-icloud');
