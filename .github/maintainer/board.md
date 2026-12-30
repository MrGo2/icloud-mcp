# Private project

Keep the configured owner project private. Before changing anything, record the repository switches, the protected environment's project number and each enabled workflow and filter privately. Do not copy tokens or card contents into logs.

## Configure one writer

1. Open project as MrGo2. In the top-right menu select **Workflows**. Inspect the enabled rules individually. Turn off rules that set **Status** on addition, reopening, closure, merge or review. In particular, disable both default closed and merged rules. Closing an abandoned PR must yield **Aparcado**.
2. Keep issue status sync and any reverse rule that closes or reopens issues from cards off. Disable auto-add for this repository and auto-archive for these cards. The script owns membership and Status. It never unarchives cards. Keep automation that writes **Prioridad** off. See [GitHub's built-in automations](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-built-in-automations).
3. Confirm the single-select fields. **Status** needs Pendiente, En curso, En revisión, Hecho and Aparcado. **Prioridad** needs Baja, Normal, Alta and Urgente. The first recognized priority label on an otherwise unprioritized item can seed this field. Manual values survive label changes.
4. Check the main-only environment `icloud-project`, its `PROJECTS_TOKEN` and `MAINTAINER_PROJECT_NUMBER`. Keep the token out of repository variables. Use **Claude Code → Run workflow → main → board** twice to reconcile and verify. The second pass should report zero changes if work has been idle. This manual owner operation writes even when automatic jobs are off.

Open drafts move to En curso, ready PRs to En revisión. Open issues retain manual work states. Open parked issues and PRs stay parked until manually moved. Completed issues and merged PRs become Hecho. Other closed PRs, duplicates and issues closed as not planned become Aparcado.

## Preview with an authorized local gh session

Run from the repository root with Node 24. This reads public issue metadata and private project state. The adapter rejects mutations. Only aggregate planned changes and CLI invocation counts are printed. Pagination may involve several requests per invocation.

```sh
node --input-type=module <<'JS'
import {execFileSync} from 'node:child_process';
import {reconcile} from './.github/maintainer/board.mjs';
for (const target of [119,98,undefined]) {
let calls=0;
function gh(args,input){calls++;return JSON.parse(execFileSync('gh',['api',...args],{input,encoding:'utf8',maxBuffer:10e6}));}
const read = endpoint=>gh([endpoint]);
read.list=endpoint=>gh([endpoint,'--paginate','--slurp']).flat();
const api={query(query,variables){if(!query.startsWith('query('))throw Error('write');return gh(['graphql','--input','-'], JSON.stringify({query,variables})).data}};
console.log(target??'full',await reconcile(api,read,{projectNumber:7,incremental:true,target,preview:true}),calls);
}
JS
```

For offline regression coverage run `node --test .github/maintainer/board.test.mjs`. The replay removes #98 from the initial card list, processes #119 alone and checks full recovery and idempotence in memory.

## Activation and rollback

After the workflows reach main, keep `MAINTAINER_BOARD=true` and set repository variable `MAINTAINER_BOARD_INCREMENTAL=true`. Inspect the next real issue or PR transition. The event job reads the current issue and its project memberships, including archived items, and verifies the result. A new PR without a card also needs its pull details. A synchronize event skips only the board job. The review still runs under its own gates.

Issue triage at 03:27 UTC runs the same full sync as manual board mode. Keep this cron separate from the recovery schedules and their exclusions. The full pass covers open items and existing cards, including missed closures. An item opened and closed between passes with neither event delivered and no existing card is outside this inventory. If a scheduled run is delayed or a write is uncertain, inspect current state and use the manual board mode. Both automatic jobs share the [concurrency queue](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#concurrency). Check queue acceptance in Actions before activation.

Set `MAINTAINER_BOARD_INCREMENTAL=false` or remove it to restore full event scans including synchronize and skip the daily job. The cron still triggers the workflow. To pause automatic writes, disable `MAINTAINER_BOARD` and cancel queued and active board runs. Restore saved native rules only after disabling the script and refraining from manual runs. Reverting the switch does not undo prior card edits.
