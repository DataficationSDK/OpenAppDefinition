/**
 * The bounds a patch is held to as it is applied: no operation, and no
 * sequence of operations, makes a definition larger or deeper than a draft
 * holds, and a copy or a move is measured before it is made.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyPatch } from '@openappdefinition/core';
import type { PatchOperation } from '@openappdefinition/core';
import { applyBounded } from '../src/drafts.ts';
import { jsonFloor } from '../src/drafts-files.ts';
import type { DraftRefusal } from '../src/drafts.ts';
import { AGENT, counter, readDefinition, readHistoryFile, tempDrafts } from './drafts-fixtures.ts';

/** The tests that count bytes to the limit run with drafts that hold at most 1 MiB, a limit a drafts folder may be given. */
const MAX_DEFINITION_BYTES = 1024 * 1024;
const ONE_MIB = { maxDefinitionBytes: MAX_DEFINITION_BYTES };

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
  const { folder, drafts } = await tempDrafts(t, ONE_MIB);
  assert.ok((await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'x', by: AGENT })).ok);
  const adds = Array.from({ length: 200 }, (_, i) => ({ op: 'add', path: `/p${i}`, value: 'z'.repeat(6000) }));
  const r = refused(await drafts.changeDraft({ name: 'counter', patch: adds, intent: 'grow', by: AGENT }));
  const at = /^The patch was not applied: operation (\d+) \(add \/p(\d+)\) would make the definition at least 1\.1 MB as JSON, more than the 1 MB a draft holds/.exec(r.message);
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

/** A counter whose vendor extension holds one object of `n` members. */
function wide(n: number): Record<string, unknown> {
  return counter({ extensions: { 'com.example.wide': Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, 0])) } });
}

test('a patch that copies a wide object again and again is refused for the work, before the operation that would pass it, and nothing is written', async (t) => {
  const { folder, drafts } = await tempDrafts(t, ONE_MIB);
  assert.ok((await drafts.createDraft({ name: 'wide', definition: wide(30000), intent: 'x', by: AGENT })).ok);
  for (const [op, at] of [['move', 2], ['replace', 8]] as const) {
    const patch = Array.from({ length: 200 }, (_, i) => (op === 'move' ? { op, from: `/extensions/com.example.wide/k${i}`, path: `/extensions/com.example.wide/m${i}` } : { op, path: `/extensions/com.example.wide/k${i}`, value: 1 }));
    const r = refused(await drafts.changeDraft({ name: 'wide', patch, intent: 'rename', by: AGENT }));
    // Each operation copies the 30000 members once, and a move three times: the bound allows 262144 members copied.
    assert.equal(r.message, `The patch was not applied: operation ${at} (${op} /extensions/com.example.wide/${op === 'move' ? 'm' : 'k'}${at}) does too much work on a large object or list, with any operations before it: each operation copies every object and list on its path, and these have many members. Replace the object or list once with all the changes in its value, or split the patch into smaller patches. Nothing was written.`);
  }
  assert.equal(readHistoryFile(folder, 'wide').entries.length, 1);
  // The advice works: the object replaced once is one copy of the few members above it.
  const value = Object.fromEntries(Array.from({ length: 30000 }, (_, i) => [i < 200 ? `m${i}` : `k${i}`, 0]));
  assert.ok((await drafts.changeDraft({ name: 'wide', patch: [{ op: 'replace', path: '/extensions/com.example.wide', value }], intent: 'rename', by: AGENT })).ok);
});

