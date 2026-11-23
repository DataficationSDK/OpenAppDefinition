import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ManualClock } from '@openappdefinition/runtime';
import { APPROXIMATE_ACCURACY_METERS, ProviderError, coarsen, directoryProvider, locationProvider } from '../src/index.ts';
import type { GeoPoint } from '../src/index.ts';
import { aborted, agentFor, alice, appA, appB, appFor, bob, carol, connect, ctx, refuses } from './helpers.ts';

const precise: GeoPoint = { latitude: 51.507211, longitude: -0.127586, accuracy: 6.5 };

test('location: approximate positions are coarsened before they leave the provider', async () => {
  const asked: string[] = [];
  const i = await connect(locationProvider({ clock: new ManualClock(), source: (req) => (asked.push(`${req.precision} ${req.person.id}`), { ...precise }) }));
  const approx = (await i.call('current', {}, ctx())) as GeoPoint;
  assert.deepEqual(approx, { latitude: 51.51, longitude: -0.13, accuracy: APPROXIMATE_ACCURACY_METERS });
  assert.ok(Math.abs(approx.latitude - precise.latitude) > 0.001);
  const exact = (await i.call('current', { precision: 'precise' }, ctx())) as GeoPoint;
  assert.deepEqual(exact, precise);
  assert.deepEqual(asked, ['approximate alice', 'precise alice']);
  // Nearby points in the same cell give the same answer; the grid is stable.
  assert.deepEqual(coarsen({ latitude: 51.5001, longitude: -0.1399 }), coarsen({ latitude: 51.5199, longitude: -0.1201 }));
  assert.deepEqual(coarsen(coarsen(precise)), coarsen(precise));
  // Edges stay in range.
  const pole = coarsen({ latitude: 90, longitude: 180 });
  assert.ok(pole.latitude <= 90 && pole.longitude <= 180);
  const south = coarsen({ latitude: -90, longitude: -180 });
  assert.ok(south.latitude >= -90 && south.longitude >= -180);
});

test('location: maxAge reuses a recent position of the same instance only', async () => {
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  let measured = 0;
  const p = locationProvider({ clock, source: () => (measured++, { ...precise }) });
  const a = await connect(p, {}, appA);
  const b = await connect(p, {}, appB);
  await a.call('current', { precision: 'precise' }, ctx());
  assert.equal(measured, 1);
  assert.deepEqual(await a.call('current', { precision: 'precise', maxAge: 'PT5M' }, ctx()), precise);
  assert.deepEqual(await a.call('current', { maxAge: 'PT5M' }, ctx()), coarsen(precise));
  assert.equal(measured, 1);
  await b.call('current', { maxAge: 'PT5M' }, ctx());
  assert.equal(measured, 2);
  clock.advance(6 * 60_000);
  await a.call('current', { precision: 'precise', maxAge: 'PT5M' }, ctx());
  assert.equal(measured, 3);
  // A cached approximate position never satisfies a precise request.
  await a.call('current', { precision: 'approximate' }, ctx());
  assert.equal(measured, 4);
  const back = (await a.call('current', { precision: 'precise', maxAge: 'PT1H' }, ctx())) as GeoPoint;
  assert.equal(measured, 5);
  assert.deepEqual(back, precise);
  // Without maxAge it always measures.
  await a.call('current', { precision: 'precise' }, ctx());
  assert.equal(measured, 6);
});

