import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// Only edits to existing prose qualify. Keep plugin guides and metadata out.
const prose = /^(?:README\.md|docs\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.md)$/;

export function scope(files) {
  const focused = Array.isArray(files) && !files.truncated && files.complete !== false &&
    files.length > 0 && files.length < 3000 &&
    Array.from(files).every(file => {
      if (typeof file === 'string') return prose.test(file);
      return file?.status === 'modified' && !file.previous_filename && !file.truncated &&
        typeof file.filename === 'string' && prose.test(file.filename);
    });
  return { full: !focused };
}

// git diff --raw -z --no-renames represents a move as a deletion and an addition.
// Require complete pairs, unchanged regular-file modes and a final NUL.
export function fromDiff(raw) {
  const fields = raw.split('\0');
  if (fields.pop() !== '' || fields.length % 2) return { full: true };
  const files = [];
  for (let i = 0; i < fields.length; i += 2) {
    if (!/^:100644 100644 [a-f0-9]+ [a-f0-9]+ M$/.test(fields[i])) return { full: true };
    files.push(fields[i + 1]);
  }
  return scope(files);
}

export function mergeScope(base, head, merge) {
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
  try {
    if (![base, head, merge].every(sha => /^[0-9a-f]{40}$/.test(sha))) return { full: true };
    if (git('rev-list', '--parents', '-1', 'HEAD').trim() !== [merge, base, head].join(' ')) {
      return { full: true };
    }
    return fromDiff(git('diff', '--raw', '-z', '--no-renames', '--no-ext-diff', base, merge, '--'));
  } catch {
    return { full: true };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { BASE, HEAD_SHA, GITHUB_SHA, GITHUB_EVENT_NAME } = process.env;
  const docs = GITHUB_EVENT_NAME === 'pull_request' && !mergeScope(BASE, HEAD_SHA, GITHUB_SHA).full;
  console.log('docs=' + docs);
}
