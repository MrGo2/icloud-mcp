import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import {
  client, confirm, digest, event, isOwner, number, output, ownerId, path,
  publisher, repo, report, requireThat, serverRelease, sha, trusted
} from './github.mjs';
import { analysis, received, relay } from './handoff.mjs';

const types = ['bug', 'enhancement', 'documentation', 'question'];
const priorities = ['low', 'normal', 'high', 'urgent'];
const states = ['needs-info', 'investigate', 'duplicate', 'answered', 'private'];
const official = c => isOwner(c.user) && !c.performed_via_github_app;
const priorBot = c => c.user?.id === 41898282 && c.performed_via_github_app?.id === 15368;

export function conversation(issue, comments) {
  const author = issue.user?.id;
  if (issue.pull_request || issue.state !== 'open' || issue.locked || !author ||
      author === ownerId || issue.user.type !== 'User') return { skip: 'out of scope' };
  const last = comments.findLast(c => c.user?.id === author && c.user.type === 'User' &&
    !c.performed_via_github_app);
  const marker = '<!-- icloud-mcp:issue:' + number(issue.id) + ':' +
    (last ? number(last.id) : 'opened') + ' -->';
  const receipts = comments.filter(c => official(c) && c.body?.endsWith(marker));
  requireThat(receipts.length <= 1, 'Multiple owner receipts for this event');
  const start = last ? comments.indexOf(last) + 1 : 0;
  const handled = comments.slice(start).some(c => isOwner(c.user) || priorBot(c));
  // Include edits and new human responses. A queued task cannot reply to a stale conversation.
  const revision = digest([issue.id, issue.title, issue.body, comments.map(c =>
    [c.id, c.user?.id, c.body, c.updated_at])]);
  return { marker, revision, last: last?.id, receipt: receipts[0]?.id, handled };
}

export function currentAnalysis(state, revision) {
  return Boolean(!state.skip && !state.handled && !state.receipt && state.revision === revision);
}

// GitHub resolves closing keywords and manually linked PRs. Never let a model infer
// the relationship solely from text supplied by a reporter or a contributor.
export async function linkedPulls(api, n) {
  const result = await api.query('query($n:Int!){repository(owner:"MrGo2",name:"icloud-mcp"){' +
    'issue(number:$n){closedByPullRequestsReferences(first:10){nodes{number state repository{nameWithOwner}}}}}}',
  { n: number(n) });
  return result.repository.issue.closedByPullRequestsReferences.nodes
    .filter(p => p.repository.nameWithOwner === repo && p.state === 'OPEN').map(p => number(p.number));
}

async function thread(api, n) {
  const endpoint = path + '/issues/' + number(n);
  const [issue, comments] = await Promise.all([api(endpoint), api.list(endpoint + '/comments')]);
  requireThat(issue.number === number(n) && issue.comments === comments.length, 'Conversation changed during read');
  return { issue, comments, state: conversation(issue, comments) };
}