test('location: the position is the person\'s; one person\'s is never returned for another', async () => {
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  const where: Record<string, GeoPoint> = {
    alice: { latitude: 48.8566, longitude: 2.3522, accuracy: 5 },
    bob: { latitude: 40.7128, longitude: -74.006, accuracy: 5 },
    carol: { latitude: -33.8688, longitude: 151.2093, accuracy: 5 },
  };
  const measured: string[] = [];
  const p = locationProvider({ clock, source: (req) => (measured.push(req.person.id), { ...where[req.person.id]! }) });
  const i = await connect(p, {}, appA);
  assert.deepEqual(await i.call('current', { precision: 'precise' }, ctx()), where['alice']);
  // Within maxAge, a remembered position is reused only for the same person.
  assert.deepEqual(await i.call('current', { precision: 'precise', maxAge: 'PT1H' }, ctx(bob)), where['bob']);
  assert.deepEqual(await i.call('current', { precision: 'precise', maxAge: 'PT1H' }, ctx(appFor(carol))), where['carol']);
  assert.deepEqual(await i.call('current', { precision: 'precise', maxAge: 'PT1H' }, ctx(agentFor(alice))), where['alice']);
  assert.deepEqual(measured, ['alice', 'bob', 'carol'], 'the agent for Alice reused her own position');
  await refuses(i.call('current', {}, ctx(agentFor(null))), /acts for no person/);
  // Remembered positions are bounded.
  const few = await connect(locationProvider({ clock, maxRemembered: 1, source: (req) => (measured.push(req.person.id), { ...where[req.person.id]! }) }));
  await few.call('current', {}, ctx());
  await few.call('current', {}, ctx(bob));
  await few.call('current', { maxAge: 'PT1H' }, ctx());
  assert.deepEqual(measured.slice(3), ['alice', 'bob', 'alice']);
});

test('location: refusals, bad sources and cancellation', async () => {
  // With no source nothing answers for the person's device.
  const none = await connect(locationProvider({ clock: new ManualClock() }));
  const e = await refuses(none.call('current', { precision: 'precise' }, ctx()), /cannot tell where a device is/);
  assert.equal((e as ProviderError).code, 'capability.unavailable');
  const i = await connect(locationProvider({ clock: new ManualClock(), source: () => ({ latitude: 0, longitude: 0, accuracy: 10 }) }));
  assert.deepEqual(await i.call('current', { precision: 'precise' }, ctx()), { latitude: 0, longitude: 0, accuracy: 10 });
  await refuses(i.call('current', { precision: 'exact' }, ctx()), /precision/);
  await refuses(i.call('current', { maxAge: '5 minutes' }, ctx()), /duration/);
  await refuses(i.call('current', { maxAge: '-PT5M' }, ctx()), /duration/);
  await refuses(i.call('current', {}, ctx(alice, aborted())), /cancelled/);
  await refuses(i.call('watch', {}, ctx()), /no operation/);
  for (const bad of [{ latitude: 91, longitude: 0 }, { latitude: 0, longitude: Number.NaN }, { latitude: 0, longitude: 0, accuracy: -1 }, null]) {
    const j = await connect(locationProvider({ clock: new ManualClock(), source: () => bad as GeoPoint }));
    await refuses(j.call('current', {}, ctx()), /could not be determined/);
  }
  const k = await connect(locationProvider({ clock: new ManualClock(), source: () => new Promise(() => {}) }));
  const c = new AbortController();
  const pending = k.call('current', {}, ctx(alice, c.signal));
  c.abort();
  await refuses(pending, /cancelled/);
});

const people = [
  { id: 'alice', name: 'Alice Moreau', roles: ['employee'], manager: 'marisol' },
  { id: 'bob', name: 'Bob Okafor', roles: ['employee', 'finance'], manager: 'marisol' },
  { id: 'marisol', name: 'Marisol Vega', roles: ['manager'] },
  { id: 'zoe', name: 'Zoë Lindqvist', roles: ['finance'] },
];

test('directory: me is the person the call is made for, never an agent or the app', async () => {
  const d = directoryProvider({ people });
  const i = await connect(d);
  const aliceP = { id: 'alice', kind: 'person', name: 'Alice Moreau', roles: ['employee'], onBehalfOf: null };
  assert.deepEqual(await i.call('me', {}, ctx()), aliceP);
  assert.deepEqual(await i.call('me', {}, ctx(agentFor(alice))), aliceP);
  assert.deepEqual(await i.call('me', {}, ctx(appFor(agentFor(alice)))), aliceP);
  assert.equal(((await i.call('me', {}, ctx(bob))) as { id: string }).id, 'bob');
  await refuses(i.call('me', {}, ctx(agentFor(null))), /acts for no person/);
  await refuses(i.call('manager', {}, ctx(appFor(null))), /acts for no person/);
  await refuses(i.call('me', {}, ctx(carol)), /not in the directory/);
  // An agent whose own id is a listed person's is still the person it acts for.
  assert.equal(((await i.call('me', {}, ctx({ ...agentFor(bob), id: 'alice' }))) as { id: string }).id, 'bob');
  // The person comes from the call, not from the principal: a call made for Bob is Bob's.
  assert.equal(((await i.call('me', {}, { ...ctx(alice), person: { id: 'bob', name: 'Bob' } })) as { id: string }).id, 'bob');
  await refuses(i.call('me', {}, { ...ctx(alice), person: { id: '' } as never }), /not valid/);
  assert.equal(d.whoIs('bob')?.id, 'bob');
  assert.equal(d.whoIs({ id: 'alice', name: 'Alice' })?.name, 'Alice Moreau');
  assert.equal(d.whoIs('carol'), undefined);
  // Identity and roles for more than one person (the multiUser trait), for a host that maps them.
  assert.deepEqual(d.rolesOf('bob'), ['employee', 'finance']);
  assert.equal(d.rolesOf('carol'), undefined);
});

