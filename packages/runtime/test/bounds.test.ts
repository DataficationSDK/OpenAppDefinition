/**
 * What one principal can make grow is bounded: work waiting per session and
 * per instance, sessions per person and per instance, people whose values an
 * instance keeps, and listeners per session. Every bound is shown by counts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, agentFor, alice, bob, carol, def, loadOk, makeHost, openSession, ticks } from './helpers.ts';

function slowApp() {
  let release: () => void = () => {};
  const seen: unknown[] = [];
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', {
    get: () => new Promise((r) => (release = () => r('v'))),
    put: (i) => (seen.push(i), true),
  });
  const d = def({
    capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
    grants: { kv: { capability: 'kv', scopes: ['lookup.read', 'lookup.write'], reason: 'Store.' } },
    actions: {
      slow: { description: 'Slow.', steps: [{ call: 'kv.get', with: { key: 'k' } }] },
      put: { description: 'Put.', input: { value: { type: 'string', description: 'V.' } }, steps: [{ call: 'kv.put', with: { key: 'k', value: '=input.value' } }] },
    },
    surfaces: { agent: {} },
  });
  return { kv, d, release: () => release(), seen };
}

test('work waiting is bounded per session and per instance; work beyond is refused at once, before its input is read', async () => {
  const { kv, d, release, seen } = slowApp();
  const { host } = makeHost({ providers: [kv], maxQueuedPerSession: 3, maxQueued: 5 });
  const a = await loadOk(host, d, alice, 'q');
  const b = await openSession(host, a, bob);
  const slow = a.invoke('slow', {});
  await ticks();
  const queued = [a.invoke('put', { value: '1' }), a.invoke('put', { value: '2' })];
  // A getter would run if the input were read: it must not be.
  let read = 0;
  const input = { get value() { read++; return 'x'; } };
  const refused = await a.invoke('put', input);
  assert.equal(!refused.ok && refused.error.code, 'action.failed');
  assert.equal(read, 0, 'the refused input was never read');
  // The instance takes two more from Bob, then refuses him too.
  const fromBob = [b.invoke('put', { value: 'b1' }), b.invoke('put', { value: 'b2' })];
  const bobRefused = await b.invoke('put', { value: 'b3' });
  assert.equal(!bobRefused.ok && bobRefused.error.code, 'action.failed');
  release();
  assert.ok((await slow).ok);
  for (const r of await Promise.all([...queued, ...fromBob])) assert.ok(r.ok);
  assert.equal(seen.length, 4);
  // Once the work drains, more is taken again.
  assert.ok((await a.invoke('put', { value: 'again' })).ok);
});

test('sessions are bounded per person, so one member cannot keep the owner out', async () => {
  const { host } = makeHost({ maxSessionsPerPerson: 2, maxSessions: 10 });
  const d = def({ state: { n: { type: 'integer', initial: 0 } } });
  const a = await loadOk(host, d, alice, 'p');
  await openSession(host, a, bob);
  await openSession(host, a, bob);
  const third = await host.load(d, { principal: bob, instance: 'p' });
  assert.equal(third.ok, false);
  assert.match(!third.ok ? third.error.message : '', /this person has as many sessions/);
  const owner = await host.load(d, { principal: alice, instance: 'p' });
  assert.ok(owner.ok);
});

test('a dismissed person with no session leaves the table of people; their stored values stay for if they come back', async () => {
  const { host } = makeHost({ maxPeople: 2 });
  const d = def({ state: { mine: { type: 'string[]', initial: [] } }, actions: { note: { description: 'N.', input: { t: { type: 'string', description: 'T.' } }, steps: [{ append: 'state.mine', value: '=input.t' }] } } });
  const a = await loadOk(host, d, alice, 'p');
  const b = await openSession(host, a, bob);
  await b.invoke('note', { t: 'kept' });
  host.admit(a.ref, carol);
  assert.equal((await host.load(d, { principal: carol, instance: 'p' })).ok, false, 'two people are kept already');
  host.dismiss(a.ref, bob);
  const c = await loadOk(host, d, carol, 'p');
  assert.ok(c.session.person?.id === 'carol');
  await c.dispose();
  host.admit(a.ref, bob);
  // Carol left with no session and still holds access: she keeps her place, so Bob has none.
  assert.equal((await host.load(d, { principal: bob, instance: 'p' })).ok, false);
  host.dismiss(a.ref, carol);
  const back = await loadOk(host, d, bob, 'p');
  assert.deepEqual(back.snapshot().state['mine'], ['kept']);
});

test('listeners per session are bounded', async () => {
  const { host } = makeHost({ maxListeners: 3 });
  const a = await loadOk(host, def({ state: { n: { type: 'integer', initial: 0 } } }), alice, 'l');
  const offs = [a.subscribe(() => {}), a.onEvent(() => {}), a.subscribe(() => {})];
  assert.throws(() => a.subscribe(() => {}), RangeError);
  offs[0]!();
  offs[0]!();
  assert.doesNotThrow(() => a.onEvent(() => {}));
  assert.throws(() => a.onEvent(() => {}), RangeError);
  void agentFor;
});
