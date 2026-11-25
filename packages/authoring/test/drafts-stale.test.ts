/**
 * Private copies left in a draft's folder by a process that was ended before
 * it removed them do no harm and do not stay: a later load does not read
 * them as documents beside the app, and a start, a change or a reversal
 * removes those older than ten minutes, a bounded number at a time, and
 * never one made a moment ago.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_STALE_REMOVED, STALE_COPY_MS } from '../src/drafts.ts';
import { AGENT, counter, tempDrafts } from './drafts-fixtures.ts';

const OLD = 'f'.repeat(16);

/** Puts a file in place, its time of last change `ageMs` ago. */
function place(path: string, text: string, ageMs: number): void {
  writeFileSync(path, text);
  const at = (Date.now() - ageMs) / 1000;
  utimesSync(path, at, at);
}

/** The private copies in a draft's folder, by name. */
function copies(folder: string): string[] {
  return readdirSync(folder)
    .filter((n) => /^\.(start|candidate)-/.test(n))
    .sort();
}

test('a start, a change and a reversal remove private copies older than ten minutes, and nothing else', async (t) => {
  const { drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'x', definition: counter(), intent: 'make', by: AGENT })).ok);
  assert.ok((await drafts.changeDraft({ name: 'x', patch: [{ op: 'replace', path: '/meta/name', value: 'X1' }], intent: 'rename', by: AGENT })).ok);
  const folder = join(drafts.folder, 'x');
  const definition = readFileSync(join(folder, 'app.oad.json'), 'utf8');
  const leftovers = (): void => {
    place(join(folder, `.start-${OLD}.oad.json`), definition, STALE_COPY_MS + 60_000);
    place(join(folder, `.start-${OLD}.sample.json`), '{"left":"behind"}', STALE_COPY_MS + 60_000);
    place(join(folder, `.candidate-${OLD}.oad.json`), '{"oad":', STALE_COPY_MS + 60_000);
  };
  // A copy another process made a moment ago, and files of the person's that only look alike.
  const young = `.start-${'a'.repeat(16)}.oad.json`;
  place(join(folder, young), definition, 1000);
  place(join(folder, '.start-mine.oad.json'), definition, STALE_COPY_MS + 60_000);
  place(join(folder, 'notes.start-0000000000000000.oad.json.txt'), 'notes', STALE_COPY_MS + 60_000);
  const kept = [young, '.start-mine.oad.json'].sort();

  leftovers();
  const started = await drafts.copyForStart('x');
  assert.ok(started.ok);
  await started.copy.dispose();
  assert.deepEqual(copies(folder), kept, 'a start removes them');

  leftovers();
  assert.ok((await drafts.changeDraft({ name: 'x', patch: [{ op: 'replace', path: '/meta/name', value: 'X2' }], intent: 'rename again', by: AGENT })).ok);
  assert.deepEqual(copies(folder), kept, 'a change removes them');

  leftovers();
  assert.ok((await drafts.undoDraft({ name: 'x', by: AGENT })).ok);
  assert.deepEqual(copies(folder), kept, 'a reversal removes them');
  assert.ok(readdirSync(folder).includes('notes.start-0000000000000000.oad.json.txt'));
});

test(`a start removes at most ${MAX_STALE_REMOVED} private copies, and the next removes the rest`, async (t) => {
  const { drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'x', definition: counter(), intent: 'make', by: AGENT })).ok);
  const folder = join(drafts.folder, 'x');
  const extra = 6;
  for (let i = 0; i < MAX_STALE_REMOVED + extra; i++) place(join(folder, `.start-${i.toString(16).padStart(16, '0')}.sample.json`), '{}', STALE_COPY_MS + 60_000);
  for (const left of [extra, 0]) {
    const started = await drafts.copyForStart('x');
    assert.ok(started.ok);
    await started.copy.dispose();
    assert.equal(copies(folder).length, left);
  }
});

test('a look at a draft does not read private copies left beside it as documents of its own', async (t) => {
  const { drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'x', definition: counter(), intent: 'make', by: AGENT })).ok);
  const folder = join(drafts.folder, 'x');
  // Young enough to stay: what keeps them out of a load is their name, not their age.
  place(join(folder, `.start-${OLD}.oad.json`), '{"oad":"0.2", "id": "com.example.counter", ', 0);
  place(join(folder, `.candidate-${OLD}.oad.json`), JSON.stringify(counter({ version: '9.9.9', state: { count: { type: 'nope' } } })), 0);
  const looked = await drafts.lookDraft('x');
  assert.equal(looked.ok, true);
  assert.doesNotMatch(JSON.stringify(looked), /\.(start|candidate)-/);
});
