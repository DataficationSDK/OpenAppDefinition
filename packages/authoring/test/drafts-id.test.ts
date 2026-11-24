/**
 * An app's id does not change through the tools, and the histories set aside
 * because they could not be read are kept to the same bound as those a
 * roll-over set aside.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest } from '@openappdefinition/core';
import type { History } from '@openappdefinition/core';
import { ID_KEPT, MAX_ROLLED_OVER } from '../src/drafts.ts';
import { AGENT, counter, listing, readDefinition, readHistoryFile, tempDrafts } from './drafts-fixtures.ts';

/** Every file of a draft with its text. */
function contents(folder: string, name: string): Map<string, string> {
  return new Map(listing(join(folder, name)).filter((f) => f !== '.oad').map((f) => [f, readFileSync(join(folder, name, f), 'utf8')]));
}

test('a change that gives the app another id is refused and writes nothing, whether it replaces the id or the whole document', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'Make it', by: AGENT })).ok);
  const before = contents(folder, 'counter');
  const patches = [
    [{ op: 'replace', path: '/id', value: 'com.example.other' }],
    [{ op: 'remove', path: '/id' }],
    [{ op: 'replace', path: '', value: counter({ id: 'com.example.other' }) }],
    [{ op: 'move', from: '/id', path: '/meta/oldId' }],
  ];
  for (const patch of patches) {
    for (let i = 0; i < 3; i++) {
      const r = await drafts.changeDraft({ name: 'counter', patch, intent: 'Another id', by: AGENT });
      assert.equal(r.ok, false, JSON.stringify(patch));
      assert.equal((r as { message: string }).message, ID_KEPT);
    }
  }
  assert.deepEqual(contents(folder, 'counter'), before, 'no file was written, added or removed');
  // A change that keeps the id, even one that replaces the whole document, is made.
  const kept = await drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '', value: counter({ meta: { name: 'Counter', description: 'Counts.' } }) }], intent: 'Same id', by: AGENT });
  assert.ok(kept.ok, JSON.stringify(kept));
  assert.equal(readDefinition(folder, 'counter')['id'], 'com.example.counter');
});

test('taking back a change whose undoing would give the app another id is refused and writes nothing', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'Make it', by: AGENT })).ok);
  // A history whose first entry made the app under another id, as tools that allowed it would have written.
  const other = counter({ id: 'com.example.other' });
  const now = readDefinition(folder, 'counter');
  const history: History = {
    oadHistory: '0.2',
    id: 'com.example.counter',
    entries: [
      { version: '1.0.0', at: '2026-11-01T00:00:00Z', by: AGENT, intent: 'Made', patch: [{ op: 'add', path: '', value: other }], digest: await digest(other) },
      { version: '1.0.0', at: '2026-11-01T00:00:01Z', by: AGENT, intent: 'Renamed', patch: [{ op: 'replace', path: '', value: now }], digest: await digest(now) },
    ],
  };
  writeFileSync(join(folder, 'counter', 'app.oad.history.json'), JSON.stringify(history));
  const before = contents(folder, 'counter');
  const r = await drafts.undoDraft({ name: 'counter', by: AGENT });
  assert.equal(r.ok, false);
  assert.match((r as { message: string }).message, /^Taking back the last change of "counter" would give the app another id, so nothing was taken back\. An app's id is its identity/);
  assert.deepEqual(contents(folder, 'counter'), before);
});

test('histories set aside as unreadable are kept to the bound, the newest kept', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'Make it', by: AGENT })).ok);
  const historyFile = join(folder, 'counter', 'app.oad.history.json');
  for (let i = 0; i < 20; i++) {
    writeFileSync(historyFile, `damaged ${i}`);
    const r = await drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/state/count/initial', value: i + 1 }], intent: `Change ${i}`, by: AGENT });
    assert.ok(r.ok, JSON.stringify(r));
    const asides = listing(join(folder, 'counter')).filter((f) => f.startsWith('app.oad.history.unreadable-'));
    assert.equal(asides.length, Math.min(i + 1, MAX_ROLLED_OVER), `after ${i + 1} histories set aside`);
  }
  const kept = listing(join(folder, 'counter')).filter((f) => f.startsWith('app.oad.history.unreadable-'));
  const texts = kept.map((f) => readFileSync(join(folder, 'counter', f), 'utf8')).sort();
  assert.deepEqual(texts, Array.from({ length: MAX_ROLLED_OVER }, (_, k) => `damaged ${20 - MAX_ROLLED_OVER + k}`).sort());
  assert.equal(readHistoryFile(folder, 'counter').entries.length, 2);
});
