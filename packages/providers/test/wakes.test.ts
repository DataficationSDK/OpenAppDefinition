import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ManualClock } from '@openappdefinition/runtime';
import type { AppRef, EventContext, ProviderInstance } from '@openappdefinition/runtime';
import { schedulerProvider } from '../src/index.ts';
import type { SchedulerChange, SchedulerProvider, WakeSnapshot } from '../src/index.ts';
import { agentFor, alice, appA, appB, bob, ctx, ticks, withAbout } from './helpers.ts';

const START = '2026-03-02T09:00:00Z';

const connectPart = (p: SchedulerProvider, app: AppRef, alias: string, part: string[]): ProviderInstance => p.connect({}, { app, alias, part }) as ProviderInstance;

/** A listener that records each wake as its key, its at and its about in JSON. */
function hear(i: ProviderInstance, into: string[][], name = ''): void {
  i.subscribe!('wake', (w, about) => {
    const { key, at } = w as { key: string; at: string };
    into.push(name === '' ? [key, at, JSON.stringify(about)] : [name, key]);
  });
}

/** A copy that has been through JSON text, as a file gives it back. */
const throughJson = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

/** A scheduler holding wakes of an app and its part, of a person and of a stand-in. */
async function populated(clock: ManualClock): Promise<{ p: SchedulerProvider; abouts: Record<string, EventContext> }> {
  const p = schedulerProvider({ clock });
  const app = connectPart(p, appA, 'scheduler', []);
  const part = connectPart(p, appA, 'timer', ['budget']);
  const forAlice = ctx(alice);
  // A part whose scheduler is mapped to the app's: same connection, its own from.
  const mapped = ctx(agentFor(null), undefined, undefined, ['budget']);
  const ownPart = withAbout(ctx(bob, undefined, undefined, ['budget']), { person: { id: 'bob', name: 'Bob' }, from: ['budget'], trace: { n: 1, list: ['a', null, true], é: 'ü' } });
  await app.call('wakeAt', { key: 'remind', at: '2026-03-02T10:00:00Z' }, forAlice);
  await app.call('wakeAt', { key: 'remind', at: '2026-03-02T10:05:00Z' }, mapped);
  await part.call('wakeAt', { key: 'tick', at: '2026-03-02T10:10:00.250Z' }, ownPart);
  await connectPart(p, appB, 'scheduler', []).call('wakeAt', { key: 'other', at: '2026-04-01T00:00:00Z' }, ctx(bob));
  return { p, abouts: { app: forAlice.about, mapped: mapped.about, part: ownPart.about } };
}

test('wakes: a snapshot taken through JSON restores into a new scheduler exactly, and each wake fires at its time with its own about', async () => {
  const clock = new ManualClock(START);
  const { p, abouts } = await populated(clock);
  const saved = throughJson(p.snapshot()) as WakeSnapshot;
  assert.equal(saved.format, 'oad-wakes');
  assert.equal(saved.version, 1);
  assert.deepEqual(
    saved.wakes.map((w) => [w.app.instance, w.part, w.alias, w.from, w.key, w.at, w.person?.id ?? null, w.held]),
    [
      ['a-1', [], 'scheduler', [], 'remind', '2026-03-02T10:00:00Z', 'alice', false],
      ['a-1', [], 'scheduler', ['budget'], 'remind', '2026-03-02T10:05:00Z', null, false],
      ['a-1', ['budget'], 'timer', ['budget'], 'tick', '2026-03-02T10:10:00.250Z', 'bob', false],
      ['b-1', [], 'scheduler', [], 'other', '2026-04-01T00:00:00Z', 'bob', false],
    ],
  );
  // A restart: the old scheduler is gone with its timers, a new one reads the file.
  const later = new ManualClock(START);
  const q = schedulerProvider({ clock: later });
  q.restore(saved);
  assert.deepEqual(q.snapshot(), saved);
  assert.equal(later.pending, 0, 'nothing is armed before the instance connects');
  const heard: string[][] = [];
  hear(connectPart(q, appA, 'scheduler', []), heard);
  hear(connectPart(q, appA, 'timer', ['budget']), heard);
  later.advance(59 * 60_000 + 59_000);
  assert.deepEqual(heard, [], 'nothing fires early');
  later.advance(1000);
  later.advance(10 * 60_000 + 249);
  assert.equal(heard.length, 2);
  later.advance(1);
  assert.deepEqual(heard, [
    ['remind', '2026-03-02T10:00:00Z', JSON.stringify(abouts['app'])],
    ['remind', '2026-03-02T10:05:00Z', JSON.stringify(abouts['mapped'])],
    ['tick', '2026-03-02T10:10:00.250Z', JSON.stringify(abouts['part'])],
  ]);
  later.advance(24 * 3600_000);
  assert.equal(heard.length, 3, 'each fires once');
  assert.deepEqual(q.pending(appA), []);
  assert.equal(q.pending(appB).length, 1);
});

