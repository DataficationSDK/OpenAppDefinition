/**
 * The indented text of a document is built only when it is known to fit:
 * a walk of the value works out how much indenting adds before any text is
 * written, so a deep document inside every bound is written compact without
 * its indented text ever being built.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { documentText, indentedExtra } from '../src/drafts-files.ts';
import { historyText, MAX_HISTORY_BYTES } from '../src/drafts-history.ts';
import { MAX_LOOK_FILE_BYTES } from '../src/look.ts';
import { AGENT, counter, readHistoryFile, tempDrafts } from './drafts-fixtures.ts';

/** A list nested `depth` deep above `n` zeros: small as compact JSON, about `depth` times larger indented. */
function deepList(depth: number, n: number, leaf = 0): unknown {
  let v: unknown = new Array(n).fill(leaf);
  for (let i = 0; i < depth; i++) v = [v];
  return v;
}

/** Counts every indented text JSON.stringify builds while `run` runs, and the longest. */
async function watchingIndented<T>(run: () => Promise<T>): Promise<{ result: T; calls: number; longest: number }> {
  const real = JSON.stringify;
  let calls = 0;
  let longest = 0;
  JSON.stringify = function (value: unknown, replacer?: unknown, space?: string | number): string {
    const out = real(value, replacer as never, space);
    if (space !== undefined) {
      calls++;
      if (typeof out === 'string' && out.length > longest) longest = out.length;
    }
    return out;
  } as typeof JSON.stringify;
  try {
    return { result: await run(), calls, longest };
  } finally {
    JSON.stringify = real;
  }
}

