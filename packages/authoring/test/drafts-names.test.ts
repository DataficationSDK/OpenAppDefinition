/**
 * A refusal made from a look at a private copy of a draft's files names the
 * draft's own files, never the copy, and blames the sample document when it
 * is the sample that cannot be used. A start writes nothing, so its refusal
 * does not say that nothing was written.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { AGENT, counter, tempDrafts } from './drafts-fixtures.ts';

const COPY = /\.(start|candidate)-/;

/** The whole refusal, its look included, as one text. */
function all(r: unknown): string {
  return JSON.stringify(r);
}

for (const [label, text, says] of [
  ['a list', '[1,2]', 'The sample document sample-data.json does not hold an object.'],
  ['not JSON', '{nope', 'The sample document sample-data.json is not valid JSON.'],
] as const) {
  test(`a start whose sample document is ${label} names sample-data.json and blames the sample`, async (t) => {
    const { drafts } = await tempDrafts(t);
    assert.ok((await drafts.createDraft({ name: 'x', definition: counter(), sample: {}, intent: 'make', by: AGENT })).ok);
    // A definition no look of this store opened, so that the start looks at its copy.
    writeFileSync(join(drafts.folder, 'x', 'app.oad.json'), JSON.stringify(counter({ meta: { name: 'X by hand', description: 'd' } })));
    writeFileSync(join(drafts.folder, 'x', 'sample-data.json'), text);
    const r = await drafts.copyForStart('x');
    assert.equal(r.ok, false);
    if (r.ok) return;
    assert.doesNotMatch(all(r), COPY);
    assert.equal(r.message, `The sample document of "x" as it is now could not be used, so the app was not started: ${says} A change_app with the patch [] and a new sample replaces it, and one with null as sample removes it.`);
  });
}

test('a start of a definition that does not pass its checks says it was not started, not that nothing was written', async (t) => {
  const { drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'x', definition: counter(), intent: 'make', by: AGENT })).ok);
  writeFileSync(join(drafts.folder, 'x', 'app.oad.json'), JSON.stringify(counter({ state: { count: { type: 'integer', initial: 'zero', description: 'x' } } })));
  const r = await drafts.copyForStart('x');
  assert.equal(r.ok, false);
  if (r.ok) return;
  assert.doesNotMatch(all(r), COPY);
  assert.match(r.message, /^The definition of "x" as it is now does not pass its checks, so the app was not started\. Fix each diagnostic below with change_app and open the app again;/);
  assert.doesNotMatch(r.message, /nothing was written/);
});

test('a change and an undo whose kept sample document cannot be used name sample-data.json and blame the sample', async (t) => {
  const { drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'x', definition: counter(), intent: 'make', by: AGENT })).ok);
  assert.ok((await drafts.changeDraft({ name: 'x', patch: [{ op: 'replace', path: '/meta/name', value: 'X1' }], intent: 'rename', by: AGENT })).ok);
  writeFileSync(join(drafts.folder, 'x', 'sample-data.json'), '[1,2]');
  const changed = await drafts.changeDraft({ name: 'x', patch: [{ op: 'replace', path: '/meta/name', value: 'X2' }], intent: 'rename again', by: AGENT });
  assert.equal(changed.ok, false);
  if (changed.ok) return;
  assert.doesNotMatch(all(changed), COPY);
  assert.equal(changed.message, 'The sample document of "x" could not be used with the changed definition, so nothing was written: The sample document sample-data.json does not hold an object. Call change_app again with a new sample to replace it, or with null as sample to remove it.');
  const undone = await drafts.undoDraft({ name: 'x', by: AGENT });
  assert.equal(undone.ok, false);
  if (undone.ok) return;
  assert.doesNotMatch(all(undone), COPY);
  assert.equal(undone.message, 'The sample document of "x" could not be used with the app as it was before the last change, so nothing was written: The sample document sample-data.json does not hold an object. A change_app with the patch [] and a new sample replaces it, and one with null as sample removes it; then call undo_change again.');
  // What the refusal says to do works: a change of the sample alone replaces it, and the undo goes ahead.
  assert.ok((await drafts.changeDraft({ name: 'x', patch: [], sample: {}, intent: 'a sample that is an object', by: AGENT })).ok);
  assert.ok((await drafts.undoDraft({ name: 'x', by: AGENT })).ok);
});
