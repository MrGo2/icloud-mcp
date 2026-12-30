import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { digest, save } from './main.mjs';

// Public metadata only. PR #119 remained open after the reporting window.
const draft = { number: 119, updated_at: '2026-12-29T05:56:17Z', state: 'open',
  draft: true, author_association: 'OWNER', user: { type: 'User' }, pull_request: { merged_at: null } };
const merged = { number: 115, updated_at: '2026-12-28T23:09:12Z', state: 'closed',
  draft: false, author_association: 'CONTRIBUTOR', user: { type: 'User' },
  pull_request: { merged_at: '2026-12-28T23:09:11Z' } };
const runs = [
  { id: 52607156321, created_at: '2026-12-29T20:28:06Z', conclusion: 'success' },
  { id: 52655937149, created_at: '2026-12-30T01:36:41Z', conclusion: 'success' },
  { id: 52221842699, created_at: '2026-12-28T04:07:58Z', conclusion: 'failure' },
];
const now = new Date('2026-12-30T08:00:00Z');
function pages(path, page, size = 2) {
  if (path.startsWith('actions/')) return { total_count: 3, workflow_runs: runs.slice((page - 1) * size, page * size) };
  if (path.startsWith('issues?')) return page === 1 ? [draft, draft] : [merged];
  return [];
}