test('wakes: a wake whose time passed while the host was down is delivered exactly once, to the first connection that listens', async () => {
  const clock = new ManualClock(START);
  const { p } = await populated(clock);
  const saved = throughJson(p.snapshot());
  const later = new ManualClock('2026-03-02T12:00:00Z');
  const q = schedulerProvider({ clock: later });
  q.restore(saved);
  assert.deepEqual(
    q.pending(appA).map((w) => [w.key, w.held]),
    [
      ['remind', true],
      ['remind', true],
      ['tick', true],
    ],
  );
  const s1 = connectPart(q, appA, 'scheduler', []);
  const s2 = connectPart(q, appA, 'scheduler', []);
  assert.equal(later.pending, 0, 'a held wake has no timer');
  const heard: string[][] = [];
  hear(s1, heard, 's1');
  hear(s2, heard, 's2');
  await ticks(2);
  later.advance(3600_000);
  await ticks(2);
  assert.deepEqual(heard, [
    ['s1', 'remind'],
    ['s1', 'remind'],
  ]);
  assert.deepEqual(
    q.pending(appA).map((w) => w.key),
    ['tick'],
    'the part capability keeps its own until it listens',
  );
  const part: string[][] = [];
  hear(connectPart(q, appA, 'timer', ['budget']), part, 'part');
  await ticks(2);
  assert.deepEqual(part, [['part', 'tick']]);
  assert.deepEqual(q.pending(appA), []);
});

test('wakes: restoring while a connection listens delivers a past wake once and arms one ahead', async () => {
  const clock = new ManualClock(START);
  const { p } = await populated(clock);
  const saved = throughJson(p.snapshot());
  const later = new ManualClock('2026-03-02T10:02:00Z');
  const q = schedulerProvider({ clock: later });
  const heard: string[][] = [];
  const i = connectPart(q, appA, 'scheduler', []);
  hear(i, heard, 'i');
  q.restore(saved);
  await ticks(2);
  assert.deepEqual(heard, [['i', 'remind']]);
  later.advance(2 * 60_000);
  assert.deepEqual(heard, [['i', 'remind']]);
  later.advance(60_000);
  assert.deepEqual(heard, [
    ['i', 'remind'],
    ['i', 'remind'],
  ]);
  later.advance(3600_000);
  await ticks(2);
  assert.equal(heard.length, 2);
});

test('wakes: a restore replaces the pending wakes, never adds to them, and releases their timers', async () => {
  const clock = new ManualClock(START);
  const p = schedulerProvider({ clock });
  const i = connectPart(p, appA, 'scheduler', []);
  const heard: string[][] = [];
  hear(i, heard, 'i');
  await i.call('wakeAt', { key: 'a', at: '2026-03-02T09:10:00Z' }, ctx());
  await i.call('wakeAt', { key: 'b', at: '2026-03-02T09:20:00Z' }, ctx());
  await i.call('wakeAt', { key: 'kept', at: '2026-03-02T09:30:00Z' }, ctx());
  const saved = throughJson(p.snapshot()) as WakeSnapshot;
  assert.equal(clock.pending, 3);
  // The same snapshot restored over itself: still one of each.
  p.restore(saved);
  assert.equal(clock.pending, 3);
  assert.deepEqual(p.snapshot(), saved);
  p.restore({ ...saved, wakes: saved.wakes.filter((w) => w.key === 'kept') });
  assert.equal(clock.pending, 1, 'the replaced wakes have no timers left');
  clock.advance(3600_000);
  assert.deepEqual(heard, [['i', 'kept']]);
  p.restore({ format: 'oad-wakes', version: 1, wakes: [] });
  assert.deepEqual(p.snapshot(), { format: 'oad-wakes', version: 1, wakes: [] });
  // The bounds count the restored wakes, not the replaced ones.
  const small = schedulerProvider({ clock, maxPending: 100 });
  const j = connectPart(small, appA, 'scheduler', []);
  for (let n = 0; n < 100; n++) await j.call('wakeAt', { key: `k${n}`, at: '2026-03-02T11:00:00Z' }, ctx());
  small.restore(saved);
  await j.call('wakeAt', { key: 'more', at: '2026-03-02T11:00:00Z' }, ctx());
  assert.equal(small.pending(appA).length, 4);
});