/** A small generator of the same numbers on every run. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

const AWKWARD = ['', 'plain', 'quote " and \\ back', 'line\nbreak\ttab\u0001\u001f', 'café', '\u{1f600} emoji', '\ud800 lone', 'tail \udc00', '  ', 'k'.repeat(300)];

function shape(next: () => number, depth: number): unknown {
  const r = next();
  if (depth <= 0 || r < 0.25) {
    const p = next();
    if (p < 0.2) return AWKWARD[Math.floor(next() * AWKWARD.length)];
    if (p < 0.4) return Math.floor(next() * 1e6) - 5e5;
    if (p < 0.5) return next() * 1e-10;
    if (p < 0.6) return next() < 0.5;
    if (p < 0.7) return null;
    if (p < 0.85) return [];
    return {};
  }
  const count = Math.floor(next() * 4);
  if (r < 0.6) return Array.from({ length: count }, () => shape(next, depth - 1));
  const o: Record<string, unknown> = {};
  for (let i = 0; i < count; i++) o[`${AWKWARD[Math.floor(next() * AWKWARD.length)]}${i}`] = shape(next, depth - 1);
  return o;
}

test('what indenting adds is worked out exactly, in characters and in bytes, for every shape', () => {
  const next = seeded(20261124);
  const shapes: unknown[] = [deepList(60, 3), { a: { b: { c: { d: { e: {} } } } } }, [[], {}, [[]], { x: [] }], { ['long key '.repeat(50)]: 'v' }, AWKWARD, { und: undefined, fn: () => 1, kept: 1 }];
  let o: unknown = 'end';
  for (let i = 0; i < 80; i++) o = { [`level ${i} é`]: o, s: '"\\' };
  shapes.push(o);
  for (let i = 0; i < 400; i++) shapes.push(shape(next, 1 + Math.floor(next() * 12)));
  for (const v of shapes) {
    const compact = JSON.stringify(v);
    const pretty = JSON.stringify(v, null, 2);
    const extra = indentedExtra(v, Infinity);
    assert.ok(extra >= pretty.length - compact.length, 'never below the indented length');
    assert.equal(extra, pretty.length - compact.length);
    assert.equal(extra, Buffer.byteLength(pretty, 'utf8') - Buffer.byteLength(compact, 'utf8'));
    // With a limit, the walk gives the same sum or a number above the limit, and above it only when the sum is.
    const limit = Math.floor(next() * (extra + 10));
    const bounded = indentedExtra(v, limit);
    if (extra <= limit) assert.equal(bounded, extra);
    else assert.ok(bounded > limit);
  }
});

test('the walk stops as soon as the sum passes its limit', () => {
  const v = deepList(240, 20_000);
  const all = { steps: 0 };
  assert.equal(indentedExtra(v, Infinity, all), JSON.stringify(v, null, 2).length - JSON.stringify(v).length);
  assert.equal(all.steps, 240 + 1 + 20_000);
  const bounded = { steps: 0 };
  const limit = 2 * 1024 * 1024;
  assert.ok(indentedExtra(v, limit, bounded) > limit);
  // It passes the limit at the list of zeros, before it visits any of them.
  assert.ok(bounded.steps <= 242, `${bounded.steps} steps`);
  // A limit already passed takes no step at all.
  const none = { steps: 0 };
  assert.ok(indentedExtra(v, -1, none) > -1);
  assert.equal(none.steps, 0);
});

test('a file is written indented, byte for byte as JSON.stringify indents it, when that fits, and compact otherwise', () => {
  const doc = counter();
  const pretty = `${JSON.stringify(doc, null, 2)}\n`;
  const compact = `${JSON.stringify(doc)}\n`;
  assert.equal(documentText(doc, MAX_LOOK_FILE_BYTES), pretty);
  assert.equal(documentText(doc, Buffer.byteLength(pretty, 'utf8')), pretty);
  assert.equal(documentText(doc, Buffer.byteLength(pretty, 'utf8') - 1), compact);
  const accented = counter({ meta: { name: 'Café \u{1f600}', description: 'Counts "presses".' } });
  const prettyAccented = `${JSON.stringify(accented, null, 2)}\n`;
  assert.equal(documentText(accented, Buffer.byteLength(prettyAccented, 'utf8')), prettyAccented);
  assert.equal(documentText(accented, Buffer.byteLength(prettyAccented, 'utf8') - 1), `${JSON.stringify(accented)}\n`);
});

test('a deep history is written compact without its indented text being built, and an ordinary one indented as before', async () => {
  const doc = counter({ extensions: { 'com.example.deep': { v: deepList(240, 30_000) } } });
  const entry = { version: '1.0.0', at: '2026-11-01T00:00:00Z', by: AGENT, intent: 'x', patch: [{ op: 'replace' as const, path: '', value: doc }], digest: 'sha256:00' };
  const history = { oadHistory: '0.2' as const, id: 'com.example.counter', entries: [entry, entry, entry] };
  const watched = await watchingIndented(async () => historyText(history));
  assert.equal(watched.result, `${JSON.stringify(history)}\n`);
  assert.ok(Buffer.byteLength(watched.result!, 'utf8') <= MAX_HISTORY_BYTES);
  assert.equal(watched.calls, 0, 'the indented text was never built');
  const small = { oadHistory: '0.2' as const, id: 'com.example.counter', entries: [{ ...entry, patch: [{ op: 'replace' as const, path: '', value: counter() }] }] };
  assert.equal(historyText(small), `${JSON.stringify(small, null, 2)}\n`);
});

test('a change to a deep definition inside every bound is made and recorded, and no indented text longer than its bound is built', async (t) => {
  // Drafts of at most 1 MiB, whose files hold 6 MiB: the definition indented would be more.
  const { folder, drafts } = await tempDrafts(t, { maxDefinitionBytes: 1024 * 1024 });
  const made = await drafts.createDraft({ name: 'deep', definition: counter({ extensions: { 'com.example.deep': { v: deepList(240, 20_000) } } }), intent: 'Make it', by: AGENT });
  assert.ok(made.ok, JSON.stringify(made).slice(0, 400));
  for (let i = 1; i <= 2; i++) {
    const watched = await watchingIndented(() => drafts.changeDraft({ name: 'deep', patch: [{ op: 'replace', path: '/extensions/com.example.deep', value: { v: deepList(240, 20_000, i) } }], intent: `Change ${i}`, by: AGENT }));
    assert.ok(watched.result.ok, JSON.stringify(watched.result).slice(0, 400));
    assert.ok(watched.longest <= drafts.sizes.fileBytes, `an indented text of ${watched.longest} characters was built`);
  }
  const text = readFileSync(join(folder, 'deep', 'app.oad.json'), 'utf8');
  assert.equal(text, `${JSON.stringify(JSON.parse(text))}\n`, 'the definition is written compact');
  const history = readHistoryFile(folder, 'deep');
  assert.deepEqual(history.entries.map((e) => e.intent), ['Make it', 'Change 1', 'Change 2']);
  const historyFile = readFileSync(join(folder, 'deep', 'app.oad.history.json'), 'utf8');
  assert.equal(historyFile, `${JSON.stringify(history)}\n`, 'the history is written compact');
});

test('an ordinary draft keeps its files indented, byte for byte', async (t) => {
  const { folder, drafts } = await tempDrafts(t);
  const made = await drafts.createDraft({ name: 'counter', definition: counter(), intent: 'Make it', by: AGENT });
  assert.ok(made.ok);
  for (const file of ['app.oad.json', 'app.oad.history.json']) {
    const text = readFileSync(join(folder, 'counter', file), 'utf8');
    assert.equal(text, `${JSON.stringify(JSON.parse(text), null, 2)}\n`, file);
  }
});
