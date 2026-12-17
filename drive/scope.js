const fs = require('node:fs');
const path = require('node:path');
const { homedir } = require('node:os');

const base = path.join(homedir(), 'Library/Mobile Documents/com~apple~CloudDocs');

function visible(name) {
  return name && !name.startsWith('.') && !/[\x00-\x1f\x7f]/.test(name);
}

function grants() {
  if (process.platform !== 'darwin' || process.env.ICLOUD_DRIVE_ENABLED !== 'true') return [];
  const pinned = [];
  try {
    const paths = JSON.parse(process.env.ICLOUD_DRIVE_ALLOWED_PATHS);
    if (!Array.isArray(paths) || !paths.length || paths.length > 16) throw Error();
    for (const root of paths) {
      if (typeof root !== 'string' || !root.startsWith(base + '/') ||
          !root.slice(base.length + 1).split('/').every(visible) ||
          fs.realpathSync.native(root) !== root) throw Error();
      const fd = fs.openSync(root, fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
      pinned.push({ root, fd, id: 'drive-' + (pinned.length + 1) });
    }
    return pinned;
  } catch {
    for (const grant of pinned) fs.closeSync(grant.fd);
    console.error('[icloud-mcp] Drive disabled. Check ICLOUD_DRIVE_ALLOWED_PATHS and folder access.');
    return [];
  }
}

function verify({ root, fd }) {
  const pinned = fs.fstatSync(fd, { bigint: true });
  const current = fs.lstatSync(root, { bigint: true });
  if (!current.isDirectory() || pinned.dev !== current.dev || pinned.ino !== current.ino ||
      fs.realpathSync.native(root) !== root) throw Error();
  return { dev: String(pinned.dev), ino: String(pinned.ino) };
}

module.exports = { grants, verify, visible };
