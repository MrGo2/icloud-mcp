#!/usr/bin/env node

/**
 * iCloud MCP Server
 *
 * Provides Claude with access to Apple services:
 * - Email (via IMAP/SMTP or Mail.app)
 * - Calendar (via CalDAV or EventKit and Calendar.app)
 * - Contacts (via CardDAV or the Contacts framework)
 * - Reminders (via Reminders.app - local only)
 * - Notes (via Notes.app - local only)
 * - Messages (via Messages.app - local only)
 * - Safari (via Safari.app - local only)
 * - Photos (optional, read-only library access - local only)
 *
 * Modes (switchable at runtime via set-mode tool):
 * - LOCAL: Uses macOS frameworks and app automation
 * - CLOUD: Uses iCloud protocols (IMAP/SMTP, CalDAV, CardDAV) - works from anywhere
 */

const { McpServer } = require('@modelcontextprotocol/server');
const { serveStdio } = require('@modelcontextprotocol/server/stdio');

const config = require('./config');
const { version } = require('./package.json');
const { getMode, onModeChange } = require('./mode');

// Import all modules regardless of the initial mode
const { authTools } = require('./auth');
const { emailTools } = require('./email');
const { calendarTools } = require('./calendar');
const { contactsTools } = require('./contacts');
const { remindersTools } = require('./reminders');
const { notesTools } = require('./notes');
const { messagesTools } = require('./messages');
const { safariTools } = require('./safari');
const { photosTools, photosService } = require('./photos');
const { driveTools } = require('./drive');

// Handlers check mode and error if unsupported
const ALL_TOOLS = [
  ...authTools,
  ...emailTools,
  ...calendarTools,
  ...contactsTools,
  ...remindersTools,
  ...notesTools,
  ...messagesTools,
  ...safariTools,
  ...photosTools,
  ...driveTools
];

// READ_ONLY=true registers only the tools annotated readOnlyHint: true, so a
// tool that sends, creates, changes or deletes is neither listed nor callable.
// A tool with no annotations is left out too: the filter fails closed.
// set-mode stays: it switches this server's backend and touches no user data.
const TOOLS = config.READ_ONLY
  ? ALL_TOOLS.filter(tool => tool.name === 'set-mode' || tool.annotations?.readOnlyHint === true)
  : ALL_TOOLS;

/**
 * Build a server instance with the selected tools registered.
 *
 * serveStdio takes a factory rather than an instance: the opening exchange
 * decides the protocol era and pins one instance for the connection, so the
 * same registrations have to be reproducible on demand.
 */
function buildServer() {
  const server = new McpServer(
    {
      name: 'icloud-mcp',
      version,
      title: 'iCloud MCP'
    },
    {
      capabilities: { tools: { listChanged: true } },
      // The tool list is identical in both modes (mode changes behaviour,
      // not the roster) and READ_ONLY is fixed at startup, so clients may
      // cache it. Without this the SDK
      // advertises ttlMs: 0 and every 2026-era client re-fetches constantly.
      cacheHints: { 'tools/list': { ttlMs: 3600000, cacheScope: 'public' } },
      instructions: `Access to Apple services in two modes.

LOCAL (default, macOS only) drives the native apps via AppleScript.
CLOUD uses the iCloud protocols and needs an app-specific password.

Calendar planning uses EventKit in LOCAL and CalDAV in CLOUD. Invitations and calendar management require CLOUD. Confirm scheduling changes before calling a tool that may notify people.

Reminders, Notes, Messages, Safari and optional Photos and Drive tools are LOCAL only: calling them in CLOUD
mode returns an error. Use set-mode to switch without restarting.${config.READ_ONLY ? `

This server is read-only (READ_ONLY=true): the tools that send, create, change
or delete are not available.` : ''}`
    }
  );

  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
        ...(tool.annotations ? { annotations: tool.annotations } : {})
      },
      tool.handler
    );
  }

  // set-mode changes which tools actually work, so tell the client to re-read
  // the list. Failures here are cosmetic - never take the connection down.
  onModeChange(() => {
    Promise.resolve(server.sendToolListChanged()).catch(() => {});
  });

  return server;
}

console.error(`[icloud-mcp] Starting iCloud MCP server v${version}...`);
console.error(`[icloud-mcp] Initial mode: ${getMode().toUpperCase()}`);
console.error(`[icloud-mcp] Tools available: ${TOOLS.length}`);
if (config.READ_ONLY) {
  console.error(`[icloud-mcp] READ-ONLY: ${ALL_TOOLS.length - TOOLS.length} tools excluded from registration`);
}

if (getMode() === 'local') {
  console.error('[icloud-mcp] Services: Email, Calendar, Contacts, Reminders, Notes, Messages, Safari' +
    (photosService ? ', ' + photosService : '') + (driveTools.length ? ', iCloud Drive' : ''));
} else {
  console.error('[icloud-mcp] Services: Email, Calendar, Contacts');
  console.error(`[icloud-mcp] Credentials configured: ${!!(config.ICLOUD_EMAIL && config.ICLOUD_APP_PASSWORD)}`);
}

if (config.USE_TEST_MODE) {
  console.error('[icloud-mcp] TEST MODE ENABLED');
}

// serveStdio returns a handle (not a promise); it owns the transport lifetime.
const handle = serveStdio(buildServer);

function shutdown(signal) {
  console.error(`[icloud-mcp] Received ${signal}, shutting down`);
  Promise.resolve(handle?.close?.())
    .catch(() => {})
    .finally(() => process.exit(0));
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
