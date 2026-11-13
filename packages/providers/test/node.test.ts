import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RecordStore } from '../src/index.ts';
import { loadRecords, readSample, readSampleBeside, saveRecords } from '../src/node.ts';
import { counter, repo } from './helpers.ts';

test('node: a record store saved to a file loads back the same', () => {
  const dir = mkdtempSync(join(tmpdir(), 'oad-providers-'));
  try {
    const file = join(dir, 'records.json');
    const store = new RecordStore({ newId: counter(), seed: { notes: [{ id: 'n-1', text: 'hello' }, { text: 'second' }] } });
    assert.equal(loadRecords(store, file), false);
    saveRecords(store, file);
    const copy = new RecordStore();
    assert.equal(loadRecords(copy, file), true);
    assert.deepEqual(copy.snapshot(), store.snapshot());
    writeFileSync(file, '{"format":"something else"}');
    assert.throws(() => loadRecords(copy, file), TypeError);
    assert.deepEqual(copy.snapshot(), store.snapshot());
    assert.ok(readFileSync(join(dir, 'records.json'), 'utf8').length > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('node: sample documents are read from disk, a missing one as empty', () => {
  assert.deepEqual(Object.keys(readSampleBeside(join(repo, 'examples/purchase-approval/purchase-approval.oad.json'))), ['people', 'notify']);
  assert.deepEqual(readSample(join(repo, 'examples/does-not-exist.json')), {});
});
