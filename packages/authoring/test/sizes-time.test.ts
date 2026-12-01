/**
 * How long the costliest change to a draft at the default limit takes: the
 * largest patch the tools take, and the costliest comparison a change is
 * recorded by. Each ends well within 30 seconds on a machine that runs
 * other work at the same time; on an idle one, in about 4 seconds.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jsonFloor } from '../src/drafts-files.ts';
import { diffPointerWork } from '../src/drafts-history.ts';
import { DEFAULT_SIZES } from '../src/sizes.ts';
import { AGENT, counter, readHistoryFile, tempDrafts } from './drafts-fixtures.ts';
import { compactBytes, sizedApp } from './sized-apps.ts';

/** The time each of these changes is held to, in milliseconds. */
const STATED_MS = 30_000;

test('the largest patch at the limit, a test of the whole definition and a replacement of it, twice the limit as JSON, ends within the stated time', { timeout: 120_000 }, async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  const app = sizedApp(DEFAULT_SIZES.definitionBytes - 64);
  assert.ok((await drafts.createDraft({ name: 'big', definition: app, intent: 'A large app', by: AGENT })).ok);
  const next = { ...app, meta: { ...(app['meta'] as object), name: 'Large app, replaced' } };
  const patch = [
    { op: 'test', path: '', value: app },
    { op: 'replace', path: '', value: next },
  ];
  assert.ok(compactBytes(patch) <= DEFAULT_SIZES.patchBytes && compactBytes(patch) > DEFAULT_SIZES.patchBytes - 200, String(compactBytes(patch)));
  const at = Date.now();
  const r = await drafts.changeDraft({ name: 'big', patch, intent: 'Replace it whole', by: AGENT });
  const ms = Date.now() - at;
  t.diagnostic(`the largest patch, ${compactBytes(patch)} bytes, took ${ms} ms`);
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 400));
  assert.ok(ms < STATED_MS, `${ms} ms`);
  assert.equal(readHistoryFile(folder, 'big').entries.length, 2);
});

/**
 * A definition at the limit that nests 12 levels deep and holds `leaves`
 * numbers in groups of 100 under a chain of eight members: the comparison of
 * two of them that differ in every number is near both of its bounds.
 */
function tree(leaves: number, value: number): Record<string, unknown> {
  const groups: Record<string, unknown> = {};
  for (let g = 0; g * 100 < leaves; g++) groups[`g${g}`] = Object.fromEntries(Array.from({ length: Math.min(100, leaves - g * 100) }, (_, i) => [`l${i}`, value]));
  let chain: Record<string, unknown> = groups;
  for (let i = 0; i < 8; i++) chain = { a: chain };
  const doc = counter({ extensions: { 'com.example.tree': chain } });
  const pad = DEFAULT_SIZES.definitionBytes - compactBytes(doc);
  (doc['meta'] as { description: string }).description += 'p'.repeat(Math.max(0, pad));
  return doc;
}

test('the costliest comparison at the limit, a change of every number of a deep definition, ends within the stated time', { timeout: 120_000 }, async (t) => {
  // The most numbers whose comparison stays within the pointers a diff may write.
  const per = diffPointerWork(tree(1000, 0), tree(1000, 1), Infinity) / 1000;
  let leaves = Math.floor(DEFAULT_SIZES.diffPointers / per);
  while (diffPointerWork(tree(leaves, 0), tree(leaves, 1), DEFAULT_SIZES.diffPointers) > DEFAULT_SIZES.diffPointers) leaves -= 500;
  const before = tree(leaves, 0);
  const after = tree(leaves, 1);
  const floor = jsonFloor(after, Infinity);
  assert.equal(floor.fit, 'ok');
  const cost = (floor as { size: number; depth: number }).size * (floor as { depth: number }).depth;
  const pointers = diffPointerWork(before, after, Infinity);
  t.diagnostic(`${leaves} numbers; ${compactBytes(after)} bytes, ${(floor as { depth: number }).depth} levels: work ${cost} of ${DEFAULT_SIZES.diffWork}, pointers ${pointers} of ${DEFAULT_SIZES.diffPointers}`);
  assert.equal(compactBytes(after), DEFAULT_SIZES.definitionBytes);
  // Within both bounds, and near them: the diff is made, not passed over for the whole document.
  assert.ok(cost <= DEFAULT_SIZES.diffWork && cost > 0.8 * DEFAULT_SIZES.diffWork, String(cost));
  assert.ok(pointers <= DEFAULT_SIZES.diffPointers && pointers > 0.9 * DEFAULT_SIZES.diffPointers, String(pointers));

  const { folder, drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'tree', definition: before, intent: 'A deep app', by: AGENT })).ok);
  const at = Date.now();
  const r = await drafts.changeDraft({ name: 'tree', patch: [{ op: 'replace', path: '/extensions/com.example.tree', value: (after['extensions'] as Record<string, unknown>)['com.example.tree'] }], intent: 'Change every number', by: AGENT });
  const ms = Date.now() - at;
  t.diagnostic(`the costliest comparison took ${ms} ms in all`);
  assert.equal(r.ok, true, JSON.stringify(r).slice(0, 400));
  assert.ok(ms < STATED_MS, `${ms} ms`);
  assert.equal(readHistoryFile(folder, 'tree').entries.length, 2);
});
