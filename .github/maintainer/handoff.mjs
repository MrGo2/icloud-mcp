// Read the action's local record. Putting free-form output in a step's environment
// exposes it in the public runner log before validation. Only sealed records cross jobs.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { number, output, requireThat } from './github.mjs';

export function analysis() {
  const file = join(process.env.RUNNER_TEMP, 'claude-execution-output.json');
  requireThat(process.env.ANALYSIS_FILE === file, 'Claude execution record unavailable');
  let messages;
  try { messages = JSON.parse(readFileSync(file, 'utf8')); }
  catch { throw new Error('Unreadable Claude record'); }
  const last = messages.findLast(item => item.type === 'result');
  requireThat(last?.subtype === 'success' && !last.is_error && last.structured_output,
    'Claude returned no usable decision');
  return last.structured_output;
}

function context(kind) {
  const key = Buffer.from(process.env.HANDOFF_KEY || '', 'base64');
  requireThat(key.length === 32, 'No transport key. Check configuration.');
  const aad = Buffer.from(JSON.stringify([kind, process.env.GITHUB_REPOSITORY_ID,
    process.env.GITHUB_RUN_ID, process.env.GITHUB_SHA, number(process.env.SUBJECT)]));
  return { key, aad };
}

export function relay(kind, value) {
  const { key, aad } = context(kind);
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aad);
  const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  requireThat(data.length < 50000, 'Oversized decision');
  output('payload', Buffer.concat([nonce, cipher.getAuthTag(), data]).toString('base64'));
}

export function received(kind) {
  const { key, aad } = context(kind);
  const bytes = Buffer.from(process.env.PAYLOAD || '', 'base64');
  requireThat(bytes.length > 28, 'Protected decision unavailable');
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  decipher.setAAD(aad);
  decipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8'));
}
