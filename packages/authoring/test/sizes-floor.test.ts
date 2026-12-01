/**
 * A file of an app at about the size every host accepts, 2.5 MiB as compact JSON,
 * written with two-space indentation, with 2.5 MiB of pictures in an
 * `assets` member: every place of the tools that takes a file from a person
 * or gives one out reads it. A definition is measured without the data of
 * its assets, so the draft holds it, and gives out its definition without
 * the pictures.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { statSync, writeFileSync } from 'node:fs';
import { definitionSize } from '@openappdefinition/core';
import { join } from 'node:path';
import { readImportFile } from '../src/drafts-import.ts';
import { look } from '../src/look.ts';
import { DEFAULT_SIZES } from '../src/sizes.ts';
import { AGENT, tempDrafts, tempRoot } from './drafts-fixtures.ts';
import { fileWithPictures, sizedApp } from './sized-apps.ts';

const FLOOR = 2_621_440;
/** Room for the three asset entries without their data, in bytes. */
const ROOM = 512;

test('a file of an app at the floor with its pictures is read by import_app, by a look and as a draft\'s file given out', { timeout: 100_000 }, async (t) => {
  const { root } = tempRoot(t);
  // The entries of the assets count, without their data: the rest of the app leaves room for them.
  const text = fileWithPictures(sizedApp(FLOOR - ROOM), FLOOR);
  const file = join(root, 'floor.oad.json');
  writeFileSync(file, text);
  const bytes = statSync(file).size;
  t.diagnostic(`the file is ${bytes} bytes; the tools read ${DEFAULT_SIZES.fileBytes}`);
  assert.ok(bytes > 6.5 * 1024 * 1024 && bytes <= DEFAULT_SIZES.fileBytes, String(bytes));

  const read = await readImportFile(file);
  assert.equal(read.ok, true, JSON.stringify(read).slice(0, 300));
  assert.equal(Object.keys((read as { value: Record<string, unknown> }).value['assets'] as object).length, 3);

  // The look reads it and the host it opens reads and measures it, the pictures not counted.
  const looked = await look({ definition: file });
  assert.doesNotMatch(looked.failure ?? '', /a look reads|this host reads|this host takes/);
  assert.equal(looked.ok, true, String(JSON.stringify(looked.diagnostics ?? looked.failure)).slice(0, 300));

  // A draft whose file a person replaced with it holds it, measured without the data of its assets.
  const { folder, drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'floor', definition: sizedApp(4000), intent: 'x', by: AGENT })).ok);
  writeFileSync(join(folder, 'floor', 'app.oad.json'), text);
  const held = await drafts.readDraft('floor');
  assert.equal(held.ok, true, JSON.stringify(held).slice(0, 300));
  const definition = (held as { definition: Record<string, unknown> }).definition;
  const { assets, ...rest } = definition;
  assert.equal(definitionSize(rest), FLOOR - ROOM);
  assert.ok(definitionSize(definition) <= FLOOR, String(definitionSize(definition)));
  for (const entry of Object.values(assets as Record<string, object>)) assert.equal(Object.hasOwn(entry, 'data'), false);
  // The file given out is the definition without the pictures, and its digest is that of the text given.
  const given = await drafts.documentFile('floor');
  assert.equal(given.ok, true, JSON.stringify(given).slice(0, 300));
  const { text: out, digest } = given as { text: string; digest: string };
  assert.doesNotMatch(out, /"data"/);
  assert.equal(digest, createHash('sha256').update(out).digest('hex'));
  assert.deepEqual(JSON.parse(out), definition);
});
