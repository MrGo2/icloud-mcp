// Darwin <sys/fcntl.h> and <sys/stat.h>. Node does not expose st_flags.
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const O_NOFOLLOW_ANY = 0x20000000;
const O_EVTONLY = 0x8000;
const UF_HIDDEN = 0x8000;

function visible(name) {
  return name && !name.startsWith('.') && !/[\x00-\x1f\x7f]/.test(name);
}

function checkVisible(fd) {
  // macOS stat with no operand inspects stdin by descriptor, without reopening a path.
  const flags = execFileSync('/usr/bin/stat', ['-f', '%f'], {
    stdio: [fd, 'pipe', 'ignore'], encoding: 'utf8', timeout: 1000
  }).trim();
  if (!/^\d+$/.test(flags) || (Number(flags) & UF_HIDDEN)) throw Error('DENIED');
}

function openEntry(name) {
  const fd = fs.openSync(name, O_NOFOLLOW_ANY | O_EVTONLY | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    if (!stat.isDirectory() && !stat.isFile()) throw Error('DENIED');
    checkVisible(fd);
    return { fd, stat, ref: '/.vol/' + stat.dev + '/' + stat.ino };
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}

// Keep each file ID alive for the operation. Resolve the next component through
// its parent's macOS volume ID, never an unchecked chain of directory names.
function snapshot() {
  const entries = new Map();
  function inspect(name) {
    const parts = name ? name.split('/') : [];
    if (parts.length > 64 || !parts.every(visible)) {
      throw Error('DENIED');
    }
    let key = '';
    if (!entries.has(key)) entries.set(key, openEntry('.'));
    let item = entries.get(key);
    for (const part of parts) {
      key += '/' + part;
      if (!entries.has(key)) {
        const source = item.ref + '/' + part;
        entries.set(key, { ...openEntry(source), source });
      }
      item = entries.get(key);
    }
    return item;
  }
  function verify() {
    for (const entry of entries.values()) {
      const now = openEntry(entry.source || '.');
      try {
        if (now.ref !== entry.ref || now.stat.ctimeNs !== entry.stat.ctimeNs) throw Error('DENIED');
      } finally { fs.closeSync(now.fd); }
    }
  }
  function close() {
    for (const item of entries.values()) fs.closeSync(item.fd);
    entries.clear();
  }
  return { inspect, verify, close };
}

module.exports = { snapshot, checkVisible, O_NOFOLLOW_ANY, visible };
