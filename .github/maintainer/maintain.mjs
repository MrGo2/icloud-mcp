import {
  client, confirm, isOwner, number, path, publisher, repoId, report, requireThat, trusted
} from './github.mjs';
import { sync } from './board.mjs';
import { prepareIssue, publishIssue, validateIssue } from './issues.mjs';
import { preparePull, evaluatePull, publishPull } from './pulls.mjs';
import { draft, inspectFix, prepareFix, reproduce } from './fix.mjs';
import { auditRelease, stage, waitForApproval, bundle, publishRelease } from './release.mjs';

async function identity() {
  const api = await publisher();
  const labId = number(process.env.PRIVATE_LAB_ID);
  const [source, lab] = await Promise.all([api(path), api('/repositories/' + labId)]);
  requireThat(source.id === repoId && source.permissions.push && lab.id === labId &&
    isOwner(lab.owner) && lab.private && !lab.fork && lab.permissions.push, 'Unexpected identity or repository');
  const endpoint = '/repos/' + lab.full_name + '/issues';
  const marker = '<!-- icloud-mcp:cloud-publisher:v1 -->';
  const matches = data => data.filter(x => isOwner(x.user) && !x.performed_via_github_app &&
    x.body?.endsWith(marker));
  const read = async () => {
    const issues = matches(await api.list(endpoint + '?state=all&creator=MrGo2'));
    requireThat(issues.length <= 1, 'Duplicate identity test');
    return issues[0];
  };
  const issue = await read() || await confirm(() => api(endpoint, 'POST', {
    title: 'Cloud publisher verification', body: 'Private identity and receipt check.\n\n' + marker
  }), read, Boolean);
  const url = endpoint + '/' + number(issue.number);
  const list = async () => matches(await api.list(url + '/comments'));
  const replies = await list();
  if (replies.length === 0) {
    await confirm(() => api(url + '/comments', 'POST', {
      body: 'Publication confirmed from the protected GitHub environment.\n\n' + marker
    }), list, entries => entries.length === 1);
  }
  if (issue.state !== 'closed') {
    await confirm(() => api(url, 'PATCH', { state: 'closed', state_reason: 'completed' }), read,
      item => item?.state === 'closed');
  }
  requireThat((await list()).length === 1, 'Expected one private reply');
  report('Owner identity confirmed in the private lab. ' +
    (replies.length ? 'Existing receipt recovered.' : 'One reply recorded.'));
}

async function audit() {
  trusted();
  const tag = (await client(process.env.GH_TOKEN)(path + '/releases/latest')).tag_name;
  await auditRelease(tag);
}

const commands = new Map(Object.entries({
  identity, sync, prepareIssue, validateIssue, publishIssue, preparePull, evaluatePull, publishPull,
  prepareFix, inspectFix, reproduce, draft, audit, stage, waitForApproval, bundle, publishRelease
}));
const command = commands.get(process.argv[2]);
requireThat(command, 'Unknown maintenance operation');
await command();
