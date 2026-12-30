import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as board from './board.mjs';

const workflow = name => readFileSync(new URL('../workflows/' + name + '.yml', import.meta.url), 'utf8');
const draft = { __typename: 'PullRequest', number: 119, state: 'OPEN', isDraft: true };
const issue = { __typename: 'Issue', number: 98, state: 'OPEN' };

test('draft #119, parked work and discarded issue #42', () => {
  assert.equal(board.desired(draft), 'En curso');
  assert.equal(board.desired(draft, 'Aparcado'), 'Aparcado');
  assert.equal(board.desired(issue, 'Aparcado'), 'Aparcado');
  assert.equal(board.desired({ ...issue, number: 42, state: 'CLOSED', stateReason: 'NOT_PLANNED' }), 'Aparcado');
});

test('manual priority survives #98 priority:low and archived items are untouched', () => {
  assert.deepEqual(board.changes(issue, { priority: { name: 'Alta' } }, 'Baja'), { status: 'Pendiente' });
  assert.deepEqual(board.changes(issue, { isArchived: true }, 'Baja'), {});
  assert.deepEqual(board.changes(issue, undefined, 'Baja'), { status: 'Pendiente', priority: 'Baja' });
});

test('only incremental board skips synchronize, daily schedule still does full sync', () => {
  const review = workflow('claude-code-review');
  assert.match(review.split('  board:\n')[1], /MAINTAINER_BOARD_INCREMENTAL != 'true' \|\| github.event.action != 'synchronize'/);
  assert.match(review, /types: \[opened, synchronize,/);
  const triage = workflow('issue-triage');
  assert.match(triage, /cron: '27 3 \* \* \*'/);
  assert.match(triage.split('  board:\n')[1].split('  lab-reports:')[0], /github.event.schedule == '27 3 \* \* \*'/);
});

test('full reconciliation recovers missing #98 after an incremental #119 event', async () => {
  const issues = [
    { number: 98, node_id: 'I_kwDOQ5PHS88AAAABrM8BcA', labels: [{ name: 'priority:low' }], state: 'open' },
    { number: 119, node_id: 'PR_kwDOQ5PHS88AAAABbB93BQ', labels: [], pull_request: {} }
  ];
  const read = endpoint => {
    assert.equal(endpoint, '/repos/MrGo2/icloud-mcp/issues/119');
    return issues[1];
  };
  let lists = 0;
  read.list = () => { lists++; return issues; };
  const pageInfo = { hasNextPage: false };
  const fields = Object.entries({
    Status: ['Pendiente', 'En revisión', 'Hecho', 'Aparcado', 'En curso'],
    Prioridad: ['Baja', 'Normal', 'Alta', 'Urgente']
  }).map(([name, labels]) => ({ name, id: name, options: labels.map(name => ({ name, id: name })) }));
  const project = { id: 'icloud-mcp', title: 'icloud-mcp', closed: false, public: false,
    viewerCanUpdate: true, fields: { nodes: fields } };
  const nodes = [{ project: { id: project.id }, id: '119', status: { name: 'En curso' },
    content: { ...draft, id: issues[1].node_id, repository: { nameWithOwner: 'MrGo2/icloud-mcp' } } }];
  const api = { query(query, variables) {
    assert.match(query, /^query/);
    const data = { viewer: { login: 'MrGo2', databaseId: 145497268 }, user: { projectV2: project } };
    if (variables.target) {
      assert.equal(variables.target, issues[1].node_id);
      assert.match(query, /projectItems\(first:100, includeArchived:true/);
      assert.doesNotMatch(query, /\bitems\(/);
      data.node = { id: variables.target, projectItems: { pageInfo, nodes } };
    } else project.items = { pageInfo, nodes };
    return data;
  } };
  const options = { projectNumber: 7, preview: true, incremental: true };
  assert.deepEqual(await board.reconcile(api, read, { ...options, target: 119 }), { added: 0, changed: 0 });
  assert.equal(lists, 0);
  assert.deepEqual(await board.reconcile(api, read, options), { added: 1, changed: 2 });
  assert.equal(lists, 1);

  // Replay writes in memory, including the read-back and a second pass.
  const local = { query(query, variables) {
    if (query.startsWith('query')) return api.query(query, variables);
    const input = variables.input;
    if (query.includes('addProjectV2ItemById')) {
      assert.equal(input.contentId, issues[0].node_id);
      nodes.push({ id: '98', content: { ...issue, id: input.contentId,
        repository: { nameWithOwner: 'MrGo2/icloud-mcp' } } });
      return { addProjectV2ItemById: { item: { id: '98' } } };
    }
    assert.equal(input.itemId, '98');
    const key = { Status: 'status', Prioridad: 'priority' }[input.fieldId];
    nodes.at(-1)[key] = { name: input.value.singleSelectOptionId };
    return { updateProjectV2ItemFieldValue: { projectV2Item: { id: '98' } } };
  } };
  const full = { ...options, preview: false };
  assert.deepEqual(await board.reconcile(local, read, full), { added: 1, changed: 2 });
  assert.equal(nodes.at(-1).priority.name, 'Baja');
  assert.deepEqual(await board.reconcile(local, read, full), { added: 0, changed: 0 });
  assert.deepEqual(await board.reconcile(api, read, { ...options, incremental: false, target: 119 }),
    { added: 0, changed: 0 });
  assert.equal(lists, 4);
});
