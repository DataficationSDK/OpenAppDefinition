import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, def, loadOk, makeHost, ticks } from './helpers.ts';
import type { HostConfig } from '../src/types.ts';

const ctx = { surface: null } as const;
const LOOKUP = 'org.openappdefinition.test:lookup';

/** An app whose `pick` asks the person (an interactive operation) and whose `get` does not; both providers never answer. */
async function hanging(config: Partial<HostConfig>) {
  const kv = new FakeProvider('com.example.kv', LOOKUP, { pick: () => new Promise(() => {}), get: () => new Promise(() => {}) });
  const { host, clock } = makeHost({ providers: [kv], ...config });
  const app = await loadOk(
    host,
    def({
      capabilities: { kv: { contract: 't:lookup', description: 'V.' } },
      grants: { r: { capability: 'kv', scopes: ['lookup.read'], reason: 'R.' } },
      actions: {
        pick: { description: 'P.', steps: [{ call: 'kv.pick', as: 'v' }, { return: '=v' }] },
        get: { description: 'G.', steps: [{ call: 'kv.get', with: { key: 'a' }, as: 'v' }, { return: '=v' }] },
      },
    }),
  );
  await app.open('visual');
  return { app, clock, kv };
}

/** Settles to the invocation's outcome, or 'waiting' when it has not ended yet. */
async function outcome(p: Promise<{ ok: boolean; error?: { code: string; message: string } }>): Promise<'waiting' | { code: string; message: string } | 'ok'> {
  let got: 'waiting' | { code: string; message: string } | 'ok' = 'waiting';
  void p.then((r) => (got = r.ok ? 'ok' : { code: r.error!.code, message: r.error!.message }));
  await ticks();
  return got;
}

test('a call of an interactive operation outlasts the call limit and ends at its own limit', async () => {
  const { app, clock, kv } = await hanging({ callTimeoutMs: 1000, interactiveTimeoutMs: 5000 });
  const pick = app.invoke('pick', {}, ctx);
  await ticks();
  assert.equal(kv.count('pick'), 1);
  clock.advance(1000);
  assert.equal(await outcome(pick), 'waiting', 'still waiting on the person after the call limit');
  assert.equal(kv.calls[0]!.signal.aborted, false);
  clock.advance(3999);
  assert.equal(await outcome(pick), 'waiting', 'still waiting a moment before its own limit');
  clock.advance(1);
  assert.deepEqual(await outcome(pick), { code: 'capability.failed', message: 'kv.pick did not answer within 5000 ms' });
  assert.equal(kv.calls[0]!.signal.aborted, true, 'the provider is told the call ended');
});

test('a call of an operation that is not interactive ends at the call limit as before', async () => {
  const { app, clock, kv } = await hanging({ callTimeoutMs: 1000, interactiveTimeoutMs: 5000 });
  const get = app.invoke('get', {}, ctx);
  await ticks();
  assert.equal(kv.count('get'), 1);
  clock.advance(999);
  assert.equal(await outcome(get), 'waiting');
  clock.advance(1);
  assert.deepEqual(await outcome(get), { code: 'capability.failed', message: 'kv.get did not answer within 1000 ms' });
  assert.equal(kv.calls[0]!.signal.aborted, true);
});

test('by default a call of an interactive operation waits ten minutes, and every other call thirty seconds', async () => {
  const { app, clock } = await hanging({});
  const get = app.invoke('get', {}, ctx);
  await ticks();
  clock.advance(30_000);
  assert.deepEqual(await outcome(get), { code: 'capability.failed', message: 'kv.get did not answer within 30000 ms' });
  const pick = app.invoke('pick', {}, ctx);
  await ticks();
  clock.advance(30_000);
  assert.equal(await outcome(pick), 'waiting', 'a step of the person is not cut off at thirty seconds');
  clock.advance(600_000 - 30_000 - 1);
  assert.equal(await outcome(pick), 'waiting');
  clock.advance(1);
  assert.deepEqual(await outcome(pick), { code: 'capability.failed', message: 'kv.pick did not answer within 600000 ms' });
});
