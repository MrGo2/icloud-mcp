import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = 'MrGo2/icloud-mcp';
const url = 'https://github.com/' + repo;
const stable = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const names = ['package.json', 'manifest.json', 'server.json', 'README.md', 'CHANGELOG.md'];

function check(ok, reason = 'Datos incompletos de GitHub') {
  if (!ok) throw new Error(reason);
}

function api(path, raw = false) {
  const args = ['api', '--hostname', 'github.com', '--method', 'GET', 'repos/' + repo + '/' + path];
  if (raw) args.push('-H', 'Accept: application/vnd.github.raw+json');
  const data = execFileSync('gh', args, {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000, maxBuffer: 32 << 20,
  });
  return raw ? data : JSON.parse(data);
}

function pages(path, field) {
  const rows = [];
  for (let page = 1; page <= 100; page++) {
    const data = api(path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + page);
    const batch = field ? data[field] : data;
    check(Array.isArray(batch));
    rows.push(...batch);
    if (batch.length < 100) return rows;
  }
  throw new Error('Paginación incompleta');
}

function snapshot() {
  const releases = pages('releases').filter(r => !r.draft && !r.prerelease && stable.test(r.tag_name));
  releases.sort((a, b) => b.tag_name.localeCompare(a.tag_name, 'en', { numeric: true }));
  check(releases.length, 'Falta una versión estable');
  const pulls = pages('pulls?state=open');
  check(new Set(pulls.map(p => p.number)).size === pulls.length);
  const head = api('commits/main').sha;
  check(/^[a-f0-9]{40}$/.test(head));
  return { tag: releases[0].tag_name, pulls, head };
}

// Follow first parents so each merged PR contributes exactly once.
export function history(tag, head) {
  const range = 'compare/' + tag + '...' + head;
  const first = api(range + '?per_page=100');
  check(['ahead', 'identical'].includes(first.status) && first.base_commit.sha === first.merge_base_commit.sha,
    'La versión estable no es antecesora de main');
  const commits = first.total_commits > 100 ? pages(range, 'commits') : first.commits;
  const index = new Map(commits.map(c => [c.sha, c]));
  check(index.size === first.total_commits);
  const changes = [];
  while (head !== first.base_commit.sha) {
    const c = index.get(head);
    check(c?.parents?.length && index.delete(head), 'Historial incompleto o base fuera de la línea principal');
    const files = pages('commits/' + head, 'files');
    check(files.length > 0 && files.length < 3000, 'Lista de archivos incompleta. Revisión manual de versión');
    changes.push({ message: c.commit.message, diffs: files,
      files: files.flatMap(f => [f.filename, f.previous_filename].filter(Boolean)) });
    head = c.parents[0].sha;
  }
  return changes.reverse();
}

// A patch can be absent (binary or too large), or end inside a hunk.
function complete({ patch, additions, deletions }) {
  if (!patch || typeof patch !== 'string') return false;
  let added = 0, removed = 0, before = 0, after = 0;
  for (const line of patch.replace(/\n$/, '').split('\n')) {
    const header = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (header) {
      if (before || after) return false;
      before = Number(header[1] ?? 1);
      after = Number(header[2] ?? 1);
    } else if (line.startsWith('+')) {
      added++;
      after--;
    } else if (line.startsWith('-')) {
      removed++;
      before--;
    } else if (line.startsWith(' ')) {
      before--;
      after--;
    } else if (line !== '\\ No newline at end of file') return false;
    if (before < 0 || after < 0) return false;
  }
  return !before && !after && added + removed > 0 && added === additions && removed === deletions;
}

const ancillary = /^(?:(?:\.github|docs|plugins|test)\/|[^/]+\.md$)/;

