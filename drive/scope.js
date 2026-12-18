const fs = require('node:fs');
const path = require('node:path');
const { homedir } = require('node:os');
const { checkVisible, O_NOFOLLOW_ANY, visible } = require('./identity');

const base = path.join(homedir(), 'Library/Mobile Documents/com~apple~CloudDocs');

function checkParents(root) {
  let dir = path.dirname(root);
  while (dir.startsWith(base + '/')) {
    const fd = fs.openSync(dir, fs.constants.O_DIRECTORY | O_NOFOLLOW_ANY);
    try { checkVisible(fd); } finally { fs.closeSync(fd); }
    dir = path.dirname(dir);
  }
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
      checkParents(root);
      const fd = fs.openSync(root, fs.constants.O_DIRECTORY | O_NOFOLLOW_ANY);
      pinned.push({ root, fd, id: 'drive-' + (pinned.length + 1) });
      checkVisible(fd);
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

module.exports = { grants, verify, checkParents, visible };
