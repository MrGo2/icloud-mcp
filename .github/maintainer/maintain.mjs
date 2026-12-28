import {
  client, confirm, isOwner, number, path, privateLab, publisher, repoId, report, requireThat, serverRelease, trusted
} from './github.mjs';
import { publishReadme } from './readme.mjs';
import { sync } from './board.mjs';
import { collectReports, recover } from './recovery.mjs';
import { prepareIssue, publishIssue, validateIssue } from './issues.mjs';
import { preparePull, evaluatePull, publishPull } from './pulls.mjs';
import { draft, inspectFix, prepareFix, reproduce, unpackFix } from './fix.mjs';
import { auditRelease, stage, waitForApproval, bundle, publishRelease } from './release.mjs';

async function identity() {
  const api = await publisher();
  const source = await api(path);
  requireThat(source.id === repoId && source.permissions.push, 'Unexpected publishing repository');
  const endpoint = await privateLab(api) + '/issues';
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

async function releaseIdentity() {
  const api = await publisher({ release: true });
  const source = await api(path);
  requireThat(source.id === repoId && source.permissions.push, 'Missing owner release access');
  report('Release identity confirmed.');
}

async function audit() {
  trusted();
  const tag = (await serverRelease(client(process.env.GH_TOKEN))).tag_name;
  await auditRelease(tag);
}

const commands = new Map(Object.entries({
  identity, sync, collectReports, recover, publishReadme, prepareIssue, validateIssue, publishIssue, preparePull, evaluatePull, publishPull,
  prepareFix, inspectFix, unpackFix, reproduce, draft, audit, releaseIdentity, stage, waitForApproval, bundle, publishRelease
}));
const command = commands.get(process.argv[2]);
requireThat(command, 'Unknown maintenance operation');
await command();
