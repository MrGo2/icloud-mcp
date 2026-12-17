const { execFile } = require('node:child_process');
const { createHmac, randomBytes } = require('node:crypto');
const { z } = require('zod');
const { isLocalMode } = require('../mode');
const { grants, verify } = require('./scope');

const roots = grants();
const key = randomBytes(32);
const errors = {
  MODE: 'Drive requires LOCAL mode.',
  DENIED: 'Folder or entry unavailable. Check your Drive grants and macOS permissions.',
  QUERY: 'Use literal words, spaces or simple filename punctuation.',
  CURSOR: 'Invalid cursor. Restart the listing with the original filters.',
  INDEX: 'Spotlight is unavailable. Use list-drive-files for directory browsing.',
  TIMEOUT: 'Drive timed out. Retry with a narrower scope.',
  BUSY: 'Drive is busy. Retry after the current requests finish.',
  TOO_MANY: 'Result limit exceeded. Narrow the search or grant a smaller folder.'
};
const error = code => ({ isError: true, content: [{ type: 'text', text: code + ': ' + errors[code] }] });
const success = data => ({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data });
const root = z.string().max(16).describe('Root ID returned by get-drive-status');
const page = {
  limit: z.number().int().min(1).max(100).default(50),
  cursor: z.string().max(100).optional()
};
const entry = z.object({
  path: z.string(), type: z.enum(['file', 'directory']), modified: z.string(),
  size: z.number().optional(), availability: z.enum(['current', 'stale', 'remote', 'unknown']).optional()
});
const output = { items: z.array(entry), nextCursor: z.string().optional() };
let active = 0;

function worker(request) {
  return new Promise(resolve => {
    const child = execFile(process.execPath, [require.resolve('./query')], {
      cwd: request.root, timeout: 12000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024,
      env: { PATH: '/usr/bin:/bin', HOME: process.env.HOME }
    }, (err, stdout) => {
      if (err) return resolve({ error: err.killed ? 'TIMEOUT' : 'DENIED' });
      try { resolve(JSON.parse(stdout)); } catch { resolve({ error: 'DENIED' }); }
    });
    child.stdin.on('error', () => resolve({ error: 'DENIED' }));
    child.stdin.end(JSON.stringify(request));
  });
}

async function run(op, input) {
  if (!isLocalMode()) return error('MODE');
  if (op === 'status') return success({
    roots: roots.map(r => r.id), contentReading: false, search: 'Spotlight (partial index)'
  });
  const { cursor, ...args } = input;
  const grant = roots.find(r => r.id === args.root);
  if (!grant) return error('DENIED');
  const token = offset => offset + '.' + createHmac('sha256', key)
    .update(JSON.stringify([op, args, offset])).digest('base64url');
  const offset = cursor === undefined ? 0 : Number(cursor.split('.')[0]);
  if (cursor !== undefined && (!Number.isSafeInteger(offset) || offset < 1 || cursor !== token(offset))) {
    return error('CURSOR');
  }
  if (active >= 3) return error('BUSY');
  active++;
  try {
    const result = await worker({ op, args, offset, root: grant.root, identity: verify(grant) });
    if (!isLocalMode()) return error('MODE');
    if (result.error) return error(result.error);
    verify(grant);
    if (op === 'info') return success(result.items[0]);
    const data = { items: result.items };
    if (result.next !== null) data.nextCursor = token(result.next);
    if (op === 'search') data.warning = 'Spotlight results can be incomplete or stale, especially for scans.';
    return success(data);
  } catch { return error('DENIED'); }
  finally { active--; }
}

function tool(op, name, title, description, inputSchema, outputSchema) {
  return { name, title, description, inputSchema, outputSchema,
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    handler: args => run(op, args)
  };
}

const driveTools = roots.length ? [
  tool('status', 'get-drive-status', 'Get Drive Status',
    'Get authorized iCloud Drive root IDs in configuration order. LOCAL only.', {},
    { roots: z.array(z.string()), contentReading: z.boolean(), search: z.string() }),
  tool('list', 'list-drive-files', 'List Drive Files',
    'List visible files and folders in one granted directory. Paths are relative to root. LOCAL only.',
    { root, directory: z.string().max(1024).default(''), ...page }, output),
  tool('search', 'search-drive-files', 'Search Drive Files',
    'Search a granted folder recursively by filename or indexed text. Results may be incomplete. LOCAL only.',
    { root, query: z.string().trim().min(1).max(128), field: z.enum(['name', 'content']).default('name'), ...page },
    { ...output, warning: z.string() }),
  tool('info', 'get-drive-file-info', 'Get Drive File Info',
    'Get metadata and file availability for a relative path without reading its content. LOCAL only.',
    { root, path: z.string().min(1).max(1024) }, entry.shape)
] : [];

module.exports = { driveTools };
