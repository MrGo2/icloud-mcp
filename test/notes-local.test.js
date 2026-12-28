// Exercise the generated JXA in a VM. The measured list-notes regression
// covered 340 notes across five folders, returning the latest 25.
// Only the workload size is retained. All values below are generated.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const executor = require('../utils/applescript');

function setup(t, change) {
  const calls = { names: 0, columns: 0, slow: [], lookups: [] };
  const expected = [];
  const folders = Array.from({ length: 5 }, (_, i) => {
    const label = 'Folder "' + i + '"';
    const rows = Array.from({ length: 68 }, (_, j) => {
      const n = j * 5 + i;
      const row = { id: String(n), name: 'Title ' + n, creationDate: new Date(n),
        modificationDate: new Date(500 + Math.floor(n / 2)), folder: label };
      expected.push(row);
      return row;
    });
    function notes() {
      calls.slow.push(i);
      return rows.map(row => Object.fromEntries(Object.keys(row).map(key => [key, () => row[key]])));
    }
    let idReads = 0;
    for (const key of ['id', 'name', 'creationDate', 'modificationDate']) {
      Object.defineProperty(notes, key, { value() {
        calls.columns++;
        if (key === 'id') idReads++;
        const values = rows.map(row => row[key]);
        if (i === 4 && change) change(values, key, idReads);
        return values;
      } });
    }
    return { label, notes, name() { calls.names++; return label; } };
  });
  const app = { folders: () => folders };
  app.folders.byName = label => {
    calls.lookups.push(label);
    const folder = folders.find(f => f.label === label);
    if (!folder) throw new Error('Folder not found');
    return folder;
  };
  t.mock.method(executor, 'runJXA', async script => vm.runInNewContext(script, {
    Application(name) { assert.equal(name, 'Notes'); return app; }
  }));
  const path = require.resolve('../notes/local-client');
  delete require.cache[path];
  t.after(() => { delete require.cache[path]; });
  const { listNotes, readNote } = require(path);
  const recent = (count, folder) => JSON.parse(JSON.stringify(expected
    .filter(row => !folder || row.folder === folder)
    .sort((a, b) => b.modificationDate - a.modificationDate).slice(0, count)));
  return { calls, folders, listNotes, readNote, recent };
}

// The columns above cover what list-notes reads. read-note walks single notes.
function noteFolder(name, rows) {
  return { name: () => name, notes: () => rows.map(row => ({
    id: () => row.id, name: () => row.name, body: () => row.body, plaintext: () => row.plaintext,
    creationDate: () => new Date(row.created), modificationDate: () => new Date(row.modified)
  })) };
}

test('list-notes sorts across folders before limiting and reads columns per folder', async t => {
  const { calls, listNotes, recent } = setup(t);
  assert.deepEqual(await listNotes(), recent(25));
  assert.deepEqual(calls.slow, []);
  assert.equal(calls.names, 5);
  assert.equal(calls.columns, 25);
});

test('named list-notes uses only the requested folder and propagates lookup errors', async t => {
  const { calls, listNotes, recent } = setup(t);
  const folder = 'Folder "3"';
  assert.deepEqual(await listNotes(folder, 8), recent(8, folder));
  assert.deepEqual(calls.lookups, [folder]);
  assert.deepEqual(calls.slow, []);
  assert.equal(calls.columns, 5);
  await assert.rejects(listNotes('missing'), /Folder not found/);
});

for (const [problem, change] of [
  ['short column', (values, key) => { if (key === 'name') values.pop(); }],
  ['reordered IDs', (values, key, reads) => { if (key === 'id' && reads === 2) values.reverse(); }],
  ['invalid date', (values, key) => { if (key === 'creationDate') values[60] = null; }],
  ['unsupported bulk reads', (_, key) => { if (key === 'name') throw new Error('Unsupported'); }]
]) {
  test('list-notes retries only the affected folder on ' + problem, async t => {
    const { calls, listNotes, recent } = setup(t, change);
    assert.deepEqual(await listNotes(), recent(25));
    assert.deepEqual(calls.slow, [4]);
  });
}

test('read-note returns the requested note, or null when no folder has it (#116)', async t => {
  const { readNote, folders } = setup(t);
  folders.splice(0, folders.length,
    noteFolder('Personal', [{ id: 'note-1', name: 'Other', body: '<div>Other</div>', plaintext: 'Other', created: 0, modified: 0 }]),
    noteFolder('Work', [{ id: 'note-"2"', name: 'Plan', body: '<div>Ship it</div>', plaintext: 'Ship it', created: 0, modified: 1000 }]));
  assert.deepEqual(await readNote('note-"2"'), {
    id: 'note-"2"', name: 'Plan', body: '<div>Ship it</div>', plaintext: 'Ship it',
    creationDate: '1970-01-01T00:00:00.000Z', modificationDate: '1970-01-01T00:00:01.000Z', folder: 'Work'
  });
  assert.equal(await readNote('missing'), null);
});
