import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digest } from '../src/canonical.ts';
import { HistoryError, appendHistory, createHistory, replayHistory, undoLast } from '../src/history.ts';
import type { History } from '../src/history.ts';
import { deepEqualJson } from '../src/patch.ts';

const by = { kind: 'agent' as const, id: 'builder' };

const v1 = { oad: '0.2', id: 'com.example.trip', version: '1.0.0', meta: { name: 'Trip', description: 'Saves for a trip.' } };
const v2 = { ...v1, version: '1.1.0', state: { goal: { type: 'number', initial: 5000 } } };
const v3 = { ...v2, version: '1.2.0', state: { goal: { type: 'number', initial: 6000, description: 'Target' } } };

async function build(): Promise<History> {
  let h = createHistory('com.example.trip');
  h = await appendHistory(h, {}, v1, { by, intent: 'Make a trip savings app', at: '2026-01-01T10:00:00Z' });
  h = await appendHistory(h, v1, v2, { by, intent: 'Add a goal' });
  h = await appendHistory(h, v2, v3, { by: { kind: 'person', id: 'sam' }, intent: 'Raise the goal to 6000', at: '2026-01-02T09:30:00.250Z' });
  return h;
}

test('appendHistory records patch, digest, version, author and time', async () => {
  const h = await build();
  assert.equal(h.oadHistory, '0.2');
  assert.equal(h.entries.length, 3);
  assert.deepEqual(h.entries.map((e) => e.version), ['1.0.0', '1.1.0', '1.2.0']);
  assert.equal(h.entries[0]!.at, '2026-01-01T10:00:00Z');
  assert.match(h.entries[1]!.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/);
  assert.equal(h.entries[2]!.digest, await digest(v3));
  assert.deepEqual(h.entries[2]!.by, { kind: 'person', id: 'sam' });
  assert.ok(h.entries[2]!.patch.length > 0);
});

test('appendHistory does not modify the history it is given', async () => {
  const h = createHistory('com.example.trip');
  const next = await appendHistory(h, {}, v1, { by, intent: 'Start' });
  assert.equal(h.entries.length, 0);
  assert.equal(next.entries.length, 1);
});

test('appendHistory refuses a before document that is not the head', async () => {
  const h = await build();
  await assert.rejects(appendHistory(h, v1, v2, { by, intent: 'Again' }), (e: unknown) => e instanceof HistoryError && e.code === 'history.headMismatch');
  await assert.rejects(appendHistory(createHistory('x.y'), { a: 1 }, v1, { by, intent: 'x' }), (e: unknown) => e instanceof HistoryError && e.code === 'history.headMismatch');
  await assert.rejects(appendHistory(createHistory('x.y'), {}, { a: 1 }, { by, intent: 'x' }), (e: unknown) => e instanceof HistoryError && e.code === 'history.invalid');
  await assert.rejects(appendHistory({} as History, {}, v1, { by, intent: 'x' }), (e: unknown) => e instanceof HistoryError && e.code === 'history.invalid');
});

test('replayHistory rebuilds the document from nothing', async () => {
  const h = await build();
  const r = await replayHistory(h);
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.ok(deepEqualJson(r.document, v3));
});

test('replayHistory reports tampering with the index of the entry', async () => {
  const h = await build();
  const tampered: History = JSON.parse(JSON.stringify(h));
  tampered.entries[1]!.patch.push({ op: 'add', path: '/extra', value: true });
  const r = await replayHistory(tampered);
  assert.equal(r.ok, false);
  assert.deepEqual(r.errors.map((e) => [e.index, e.code]), [[1, 'history.digestMismatch']]);

  const broken: History = JSON.parse(JSON.stringify(h));
  broken.entries[2]!.patch = [{ op: 'remove', path: '/missing' }];
  const r2 = await replayHistory(broken);
  assert.deepEqual(r2.errors.map((e) => [e.index, e.code]), [[2, 'history.patchFailed']]);
});

test('replayHistory with a base', async () => {
  let h = createHistory('com.example.trip', { version: '1.0.0', digest: await digest(v1) });
  h = await appendHistory(h, v1, v2, { by, intent: 'Add a goal' });
  assert.equal((await replayHistory(h)).errors[0]!.code, 'history.baseMissing');
  assert.equal((await replayHistory(h, v2)).errors[0]!.code, 'history.baseMismatch');
  const r = await replayHistory(h, v1);
  assert.equal(r.ok, true);
  assert.ok(deepEqualJson(r.document, v2));
});

