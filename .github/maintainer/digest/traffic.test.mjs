// Explicit, read-only integration test. Keep private repository traffic out of fixtures and logs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { trafficTrend } from './main.mjs';

for (const key of ['views', 'clones']) {
  test('real first week and previous week · ' + key, { skip: process.env.DIGEST_LIVE !== '1' }, () => {
    const data = execFileSync('gh', ['api', '--hostname', 'github.com', '--method', 'GET',
      'repos/MrGo2/icloud-mcp/traffic/' + key + '?per=day'], { stdio: ['ignore', 'pipe', 'ignore'] });
    const rows = JSON.parse(data)[key].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
    assert.equal(rows.length, 14);
    const end = new Date(Date.parse(rows.at(-1).timestamp) + 86400000);
    const sum = week => week.reduce((total, row) => total + row.count, 0);
    const previous = sum(rows.slice(0, 7));
    const current = sum(rows.slice(7));
    assert.ok(trafficTrend(rows.slice(7), end) === current + ' · sin semana anterior completa');
    assert.ok(trafficTrend(rows, end) === current + ' · semana anterior ' + previous +
      ' · variación ' + (current > previous ? '+' : '') + (current - previous));
    assert.throws(() => trafficTrend(rows.slice(0, -1), end));
  });
}
