import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ManualClock } from '@openappdefinition/runtime';
import type { ProviderInstance } from '@openappdefinition/runtime';
import { RecordStore, schedulerProvider } from '../src/index.ts';
import { loadRecords, loadWakes, readSample, readSampleBeside, saveRecords, saveWakes } from '../src/node.ts';
import { appA, counter, ctx, repo } from './helpers.ts';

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

test('node: wakes saved to a file load back the same, the file is its owner\'s only, and a damaged file changes nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'oad-providers-'));
  try {
    const file = join(dir, 'wakes.json');
    const clock = new ManualClock('2026-03-02T09:00:00Z');
    const scheduler = schedulerProvider({ clock });
    assert.equal(loadWakes(scheduler, file), false);
    const i = scheduler.connect({}, { app: appA, alias: 'scheduler' }) as ProviderInstance;
    await i.call('wakeAt', { key: 'remind', at: '2026-03-02T10:00:00Z' }, ctx());
    await i.call('wakeAt', { key: 'later', at: '2026-05-02T10:00:00Z' }, ctx(undefined, undefined, undefined, ['budget']));
    saveWakes(scheduler, file);
    if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600);
    const copy = schedulerProvider({ clock });
    assert.equal(loadWakes(copy, file), true);
    assert.deepEqual(copy.snapshot(), scheduler.snapshot());
    assert.equal(copy.pending(appA).length, 2);
    const text = readFileSync(file, 'utf8');
    writeFileSync(file, text.slice(0, text.length / 2));
    assert.throws(() => loadWakes(copy, file), SyntaxError);
    writeFileSync(file, text.replace('"remind"', '""'));
    assert.throws(() => loadWakes(copy, file), /wake 1 of the snapshot: key must not be empty/);
    writeFileSync(file, text.replace('"version": 1', '"version": 2'));
    assert.throws(() => loadWakes(copy, file), /later than this scheduler reads/);
    assert.deepEqual(copy.snapshot(), scheduler.snapshot());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
