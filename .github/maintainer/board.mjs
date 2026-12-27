import { setTimeout as delay } from 'node:timers/promises';
import { client, event, number, owner, ownerId, path, repo, report, requireThat, trusted } from './github.mjs';

const priorities = { low: 'Baja', normal: 'Normal', high: 'Alta', urgent: 'Urgente' };

export function desired(content, current) {
  const pull = content.__typename === 'PullRequest';
  if (content.state === 'MERGED') return 'Hecho';
  if (content.state === 'CLOSED') {
    return pull || content.stateReason === 'NOT_PLANNED' || content.stateReason === 'DUPLICATE'
      ? 'Aparcado' : 'Hecho';
  }
  requireThat(content.state === 'OPEN', 'Unknown item state');
  if (pull) return content.isDraft ? 'En curso' : 'En revisión';
  return ['En curso', 'En revisión', 'Aparcado'].includes(current) ? current : 'Pendiente';
}

const boardQuery = 'query($login:String!, $number:Int!, $cursor:String) {' +
  ' viewer { login databaseId } user(login:$login) { projectV2(number:$number) {' +
  ' id title closed public viewerCanUpdate fields(first:100) { nodes {' +
  ' ... on ProjectV2SingleSelectField { id name options { id name } } } }' +
  ' items(first:100, after:$cursor) { pageInfo { hasNextPage endCursor } nodes {' +
  ' id isArchived status:fieldValueByName(name:"Status") {' +
  ' ... on ProjectV2ItemFieldSingleSelectValue { name } }' +
  ' priority:fieldValueByName(name:"Prioridad") { ... on ProjectV2ItemFieldSingleSelectValue { name } }' +
  ' content { __typename ... on Issue { id number state stateReason repository { nameWithOwner } }' +
  ' ... on PullRequest { id number state isDraft repository { nameWithOwner } } } } } } } }';

async function snapshot(api) {
  const rows = new Map();
  let project, cursor;
  do {
    const data = await api.query(boardQuery, {
      login: owner, number: number(process.env.PROJECT_NUMBER), cursor
    });
    requireThat(data.viewer.login === owner && data.viewer.databaseId === ownerId, 'Wrong Projects identity');
    project = data.user?.projectV2;
    requireThat(project?.title === 'icloud-mcp' && !project.public && !project.closed &&
      project.viewerCanUpdate, 'Expected the private project with write access');
    for (const item of project.items.nodes) {
      if (item.content?.repository?.nameWithOwner !== repo) continue;
      requireThat(!rows.has(item.content.id), 'Duplicate card. Resolve before syncing.');
      rows.set(item.content.id, item);
    }
    const page = project.items.pageInfo;
    cursor = page.hasNextPage && page.endCursor;
  } while (cursor);
  const fields = project.fields.nodes;
  function field(name, options) {
    const f = fields.find(f => f.name === name);
    requireThat(f && options.every(label => f.options.some(o => o.name === label)),
      'Unexpected project fields or options');
    return { id: f.id, options: new Map(f.options.map(o => [o.name, o.id])) };
  }
  return {
    id: project.id, rows,
    status: field('Status', ['Pendiente', 'En revisión', 'Hecho', 'Aparcado', 'En curso']),
    priority: field('Prioridad', Object.values(priorities))
  };
}

async function setField(api, project, item, field, value) {
  const mutation = 'mutation($input:UpdateProjectV2ItemFieldValueInput!) {' +
    ' updateProjectV2ItemFieldValue(input:$input) { projectV2Item { id } } }';
  const data = await api.query(mutation, { input: {
    projectId: project.id, itemId: item, fieldId: field.id,
    value: { singleSelectOptionId: field.options.get(value) }
  } });
  requireThat(data.updateProjectV2ItemFieldValue.projectV2Item.id === item, 'Wrong project item updated');
}

export async function sync() {
  trusted();
  const api = client(process.env.PROJECTS_TOKEN);
  const read = client(process.env.GH_TOKEN);
  const project = await snapshot(api);
  // A full pass also catches events coalesced by the Actions concurrency group.
  const open = await read.list(path + '/issues?state=open');
  const target = event().issue?.number ?? event().pull_request?.number;
  if (target && !open.some(x => x.number === target)) open.push(await read(path + '/issues/' + number(target)));
  const prioritiesById = new Map();
  const candidates = new Map([...project.rows].map(([id, row]) => [id, row.content]));
  for (const issue of open) {
    const id = issue.node_id;
    const label = issue.labels.find(l => l.name.startsWith('priority:'));
    if (label) prioritiesById.set(id, priorities[label.name.slice('priority:'.length)]);
    if (!candidates.has(id)) {
      let content;
      if (issue.pull_request) {
        const pr = await read(path + '/pulls/' + number(issue.number));
        content = { __typename: 'PullRequest', state: pr.merged ? 'MERGED' : pr.state.toUpperCase(),
          isDraft: pr.draft };
      } else {
        content = { __typename: 'Issue', state: issue.state.toUpperCase(),
          stateReason: issue.state_reason?.toUpperCase() };
      }
      candidates.set(id, content);
    }
  }
  const expected = new Map();
  let added = 0, changed = 0;
  for (const [id, content] of candidates) {
    const item = project.rows.get(id);
    if (item?.isArchived) continue;
    const status = desired(content, item?.status?.name);
    const priority = item?.priority?.name || prioritiesById.get(id);
    let itemId = item?.id;
    if (!item) {
      const mutation = 'mutation($input:AddProjectV2ItemByIdInput!) {' +
        ' addProjectV2ItemById(input:$input) { item { id } } }';
      const result = await api.query(mutation, { input: { projectId: project.id, contentId: id } });
      itemId = result.addProjectV2ItemById.item.id;
      added++;
    }
    if (item?.status?.name !== status) {
      await setField(api, project, itemId, project.status, status);
      changed++;
    }
    if (priority && !item?.priority) {
      await setField(api, project, itemId, project.priority, priority);
      changed++;
    }
    expected.set(id, { itemId, status, priority });
  }
  for (const wait of [0, 1500, 4000, 8000]) {
    if (wait) await delay(wait);
    const after = await snapshot(api);
    const ok = [...expected].every(([id, goal]) => {
      const row = after.rows.get(id);
      return row?.id === goal.itemId && row.status?.name === goal.status &&
        (!goal.priority || row.priority?.name === goal.priority);
    });
    if (ok) {
      report('Private board confirmed. Cards added ' + added + ', fields changed ' + changed + '.');
      return;
    }
  }
  throw new Error('Pending board reconciliation. Read the current state before retrying.');
}