test('29–30 December runs, stale draft, pagination and unique links', async () => {
  const { markdown, missing } = await digest(now, pages, 2);
  assert.deepEqual(missing, []);
  assert.equal(markdown.match(/pull\/119/g).length, 1);
  assert.match(markdown, /Decisiones pendientes[\s\S]*#119.*borrador/);
  assert.match(markdown, /52607156321/);
  assert.match(markdown, /52655937149/);
  assert.doesNotMatch(markdown, /52221842699|#115/);
  const earlier = await digest(new Date('2026-12-29T08:00:00Z'), pages, 2);
  assert.match(earlier.markdown, /Aportaciones externas[\s\S]*#115.*integrada/);
  assert.match(earlier.markdown, /#119.*actualizada/);
});

test('failed reads preserve partial results without leaking bodies or errors', async () => {
  const { markdown, missing } = await digest(new Date('2026-12-28T08:00:00Z'), (path, page) => {
    if (page === 2 && path.startsWith('issues?')) throw Error('private error');
    return pages(path, page);
  }, 2);
  assert.equal(missing.length, 1);
  assert.match(markdown, /incomplet/i);
  assert.match(markdown, /actions\/runs\/52221842699/);
  assert.doesNotMatch(markdown, /private error/);
});

test('external comments use a fixed link, never the body', async () => {
  const { markdown } = await digest(new Date('2026-12-25T08:00:00Z'), path =>
    path.startsWith('issues/comments') ? [{
      id: 8048094412, issue_url: 'https://api.github.com/repos/MrGo2/icloud-mcp/issues/101',
      updated_at: '2026-12-24T22:23:52Z', author_association: 'CONTRIBUTOR', user: { type: 'User' },
      get body() { throw Error('unexpected body access'); },
    }] : pages(path, 2));
  assert.match(markdown, /issues\/101#issuecomment-8048094412/);
});

test('one private file per Madrid day, no replacement', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'digest-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const report = await digest(new Date('2026-12-29T23:30:00Z'), pages, 2);
  const file = await save(dir, report);
  assert.match(file, /2026-12-30\.md$/);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal(await readFile(file, 'utf8'), report.markdown);
  await assert.rejects(save(dir, report), { code: 'EEXIST' });
  await assert.rejects(save(process.cwd(), report));
});

test('Actions flags a truncated page and retains the available run', async () => {
  const report = await digest(now, (path, page) => path.startsWith('actions/')
    ? { total_count: 2, workflow_runs: runs.slice(0, 1) } : pages(path, page), 2);
  assert.deepEqual(report.missing, ['Actions']);
  assert.match(report.markdown, /52607156321/);
  assert.match(report.markdown, /Informe incompleto/);
});

for (const [date, previous, hour, previousHour] of [
  ['2026-12-30', '2026-12-29', '08', '08'],
  ['2026-03-29', '2026-03-28', '07', '08'],
  ['2026-10-25', '2026-10-24', '08', '07'],
]) {
  test(`persistent catch-up and today's Madrid timer write distinct reports on ${date}`, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'digest-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const due = Date.parse(`${date}T${hour}:00:00Z`);
    const queries = [];
    const read = (path, page, size) => {
      if (path.startsWith('actions/')) queries.push(decodeURIComponent(path));
      return pages(path, page, size);
    };
    const run = time => digest(new Date(time), read, 2, { scheduled: true });
    const recovered = await run(due - 1000);
    const regular = await run(due + 60000);
    assert.equal(basename(await save(dir, recovered)), `icloud-mcp-${previous}.md`);
    assert.equal(basename(await save(dir, regular)), `icloud-mcp-${date}.md`);
    assert.equal((await run(due)).date, date);
    const prior = Date.parse(previous + 'T' + previousHour + ':00:00Z');
    const range = (start, end) => 'actions/runs?created=' + new Date(start).toISOString()
      + '..' + new Date(end).toISOString();
    assert.deepEqual([...new Set(queries)], [
      range(prior - 86400000, prior), range(prior, due),
    ]);
    assert.ok(regular.markdown.includes((due - prior) / 3600000 + ' h'));
    const manual = await digest(new Date(due), read, 2);
    assert.equal(queries.at(-1), range(due - 86400000, due));
    assert.match(manual.markdown, /Últimas 24 h/);
  });

  test('comments at the Madrid boundary appear exactly once on ' + date, async () => {
    const start = Date.parse(previous + 'T' + previousHour + ':00:00Z');
    const end = Date.parse(date + 'T' + hour + ':00:00Z');
    for (const instant of [start - 1000, start, end - 1000, end]) {
      const requests = [];
      const read = path => {
        if (!path.includes('comments?')) return pages(path, 2);
        requests.push(decodeURIComponent(path));
        if (path.startsWith('pulls/')) return [];
        // Replay the public #101 comment at each edge, including the extra second.
        return [{ id: 8048094412, issue_url: 'https://api.github.com/repos/MrGo2/icloud-mcp/issues/101',
          updated_at: new Date(instant).toISOString(), author_association: 'CONTRIBUTOR', user: { type: 'User' } }];
      };
      const report = await digest(new Date(end), read, 100, { scheduled: true });
      const since = new Date(start - 1000).toISOString();
      assert.deepEqual(requests, ['issues/comments?since=' + since, 'pulls/comments?since=' + since]);
      assert.equal(report.markdown.includes('#issuecomment-8048094412'), instant >= start && instant < end);
    }
  });
}

const release = { id: 52181536209, path: '.github/workflows/release.yml', created_at: '2026-12-27T22:30:55Z',
  conclusion: 'failure', event: 'push', run_attempt: 2, status: 'completed' };
const monday = new Date('2026-12-28T08:00:00Z');

test('Monday reuses the Actions list and keeps daily results when traffic is absent', async () => {
  const calls = [];
  const report = await digest(monday, path => {
    calls.push(decodeURIComponent(path));
    if (path.startsWith('actions/runs?')) return { total_count: 1, workflow_runs: [release] };
    if (path.startsWith('traffic/')) throw Error('private');
    if (path.startsWith('actions/runs/')) return { total_count: 1, jobs: [
      { id: 161362884470, name: 'release', conclusion: 'failure', steps: [] },
    ] };
    return [];
  }, 100, { scheduled: true });
  assert.match(report.markdown, /Resumen semanal/);
  assert.match(report.markdown, /Fallos de Actions[\s\S]*52181536209/);
  assert.match(report.markdown, /Bloqueos de versiones[\s\S]*52181536209/);
  assert.deepEqual(calls.filter(s => s.startsWith('actions/runs?')),
    ['actions/runs?created=2026-12-21T08:00:00.000Z..2026-12-28T08:00:00.000Z']);
  assert.equal(calls.filter(s => s.startsWith('actions/runs/52181536209/attempts/2/jobs')).length, 1);
  assert.equal(calls.filter(s => s.startsWith('traffic/')).length, 2);
  assert.deepEqual(report.missing.sort(), ['Clonaciones', 'Dependabot (repositorio)', 'Duplicados (producción, main)', 'Visitas']);
  assert.doesNotMatch(report.markdown, /private|NaN/);
});

test('manual Monday and ordinary deadlines avoid weekly reads and preserve real release draft', async () => {
  for (const [time, scheduled] of [[monday, false], [now, true]]) {
    const calls = [];
    const { markdown } = await digest(time, path => {
      calls.push(path);
      if (path.startsWith('issues?')) return [{ ...draft, title: 'Prepare iCloud MCP 3.6.2 with local Notes and Photos search fixes' }];
      return pages(path, 1, 100);
    }, 100, { scheduled });
    assert.equal(calls.length, 4);
    assert.match(markdown, /#119/);
    assert.match(markdown, /Bloqueos de versiones[\s\S]*#119/);
    assert.doesNotMatch(markdown, /Prepare iCloud|Resumen semanal/);
  }
});

test('standalone Monday preserves daily report without installed metrics or traffic', async () => {
  const source = await readFile(new URL('./main.mjs', import.meta.url), 'base64');
  const standalone = await import('data:text/javascript;base64,' + source);
  const report = await standalone.digest(monday, pages, 2, { scheduled: true });
  assert.ok(report.missing.includes('métricas de Actions'));
  assert.match(report.markdown, /52221842699/);
  assert.match(report.markdown, /métricas no disponibles/);
  assert.doesNotMatch(report.markdown, /pasos de IA iniciados 0/);
});

test('confirmed watchdog dispatch is a recovery check, not a count of repaired issues', async () => {
  const run = { id: 52746674328, path: '.github/workflows/issue-triage.yml', event: 'workflow_dispatch',
    display_title: 'Check stalled work', head_branch: 'main', created_at: '2026-12-30T12:07:39Z', conclusion: 'success' };
  const report = await digest(new Date('2026-12-31T08:00:00Z'), path =>
    path.startsWith('actions/') ? { total_count: 1, workflow_runs: [run] } : []);
  assert.match(report.markdown, /Recuperaciones[\s\S]*52746674328.*comprobación correcta/);
  assert.doesNotMatch(report.markdown, /Check stalled work/);
});

for (const [end, start] of [
  ['2026-03-30T07:00:00Z', '2026-03-23T08:00:00Z'],
  ['2026-10-26T08:00:00Z', '2026-10-19T07:00:00Z'],
]) {
  test('weekly Madrid deadline across clock change ' + end, async () => {
    const calls = [];
    const read = path => {
      calls.push(decodeURIComponent(path));
      return pages(path, 1, 100);
    };
    await digest(new Date(end), read, 100, { scheduled: true });
    assert.ok(calls.includes('actions/runs?created=' + new Date(start).toISOString() + '..' + new Date(end).toISOString()));
    calls.length = 0;
    await digest(new Date(Date.parse(end) - 1), read, 100, { scheduled: true });
    assert.equal(calls.length, 4);
  });
}

test('unavailable release jobs cannot establish zero AI usage', async () => {
  const report = await digest(monday, path => {
    if (path.startsWith('actions/runs?')) return { total_count: 1, workflow_runs: [release] };
    throw Error('private');
  }, 100, { scheduled: true });
  assert.ok(report.missing.includes('métricas de Actions'));
  assert.match(report.markdown, /fallidas 1/);
  assert.doesNotMatch(report.markdown, /solo tablero 0|pasos de IA iniciados 0|private/);
});

test('empty steps on Claude job 162105221736 leave weekly AI activity unknown', async () => {
  const run = { id: 52405774335, path: '.github/workflows/claude-code-review.yml', event: 'pull_request_target',
    created_at: '2026-12-28T23:10:33Z', status: 'completed', conclusion: 'success', run_attempt: 1 };
  const jobQueries = [];
  const report = await digest(new Date('2027-01-04T08:00:00Z'), path => {
    if (path.endsWith('/jobs')) jobQueries.push(path);
    if (path === 'actions/runs/52405774335/attempts/1/jobs') return { total_count: 1, jobs: [
      { id: 162105221736, name: 'claude-review', conclusion: 'success', steps: [] },
    ] };
    if (path.startsWith('actions/runs?')) return { total_count: 1, workflow_runs: [run] };
    return [];
  }, 100, { scheduled: true });
  assert.deepEqual(jobQueries, ['actions/runs/52405774335/attempts/1/jobs']);
  assert.ok(report.missing.includes('métricas de Actions'));
  assert.match(report.markdown, /Resumen semanal[\s\S]*Actions \(datos incompletos\).*desglose de trabajos incompleto/);
  assert.doesNotMatch(report.markdown, /pasos de IA iniciados 0/);
});
