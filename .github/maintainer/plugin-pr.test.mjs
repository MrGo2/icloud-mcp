import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { nextDaybook, trustedRun } from './plugin-pr.mjs';

test('Daybook follows the server change and stays put on repetition', () => {
  // Published pairs from ab7c269, b5ed6ea and 21fb8ff, then the v3.7.0 migration.
  assert.equal(nextDaybook('3.1.1', '3.1.2', '1.1.1'), '1.1.2');
  assert.equal(nextDaybook('3.6.1', '3.7.0', '1.4.0'), '1.5.0');
  assert.equal(nextDaybook('3.7.0', '3.7.0', '1.5.0'), '1.5.0');
  assert.equal(nextDaybook('2.5.0', '3.0.0', '1.1.2'), '1.2.0');
  assert.throws(() => nextDaybook('3.7.0', '3.6.3', '1.5.0'), /downgrade/);
  assert.throws(() => nextDaybook('3.6.1', 'v3.7.0', '1.4.0'), /Invalid release tag/);
});

// Public fields from MrGo2/icloud-mcp/actions/runs/52788405543 and its repository.
const actor = { login: 'MrGo2', id: 145497268, type: 'User' };
const repository = { id: 1133758283, full_name: 'MrGo2/icloud-mcp', owner: actor, default_branch: 'main' };
const release = {
  name: 'Release', path: '.github/workflows/release.yml', event: 'push', conclusion: 'success',
  head_repository: repository, actor, triggering_actor: actor,
  head_branch: 'v3.7.0', head_sha: '6210c27933d483a3e87cece1ec6eab4c0a4af316'
};
const env = {
  GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: repository.full_name, GITHUB_REPOSITORY_ID: String(repository.id),
  GITHUB_EVENT_NAME: 'workflow_run', GITHUB_REF: 'refs/heads/main',
  GITHUB_WORKFLOW_REF: 'MrGo2/icloud-mcp/.github/workflows/plugin-sync.yml@refs/heads/main',
  GITHUB_ACTOR_ID: String(actor.id), GITHUB_TRIGGERING_ACTOR: actor.login
};

test('only the owner Release run on the trusted workflow can propose automatically', () => {
  const payload = { repository, workflow_run: release };
  assert.equal(trustedRun(env, payload, true), release);
  for (const key of ['actor', 'triggering_actor', 'conclusion', 'head_sha', 'path', 'event', 'head_branch']) {
    const incomplete = structuredClone(payload);
    delete incomplete.workflow_run[key];
    assert.throws(() => trustedRun(env, incomplete, true));
  }
  assert.throws(() => trustedRun({ ...env, GITHUB_REF: 'refs/tags/v3.7.0' }, payload, true));
  assert.throws(() => trustedRun({ ...env, GITHUB_ACTOR_ID: '41898282' }, payload, true));
});

test('manual runs default to preview and require explicit publication', () => {
  const manual = { ...env, GITHUB_EVENT_NAME: 'workflow_dispatch' };
  assert.equal(trustedRun(manual, { repository }, false), undefined);
  assert.throws(() => trustedRun(manual, { repository }, true), /Preview cannot publish/);
  assert.throws(() => trustedRun(manual, { repository, inputs: { publish: 'false' } }, true));
  assert.equal(trustedRun(manual, { repository, inputs: { publish: 'true' } }, true), undefined);
});

test('only the final publishing step has the owner credential', () => {
  const workflow = readFileSync(new URL('../workflows/plugin-sync.yml', import.meta.url), 'utf8');
  const [before, after] = workflow.split('run: node .github/maintainer/plugin-pr.mjs publish');
  assert.doesNotMatch(before, /MAINTAINER_TOKEN/);
  assert.match(before, /environment: icloud-publisher/);
  assert.match(after, /secrets\.MAINTAINER_TOKEN/);
  assert.equal(workflow.match(/persist-credentials: false/g)?.length, 2);
  assert.doesNotMatch(workflow, /download-artifact|pull_request_target|: write\b/);
});