test('the members a patch is counted as copying are never fewer than the members it copies', () => {
  let seed = 11;
  const rnd = (n: number): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * n);
  };
  const keys = ['a', 'b', 'c', '0', '1', '~', 'x/y'];
  const value = (depth: number): unknown => {
    const kind = depth > 3 ? rnd(3) : rnd(5);
    if (kind === 0) return rnd(9);
    if (kind === 1) return 's';
    if (kind === 2) return null;
    if (kind === 3) return Array.from({ length: rnd(7) }, () => value(depth + 1));
    return Object.fromEntries(Array.from({ length: rnd(7) }, () => [keys[rnd(keys.length)]!, value(depth + 1)]));
  };
  const escape = (k: string): string => k.replace(/~/g, '~0').replace(/\//g, '~1');
  const pointers = (v: unknown, at: string, out: string[]): string[] => {
    out.push(at);
    if (Array.isArray(v)) v.forEach((x, i) => pointers(x, `${at}/${i}`, out));
    else if (v !== null && typeof v === 'object') for (const [k, x] of Object.entries(v)) pointers(x, `${at}/${escape(k)}`, out);
    return out;
  };
  /** The members of the objects inside `v`, which a clone of it defines one by one. */
  const objectMembers = (v: unknown): number => {
    if (Array.isArray(v)) return v.reduce((n: number, x) => n + objectMembers(x), 0);
    if (v !== null && typeof v === 'object') return Object.values(v).reduce((n: number, x) => n + 1 + objectMembers(x), 0);
    return 0;
  };
  const at = (doc: unknown, pointer: string): unknown => {
    let cur = doc;
    for (const t of pointer === '' ? [] : pointer.slice(1).split('/').map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'))) {
      if (cur === null || typeof cur !== 'object' || !Object.hasOwn(cur, t)) return undefined;
      cur = (cur as Record<string, unknown>)[t];
    }
    return cur;
  };
  /** Whether putting a value at `pointer` of `doc` defines a member its parent object did not have. */
  const newMember = (doc: unknown, pointer: string): boolean => {
    if (pointer === '') return false;
    const cut = pointer.lastIndexOf('/');
    const parent = at(doc, pointer.slice(0, cut));
    const key = pointer.slice(cut + 1).replace(/~1/g, '/').replace(/~0/g, '~');
    return parent !== null && typeof parent === 'object' && !Array.isArray(parent) && !Object.hasOwn(parent, key);
  };
  const define = Object.defineProperty;
  const slice = Array.prototype.slice;
  let really = 0;
  let checked = 0;
  for (let round = 0; round < 1500; round++) {
    let doc: unknown = { id: 'x', version: '1.0.0', w: value(0), v: value(0) };
    for (let step = 0; step < 12; step++) {
      const all = pointers(doc, '', []);
      const pick = (): string => (rnd(4) === 0 ? `${all[rnd(all.length)]}/${rnd(2) === 0 ? keys[rnd(keys.length)] : '-'}` : all[rnd(all.length)]!);
      const kind = ['add', 'remove', 'replace', 'move', 'copy', 'test'][rnd(6)]!;
      const path = pick();
      const op = (kind === 'move' || kind === 'copy' ? { op: kind, from: pick(), path } : kind === 'remove' ? { op: kind, path } : { op: kind, path, value: value(2) }) as PatchOperation;
      // What the patch engine copies: every member it defines in an object it is making, and every element of a list it slices.
      let copies = 0;
      Object.defineProperty = function (o: object, k: PropertyKey, d: PropertyDescriptor) {
        if (!Object.hasOwn(o, k)) copies++;
        return define(o, k, d);
      } as typeof Object.defineProperty;
      Array.prototype.slice = function (this: unknown[], ...args: unknown[]) {
        if (args.length === 0) copies += this.length;
        return slice.apply(this, args as [number?, number?]);
      } as typeof Array.prototype.slice;
      let r;
      try {
        r = applyBounded(doc, [op]);
      } finally {
        Object.defineProperty = define;
        Array.prototype.slice = slice;
      }
      if (!r.ok) continue;
      // Not copies: the members of a value cloned into place, and the one member an add puts in an object.
      if (op.op === 'add' || op.op === 'replace') copies -= objectMembers(op.value);
      if (op.op === 'copy') copies -= objectMembers(at(doc, op.from));
      if ((op.op === 'add' || op.op === 'copy') && newMember(doc, op.path)) copies -= 1;
      if (op.op === 'move' && op.from !== op.path && newMember(applyPatch(doc, [{ op: 'remove', path: op.from }]), op.path)) copies -= 1;
      assert.ok(r.copiedMembers >= copies, `${JSON.stringify(op)} on ${JSON.stringify(doc)}: counted ${r.copiedMembers}, copied ${copies}`);
      really += copies;
      checked++;
      doc = r.document;
    }
  }
  assert.ok(checked > 1500 && really > 10000, `${checked} operations copied ${really} members`);
});