function history(text, tag) {
  // Resolve only actual short commit references. No branch names or paths from the reporter.
  const refs = [...new Set(text.match(/\b[0-9a-f]{7,40}\b/g) ?? [])].slice(0, 5);
  function git(...args) {
    return execFileSync('git', args, { stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' }).trim();
  }
  return refs.flatMap(ref => {
    try {
      const hash = git('rev-parse', '--verify', ref + '^{commit}');
      requireThat(sha.test(hash), 'Invalid commit');
      git('merge-base', '--is-ancestor', hash, 'HEAD');
      const tags = git('tag', '--contains', hash, '--sort=v:refname').split('\n')
        .filter(t => /^v\d+\.\d+\.\d+$/.test(t));
      return [{ hash, earliestTag: tags[0], inLatestRelease: tags.includes(tag) }];
    } catch { return []; }
  });
}

export async function prepareIssue() {
  trusted();
  const api = client(process.env.GH_TOKEN);
  const n = number(process.env.SUBJECT);
  const { issue, comments, state } = await thread(api, n);
  const preview = process.env.PREVIEW === 'true';
  if (state.skip || (!preview && (state.handled || state.receipt ||
      (event().comment && event().comment.id !== state.last)))) {
    report('Issue #' + n + ' ignored. Already handled, superseded or out of scope.');
    return;
  }
  const [latest, recent, openPulls] = await Promise.all([
    serverRelease(api), api(path + '/issues?state=all&per_page=100'), linkedPulls(api, n)
  ]);
  const context = {
    openPulls,
    number: n, title: issue.title, body: issue.body, labels: issue.labels.map(l => l.name),
    followUp: Boolean(state.last), latestRelease: latest.tag_name,
    mainVersion: JSON.parse(readFileSync('package.json', 'utf8')).version,
    commits: history([issue.title, issue.body, ...comments.filter(c => c.user?.id === issue.user.id)
      .map(c => c.body)].join('\n'), latest.tag_name),
    comments: comments.map(c => ({
      role: c.user?.id === issue.user.id ? 'reporter' : isOwner(c.user) ? 'maintainer' :
        priorBot(c) ? 'previous triage' : 'other', body: c.body
    })),
    related: recent.filter(i => i.number !== n && !i.pull_request)
      .map(i => ({ number: i.number, title: i.title, state: i.state }))
  };
  const text = JSON.stringify(context);
  requireThat(text.length <= 70000, 'Long thread requires manual review');
  writeFileSync('issue-context.json', text, { flag: 'wx' });
  output('revision', state.revision);
  report('Issue #' + n + (state.last ? ' reporter follow-up' : ' opening') +
    (state.handled ? ' (already answered)' : '') + '. Confirmed historical commits ' + context.commits.length + '.');
}

export function plainText(value, maxLength = 1000) {
  requireThat(typeof value === 'string' && value.trim().length >= 15 && value.length <= maxLength &&
    !/[@<>\[\]#\\\x00-\x09\x0b-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2060-\u206f]|:\/\/|www\.|(?:^|\n)\s*\/|\b(?:github_pat_|gh[pousr]_|sk-|AKIA)|\b[A-Za-z0-9_=-]{32,}|\b\d{7,}\b|\/Users\/|\/home\//iu.test(value),
  'Unsafe or incomplete response. Review privately.');
  return value.trim();
}

export function decision(data, followUp) {
  requireThat(types.includes(data.type) && priorities.includes(data.priority) && states.includes(data.status),
    'Unexpected triage response');
  if (data.status === 'private') return { ...data, body: '' };
  if (data.status === 'needs-info') {
    requireThat(!followUp && data.type === 'bug', 'Follow-up questions require manual review');
  }
  requireThat((data.status === 'duplicate') === (data.duplicate > 0) &&
    Number.isSafeInteger(data.duplicate) && data.duplicate >= 0, 'Duplicate reference mismatch');
  const body = plainText(data.body);
  if (followUp) requireThat(!/[?¿？]/u.test(body), 'Do not repeat questions to the reporter');
  return { ...data, body };
}

export function labelChanges(labels, proposed, followUp) {
  const add = [];
  if (!labels.some(x => types.includes(x))) add.push(proposed.type);
  if (!labels.some(x => x.startsWith('priority:'))) add.push('priority:' + proposed.priority);
  if (['duplicate', 'needs-info'].includes(proposed.status) && !labels.includes(proposed.status)) add.push(proposed.status);
  const remove = followUp && proposed.status !== 'needs-info' && labels.includes('needs-info');
  return { add, remove };
}

export async function validateIssue() {
  const n = number(process.env.SUBJECT);
  const api = client(process.env.GH_TOKEN);
  const { state, issue } = await thread(api, n);
  if (state.revision !== process.env.REVISION || (process.env.PREVIEW !== 'true' &&
      !currentAnalysis(state, process.env.REVISION))) {
    return report('Issue #' + n + ' changed during analysis. Discarded the stale answer.');
  }
  const data = decision(analysis(), !!state.last);
  const changes = labelChanges(issue.labels.map(l => l.name), data, Boolean(state.last));
  report('Issue #' + n + ' · ' + data.type + ' · ' + data.status +
    (changes.remove ? ' · needs-info can be removed' : '') + '.');
  if (data.status === 'private' || process.env.PREVIEW === 'true') return;
  relay('issue', data);
  output('ready', 'true');
  if (data.type === 'bug' && data.status === 'investigate' && !(await linkedPulls(api, n)).length) {
    output('candidate', 'true');
  }
}

export async function publishIssue() {
  const api = await publisher();
  const n = number(process.env.SUBJECT);
  const endpoint = path + '/issues/' + n;
  const current = () => thread(api, n);
  const { issue, state } = await current();
  if (!currentAnalysis(state, process.env.REVISION)) {
    report('Issue #' + n + ' has changed or already has a reply. No comment added.');
    return;
  }
  const data = decision(received('issue'), Boolean(state.last));
  requireThat(data.status !== 'private', 'Review privately');
  let body = data.body;
  if (data.duplicate) {
    const original = await api(path + '/issues/' + number(data.duplicate));
    requireThat(!original.pull_request && original.number < n, 'Invalid original issue');
    body += '\n\nhttps://github.com/' + repo + '/issues/' + data.duplicate;
  }
  const { add, remove } = labelChanges(issue.labels.map(l => l.name), data, Boolean(state.last));
  const labels = async () => (await api(endpoint)).labels.map(l => l.name);
  if (add.length) await confirm(() => api(endpoint + '/labels', 'POST', { labels: add }),
    labels, result => add.every(l => result.includes(l)));
  if (remove) await confirm(() => api(endpoint + '/labels/needs-info', 'DELETE'),
    labels, result => !result.includes('needs-info'));
  const check = (await current()).state;
  if (!currentAnalysis(check, state.revision)) return report('Issue #' + n + ' changed before publication. No reply sent.');
  const full = body + '\n\n' + state.marker;
  const after = await confirm(() => api(endpoint + '/comments', 'POST', { body: full }),
    current, result => result.comments.some(c => official(c) && c.body === full));
  const receipt = after.comments.find(c => official(c) && c.body === full);
  if (after.state.receipt === receipt.id && after.comments.at(-1)?.id === receipt.id &&
      conversation(after.issue, after.comments.slice(0, -1)).revision === state.revision) {
    output('answered_revision', after.state.revision);
  }
  report('Confirmed https://github.com/' + repo + '/issues/' + n + '#issuecomment-' + number(receipt.id));
}
