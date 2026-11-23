/**
 * What one principal can make grow is bounded: work waiting per session and
 * per instance, sessions per person and per instance, people whose values an
 * instance keeps, and listeners per session. Every bound is shown by counts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, advance, agentFor, alice, bob, carol, def, loadOk, makeHost, openSession, ticks } from './helpers.ts';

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

test('acts that write records kept for the life of the instance are bounded per person in any hour; past the bound they are refused and write nothing', async () => {
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { get: () => 'v', put: () => true });
  const { host, clock } = makeHost({ providers: [kv], maxGrantChangesPerPerson: 4 });
  const d = def({
    capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
    grants: { kv: { capability: 'kv', scopes: ['lookup.read'], reason: 'Store.', required: false } },
    surfaces: { agent: {} },
  });
  const owner = await loadOk(host, d, alice, 'r');
  const member = await openSession(host, owner, bob);
  const helper = agentFor(bob, 'bobs-agent');
  // A refusal for another reason counts nothing.
  assert.equal(member.undelegate(helper).ok, false);
  for (let i = 0; i < 2; i++) {
    assert.ok(member.delegate(helper, {}).ok);
    assert.ok(member.undelegate(helper).ok);
  }
  const kept = host.audit.keptSize;
  const size = host.audit.size;
  const refused = member.delegate(helper, {});
  assert.equal(!refused.ok && refused.error.code, 'action.failed');
  assert.equal(host.audit.keptSize, kept, 'nothing kept for life is written');
  assert.equal(host.audit.size, size, 'nothing at all is written');
  // Each person has a bound of their own, and the owner is bounded like anyone: declining and allowing count.
  for (let i = 0; i < 2; i++) {
    assert.ok(owner.decline('kv').ok);
    assert.ok(owner.allow('kv').ok);
  }
  const past = owner.decline('kv');
  assert.equal(!past.ok && past.error.code, 'action.failed');
  assert.equal(owner.grants().find((g) => g.key === 'kv')?.status, 'held');
  // An hour later the acts no longer count.
  await advance(clock, owner, 3_600_001);
  assert.ok(member.delegate(helper, {}).ok);
  assert.ok(owner.decline('kv').ok);
});

test('the bound on acts that write records kept for life is kept by the host: it holds across the instance stopping and starting again, per instance and per person', async () => {
  const { host } = makeHost({ maxGrantChangesPerPerson: 4 });
  const d = def({ state: { n: { type: 'integer', initial: 0 } }, surfaces: { agent: {} } });
  const owner = await loadOk(host, d, alice, 'r');
  host.admit(owner.ref, bob, {});
  await owner.dispose();
  const helper = agentFor(bob, 'helper');
  let accepted = 0;
  // Bob closes every session (the instance stops) and loads again, five times, while the clock stands still.
  for (let round = 0; round < 5; round++) {
    const b = await loadOk(host, d, bob, 'r');
    for (let i = 0; i < 5; i++) if ((i % 2 === 0 ? b.delegate(helper) : b.undelegate(helper)).ok) accepted++;
    await b.dispose();
    await ticks();
  }
  assert.equal(accepted, 4);
  // Another instance of the same app has a count of its own.
  const other = await loadOk(host, d, alice, 'other');
  host.admit(other.ref, bob, {});
  const b2 = await openSession(host, other, bob);
  assert.ok(b2.delegate(helper).ok);
  // Another person's sessions, opened and closed, leave Bob's count as it was; Carol has her own.
  const b = await loadOk(host, d, bob, 'r');
  assert.equal(b.delegate(helper).ok, false);
  const a = await loadOk(host, d, alice, 'r');
  host.admit(a.ref, carol, {});
  const c = await openSession(host, a, carol);
  assert.ok(c.delegate(agentFor(carol, 'helper')).ok);
  await c.dispose();
  await a.dispose();
  await b.dispose();
  await ticks();
  const again = await loadOk(host, d, bob, 'r');
  const refused = again.delegate(helper);
  assert.equal(!refused.ok && refused.error.code, 'action.failed');
});

test('at most 64 units of one capability event subscription wait at one place; the rest are dropped and noted once a minute with a count', async () => {
  const desk = new FakeProvider('com.example.desk', 'org.openappdefinition.test:desk', { status: () => 'open' });
  const { host, clock } = makeHost({ providers: [desk] });
  const d = def({
    capabilities: { desk: { contract: 't:desk', description: 'Desk.', config: { team: 'red' } } },
    grants: { desk: { capability: 'desk', scopes: ['desk.read'], reason: 'Read.' } },
    state: { heard: { type: 'integer', initial: 0 } },
    rules: { ring: { description: 'R.', when: { event: 'desk.rang' }, do: [{ set: 'state.heard', to: '=state.heard + 1' }] } },
  });
  const a = await loadOk(host, d, alice, 'w');
  await a.open('visual');
  await a.settled();
  for (let i = 0; i < 20_000; i++) desk.emit('rang', {});
  await a.settled();
  assert.equal(a.snapshot().state['heard'], 64);
  const dropped = () => host.audit.query({ app: a.ref, kind: 'event' }).filter((r) => (r.data as Record<string, unknown>)['dropped'] === true);
  assert.equal(dropped().length, 1, 'one record for the minute');
  assert.equal((dropped()[0] as { count?: number }).count, 20_000 - 64);
  // Once the waiting units ran, events are taken again; a drop in a later minute is a record of its own.
  desk.emit('rang', {});
  await a.settled();
  assert.equal(a.snapshot().state['heard'], 65);
  clock.advance(2 * 60_000);
  for (let i = 0; i < 70; i++) desk.emit('rang', {});
  await a.settled();
  assert.equal(a.snapshot().state['heard'], 65 + 64);
  assert.equal(dropped().length, 2);
});
