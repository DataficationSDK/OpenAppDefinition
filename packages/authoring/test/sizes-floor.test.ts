/**
 * A file of an app at the size every host accepts, 2.5 MiB as compact JSON,
 * written with two-space indentation, with 2.5 MiB of pictures in an
 * `assets` member: every place of the tools that takes a file from a person
 * or gives one out reads it. What refuses it today comes after the file is
 * read: the drafts measure the whole definition, pictures included, against
 * the limit, and the checks do not know the `assets` member.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readImportFile } from '../src/drafts-import.ts';
import { look } from '../src/look.ts';
import { DEFAULT_SIZES } from '../src/sizes.ts';
import { AGENT, tempDrafts, tempRoot } from './drafts-fixtures.ts';
import { fileWithPictures, sizedApp } from './sized-apps.ts';

const FLOOR = 2_621_440;

test('a file of an app at the floor with its pictures is read by import_app, by a look and as a draft\'s file given out', { timeout: 100_000 }, async (t) => {
  const { root } = tempRoot(t);
  const text = fileWithPictures(sizedApp(FLOOR), FLOOR);
  const file = join(root, 'floor.oad.json');
  writeFileSync(file, text);
  const bytes = statSync(file).size;
  t.diagnostic(`the file is ${bytes} bytes; the tools read ${DEFAULT_SIZES.fileBytes}`);
  assert.ok(bytes > 6.5 * 1024 * 1024 && bytes <= DEFAULT_SIZES.fileBytes, String(bytes));

  const read = await readImportFile(file);
  assert.equal(read.ok, true, JSON.stringify(read).slice(0, 300));
  assert.equal(Object.keys((read as { value: Record<string, unknown> }).value['assets'] as object).length, 3);

  // The look reads it and the host it opens reads and measures it, the pictures not counted; the checks then refuse the member they do not know.
  const looked = await look({ definition: file });
  assert.equal(looked.ok, false);
  assert.doesNotMatch(looked.failure ?? '', /a look reads|this host reads|this host takes/);
  t.diagnostic(`the look: ${JSON.stringify(looked.diagnostics ?? looked.failure).slice(0, 300)}`);
  assert.match(JSON.stringify(looked.diagnostics), /assets/);

  // A draft whose file a person replaced with it: the file is given out as it is.
  const { folder, drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'floor', definition: sizedApp(4000), intent: 'x', by: AGENT })).ok);
  writeFileSync(join(folder, 'floor', 'app.oad.json'), text);
  const given = await drafts.documentFile('floor');
  assert.equal(given.ok, true, JSON.stringify(given).slice(0, 300));
  assert.equal((given as { text: string }).text, text);
  // The drafts measure the whole definition, its pictures with it, against the limit.
  const held = await drafts.readDraft('floor');
  assert.equal(held.ok, false);
  assert.match((held as { message: string }).message, /^app\.oad\.json of "floor" is 5\.1 MB as compact JSON, more than the 2\.5 MB a draft holds\.$/);
});
