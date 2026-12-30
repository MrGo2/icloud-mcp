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
  if (current === 'Aparcado') return current;
  if (pull) return content.isDraft ? 'En curso' : 'En revisión';
  return ['En curso', 'En revisión'].includes(current) ? current : 'Pendiente';
}

export function changes(content, item, priority) {
  if (item?.isArchived) return {};
  const result = {};
  const status = desired(content, item?.status?.name);
  if (item?.status?.name !== status) result.status = status;
  if (priority && !item?.priority) result.priority = priority;
  return result;
}

const cards = `{
  pageInfo { hasNextPage endCursor }
  nodes {
    id isArchived project { id }
    status:fieldValueByName(name:"Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
    priority:fieldValueByName(name:"Prioridad") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
    content {
      __typename
      ... on Issue { id number state stateReason repository { nameWithOwner } }
      ... on PullRequest { id number state isDraft repository { nameWithOwner } }
    }
  }
}`;

function boardQuery(target) {
  const membership = 'projectItems(first:100, includeArchived:true, after:$cursor) ' + cards;
  return `query($login:String!, $number:Int!, $cursor:String${target ? ', $target:ID!' : ''}) {
    viewer { login databaseId }
    user(login:$login) { projectV2(number:$number) {
      id title closed public viewerCanUpdate
      fields(first:100) { nodes { ... on ProjectV2SingleSelectField { id name options { id name } } } }
      ${target ? '' : 'items(first:100, after:$cursor) ' + cards}
    } }
    ${target ? 'node(id:$target) { id ... on Issue { ' + membership + ' } ... on PullRequest { ' + membership + ' } }' : ''}
  }`;
}

async function snapshot(api, projectNumber, target) {
  const rows = new Map();
  let project, cursor;
  do {
    const data = await api.query(boardQuery(target), {
      login: owner, number: number(projectNumber), cursor, target
    });
    requireThat(data.viewer.login === owner && data.viewer.databaseId === ownerId, 'Wrong Projects identity');
    project = data.user?.projectV2;
    requireThat(project?.title === 'icloud-mcp' && project.public === false && project.closed === false &&
      project.viewerCanUpdate, 'Expected the private project with write access');
    if (target) requireThat(data.node?.id === target, 'Missing target');
    const items = target ? data.node.projectItems : project.items;
    for (const item of items.nodes) {
      if (target && item.project.id !== project.id) continue;
      if (target) requireThat(item.content?.id === target && item.content.repository.nameWithOwner === repo,
        'Unexpected project membership');
      if (item.content?.repository?.nameWithOwner !== repo) continue;
      requireThat(!rows.has(item.content.id), 'Duplicate card. Resolve before syncing.');
      rows.set(item.content.id, item);
    }
    const page = items.pageInfo;
    requireThat(!page.hasNextPage || (page.endCursor && page.endCursor !== cursor), 'Incomplete project page');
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
  trusted({ recovery: process.env.GITHUB_EVENT_NAME === 'schedule' });
  const payload = event();
  const result = await reconcile(client(process.env.PROJECTS_TOKEN), client(process.env.GH_TOKEN), {
    preview: false, projectNumber: process.env.PROJECT_NUMBER,
    incremental: process.env.MAINTAINER_BOARD_INCREMENTAL === 'true',
    target: payload.issue?.number ?? payload.pull_request?.number
  });
  report('Private board confirmed. Cards added ' + result.added + ', fields changed ' + result.changed + '.');
}

export async function reconcile(api, read, { projectNumber, incremental, target, preview = true }) {
  const single = incremental && target != null;
  const getTarget = () => read(path + '/issues/' + number(target));
  const open = single ? [await getTarget()] : await read.list(path + '/issues?state=open');
  if (target && !open.some(x => x.number === target)) open.push(await getTarget());
  const node = single ? open[0].node_id : undefined;
  if (single) requireThat(node && open[0].number === target, 'Unexpected issue');
  const project = await snapshot(api, projectNumber, node);
  const prioritiesById = new Map();
  const candidates = new Map([...project.rows].map(([id, row]) => [id, row.content]));
  for (const issue of open) {
    const id = issue.node_id;
    const label = issue.labels.find(l => /^priority:(low|normal|high|urgent)$/.test(l.name));
    const key = label?.name.slice('priority:'.length);
    if (label) prioritiesById.set(id, priorities[key]);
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
    const updates = changes(content, item, prioritiesById.get(id));
    if (!item) added++;
    changed += Object.keys(updates).length;
    if (preview) continue;
    let itemId = item?.id;
    if (!item) {
      const mutation = 'mutation($input:AddProjectV2ItemByIdInput!) {' +
        ' addProjectV2ItemById(input:$input) { item { id } } }';
      const result = await api.query(mutation, { input: { projectId: project.id, contentId: id } });
      itemId = result.addProjectV2ItemById.item.id;
    }
    for (const [field, value] of Object.entries(updates)) {
      await setField(api, project, itemId, project[field], value);
    }
    expected.set(id, { itemId, status: updates.status ?? item.status.name,
      priority: updates.priority ?? item?.priority?.name });
  }
  if (preview) return { added, changed };
  for (const wait of [0, 1500, 4000, 8000]) {
    if (wait) await delay(wait);
    const after = await snapshot(api, projectNumber, node);
    const ok = [...expected].every(([id, goal]) => {
      const row = after.rows.get(id);
      return row?.id === goal.itemId && row.status?.name === goal.status &&
        (!goal.priority || row.priority?.name === goal.priority);
    });
    if (ok) return { added, changed };
  }
  throw new Error('Pending board reconciliation. Read the current state before retrying.');
}
