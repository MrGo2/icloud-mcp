import { execFile, execFileSync } from 'node:child_process';
import { link, realpath, stat, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { isAbsolute, join, relative } from 'node:path';
import { promisify } from 'node:util';

const repo = 'MrGo2/icloud-mcp';
const web = 'https://github.com/' + repo;
const zone = { timeZone: 'Europe/Madrid' };
const day = new Intl.DateTimeFormat('sv-SE', zone);
const local = new Intl.DateTimeFormat('es-ES', { ...zone, dateStyle: 'short', timeStyle: 'short' });
const integer = n => Number.isSafeInteger(n) && n > 0;
const external = item => item.user?.type === 'User' && item.author_association !== 'OWNER';

const alertPath = 'dependabot/alerts?state=open';
const lockPath = 'contents/pnpm-lock.yaml?ref=main';

function alertCounts(pages) {
  const counts = { critical: 0, high: 0, medium: 0, low: 0 };
  const seen = new Set();
  if (!Array.isArray(pages) || !pages.length) throw Error();
  for (const page of pages) {
    if (!Array.isArray(page)) throw Error();
    for (const row of page) {
      const severity = row.security_advisory?.severity;
      if (!integer(row.number) || seen.has(row.number) || row.state !== 'open' ||
          !Object.hasOwn(counts, severity)) throw Error();
      seen.add(row.number);
      counts[severity]++;
    }
  }
  return `${seen.size} abiertas · críticas ${counts.critical}, altas ${counts.high}, medias ${counts.medium}, bajas ${counts.low}`;
}

// Keep the installed digest standalone. Reject aliases and explicit tags before
// constructing objects. A rejected document must never reach another parser.
const pythonYaml = `
import json, sys
try:
    import yaml
except ModuleNotFoundError:
    sys.exit(78)

class LockLoader(yaml.SafeLoader):
    def compose_node(self, parent, index):
        event = self.peek_event()
        if isinstance(event, yaml.AliasEvent) or event.tag is not None:
            raise ValueError("unsupported YAML")
        return super().compose_node(parent, index)

json.dump(yaml.load(sys.stdin.buffer, Loader=LockLoader), sys.stdout, allow_nan=False)
`;

const rubyYaml = `
input = STDIN.read
stream = Psych.parse_stream(input)
abort unless stream.children.size == 1
stream.each { |node| abort if node.alias? || node.tag }
puts JSON.generate(YAML.safe_load(input))
`;

function parseLock(input) {
  const options = {
    input, timeout: 5000, maxBuffer: 4 * 1024 * 1024, stdio: ['pipe', 'pipe', 'ignore'], env: { PATH: process.env.PATH },
  };
  if (process.platform === 'linux') {
    try {
      return JSON.parse(execFileSync('/usr/bin/python3', ['-IB', '-c', pythonYaml], options));
    } catch (error) {
      if (error.code !== 'ENOENT' && error.status !== 78) throw error;
    }
  }
  return JSON.parse(execFileSync('ruby', ['--disable-gems', '-ryaml', '-rjson', '-e', rubyYaml], options));
}

function productionDuplicates(file) {
  if (file.type !== 'file' || file.encoding !== 'base64' || !integer(file.size) || file.size > 1024 * 1024) throw Error();
  const input = Buffer.from(file.content, 'base64');
  if (input.length !== file.size) throw Error();
  const lock = parseLock(input);
  const root = lock.importers['.'];
  const queue = new Set();
  const versions = new Map();
  function enqueue(node, direct) {
    if (node?.constructor !== Object) throw Error();
    for (const field of ['dependencies', 'optionalDependencies']) {
      if (!Object.hasOwn(node, field)) continue;
      if (node[field]?.constructor !== Object) throw Error();
      for (const [name, ref] of Object.entries(node[field])) {
        const version = direct ? ref.version : ref;
        if (typeof version !== 'string') throw Error();
        queue.add(name + '@' + version);
      }
    }
  }
  if (lock.lockfileVersion !== '9.0' || !root.dependencies) throw Error();
  enqueue(root, true);
  if (!queue.size) throw Error();
  // Traverse exact snapshot keys including peer contexts. Count each base version once.
  for (const key of queue) {
    const base = key.split('(', 1)[0];
    const split = base.lastIndexOf('@');
    const name = base.slice(0, split);
    const version = base.slice(split + 1);
    if (split < 1 || !Object.hasOwn(lock.packages, base) || !Object.hasOwn(lock.snapshots, key)) throw Error();
    if (!versions.has(name)) versions.set(name, new Set());
    versions.get(name).add(version);
    enqueue(lock.snapshots[key], false);
  }
  const duplicates = [...versions.values()].filter(set => set.size > 1);
  return `paquetes con varias versiones · ${duplicates.length} de ${versions.size}`;
}

export async function dependencies(readPage = read, missing = [], size = 100) {
  async function source(label, path, format) {
    try {
      return label + ' · ' + format(await readPage(path, 1, size));
    } catch {
      missing.push(label);
      return label + ' · sin datos confirmados';
    }
  }
  return Promise.all([
    source('Dependabot (repositorio)', alertPath, alertCounts),
    source('Duplicados (producción, main)', lockPath, productionDuplicates),
  ]);
}

async function read(path, page, size) {
  // Dependabot uses cursor links and rejects the numeric page parameter.
  const endpoint = 'repos/' + repo + '/' + path;
  const args = path === alertPath ? ['--paginate', '--slurp', endpoint + '&per_page=' + size]
    : path === lockPath ? [endpoint]
    : [endpoint + (path.includes('?') ? '&' : '?') + 'per_page=' + size + '&page=' + page];
  const { stdout } = await promisify(execFile)('gh', [
    'api', '--hostname', 'github.com', '--method', 'GET',
    ...args,
  ], { timeout: 30000, maxBuffer: 16 * 1024 * 1024 });
  return JSON.parse(stdout);
}

async function collect(name, path, readPage, size, missing) {
  const records = new Map();
  try {
    for (let page = 1; page <= 100; page++) {
      const response = await readPage(path, page, size);
      const actions = path.startsWith('actions/');
      const rows = actions ? response.workflow_runs : response;
      if (!Array.isArray(rows)) throw Error();
      const before = records.size;
      for (const row of rows) {
        const id = path.startsWith('issues?') ? row.number : row.id;
        if (!integer(id) || !Number.isFinite(Date.parse(actions ? row.created_at : row.updated_at))) throw Error();
        records.set(id, row);
      }
      if (actions && records.size === response.total_count) return records;
      if (!actions && rows.length < size) return records;
      if (records.size === before || rows.length < size || (actions && page * size >= 1000)) break;
    }
  } catch {
    // gh errors can contain private text. Keep only the source and confirmed rows.
  }
  missing.push(name);
  return records;
}

function section(name, lines, incomplete) {
  return '## ' + name + '\n\n' + (lines.length ? lines.map(s => '- ' + s).join('\n')
    : incomplete ? 'Sin resultados confirmados.' : 'Sin novedades.');
}

const madridHour = new Intl.DateTimeFormat('en-GB', { ...zone, hour: '2-digit', hourCycle: 'h23' });

function lastDeadline(now) {
  // Use UTC dates for calendar arithmetic, then resolve the offset on the target morning.
  const deadline = new Date(day.format(now) + 'T09:00:00Z');
  if (Number(madridHour.format(now)) < 9) deadline.setUTCDate(deadline.getUTCDate() - 1);
  const offsetHours = Number(madridHour.format(deadline)) - deadline.getUTCHours();
  deadline.setUTCHours(9 - offsetHours);
  return deadline;
}

// Traffic buckets are UTC days. Never turn a missing day into zero or add daily uniques.
export function trafficTrend(rows, now) {
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const days = new Map();
  for (const { timestamp, count } of rows) {
    const time = Date.parse(timestamp);
    if (!Number.isSafeInteger(count) || count < 0 || !Number.isFinite(time) || days.has(time)) throw Error();
    days.set(time, count);
  }
  const week = offset => {
    let total = 0;
    for (let i = 1; i <= 7; i++) {
      const value = days.get(end - (offset + i) * 86400000);
      if (value === undefined) return null;
      total += value;
    }
    return total;
  };
  const current = week(0);
  const previous = week(7);
  if (current === null) throw Error();
  if (previous === null) return current + ' · sin semana anterior completa';
  return current + ' · semana anterior ' + previous + ' · variación ' +
    (current > previous ? '+' : '') + (current - previous);
}

async function actions(runs, readPage, missing) {
  try {
    const { collectMetrics } = await import('../metrics/main.mjs');
    const sample = runs.slice(0, 100);
    const metrics = await collectMetrics(route => {
      if (route.startsWith('/actions/runs?')) return { total_count: sample.length, workflow_runs: sample };
      const url = new URL(route, 'https://api.github.com');
      return readPage(url.pathname.slice(1), Number(url.searchParams.get('page')), 100);
    });
    const partial = metrics.incomplete || missing.includes('Actions');
    if (partial) missing.push('métricas de Actions');
    if (!metrics.runs && partial) return 'Actions · sin datos confirmados';
    return 'Actions' + (partial ? ' (datos incompletos)' : '') + ' · muestra de ' + metrics.runs +
      ' sobre ' + runs.length + ' ejecuciones observadas' +
      ' · fallidas ' + metrics.failed + ' · omitidas ' + metrics.skipped +
      (metrics.incomplete ? ' · desglose de trabajos incompleto' :
        ' · solo tablero ' + metrics.boardOnly + ' · pasos de IA iniciados ' + metrics.aiSteps);
  } catch {
    missing.push('métricas de Actions');
    return 'Actions · métricas no disponibles';
  }
}

async function weeklySummary(now, start, runs, readPage, missing) {
  async function traffic(key, label) {
    try {
      const data = await readPage('traffic/' + key + '?per=day', 1, 100);
      return label + ' · ' + trafficTrend(data[key], now);
    } catch {
      missing.push(label);
      return label + ' · sin semana completa disponible';
    }
  }
  const [activity, views, clones, packages] = await Promise.all([
    actions(runs, readPage, missing), traffic('views', 'Visitas'), traffic('clones', 'Clonaciones'),
    dependencies(readPage, missing),
  ]);
  return [
    'Actions · ' + local.format(start) + ' – ' + local.format(now) + ' (Madrid)',
    activity, views, clones,
    'Tráfico · siete días UTC completos anteriores al corte frente a los siete previos.',
    'Dependencias al ejecutar el parte', ...packages,
  ];
}

export async function digest(now = new Date(), readPage = read, size = 100, { scheduled = false } = {}) {
  if (scheduled) now = lastDeadline(now);
  const start = scheduled ? lastDeadline(new Date(+now - 1)) : new Date(+now - 86400000);
  const period = scheduled ? `Parte diario de ${(now - start) / 3600000} h` : 'Últimas 24 h';
  const weekly = scheduled && now.getUTCDay() === 1;
  let actionsStart = start;
  if (weekly) {
    for (let i = 1; i < 7; i++) actionsStart = lastDeadline(new Date(+actionsStart - 1));
  }
  const recent = date => Date.parse(date) >= +start && Date.parse(date) < +now;
  // GitHub may exclude comments updated exactly at "since". Filter the overlap locally.
  const since = encodeURIComponent(new Date(+start - 1000).toISOString());
  const missing = [];
  const [items, comments, reviews, runs] = await Promise.all([
    ['incidencias y PR', 'issues?state=all&sort=updated&direction=desc'],
    ['comentarios', 'issues/comments?since=' + since],
    ['comentarios de revisión', 'pulls/comments?since=' + since],
    ['Actions', 'actions/runs?created=' + encodeURIComponent(actionsStart.toISOString()) + '..' + encodeURIComponent(now.toISOString())],
  ].map(([name, path]) => collect(name, path, readPage, size, missing)));

  const incidents = [], recoveries = [], blockers = [], news = [], contributions = [], pending = [], failures = [];
  for (const item of items.values()) {
    const active = recent(item.updated_at);
    const open = item.state === 'open';
    if (!active && !open) continue;
    const pr = item.pull_request;
    const label = pr ? 'PR' : 'Incidencia';
    const url = web + (pr ? '/pull/' : '/issues/') + item.number;
    const status = open ? (item.draft ? 'borrador · decidir cuándo pasar a revisión' : 'abierta · revisar')
      : pr?.merged_at ? 'integrada' : 'cerrada';
    const line = `[${label} #${item.number}](${url}) · ${status}`
      + (active ? ' · actualizada ' + local.format(Date.parse(item.updated_at)) : '')
      + (external(item) ? ' · autoría externa' : '');
    if (open && pr && /\b(?:release|prepare|bump|version)\b.*\d+\.\d+\.\d+/i.test(item.title)) {
      blockers.push(`#${item.number} · posible propuesta abierta · comprobar antes de preparar otra`);
    }
    if (open) pending.push(line);
    else if (!pr) incidents.push(line);
    else (external(item) ? contributions : news).push(line);
  }

  for (const [source, review] of [[comments, false], [reviews, true]]) {
    for (const entry of source.values()) {
      if (!recent(entry.updated_at) || !external(entry)) continue;
      const number = Number((review ? entry.pull_request_url : entry.issue_url)?.split('/').pop());
      if (!integer(number)) {
        missing.push(review ? 'comentarios de revisión' : 'comentarios');
        continue;
      }
      const target = review ? '/pull/' + number + '#discussion_r' : '/issues/' + number + '#issuecomment-';
      contributions.push(`[Comentario en #${number}](${web}${target}${entry.id}) · ${local.format(Date.parse(entry.updated_at))}`);
    }
  }

  const windowRuns = [...runs.values()].filter(run =>
    Date.parse(run.created_at) >= +actionsStart && Date.parse(run.created_at) < +now);
  const dailyRuns = windowRuns.filter(run => recent(run.created_at));
  const successes = [];
  for (const run of dailyRuns) {
    const ref = `[Ejecución ${run.id}](${web}/actions/runs/${run.id})`;
    if (run.path === '.github/workflows/issue-triage.yml' && run.event === 'workflow_dispatch' &&
      run.head_branch === 'main' && /^(Check stalled work$|Recovery issue #\d+ )/.test(run.display_title)) {
      recoveries.push(ref + (run.conclusion === 'success' ? ' · comprobación correcta' : ' · revisar resultado'));
    }
    if (run.conclusion === 'success') successes.push(ref);
    else if (!run.conclusion || ['cancelled', 'skipped', 'neutral'].includes(run.conclusion)) {
      news.push(ref + (run.conclusion ? ' · cancelada, omitida o neutra' : ' · sin resultado'));
    } else {
      failures.push(ref + ' · investigar');
      if (run.path === '.github/workflows/release.yml') blockers.push(ref + ' · publicación fallida · verificar estado actual');
    }
  }
  if (successes.length) news.push(`Actions · ${successes.length} correctas. Últimas registradas · ` + successes.slice(0, 3).join(', '));
  let summary = [];
  if (weekly) {
    summary = await weeklySummary(now, actionsStart, windowRuns, readPage, missing);
  }
  const date = day.format(now);
  const incomplete = missing.length > 0;
  const markdown = [
    '# iCloud MCP · ' + date,
    `${period} · ${local.format(start)} – ${local.format(now)} (Madrid, inicio incluido y fin excluido). Los asuntos abiertos figuran en pendientes, incluso sin actividad reciente.`,
    ...(incomplete ? ['**Informe incompleto** · ' + [...new Set(missing)].sort().join(', ')] : []),
    section('Decisiones pendientes', pending, incomplete),
    section('Incidencias cerradas', incidents, incomplete),
    section('Novedades', news, incomplete),
    section('Aportaciones externas', contributions, incomplete),
    section('Recuperaciones', recoveries, incomplete),
    section('Bloqueos de versiones', blockers, incomplete),
    section('Fallos de Actions', failures, incomplete),
    ...(weekly ? [section('Resumen semanal', summary, incomplete)] : []),
  ].join('\n\n') + '\n';
  return { date, markdown, missing, counts: { items: items.size, comments: comments.size, reviews: reviews.size, runs: runs.size } };
}

export async function save(directory, report) {
  if (!directory || !isAbsolute(directory)) throw Error();
  const dir = await realpath(directory);
  const root = await realpath(join(import.meta.dirname, '../../..'));
  const info = await stat(dir);
  if (!relative(root, dir).startsWith('../') || !info.isDirectory()
    || info.uid !== process.getuid() || (info.mode & 0o077)) throw Error();
  const file = join(dir, 'icloud-mcp-' + report.date + '.md');
  const temp = join(dir, '.' + randomUUID() + '.tmp');
  await writeFile(temp, report.markdown, { flag: 'wx', mode: 0o600 });
  try {
    await link(temp, file);
  } finally {
    await unlink(temp);
  }
  return file;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const scheduled = args.includes('--scheduled');
  const modes = args.filter(arg => arg !== '--scheduled');
  if (modes.length > 1 || args.length > new Set(args).size ||
    (modes.length && !['--write', '--dry-run'].includes(modes[0]))) {
    console.error('Uso: node main.mjs [--dry-run | --write] [--scheduled]');
    process.exitCode = 2;
  } else {
    try {
      const report = await digest(new Date(), read, 100, { scheduled });
      const write = modes[0] === '--write';
      if (write) await save(process.env.DIGEST_DIR, report);
      console.log(JSON.stringify({ mode: write ? 'guardado' : 'simulación', date: report.date,
        counts: report.counts, missing: report.missing }));
      if (report.missing.length) process.exitCode = 1;
    } catch (error) {
      if (error.code === 'EEXIST') console.log('Ya existe el informe diario. Se conserva.');
      else {
        console.error('No se pudo generar el parte. Comprueba DIGEST_DIR y los permisos.');
        process.exitCode = 1;
      }
    }
  }
}
