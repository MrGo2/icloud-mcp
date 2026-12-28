import { appendFileSync, readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';

export const repo = 'MrGo2/icloud-mcp';
export const owner = 'MrGo2';
export const ownerId = 145497268;
export const repoId = 1133758283;
export const main = 'refs/heads/main';
export const path = '/repos/' + repo;
export const sha = /^[a-f0-9]{40}$/;
export const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');

export function requireThat(condition, reason) {
  if (!condition) throw new Error(reason);
}

export function number(value) {
  const n = Number(value);
  requireThat(Number.isSafeInteger(n) && n > 0 && String(n) === String(value), 'Invalid identifier');
  return n;
}

export function event() {
  return JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
}

export function output(name, value) {
  const text = String(value);
  requireThat(/^[a-z_]+$/.test(name) && !/[\r\n]/.test(text), 'Invalid workflow output');
  appendFileSync(process.env.GITHUB_OUTPUT, name + '=' + text + '\n');
}

export function report(message) {
  // Call with fixed messages and validated IDs only. Job summaries are public.
  console.log(message);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, message + '\n\n');
}

export const isOwner = user => user?.id === ownerId && user.login === owner && user.type === 'User';

export async function serverRelease(api) {
  const versions = (await api.list(path + '/releases')).filter(release =>
    !release.draft && !release.prerelease && /^v\d+\.\d+\.\d+$/.test(release.tag_name));
  requireThat(versions.length, 'No published server version');
  return versions.sort((a, b) => b.tag_name.localeCompare(a.tag_name, 'en', { numeric: true }))[0];
}

export async function privateLab(api) {
  const id = number(process.env.PRIVATE_LAB_ID);
  const lab = await api('/repositories/' + id);
  requireThat(lab.id === id && isOwner(lab.owner) && lab.private && !lab.fork && lab.permissions.push,
    'Unexpected private repository');
  return '/repos/' + lab.full_name;
}

export function trusted({ release = false, readme = false, recovery = false } = {}) {
  const env = process.env;
  requireThat(env.GITHUB_ACTIONS === 'true' && env.GITHUB_REPOSITORY === repo &&
    env.GITHUB_REPOSITORY_ID === String(repoId) && sha.test(env.GITHUB_SHA), 'Unexpected repository');
  const manual = env.GITHUB_EVENT_NAME === 'workflow_dispatch';
  const workflow = name => env.GITHUB_WORKFLOW_REF === repo + '/.github/workflows/' + name + '.yml@' + main;
  if (recovery) {
    requireThat(env.GITHUB_REF === main && workflow('issue-triage') &&
      (manual || env.GITHUB_EVENT_NAME === 'schedule'), 'Expected the maintenance workflow on main');
    if (!manual) return;
  }
  // The repository token can request a fresh assessment, never an owner command.
  if (manual && !release && !readme && !recovery && env.GITHUB_ACTOR_ID === '41898282') {
    const inputs = event().inputs;
    requireThat(env.GITHUB_ACTOR === 'github-actions[bot]' && env.GITHUB_TRIGGERING_ACTOR === env.GITHUB_ACTOR &&
      env.GITHUB_REF === main && inputs?.mode === 'recover' && /^[a-f0-9]{32}$/.test(inputs.recovery_key) &&
      ((workflow('issue-triage') && number(inputs.issue) === number(env.SUBJECT)) ||
       (workflow('claude-code-review') && number(inputs.pull) === number(env.SUBJECT))), 'Invalid recovery dispatch');
    return;
  }
  if (manual || release || readme) requireThat(env.GITHUB_ACTOR_ID === String(ownerId) &&
    env.GITHUB_TRIGGERING_ACTOR === owner, 'Owner access required');
  if (readme) {
    requireThat(!release && env.GITHUB_EVENT_NAME === 'push' && env.GITHUB_REF === main &&
      env.GITHUB_WORKFLOW_REF === repo + '/.github/workflows/ci.yml@' + main &&
      event().after === env.GITHUB_SHA, 'Expected a main push in CI');
  } else if (release) {
    requireThat(env.GITHUB_EVENT_NAME === 'push' && /^refs\/tags\/v\d+\.\d+\.\d+$/.test(env.GITHUB_REF),
      'Expected a version tag');
  } else {
    requireThat(env.GITHUB_REF === main &&
      ['issues', 'issue_comment', 'pull_request_target', 'workflow_dispatch'].includes(env.GITHUB_EVENT_NAME),
    'Maintenance runs on main only');
  }
}

// A GET can be replayed after a transient failure. For writes, confirm() only reads back.
export async function retryRead(read, pause = delay) {
  for (let attempt = 0; ; attempt++) {
    try { return await read(); } catch (error) {
      const transient = [408, 429, 500, 502, 503, 504].includes(error.status) ||
        error.name === 'TimeoutError' || (error instanceof TypeError && error.message === 'fetch failed');
      if (!transient || attempt >= 2 || error.retryAfter > 30) throw error;
      await pause(Math.max(error.retryAfter || 0, 2 ** attempt) * 1000);
    }
  }
}

