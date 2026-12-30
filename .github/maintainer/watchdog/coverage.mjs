import { execFileSync } from 'node:child_process';
import { failures } from './main.mjs';

const slot = 15 * 60_000;
const known = new Set([...failures, 'active', 'recent', 'cooldown', 'disabled', 'idle', 'requested']);

export function coverage(rows, start, end) {
  const slots = new Set();
  const statuses = {};
  let failed = 0;
  let degraded = 0;
  for (const row of rows) {
    if (!row) continue;
    const { __REALTIME_TIMESTAMP, MESSAGE } = JSON.parse(row);
    const time = Number(__REALTIME_TIMESTAMP) / 1000;
    if (!Number.isFinite(time) || time < start || time >= end || typeof MESSAGE !== 'string') continue;
    let result;
    if (MESSAGE === 'watchdog: state error') result = { status: 'state-error' };
    else {
      try { result = JSON.parse(MESSAGE); } catch { continue; }
    }
    if (!known.has(result?.status)) continue;
    slots.add(Math.floor(time / slot));
    statuses[result.status] = (statuses[result.status] || 0) + 1;
    if (failures.includes(result.status)) failed++;
    if (result.activity === 'unknown') degraded++;
  }
  const expected = (end - start) / slot;
  return { expected, observed: slots.size, missing: expected - slots.size, failures: failed, degraded, statuses };
}

if (import.meta.main) {
  const end = Math.floor(Date.now() / slot) * slot;
  const start = end - 7 * 86400000;
  const rows = execFileSync('journalctl', ['--user', '-u', 'icloud-watchdog.service', '--no-pager',
    '--since=@' + start / 1000, '--output=json', '--output-fields=MESSAGE'], {
    encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  });
  console.log(JSON.stringify({ from: new Date(start), until: new Date(end), ...coverage(rows.split('\n'), start, end) }));
}