test('the floor of a value is never above the length of its JSON, in characters or in bytes', () => {
  let seed = 5;
  const rnd = (n: number): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * n);
  };
  const texts = ['', 'a', 'é', '😀', '"', '\\', '\u0000', '\ud800', 'line\nbreak', 'plain words'];
  const value = (depth: number): unknown => {
    const kind = depth > 4 ? rnd(5) : rnd(7);
    if (kind === 0) return [0, -1, 1.5, 1e21, 123456789][rnd(5)];
    if (kind === 1) return texts[rnd(texts.length)];
    if (kind === 2) return rnd(2) === 0;
    if (kind === 3) return null;
    if (kind === 4) return rnd(3) === 0 ? {} : [];
    if (kind === 5) return Array.from({ length: rnd(5) }, () => value(depth + 1));
    return Object.fromEntries(Array.from({ length: rnd(5) }, () => [texts[rnd(texts.length)]! + String(rnd(3)), value(depth + 1)]));
  };
  let exact = 0;
  for (let i = 0; i < 5000; i++) {
    const v = value(0);
    const text = JSON.stringify(v);
    const f = jsonFloor(v, Infinity);
    assert.ok(f.fit === 'ok' && f.size <= text.length && f.size <= Buffer.byteLength(text, 'utf8'), `${text}: floor ${JSON.stringify(f)}`);
    assert.equal(jsonFloor(v, Buffer.byteLength(text, 'utf8')).fit, 'ok');
    if (f.size === text.length) exact++;
  }
  // Without escapes and wide characters, the floor is the length itself.
  assert.ok(exact > 1000, String(exact));
  for (const v of [[], {}, [[]], [[0]], [0, [], {}], { a: [] }, { a: {}, b: [1, 2] }]) assert.equal((jsonFloor(v, Infinity) as { size: number }).size, JSON.stringify(v).length, JSON.stringify(v));
});

test('a definition within 1 MiB as JSON is not refused as larger, when made or by a patch that empties containers and fills them again', async (t) => {
  const { folder, drafts } = await tempDrafts(t, ONE_MIB);
  // 240000 lists of one number, in 600 lists of 400: a floor that counted a comma for every member would be 240600 bytes too high.
  const def = counter({ extensions: { 'com.example.many': { v: Array.from({ length: 600 }, () => Array.from({ length: 400 }, () => [0])) } } });
  const pad = MAX_DEFINITION_BYTES - 2 - Buffer.byteLength(JSON.stringify(def), 'utf8');
  (def['meta'] as { description: string }).description += 'p'.repeat(pad);
  assert.equal(Buffer.byteLength(JSON.stringify(def), 'utf8'), MAX_DEFINITION_BYTES - 2);
  assert.ok((await drafts.createDraft({ name: 'many', definition: def, intent: 'x', by: AGENT })).ok);
  const at = '/extensions/com.example.many/v/0';
  const patch = [
    { op: 'remove', path: `${at}/0/0` },
    { op: 'add', path: `${at}/0/-`, value: 0 },
    { op: 'move', from: `${at}/2/0`, path: `${at}/3/-` },
    { op: 'move', from: `${at}/3/1`, path: `${at}/2/-` },
    { op: 'add', path: `${at}/1/-`, value: 1 },
  ];
  const r = await drafts.changeDraft({ name: 'many', patch, intent: 'to the byte', by: AGENT });
  assert.ok(r.ok, JSON.stringify(r).slice(0, 400));
  assert.equal(Buffer.byteLength(JSON.stringify(readDefinition(folder, 'many')), 'utf8'), MAX_DEFINITION_BYTES);
  // One byte more is refused.
  assert.match(refused(await drafts.changeDraft({ name: 'many', patch: [{ op: 'add', path: `${at}/1/-`, value: 2 }], intent: 'past it', by: AGENT })).message, /would make the definition at least 1\.1 MB as JSON, more than the 1 MB a draft holds/);
});
