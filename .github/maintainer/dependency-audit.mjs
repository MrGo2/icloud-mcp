import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';

export function checkReport(report, manager) {
  const metadata = report?.metadata;
  const counts = metadata?.vulnerabilities;
  const dependencies = manager === 'npm' ? metadata?.dependencies?.prod : metadata?.dependencies;
  const levels = ['info', 'low', 'moderate', 'high', 'critical'];
  if (report?.error || !Number.isSafeInteger(dependencies) || dependencies < 1 ||
      !levels.every(level => Number.isSafeInteger(counts?.[level]) && counts[level] >= 0)) {
    throw new Error('Missing or invalid production audit results');
  }
  if (counts.high || counts.critical) throw new Error('High or critical production advisories');
  if (counts.moderate) console.warn('::warning::Moderate production advisories: ' + counts.moderate);
}

if (import.meta.main) {
  const daybook = process.argv[2] === 'daybook';
  const manager = daybook ? 'npm' : 'pnpm';
  const lock = daybook ? 'package-lock.json' : 'pnpm-lock.yaml';
  if (!existsSync(lock)) throw new Error('Missing ' + lock);
  const args = ['audit', daybook ? '--omit=dev' : '--prod', '--audit-level=high', '--json'];
  let output;
  try {
    output = execFileSync(manager, args, { encoding: 'utf8' });
  } catch (error) {
    console.error(error.stdout);
    throw error;
  }
  console.log(output);
  checkReport(JSON.parse(output), manager);
}