function reviewReason(files, diffs) {
  const paths = diffs?.flatMap(f => [f.filename, f.previous_filename].filter(Boolean));
  if (!files.length || paths?.length !== files.length || files.some((f, i) => f !== paths[i])
    || !diffs.every(complete)) return 'Diff incompleto';
  const runtime = diffs.filter(f => !ancillary.test(f.filename) || f.previous_filename);
  for (const { patch } of runtime) {
    const lines = patch.split('\n');
    const side = sign => new Set(lines.filter(line => line.startsWith(sign)).map(line => line.slice(1).trim()));
    const removed = side('-');
    const added = side('+');
    // Ignore reindentation, but hold changed schemas, result properties and signatures.
    const changed = removed.symmetricDifference(added);
    for (const line of changed) {
      if (/\b(?:z\.|inputSchema|outputSchema|registerTool|handler\s*:|exports?\b)/.test(line)
        || /^(?:[\w$'"]+\s*:|(?:async )?function\s+\w+\s*\([^)\s])/.test(line)) {
        return 'Posible cambio de API';
      }
    }
  }
  if (runtime.some(f => f.status !== 'modified' || !/^[a-z-]+\/local-client\.js$/.test(f.filename))) {
    return 'Alcance de API incierto';
  }
}

export function decide(tag, pulls, changes) {
  check(stable.test(tag));
  const [, major, minor, patch] = stable.exec(tag);
  const version = [major, minor, BigInt(patch) + 1n].join('.');
  const open = pulls.find(p => /^(release|prepare-release|bump-version)(?:[-/]|$)/i.test(p.head.ref)
    || /\b(?:release|prepare|bump|version)\b.*\d+\.\d+\.\d+/i.test(p.title)
    || (p.head.ref + ' ' + p.title).includes(version));
  if (open) return { version, open: open.number, block: 'Propuesta abierta #' + open.number + (open.draft ? ' (borrador)' : '') };
  const fixes = [];
  for (const { message, files, diffs } of changes) {
    if (files.length && files.every(f => ancillary.test(f))) continue;
    const merge = /^Merge pull request #(\d+) from \S+?\/(\S+)\n\n([^\n]+)/.exec(message);
    const squash = /^(.+) \(#(\d+)\)$/m.exec(message.split('\n')[0]);
    const number = merge?.[1] ?? squash?.[2];
    const title = merge?.[3] ?? squash?.[1] ?? '';
    if (!number || !/^fix(?:\([^)]+\))?:\s+/i.test(title)
      || /BREAKING[ -]CHANGE|\b(?:major|minor|feat|feature|breaking)\b|\)!:/i.test(message)) {
      return { version, block: 'Revisión manual de alcance y versión minor/major' + (number ? ' en #' + number : '') };
    }
    const reason = reviewReason(files, diffs);
    if (reason) return { version, block: reason + ' en #' + number + '. Revisión manual de versión minor/major' };
    fixes.push(Number(number));
  }
  return fixes.length ? { version, fixes } : { version, block: 'Sin correcciones del servidor' };
}

function replaceOnce(text, before, after) {
  check(text.split(before).length === 2, 'Formato o versión inesperados');
  return text.replace(before, () => after);
}

export function prepare(source, tag, head, { version, fixes }) {
  const old = tag.slice(1);
  const output = { ...source };
  for (const name of names.slice(0, 3)) {
    const descriptor = JSON.parse(source[name]);
    check(descriptor.version === old, 'Versión de origen distinta de la estable');
    check(JSON.stringify(descriptor, null, 2) + "\n" === source[name], "Revisar formato del descriptor");
    descriptor.version = version;
    if (name === 'server.json') {
      const packages = descriptor.packages;
      check(packages.length === 1 && packages[0].identifier === 'mcp-icloud' && packages[0].version === old,
        'Revisar paquetes del registro');
      packages[0].version = version;
    }
    output[name] = JSON.stringify(descriptor, null, 2) + '\n';
  }
  const title = 'Server fixes';
  const links = fixes.map(n => '- [Fix #' + n + '](' + url + '/pull/' + n + ')').join('\n');
  const heading = '## [' + version + '](' + url + '/releases/tag/v' + version + ') — ' + title;
  check(!source['CHANGELOG.md'].includes('## [' + version + ']'), 'Ya existe la entrada de versión');
  output['CHANGELOG.md'] = replaceOnce(source['CHANGELOG.md'], '# Changelog\n\n',
    '# Changelog\n\n' + heading + '\n\n' + links + '\n\n');
  const readme = replaceOnce(source['README.md'], '**Source ' + old + ' ·', '**Source ' + version + ' ·');
  const summary = readme.match(/<!-- sync:changes -->\n([^\n]+)\n<!-- \/sync:changes -->/);
  check(summary?.[1].startsWith('[Changes in ' + old + ']'), 'Revisar resumen de README');
  output['README.md'] = replaceOnce(readme, summary[1],
    '[Changes in ' + version + '](' + url + '/blob/main/CHANGELOG.md) — ' + title);
  output['PROPOSAL.md'] = [
    '# Propuesta de parche ' + version, '', 'Base ' + tag + ' · main ' + head, '', links, '',
    'Revisar el alcance, redactar las notas definitivas y validar en esa revisión de main.',
    'El propietario debe autorizar la publicación.', '',
  ].join('\n');
  return output;
}

export function save(output, version, head) {
  const root = join(homedir(), '.local/state/icloud-mcp/proposal');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const repoRoot = realpathSync(fileURLToPath(new URL('../../../', import.meta.url)));
  check(!realpathSync(root).startsWith(repoRoot + '/') && realpathSync(root) !== repoRoot, 'Salida dentro del repositorio');
  const temp = mkdtempSync(join(root, '.tmp-'));
  const id = version + '-' + head;
  try {
    for (const [file, text] of Object.entries(output)) writeFileSync(join(temp, file), text, { mode: 0o600 });
    renameSync(temp, join(root, id));
    return 'Preparada ' + id;
  } catch (error) {
    if (['EEXIST', 'ENOTEMPTY'].includes(error.code)) return 'Ya existe ' + id;
    throw error;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function run(write = false) {
  const { tag, head, pulls } = snapshot();
  const preliminary = decide(tag, pulls, []);
  const result = preliminary.open ? preliminary : decide(tag, pulls, history(tag, head));
  const status = { tag, head, ...result, dryRun: !write };
  if (result.block) return status;
  const source = Object.fromEntries(names.map(name => [name, api('contents/' + name + '?ref=' + head, true)]));
  const output = prepare(source, tag, head, result);
  if (write) {
    const current = snapshot();
    check(current.head === head && current.tag === tag && !decide(tag, current.pulls, []).open,
      'GitHub ha cambiado durante la preparación');
    status.local = save(output, result.version, head);
  }
  return status;
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2);
    check(args.length === 0 || (args.length === 1 && ['--dry-run', '--write'].includes(args[0])),
      'Uso: node main.mjs [--dry-run | --write]');
    console.log(JSON.stringify(run(args[0] === '--write')));
  } catch (error) {
    console.error(error.code || error.constructor !== Error || error.status !== undefined ? 'Error de lectura o escritura. Revisar gh, permisos y formatos.' : error.message);
    process.exitCode = 1;
  }
}