test('replayHistory never throws on malformed input', async () => {
  for (const bad of [null, 42, 'x', {}, { oadHistory: '0.2', id: 'a.b', entries: 'no' }, { oadHistory: '0.2', id: 'a.b', entries: [null] }, { oadHistory: '0.2', id: 'a.b', entries: [{ patch: [], digest: 'sha256-x' }] }]) {
    const r = await replayHistory(bad as unknown as History);
    assert.equal(r.ok, false);
    assert.ok(r.errors.length === 1);
  }
  const r = await replayHistory({ oadHistory: '0.2', id: 'a.b', entries: [] } as History, { a: 1 });
  assert.equal(r.errors[0]!.code, 'history.baseMismatch');
});

test('undoLast restores the previous document using the inverse patch', async () => {
  const h = await build();
  const { history, document, inverse } = await undoLast(h, v3);
  assert.equal(history.entries.length, 2);
  assert.equal(h.entries.length, 3, 'the input history is unchanged');
  assert.ok(deepEqualJson(document, v2));
  assert.ok(inverse.length > 0);
  const again = await undoLast(history, document);
  assert.ok(deepEqualJson(again.document, v1));
  const first = await undoLast(again.history, again.document);
  assert.ok(deepEqualJson(first.document, {}));
  await assert.rejects(undoLast(first.history, first.document), (e: unknown) => e instanceof HistoryError && e.code === 'history.empty');
});

test('undoLast refuses a document that is not the head', async () => {
  const h = await build();
  await assert.rejects(undoLast(h, v2), (e: unknown) => e instanceof HistoryError && e.code === 'history.digestMismatch');
  await assert.rejects(undoLast(h, { bad: undefined }), (e: unknown) => e instanceof HistoryError && e.code === 'history.digestMismatch');
});

test('undoLast with a base needs the base document', async () => {
  let h = createHistory('com.example.trip', { version: '1.0.0', digest: await digest(v1) });
  h = await appendHistory(h, v1, v2, { by, intent: 'Add a goal' });
  await assert.rejects(undoLast(h, v2), (e: unknown) => e instanceof HistoryError && e.code === 'history.baseMissing');
  const { document } = await undoLast(h, v2, v1);
  assert.ok(deepEqualJson(document, v1));
});

test('histories with prototype-named keys stay data', async () => {
  const doc = JSON.parse('{"version":"1.0.0","__proto__":{"polluted":true}}');
  let h = createHistory('com.example.x');
  h = await appendHistory(h, {}, doc, { by, intent: 'odd keys' });
  const r = await replayHistory(JSON.parse(JSON.stringify(h)));
  assert.equal(r.ok, true);
  assert.ok(deepEqualJson(r.document, doc));
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined);
});

test('appendHistory records who agreed to a change, and a history with approvals replays and validates', async () => {
  let h = createHistory('com.example.trip');
  h = await appendHistory(h, {}, v1, { by, intent: 'Start', at: '2026-01-01T10:00:00Z' });
  h = await appendHistory(h, v1, v2, { by, intent: 'Add a goal', approvedBy: { kind: 'person', id: 'sam' } });
  assert.equal(h.entries[0]!.approvedBy, undefined);
  assert.deepEqual(h.entries[1]!.approvedBy, { kind: 'person', id: 'sam' });
  const replayed = await replayHistory(h);
  assert.equal(replayed.ok, true);
  const { validateDocument } = await import('@openappdefinition/schema');
  assert.deepEqual(validateDocument('history', h).issues, []);
});

test('only a person agrees to a change', async () => {
  const h = createHistory('com.example.trip');
  await assert.rejects(
    appendHistory(h, {}, v1, { by, intent: 'Start', approvedBy: { kind: 'agent', id: 'helper' } as never }),
    (e: unknown) => e instanceof HistoryError && e.code === 'history.invalid',
  );
  const bad = { oadHistory: '0.2', id: 'com.example.trip', entries: [{ version: '1.0.0', at: '2026-01-01T10:00:00Z', by, approvedBy: { kind: 'person' }, intent: 'x', patch: [], digest: await digest({}) }] };
  const result = await replayHistory(bad as never);
  assert.equal(result.ok, false);
  assert.equal(result.errors[0]!.code, 'history.invalid');
});