export function client(token) {
  requireThat(token, 'Authorization unavailable. Check the protected environment and expiry.');
  async function api(endpoint, method = 'GET', body) {
    const send = () => request(endpoint, method, body);
    return method === 'GET' ? retryRead(send) : send();
  }
  async function request(endpoint, method, body) {
    const url = new URL(endpoint, 'https://api.github.com');
    requireThat(url.origin === 'https://api.github.com' || url.origin === 'https://uploads.github.com',
      'Unexpected API host');
    const write = method !== 'GET';
    const file = Buffer.isBuffer(body);
    const response = await fetch(url, {
      method, redirect: 'error', signal: AbortSignal.timeout(file ? 90000 : 30000),
      headers: {
        Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json',
        'Content-Type': file ? 'application/octet-stream' : 'application/json',
        'User-Agent': 'icloud-mcp-maintainer'
      },
      body: write && body !== undefined ? (file ? body : JSON.stringify(body)) : undefined
    });
    if (!response.ok) {
      // Avoid copying API inputs, private repository names or response bodies into public logs.
      throw Object.assign(new Error('GitHub API ' + method + ' returned HTTP ' + response.status),
        { status: response.status, retryAfter: Number(response.headers.get('retry-after')) });
    }
    const expiry = response.headers.get('github-authentication-token-expiration');
    if (expiry && Date.parse(expiry) < Date.now() + 14 * 86400000 && !api.warned) {
      console.log('::warning::Renew the protected environment credential within 14 days.');
      api.warned = true;
    }
    return response.status === 204 || response.headers.get('content-length') === '0' ? null : response.json();
  }
  api.query = async (query, variables = {}) => {
    const result = await api('/graphql', 'POST', { query, variables });
    requireThat(result.data && !result.errors?.length, 'Incomplete GitHub GraphQL response');
    return result.data;
  };
  api.list = async (endpoint, key) => {
    const all = [];
    for (let page = 1; page <= 30; page++) {
      const data = await api(endpoint + (endpoint.includes('?') ? '&' : '?') + 'per_page=100&page=' + page);
      const batch = key ? data[key] : data;
      requireThat(Array.isArray(batch), 'Unexpected API page');
      all.push(...batch);
      if (batch.length < 100) return all;
    }
    throw new Error('Review the oversized result manually');
  };
  return api;
}

export async function publisher(options) {
  trusted(options);
  const api = client(process.env.MAINTAINER_TOKEN);
  requireThat(isOwner(await api('/user')), 'Publishing identity does not match the repository owner');
  return api;
}

// A timeout after sending a request is ambiguous. Read back the result, never resend here.
export async function confirm(write, read, matches) {
  let failure;
  try {
    await write();
  } catch (error) {
    failure = error;
  }
  for (const wait of [0, 1000, 3000, 6000]) {
    if (wait) await delay(wait);
    const result = await read();
    if (matches(result)) return result;
  }
  throw failure ?? new Error('Write not confirmed. Reconcile remote state before retrying.');
}

export function recoverable(commit, base, tree) {
  return isOwner(commit.author) && commit.commit.tree.sha === tree &&
    commit.parents.length === 1 && commit.parents[0].sha === base;
}

// Both proposal types create a new branch. A retry can recover the exact tree but never replace a ref.
export async function propose(api, { base, head, updates, fresh, message, draft, title, body }) {
  const existing = () => api.list(path + '/pulls?state=all&head=' + owner + ':' + head);
  if ((await existing()).length) return report('An earlier proposal exists. No duplicate PR.');
  await fresh();
  const parent = await api(path + '/git/commits/' + base);
  const tree = await api(path + '/git/trees', 'POST', {
    base_tree: parent.tree.sha,
    tree: [...updates].map(([file, content]) => ({ path: file, mode: '100644', type: 'blob', content }))
  });
  const ref = async () => {
    try { return await api(path + '/git/ref/heads/' + head); }
    catch (e) { if (e.status !== 404) throw e; return null; }
  };
  let branch = await ref();
  if (!branch) {
    const commit = await api(path + '/git/commits', 'POST', {
      message, tree: tree.sha, parents: [base]
    });
    branch = await confirm(() => api(path + '/git/refs', 'POST',
      { ref: 'refs/heads/' + head, sha: commit.sha }), ref, value => value?.object.sha === commit.sha);
  }
  const stored = await api(path + '/commits/' + branch.object.sha);
  requireThat(recoverable(stored, base, tree.sha), 'Existing branch differs. Do not overwrite.');
  await fresh();
  const results = await confirm(() => api(path + '/pulls', 'POST', {
    base: 'main', head, draft, title, body: typeof body === 'function' ? body(stored.sha) : body
  }), existing, list => list.length === 1 && isOwner(list[0].user) &&
    list[0].base.ref === 'main' && list[0].head.sha === stored.sha);
  report('Verified ' + (draft ? 'draft ' : '') + 'PR #' + number(results[0].number) + '.');
}