test('wakes: a snapshot that fails any check is refused, saying which, and leaves the scheduler as it was', async () => {
  const clock = new ManualClock(START);
  const { p } = await populated(clock);
  const good = throughJson(p.snapshot()) as WakeSnapshot;
  const before = JSON.stringify(p.snapshot());
  const timers = clock.pending;
  const changes: SchedulerChange[] = [];
  p.onChange((c) => changes.push(c));
  const wake = (patch: Record<string, unknown>, drop?: string): WakeSnapshot => {
    const w: Record<string, unknown> = { ...(throughJson(good.wakes[0]) as Record<string, unknown>), ...patch };
    if (drop !== undefined) delete w[drop];
    return { ...good, wakes: [w as never, ...good.wakes.slice(1)] };
  };
  const withGetter = { format: 'oad-wakes', version: 1 };
  Object.defineProperty(withGetter, 'wakes', { enumerable: true, get: () => [] });
  const wakeGetter = { ...good.wakes[0] };
  Object.defineProperty(wakeGetter, 'key', { enumerable: true, get: () => 'remind' });
  const big = 'x'.repeat(8200);
  const cases: [unknown, RegExp][] = [
    [null, /not a wake snapshot/],
    ['oad-wakes', /not a wake snapshot/],
    [[good], /not a wake snapshot/],
    [new Date(), /not a wake snapshot/],
    [withGetter, /not plain data/],
    [
      new Proxy(
        {},
        {
          getPrototypeOf() {
            throw new Error('a trap');
          },
        },
      ),
      /not a wake snapshot: it cannot be read/,
    ],
    [{ ...good, format: 'oad-records' }, /not a wake snapshot/],
    [{ ...good, version: 0 }, /not a wake snapshot of version 1/],
    [{ ...good, version: '1' }, /not a wake snapshot of version 1/],
    [{ ...good, version: 2 }, /of version 2, later than this scheduler reads \(1\)/],
    [{ ...good, version: 2, wakes: 'anything' }, /later than this scheduler reads/],
    [{ format: 'oad-wakes', version: 1 }, /has no wakes/],
    [{ ...good, wakes: {} }, /no list of wakes/],
    [{ ...good, extra: true }, /field named "extra"/],
    [JSON.parse('{"format":"oad-wakes","version":1,"wakes":[],"__proto__":{"polluted":true}}'), /field named "__proto__"/],
    [{ ...good, wakes: [1] }, /wake 1 of the snapshot is not an object/],
    [{ ...good, wakes: [good.wakes[0], wakeGetter] }, /wake 2 of the snapshot: the wake is not plain data/],
    [{ ...good, wakes: [{ ...good.wakes[0], about: { from: [], n: Number.NaN } }] }, /wake 1 of the snapshot: the wake contains a number that is not finite/],
    [wake({ extra: 1 }), /wake 1 of the snapshot has a field named "extra"/],
    [wake(JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>), /wake 1 of the snapshot has a field named "__proto__"/],
    [wake({}, 'held'), /wake 1 of the snapshot has no held/],
    [wake({ app: 'a-1' }), /app must be an app instance/],
    [wake({ app: { id: 'com.example.a' } }), /the app of wake 1 of the snapshot has no instance/],
    [wake({ app: { id: '', instance: 'a-1' } }), /the app id must not be empty/],
    [wake({ app: { id: 'com.example.a', instance: 'x'.repeat(513) } }), /the app instance is longer than 512/],
    [wake({ part: 'budget' }), /part must be a list/],
    [wake({ part: ['a.b'] }), /part must be a list/],
    [wake({ part: Array.from({ length: 17 }, (_, n) => `p${n}`) }), /part must be a list of at most 16/],
    [wake({ alias: '' }), /alias must not be empty/],
    [wake({ alias: 'a\nb' }), /alias contains control characters/],
    [wake({ from: 'budget' }), /from must be a list/],
    [wake({ key: '' }), /key must not be empty/],
    [wake({ key: 'k'.repeat(201) }), /key is longer than 200/],
    [wake({ key: 'a\tb' }), /key contains control characters/],
    [wake({ key: 7 }), /key must be text/],
    [wake({ at: 'tomorrow' }), /at must be a datetime in UTC/],
    [wake({ at: '2026-02-30T10:00:00Z' }), /at must be a datetime in UTC/],
    [wake({ at: '2026-03-02T11:00:00+01:00' }), /at must be a datetime in UTC as the scheduler writes it/],
    [wake({ at: '2037-03-02T09:00:00Z' }), /at is further ahead than this scheduler allows/],
    [wake({ person: 'alice' }), /person must be a person or null/],
    [wake({ person: { id: 'alice' } }), /the person of wake 1 of the snapshot has no name/],
    [wake({ person: { id: '', name: 'A' } }), /person must be a person or null/],
    [wake({ person: { id: 'alice', name: 'Alice', role: 'admin' } }), /field named "role"/],
    [wake({ about: 'alice' }), /about must be an object/],
    [wake({ about: { person: { id: 'alice', name: big }, from: [] } }), /about takes more than 8192 bytes/],
    [wake({ about: { person: { id: 'alice', name: 'é'.repeat(4100) }, from: [] } }), /about takes more than 8192 bytes/],
    [wake({ about: { person: { id: 'alice', name: 'Alice' } } }), /the from of about must be the wake's from/],
    [wake({ about: { person: { id: 'alice', name: 'Alice' }, from: ['budget'] } }), /the from of about must be the wake's from/],
    [wake({ held: 'no' }), /held must be true or false/],
    [{ ...good, wakes: [...good.wakes, good.wakes[1]] }, /wake 5 of the snapshot has the key of an earlier wake of the same instance, capability and definition/],
  ];
  for (const [snapshot, pattern] of cases) {
    let error: unknown;
    try {
      p.restore(snapshot);
    } catch (e) {
      error = e;
    }
    assert.ok(error instanceof TypeError, `expected a refusal matching ${pattern}`);
    assert.match(error.message, pattern);
    assert.equal(JSON.stringify(p.snapshot()), before, `unchanged after ${pattern}`);
    assert.equal(clock.pending, timers);
  }
  assert.deepEqual(changes, [], 'a refused restore is no change');
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined);
  // The bounds per instance: count and bytes, whatever definition scheduled the wakes.
  const many = (n: number, about: EventContext): WakeSnapshot => ({
    format: 'oad-wakes',
    version: 1,
    wakes: Array.from({ length: n }, (_, k) => ({ ...good.wakes[0]!, key: `k${k}`, about, from: about.from! })),
  });
  const bounded = schedulerProvider({ clock, maxPending: 100, maxPendingBytes: 20_000 });
  const was = JSON.stringify(bounded.snapshot());
  bounded.restore(many(100, { from: [] }));
  bounded.restore({ format: 'oad-wakes', version: 1, wakes: [] });
  assert.throws(() => bounded.restore(many(101, { from: [] })), /more than 100 wakes of one app instance/);
  assert.throws(() => bounded.restore(many(10, { from: [], pad: 'x'.repeat(2000) } as EventContext)), /take more room than this scheduler allows/);
  assert.equal(JSON.stringify(bounded.snapshot()), was);
  // Another instance has its own bounds.
  const two = many(100, { from: [] });
  two.wakes.push(...many(100, { from: [] }).wakes.map((w) => ({ ...w, app: appB })));
  bounded.restore(two);
  assert.equal(bounded.pending().length, 200);
  // A host that allows less time ahead refuses a wake beyond it.
  const near = schedulerProvider({ clock, maxAheadMs: 2 * 3600_000 });
  assert.throws(() => near.restore(good), /wake 4 of the snapshot: at is further ahead/);
  near.restore({ ...good, wakes: good.wakes.slice(0, 3) });
});

test('wakes: an about with unusual keys comes back as plain data, byte for byte', async () => {
  const clock = new ManualClock(START);
  const p = schedulerProvider({ clock });
  const about = JSON.parse('{"person":{"id":"alice","name":"Alice"},"from":[],"__proto__":{"admin":true},"constructor":"x"}') as EventContext;
  await connectPart(p, appA, 'scheduler', []).call('wakeAt', { key: 'k', at: '2026-03-02T09:30:00Z' }, withAbout(ctx(alice), about));
  const text = JSON.stringify(p.snapshot());
  const q = schedulerProvider({ clock });
  q.restore(JSON.parse(text));
  assert.equal(JSON.stringify(q.snapshot()), text);
  const heard: unknown[] = [];
  connectPart(q, appA, 'scheduler', []).subscribe!('wake', (_w, a) => heard.push(a));
  clock.advance(30 * 60_000);
  assert.equal(heard.length, 1);
  assert.equal(JSON.stringify(heard[0]), JSON.stringify(about));
  assert.equal(Object.getPrototypeOf(heard[0]), Object.prototype);
  assert.equal((heard[0] as Record<string, unknown>)['admin'], undefined);
});

test('wakes: onChange hears each kind of change with the instance only, and a listener that throws harms nothing', async () => {
  const clock = new ManualClock(START);
  const p = schedulerProvider({ clock });
  const changes: SchedulerChange[] = [];
  p.onChange(() => {
    throw new Error('a failing listener');
  });
  const stop = p.onChange((c) => changes.push(c));
  const i = connectPart(p, appA, 'scheduler', []);
  const heard: string[][] = [];
  hear(i, heard, 'i');
  await i.call('wakeAt', { key: 'a', at: '2026-03-02T09:10:00Z' }, ctx());
  await i.call('wakeAt', { key: 'a', at: '2026-03-02T09:05:00Z' }, ctx());
  await i.call('wakeAt', { key: 'b', at: '2026-03-02T09:20:00Z' }, ctx());
  assert.equal(await i.call('cancel', { key: 'b' }, ctx()), true);
  assert.equal(await i.call('cancel', { key: 'b' }, ctx()), false);
  clock.advance(5 * 60_000);
  assert.deepEqual(heard, [['i', 'a']], 'the throwing listener did not stop delivery');
  // A wake held while nobody listened is delivered on a later subscribe.
  const j = connectPart(p, appB, 'scheduler', []);
  await j.call('wakeAt', { key: 'c', at: '2026-03-02T09:06:00Z' }, ctx());
  clock.advance(60_000);
  hear(j, heard, 'j');
  await ticks(2);
  await j.call('wakeAt', { key: 'd', at: '2026-03-02T12:00:00Z' }, ctx());
  assert.equal(p.clearPending(appB), 1);
  assert.equal(p.clearPending(appB), 0);
  p.restore({ format: 'oad-wakes', version: 1, wakes: [] });
  const a = { id: appA.id, instance: appA.instance };
  const b = { id: appB.id, instance: appB.instance };
  assert.deepEqual(changes, [
    { kind: 'scheduled', app: a },
    { kind: 'replaced', app: a },
    { kind: 'scheduled', app: a },
    { kind: 'cancelled', app: a },
    { kind: 'delivered', app: a },
    { kind: 'scheduled', app: b },
    { kind: 'delivered', app: b },
    { kind: 'scheduled', app: b },
    { kind: 'cleared', app: b },
    { kind: 'restored', app: null },
  ]);
  for (const c of changes) assert.deepEqual(Object.keys(c), ['kind', 'app']);
  stop();
  await i.call('wakeAt', { key: 'e', at: '2026-03-02T12:00:00Z' }, ctx());
  assert.equal(changes.length, 10);
  assert.throws(() => p.onChange('not a function' as never), TypeError);
});

test('wakes: clearPending drops every wake of one instance, across its capabilities, and releases their timers', async () => {
  const clock = new ManualClock(START);
  const { p } = await populated(clock);
  assert.equal(clock.pending, 4);
  assert.equal(p.clearPending({ ...appA }), 3);
  assert.equal(clock.pending, 1);
  assert.deepEqual(p.pending(appA), []);
  assert.deepEqual(
    p.pending().map((w) => w.key),
    ['other'],
  );
  clock.advance(60 * 86_400_000);
  assert.deepEqual(p.pending().map((w) => [w.key, w.held]), [['other', true]], 'the other instance keeps its own');
  assert.throws(() => p.clearPending(null as never), /clearPending takes an app instance/);
});

test('wakes: whether a restored wake is held follows this host\'s clock, so none fires before its time', async () => {
  const clock = new ManualClock(START);
  const p = schedulerProvider({ clock });
  const i = connectPart(p, appA, 'scheduler', []);
  await i.call('wakeAt', { key: 'k', at: '2026-03-02T09:30:00Z' }, ctx());
  const saved = throughJson(p.snapshot()) as WakeSnapshot;
  saved.wakes[0]!.held = true;
  const q = schedulerProvider({ clock });
  q.restore(saved);
  assert.deepEqual(q.pending(appA).map((w) => w.held), [false]);
  const heard: string[][] = [];
  hear(connectPart(q, appA, 'scheduler', []), heard, 'i');
  await ticks(2);
  clock.advance(30 * 60_000 - 1);
  assert.deepEqual(heard, []);
  clock.advance(1);
  assert.deepEqual(heard, [['i', 'k']]);
});
