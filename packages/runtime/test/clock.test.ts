import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ManualClock, MemoryStorage, SeededRandom } from '../src/index.ts';

test('ManualClock fires due timers in order, at their due time', () => {
  const c = new ManualClock('2026-01-01T00:00:00Z');
  const seen: string[] = [];
  c.setTimer(() => seen.push(`b@${c.now()}`), 200);
  c.setTimer(() => {
    seen.push(`a@${c.now()}`);
    c.setTimer(() => seen.push(`c@${c.now()}`), 50);
  }, 100);
  const cancelled = c.setTimer(() => seen.push('never'), 120);
  c.clearTimer(cancelled);
  c.advance(160);
  assert.deepEqual(seen, ['a@2026-01-01T00:00:00.100Z', 'c@2026-01-01T00:00:00.150Z']);
  assert.equal(c.now(), '2026-01-01T00:00:00.160Z');
  c.advance(1000);
  assert.deepEqual(seen.at(-1), 'b@2026-01-01T00:00:00.200Z');
  assert.equal(c.pending, 0);
});

test('SeededRandom is deterministic', () => {
  const a = new SeededRandom(3);
  const b = new SeededRandom(3);
  assert.equal(a.uuid(), b.uuid());
  assert.equal(a.random(), b.random());
});

test('MemoryStorage versions saves and refuses stale ones', async () => {
  const s = new MemoryStorage();
  const key = { app: 'a.b', instance: 'i', scope: 'shared' as const, person: '', device: '', entry: 'x' };
  const seen: unknown[] = [];
  s.subscribe(key, (r) => seen.push(r.value));
  const first = await s.save(key, 1, null);
  assert.ok(first.ok);
  const stale = await s.save(key, 2, null);
  assert.equal(stale.ok, false);
  assert.deepEqual(!stale.ok && stale.current?.value, 1);
  assert.ok((await s.save(key, 3, first.ok ? first.version : null)).ok);
  assert.deepEqual(seen, [1, 3]);
  assert.deepEqual((await s.load(key))?.value, 3);
});
