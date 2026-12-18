const { runJXA } = require('../utils/applescript');

// Foundation metadata only. Pass paths through stdin, never as command arguments.
async function availability(paths) {
  if (!paths.length) return [];
  const result = await runJXA(`
    ObjC.import('Foundation');
    const key = $.NSURLUbiquitousItemDownloadingStatusKey;
    const states = new Map([
      [ObjC.unwrap($.NSURLUbiquitousItemDownloadingStatusCurrent), 'current'],
      [ObjC.unwrap($.NSURLUbiquitousItemDownloadingStatusDownloaded), 'stale'],
      [ObjC.unwrap($.NSURLUbiquitousItemDownloadingStatusNotDownloaded), 'remote']
    ]);
    JSON.stringify(${JSON.stringify(paths)}.map(function (path) {
      const value = Ref();
      const url = $.NSURL.fileURLWithPathIsDirectory(path, false);
      if (!url.getResourceValueForKeyError(value, key, null)) return 'unknown';
      return states.get(ObjC.unwrap(value[0])) || 'unknown';
    }));
  `, { timeoutMs: 4000 });
  const values = JSON.parse(result);
  if (!Array.isArray(values) || values.length !== paths.length ||
      !values.every(v => ['current', 'stale', 'remote', 'unknown'].includes(v))) {
    throw new Error('Unavailable metadata');
  }
  return values;
}

module.exports = { availability };
