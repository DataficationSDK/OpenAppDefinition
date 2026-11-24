/**
 * The bounds a patch is held to as it is applied: no operation, and no
 * sequence of operations, makes a definition larger or deeper than a draft
 * holds, and a copy or a move is measured before it is made.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { DraftRefusal } from '../src/drafts.ts';
import { AGENT, counter, readDefinition, readHistoryFile, tempDrafts } from './drafts-fixtures.ts';

function refused(r: { ok: boolean }): DraftRefusal {
  assert.equal(r.ok, false, JSON.stringify(r).slice(0, 500));
  return r as DraftRefusal;
}

function chain(levels: number): Record<string, unknown> {
  let c: Record<string, unknown> = {};
  for (let i = 0; i < levels; i++) c = { a: c };
  return c;
}

test('a copy of a value nested deep into a deep place is refused before it is made, and the copies after it never run', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'x', by: AGENT })).ok);
  // A chain 250 deep, copied into its own deepest object, then the whole document copied 16 times: each copy would double it.
  const patch: Record<string, unknown>[] = [
    { op: 'add', path: '/zz', value: chain(250) },
    { op: 'copy', from: '/zz', path: `/zz${'/a'.repeat(250)}/b` },
  ];
  for (let k = 1; k <= 16; k++) patch.push({ op: 'copy', from: '', path: `/c${k}` });
  const started = Date.now();
  const r = refused(await drafts.changeDraft({ name: 'counter', patch, intent: 'grow', by: AGENT }));
  // Only a blow-up is caught here: the refusal takes milliseconds, and the doubling it stops took many seconds and then the whole heap.
  assert.ok(Date.now() - started < 10_000);
  assert.match(r.message, /^The patch was not applied: operation 1 \(copy \/zz\/a\/a/);
  assert.match(r.message, /would nest the definition more than 256 levels deep/);
  assert.equal(readHistoryFile(folder, 'counter').entries.length, 1);
  assert.equal(readDefinition(folder, 'counter')['zz'], undefined);
});

test('a sequence of adds, each within the bounds, is refused at the one that takes the definition past them', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'x', by: AGENT })).ok);
  const adds = Array.from({ length: 200 }, (_, i) => ({ op: 'add', path: `/p${i}`, value: 'z'.repeat(6000) }));
  const r = refused(await drafts.changeDraft({ name: 'counter', patch: adds, intent: 'grow', by: AGENT }));
  const at = /^The patch was not applied: operation (\d+) \(add \/p(\d+)\) would make the definition larger than 1048576 bytes as JSON/.exec(r.message);
  assert.ok(at !== null, r.message);
  // 6000 characters and their quotes, key and comma, from a counter of under a kilobyte: the 175th add passes 1 MiB.
  assert.equal(at[1], at[2]);
  assert.equal(Number(at[1]), 174);

  // Depth the same way: each add is shallow, the second puts its value deep.
  const deep = [
    { op: 'add', path: '/zz', value: chain(200) },
    { op: 'add', path: `/zz${'/a'.repeat(200)}/b`, value: chain(100) },
  ];
  assert.match(refused(await drafts.changeDraft({ name: 'counter', patch: deep, intent: 'deep', by: AGENT })).message, /^The patch was not applied: operation 1 \(add \/zz\/a.*would nest the definition more than 256 levels deep/);
  // And a move of a part into a deep place.
  const moved = [
    { op: 'add', path: '/zz', value: chain(200) },
    { op: 'add', path: '/yy', value: chain(100) },
    { op: 'move', from: '/yy', path: `/zz${'/a'.repeat(200)}/b` },
  ];
  assert.match(refused(await drafts.changeDraft({ name: 'counter', patch: moved, intent: 'deep', by: AGENT })).message, /^The patch was not applied: operation 2 \(move \/zz\/a.*would nest the definition more than 256 levels deep/);
  assert.equal(readHistoryFile(folder, 'counter').entries.length, 1);

  // What a patch takes out counts too: a large part replaced by another as large fits.
  const half = 'h'.repeat(600 * 1024);
  const swap = [
    { op: 'replace', path: '/meta/description', value: half },
    { op: 'remove', path: '/meta/description' },
    { op: 'add', path: '/meta/description', value: half },
    { op: 'replace', path: '/meta/description', value: half.toUpperCase() },
  ];
  assert.ok((await drafts.changeDraft({ name: 'counter', patch: swap, intent: 'swap', by: AGENT })).ok);
});

test('a patch that moves a large part again and again is refused for the work it would take, and nothing is written', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  assert.ok((await drafts.createDraft({ name: 'counter', definition: counter({ meta: { name: 'Counter', description: 'y'.repeat(400 * 1024) } }), intent: 'x', by: AGENT })).ok);
  const moves = Array.from({ length: 200 }, (_, i) => (i % 2 === 0 ? { op: 'move', from: '/meta', path: '/m' } : { op: 'move', from: '/m', path: '/meta' }));
  const r = refused(await drafts.changeDraft({ name: 'counter', patch: moves, intent: 'move', by: AGENT }));
  assert.match(r.message, /^The patch was not applied: operation \d+ \(move \/(m|meta)\) would take more work to check than one patch may/);
  assert.equal(readHistoryFile(folder, 'counter').entries.length, 1);
});