test('directory: get, manager, members and find', async () => {
  const i = await connect(directoryProvider({ people }));
  assert.equal(((await i.call('get', { id: 'bob' }, ctx())) as { name: string }).name, 'Bob Okafor');
  assert.equal(await i.call('get', { id: 'nobody' }, ctx()), null);
  assert.equal(((await i.call('manager', {}, ctx())) as { id: string }).id, 'marisol');
  assert.equal(((await i.call('manager', {}, ctx(appFor(bob)))) as { id: string }).id, 'marisol');
  assert.equal(((await i.call('manager', { of: 'bob' }, ctx())) as { id: string }).id, 'marisol');
  assert.equal(await i.call('manager', { of: 'marisol' }, ctx()), null);
  assert.equal(await i.call('manager', { of: 'nobody' }, ctx()), null);
  assert.deepEqual(((await i.call('members', { role: 'finance' }, ctx())) as { id: string }[]).map((p) => p.id), ['bob', 'zoe']);
  assert.deepEqual(await i.call('members', { role: 'admin' }, ctx()), []);
  assert.deepEqual(((await i.call('find', { text: 'zoe' }, ctx())) as { id: string }[]).map((p) => p.id), ['zoe']);
  assert.deepEqual(((await i.call('find', { text: 'O', limit: 2 }, ctx())) as { id: string }[]).map((p) => p.id), ['alice', 'bob']);
  await refuses(i.call('find', { text: '' }, ctx()), /empty/);
  await refuses(i.call('find', { text: 'a', limit: 101 }, ctx()), /limit/);
  await refuses(i.call('get', {}, ctx()), /id must be text/);
  await refuses(i.call('get', { id: 'x' }, ctx(alice, aborted())), /cancelled/);
  await refuses(i.call('delete', {}, ctx()), /no operation/);
  for (const p of (await i.call('members', { role: 'finance' }, ctx())) as { onBehalfOf: unknown; kind: string }[]) {
    assert.equal(p.onBehalfOf, null);
    assert.equal(p.kind, 'person');
  }
  assert.throws(() => directoryProvider({ people: [{ id: 'a', name: 'A', manager: 'ghost' }] }), TypeError);
  assert.throws(() => directoryProvider({ people: [{ id: 'a', name: 'A' }, { id: 'a', name: 'B' }] }), TypeError);
});

test('location: remembered positions are bounded in bytes as well as in number', async () => {
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  let measured = 0;
  const p = locationProvider({ clock, maxRememberedBytes: 400, source: () => (measured++, { latitude: 1, longitude: 2 }) });
  const i = await connect(p, {}, appA);
  const people = Array.from({ length: 6 }, (_, n) => ({ ...alice, id: `person-${n}-${'x'.repeat(40)}` }));
  for (const who of people) await i.call('current', { maxAge: 'PT1H' }, ctx(who));
  assert.equal(measured, 6);
  // The newest are remembered; the oldest were forgotten to stay within the budget.
  await i.call('current', { maxAge: 'PT1H' }, ctx(people[5]!));
  assert.equal(measured, 6);
  await i.call('current', { maxAge: 'PT1H' }, ctx(people[0]!));
  assert.equal(measured, 7);
});
