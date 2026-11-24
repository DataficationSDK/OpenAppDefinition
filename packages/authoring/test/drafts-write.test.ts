/**
 * Writes the folder does not take: a refusal a model can act on, and a
 * draft left as it was when a write fails partway through a change.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, readFileSync } from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import type { DraftRefusal } from '../src/drafts.ts';
import { AGENT, counter, listing, tempDrafts } from './drafts-fixtures.ts';

function refused(r: { ok: boolean }): DraftRefusal {
  assert.equal(r.ok, false, JSON.stringify(r).slice(0, 500));
  return r as DraftRefusal;
}

const UNWRITABLE = /^The change could not be written to the drafts folder \(.+\), so the app was left as it was\. The person can check that the folder can be written to\.$/;

test('a draft folder or a drafts folder that cannot be written gives a refusal that says so, for create, change and undo', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'make', by: AGENT })).ok);
  assert.ok((await drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/state/count/initial', value: 1 }], intent: 'one', by: AGENT })).ok);
  const draft = join(folder, 'counter');
  const before = readFileSync(join(draft, 'app.oad.json'), 'utf8');
  chmodSync(draft, 0o500);
  try {
    assert.match(refused(await drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/state/count/initial', value: 2 }], intent: 'two', by: AGENT })).message, UNWRITABLE);
    assert.match(refused(await drafts.changeDraft({ name: 'counter', patch: [], intent: 'sample', by: AGENT, sample: { notify: {} } })).message, UNWRITABLE);
    assert.match(refused(await drafts.undoDraft({ name: 'counter', by: AGENT })).message, UNWRITABLE);
    assert.equal(readFileSync(join(draft, 'app.oad.json'), 'utf8'), before);
  } finally {
    chmodSync(draft, 0o700);
  }

  chmodSync(folder, 0o500);
  try {
    assert.match(refused(await drafts.createDraft({ name: 'second', definition: counter(), intent: 'make', by: AGENT })).message, /^The app could not be written to the drafts folder \(.+\), so nothing was made\. The person can check that the folder can be written to\.$/);
  } finally {
    chmodSync(folder, 0o700);
  }
  assert.deepEqual(listing(folder), ['counter']);
});

test('a write that fails partway through a change leaves the draft as it was', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'make', by: AGENT })).ok);
  const draft = join(folder, 'counter');
  const definition = readFileSync(join(draft, 'app.oad.json'), 'utf8');
  const history = readFileSync(join(draft, 'app.oad.history.json'), 'utf8');
  const files = listing(draft);
  // The definition is moved into place first; then the history is written, and that write fails.
  const rename = fsp.rename;
  let failed = 0;
  (fsp as { rename: typeof fsp.rename }).rename = async (from, to) => {
    if (String(to).endsWith('app.oad.history.json')) {
      failed++;
      throw Object.assign(new Error('no space left on the device'), { code: 'ENOSPC' });
    }
    return rename(from, to);
  };
  syncBuiltinESMExports();
  try {
    const r = refused(await drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/state/count/initial', value: 7 }], intent: 'seven', by: AGENT }));
    assert.match(r.message, UNWRITABLE);
  } finally {
    (fsp as { rename: typeof fsp.rename }).rename = rename;
    syncBuiltinESMExports();
  }
  assert.equal(failed, 1);
  assert.equal(readFileSync(join(draft, 'app.oad.json'), 'utf8'), definition);
  assert.equal(readFileSync(join(draft, 'app.oad.history.json'), 'utf8'), history);
  assert.deepEqual(listing(draft), files, 'no candidate or temporary file is left');
  // And the draft changes as before once the folder takes writes again.
  assert.ok((await drafts.changeDraft({ name: 'counter', patch: [{ op: 'replace', path: '/state/count/initial', value: 7 }], intent: 'seven', by: AGENT })).ok);
});
