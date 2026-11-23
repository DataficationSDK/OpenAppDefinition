import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ManualClock } from '@openappdefinition/runtime';
import { notifyProvider, schedulerProvider } from '../src/index.ts';
import type { EventContext } from '@openappdefinition/runtime';
import { join } from 'node:path';
import { check } from '@openappdefinition/core';
import { providersFor } from '../src/index.ts';
import { aborted, agentFor, alice, appA, appB, appFor, bob, carol, connect, counter, ctx, exampleRegistry, readJson, refuses, repo, ticks, withAbout } from './helpers.ts';

test('notify: send goes to the acting person, sendTo to the named principal, both into the outbox', async () => {
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  const delivered: string[] = [];
  const p = notifyProvider({ clock, newId: counter('ntf'), deliver: (n, c) => void delivered.push(`${n.id} ${c.to}`), canNotify: (to) => to === 'bob' || to === 'alice' });
  const heard: string[] = [];
  p.onNotification((n) => heard.push(n.id));
  const i = await connect(p, {}, appA, 'notify');
  assert.equal(await i.call('send', { title: 'Hello', body: 'Detail', view: 'home', viewInput: { claim: 'c-1' }, urgency: 'high' }, ctx()), 'ntf-1');
  // A rule acts as the app on behalf of the person; an agent acts for a person too.
  assert.equal(await i.call('send', { title: 'From a rule' }, ctx(appFor(alice))), 'ntf-2');
  assert.equal(await i.call('send', { title: 'From an agent' }, ctx(agentFor(alice))), 'ntf-3');
  assert.equal(await i.call('sendTo', { to: 'bob', title: 'Please approve' }, ctx()), 'ntf-4');
  const box = p.outbox();
  assert.deepEqual(
    box.map((n) => [n.id, n.to, n.kind, n.from.id, n.agent?.id ?? null, n.urgency]),
    [
      ['ntf-1', 'alice', 'self', 'alice', null, 'high'],
      ['ntf-2', 'alice', 'self', 'alice', null, 'normal'],
      ['ntf-3', 'alice', 'self', 'alice', 'agent-1', 'normal'],
      ['ntf-4', 'bob', 'other', 'alice', null, 'normal'],
    ],
  );
  assert.deepEqual(box[0], {
    id: 'ntf-1',
    at: '2026-03-02T09:00:00Z',
    app: appA,
    alias: 'notify',
    from: { id: 'alice', name: 'Alice' },
    agent: null,
    to: 'alice',
    kind: 'self',
    title: 'Hello',
    body: 'Detail',
    view: 'home',
    viewInput: { claim: 'c-1' },
    urgency: 'high',
  });
  assert.deepEqual(delivered, ['ntf-1 alice', 'ntf-2 alice', 'ntf-3 alice', 'ntf-4 bob']);
  assert.deepEqual(heard, ['ntf-1', 'ntf-2', 'ntf-3', 'ntf-4']);
  // The outbox is a copy.
  box[0]!.title = 'changed';
  assert.equal(p.outbox()[0]!.title, 'Hello');
});

test('notify: send reaches the person of each call; three people on one instance never get each other\'s', async () => {
  const p = notifyProvider({ clock: new ManualClock(), newId: counter('n'), canNotify: () => true });
  const i = await connect(p, {}, appA, 'notify');
  await i.call('send', { title: 'for alice' }, ctx(alice));
  await i.call('send', { title: 'for bob' }, ctx(appFor(bob)));
  await i.call('send', { title: 'for carol' }, ctx(agentFor(carol)));
  await i.call('sendTo', { to: 'carol', title: 'bob to carol' }, ctx(bob));
  assert.deepEqual(p.outbox({ to: 'alice' }).map((n) => n.title), ['for alice']);
  assert.deepEqual(p.outbox({ to: 'bob' }).map((n) => n.title), ['for bob']);
  assert.deepEqual(p.outbox({ to: 'carol' }).map((n) => [n.title, n.from.id]), [
    ['for carol', 'carol'],
    ['bob to carol', 'bob'],
  ]);
  assert.deepEqual(p.outbox({ app: appB }), []);
  // canNotify is told the person who sends, not the agent or the app.
  const froms: string[] = [];
  const q = await connect(notifyProvider({ clock: new ManualClock(), newId: counter(), canNotify: (_to, from) => (froms.push(from.id), true) }));
  await q.call('sendTo', { to: 'bob', title: 'x' }, ctx(agentFor(alice)));
  assert.deepEqual(froms, ['alice']);
});

test('notify: a once key sends once and answers a repeat with the first id; another input is refused', async () => {
  const p = notifyProvider({ clock: new ManualClock(), newId: counter('n'), canNotify: () => true });
  const i = await connect(p, {}, appA, 'notify');
  assert.equal(await i.call('sendTo', { to: 'bob', title: 'Approve' }, ctx(alice, undefined, 'approve:1')), 'n-1');
  assert.equal(await i.call('sendTo', { to: 'bob', title: 'Approve' }, ctx(alice, undefined, 'approve:1')), 'n-1');
  assert.equal(p.outbox({ to: 'bob' }).length, 1);
  await refuses(i.call('sendTo', { to: 'bob', title: 'Approve now' }, ctx(alice, undefined, 'approve:1')), /different input/);
  // A key names the effect for the instance: the same key from Carol is the same effect.
  assert.equal(await i.call('sendTo', { to: 'bob', title: 'Approve' }, ctx(carol, undefined, 'approve:1')), 'n-1');
  // Another instance, or another operation, has keys of its own.
  const j = await connect(p, {}, appB, 'notify');
  assert.equal(await j.call('sendTo', { to: 'bob', title: 'Approve' }, ctx(alice, undefined, 'approve:1')), 'n-2');
  assert.equal(await i.call('send', { title: 'Approve' }, ctx(alice, undefined, 'approve:1')), 'n-3');
  // A failed send is not remembered and can be tried again.
  let fail = true;
  const flaky = notifyProvider({
    clock: new ManualClock(),
    newId: counter('f'),
    deliver: () => {
      if (fail) throw new Error('down');
    },
  });
  const k = await connect(flaky);
  await refuses(k.call('send', { title: 'x' }, ctx(alice, undefined, 'k')), /could not be delivered/);
  fail = false;
  assert.equal(await k.call('send', { title: 'x' }, ctx(alice, undefined, 'k')), 'f-2');
});

test('notify: by default sendTo reaches only the sender; with a directory, providersFor lets it reach the directory\'s people', async () => {
  const p = notifyProvider({ clock: new ManualClock(), newId: counter('n') });
  const i = await connect(p);
  await refuses(i.call('sendTo', { to: 'made-up-person', title: 'x' }, ctx()), /cannot be notified/);
  assert.equal(await i.call('sendTo', { to: 'alice', title: 'note to self' }, ctx()), 'n-1');
  const linked = check(readJson(join(repo, 'examples/purchase-approval/purchase-approval.oad.json')), exampleRegistry()).linked!;
  const set = providersFor(linked, { clock: new ManualClock(), newId: counter('d'), directory: { people: [{ id: 'bob', name: 'Bob' }] } });
  const notify = await set.providers.find((x) => x.contract.endsWith(':notify'))!.connect({}, { app: appA, alias: 'notify', part: [] });
  assert.equal(typeof (await notify.call('sendTo', { to: 'bob', title: 'Please approve' }, ctx())), 'string');
  await refuses(notify.call('sendTo', { to: 'nobody-0', title: 'x' }, ctx()), /cannot be notified/);
});

test('notify: the outbox is bounded in bytes per recipient and per instance, and one instance never pushes out another\'s', async () => {
  const p = notifyProvider({ clock: new ManualClock(), newId: counter('n'), canNotify: () => true, outboxBytes: 25_000, instanceBytes: 60_000 });
  const a = await connect(p, {}, appA);
  const b = await connect(p, {}, appB);
  await b.call('sendTo', { to: 'carol', title: 'kept', body: 'b'.repeat(4000) }, ctx(bob));
  const body = 'x'.repeat(4000);
  const viewInput = { blob: 'v'.repeat(16_000) };
  for (let r = 0; r < 20; r++) for (let n = 0; n < 5; n++) await a.call('sendTo', { to: `p-${r}`, title: `t${n}`, body, viewInput }, ctx());
  const sizeOf = (list: unknown[]): number => list.reduce<number>((t, x) => t + JSON.stringify(x).length, 0);
  assert.ok(sizeOf(p.outbox({ app: appA })) <= 60_000, 'within the instance budget');
  for (let r = 0; r < 20; r++) assert.ok(sizeOf(p.outbox({ app: appA, to: `p-${r}` })) <= 25_000, 'within the recipient budget');
  assert.equal(p.outbox({ to: 'p-19', app: appA }).length > 0, true, 'the newest are kept');
  assert.deepEqual(p.outbox({ app: appB }).map((n) => n.title), ['kept'], 'another instance keeps its own');
});

test('notify: refusals, a bounded outbox, failing sinks and cancellation', async () => {
  const p = notifyProvider({ clock: new ManualClock(), newId: counter(), outboxSize: 2, maxRecipients: 2, canNotify: (to) => to !== 'stranger' });
  const i = await connect(p);
  await refuses(i.call('send', {}, ctx()), /title must be text/);
  await refuses(i.call('send', { title: '' }, ctx()), /must not be empty/);
  await refuses(i.call('send', { title: 'a\nb' }, ctx()), /control/);
  await refuses(i.call('send', { title: 'x'.repeat(201) }, ctx()), /longer/);
  await refuses(i.call('send', { title: 'x', urgency: 'extreme' }, ctx()), /urgency/);
  await refuses(i.call('send', { title: 'x', to: 'bob' }, ctx()), /does not take/);
  await refuses(i.call('sendTo', { title: 'x' }, ctx()), /to must be text/);
  await refuses(i.call('sendTo', { to: 'stranger', title: 'x' }, ctx()), /cannot be notified/);
  await refuses(i.call('broadcast', { title: 'x' }, ctx()), /no operation/);
  await refuses(i.call('send', { title: 'x' }, ctx(alice, aborted())), /cancelled/);
  // A caller that acts for no person has no current user to notify, as with directory.me.
  await refuses(i.call('send', { title: 'x' }, ctx(agentFor(null))), /acts for no person/);
  await refuses(i.call('sendTo', { to: 'bob', title: 'x' }, ctx(appFor(agentFor(null)))), /acts for no person/);
  await refuses(i.call('send', { title: 'x', viewInput: 'claim' }, ctx()), /viewInput must be an object/);
  await refuses(i.call('send', { title: 'x', viewInput: { big: 'x'.repeat(20000) } }, ctx()), /viewInput is larger/);
  assert.equal(p.outbox().length, 0);
  for (let n = 0; n < 3; n++) await i.call('send', { title: `n${n}` }, ctx());
  assert.deepEqual(p.outbox().map((n) => n.title), ['n1', 'n2']);
  // At most maxRecipients people's notifications are kept.
  await i.call('send', { title: 'b' }, ctx(bob));
  await i.call('send', { title: 'c' }, ctx(carol));
  assert.deepEqual(p.outbox({ to: 'alice' }), []);
  assert.deepEqual(p.outbox().map((n) => n.title), ['b', 'c']);

  const secretSink = notifyProvider({
    newId: counter(),
    clock: new ManualClock(),
    deliver: () => {
      throw new Error('smtp://user:password@mail.internal refused');
    },
  });
  const j = await connect(secretSink);
  const e = await refuses(j.call('send', { title: 'x' }, ctx()), /could not be delivered/);
  assert.ok(!e.message.includes('password'));
  assert.equal(secretSink.outbox().length, 0);
  j.dispose?.();
  await refuses(j.call('send', { title: 'x' }, ctx()), /disconnected/);
});

test('scheduler: wakeAt delivers wake on the clock, a repeated key replaces, cancel removes', async () => {
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  const p = schedulerProvider({ clock });
  const i = await connect(p, {}, appA, 'scheduler');
  const wakes: unknown[] = [];
  i.subscribe!('wake', (w) => wakes.push(w));
  assert.equal(await i.call('wakeAt', { key: 'remind', at: '2026-03-02T10:00:00+01:00' }, ctx()), '2026-03-02T09:00:00Z');
  assert.equal(await i.call('wakeAt', { key: 'remind', at: '2026-03-02T09:30:00Z' }, ctx()), '2026-03-02T09:30:00Z');
  assert.equal(await i.call('wakeAt', { key: 'later', at: '2026-03-02T11:00:00.250Z' }, ctx()), '2026-03-02T11:00:00.250Z');
  assert.equal(p.pending(appA).length, 2);
  clock.advance(29 * 60_000);
  assert.deepEqual(wakes, []);
  clock.advance(60_000);
  assert.deepEqual(wakes, [{ key: 'remind', at: '2026-03-02T09:30:00Z' }]);
  assert.equal(await i.call('cancel', { key: 'later' }, ctx()), true);
  assert.equal(await i.call('cancel', { key: 'later' }, ctx()), false);
  clock.advance(3 * 3600_000);
  assert.equal(wakes.length, 1);
  assert.equal(clock.pending, 0);
});

test('scheduler: a past time is due at once, and the returned time says so', async () => {
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  const i = await connect(schedulerProvider({ clock }));
  const wakes: unknown[] = [];
  i.subscribe!('wake', (w) => wakes.push(w));
  assert.equal(await i.call('wakeAt', { key: 'k', at: '2020-01-01T00:00:00Z' }, ctx()), '2026-03-02T09:00:00Z');
  clock.advance(0);
  assert.deepEqual(wakes, [{ key: 'k', at: '2026-03-02T09:00:00Z' }]);
});

test('scheduler: a wake belongs to whom the work that scheduled it belongs, and its event hands back the call\'s about', async () => {
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  const p = schedulerProvider({ clock });
  const i = await connect(p, {}, appA, 'scheduler');
  const heard: [string, EventContext | undefined][] = [];
  i.subscribe!('wake', (w, about) => heard.push([(w as { key: string }).key, about]));
  await i.call('wakeAt', { key: 'alice:due', at: '2026-03-02T09:01:00Z' }, ctx(alice));
  await i.call('wakeAt', { key: 'bob:due', at: '2026-03-02T09:02:00Z' }, ctx(appFor(bob)));
  await i.call('wakeAt', { key: 'carol:due', at: '2026-03-02T09:03:00Z' }, ctx(agentFor(carol)));
  // An agent acting for no person: the runtime names it as the stand-in, and the wake is its.
  await i.call('wakeAt', { key: 'agent', at: '2026-03-02T09:04:00Z' }, ctx(agentFor(null)));
  // Whatever the runtime says, the event carries exactly that.
  await i.call('wakeAt', { key: 'told', at: '2026-03-02T09:04:00Z' }, withAbout(ctx(agentFor(null)), { person: { id: 'dana', name: 'Dana' }, from: [] }));
  // Keys are per instance: Bob replacing Alice's key makes the wake his.
  await i.call('wakeAt', { key: 'shared', at: '2026-03-02T09:05:00Z' }, ctx(alice));
  await i.call('wakeAt', { key: 'shared', at: '2026-03-02T09:05:00Z' }, ctx(bob));
  assert.deepEqual(
    p.pending(appA).map((w) => [w.key, w.person?.id ?? null, w.from]),
    [
      ['alice:due', 'alice', []],
      ['bob:due', 'bob', []],
      ['carol:due', 'carol', []],
      ['agent', null, []],
      ['told', null, []],
      ['shared', 'bob', []],
    ],
  );
  clock.advance(5 * 60_000);
  assert.deepEqual(heard, [
    ['alice:due', { person: { id: 'alice', name: 'Alice' }, from: [] }],
    ['bob:due', { person: { id: 'bob', name: 'Bob' }, from: [] }],
    ['carol:due', { person: { id: 'carol', name: 'Carol' }, from: [] }],
    ['agent', { standIn: { id: 'agent-1', kind: 'agent', name: 'Helper' }, from: [] }],
    ['told', { person: { id: 'dana', name: 'Dana' }, from: [] }],
    ['shared', { person: { id: 'bob', name: 'Bob' }, from: [] }],
  ]);
  assert.deepEqual(p.pending(appA), [], 'every wake was delivered once');
  // Any person may cancel a key of the instance.
  await i.call('wakeAt', { key: 'k', at: '2026-03-02T10:00:00Z' }, ctx(alice));
  assert.equal(await i.call('cancel', { key: 'k' }, ctx(carol)), true);
});

test('scheduler: a call whose about cannot be read, is too large or does not say which definition made it schedules nothing', async () => {
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  const p = schedulerProvider({ clock });
  const i = await connect(p, {}, appA, 'scheduler');
  const wakeAt = (about: unknown) => i.call('wakeAt', { key: 'x', at: '2026-03-02T10:00:00Z' }, withAbout(ctx(alice), about));
  const withGetter = { from: [] as string[] };
  Object.defineProperty(withGetter, 'person', { enumerable: true, get: () => ({ id: 'alice' }) });
  for (const about of [
    { person: { id: 'alice' } },
    { person: { id: 'alice' }, from: 'budget' },
    { person: { id: 'alice' }, from: [1] },
    { person: { id: 'alice' }, from: null },
    null,
    undefined,
    'alice',
    [],
    new Date(),
    withGetter,
    { person: { id: 'alice', n: Number.NaN }, from: [] },
  ]) {
    await refuses(wakeAt(about), /does not say in a valid form whom its work belongs to/);
  }
  const { about: _dropped, ...none } = ctx(alice);
  await refuses(i.call('wakeAt', { key: 'x', at: '2026-03-02T10:00:00Z' }, none as never), /does not say in a valid form/);
  // The bound is in bytes of JSON: 4100 two-byte characters are over 8192 bytes, though under 8192 characters.
  await refuses(wakeAt({ person: { id: 'alice', name: 'é'.repeat(4100) }, from: [] }), /more than 8192 bytes/);
  await refuses(wakeAt({ person: { id: 'alice', name: 'x'.repeat(9000) }, from: [] }), /more than 8192 bytes/);
  // Cancelling needs to know whose key it is just as much.
  await refuses(i.call('cancel', { key: 'x' }, withAbout(ctx(alice), { person: { id: 'alice' } })), /valid form/);
  assert.deepEqual(p.pending(appA), [], 'nothing was scheduled');
  // An about just within the bound is kept whole.
  const name = 'x'.repeat(8192 - JSON.stringify({ person: { id: 'alice', name: '' }, from: [] }).length);
  await wakeAt({ person: { id: 'alice', name }, from: [] });
  assert.equal(p.pending(appA).length, 1);
});

test('scheduler: an app and its part on one mapped connection each have their own keys and get only their own wakes', async () => {
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  const p = schedulerProvider({ clock, maxPending: 3 });
  // A part whose scheduler is mapped to the app's shares the app's one connection.
  const i = await connect(p, {}, appA, 'scheduler');
  const heard: [string, string][] = [];
  i.subscribe!('wake', (w, about) => heard.push([(w as { key: string }).key, JSON.stringify(about)]));
  const app = ctx(alice);
  // The runtime's about is opaque beyond from: members the provider does not know are kept as given, in order.
  const part = withAbout(ctx(bob), { standIn: { id: 'svc', kind: 'app', name: 'Budget' }, from: ['budget'], trace: { n: 1, list: ['a', null, true] } });
  const appAbout = JSON.stringify(app.about);
  const partAbout = JSON.stringify(part.about);
  await i.call('wakeAt', { key: 'k', at: '2026-03-02T09:10:00Z' }, app);
  await i.call('wakeAt', { key: 'k', at: '2026-03-02T09:20:00Z' }, part);
  assert.deepEqual(
    p.pending(appA).map((w) => [w.from, w.key, w.at]),
    [
      [[], 'k', '2026-03-02T09:10:00Z'],
      [['budget'], 'k', '2026-03-02T09:20:00Z'],
    ],
  );
  // The part replacing its key leaves the app's in place.
  await i.call('wakeAt', { key: 'k', at: '2026-03-02T09:30:00Z' }, part);
  assert.deepEqual(
    p.pending(appA).map((w) => [w.from, w.at]),
    [
      [[], '2026-03-02T09:10:00Z'],
      [['budget'], '2026-03-02T09:30:00Z'],
    ],
  );
  clock.advance(10 * 60_000);
  assert.deepEqual(heard, [['k', appAbout]]);
  // The app scheduling the key again and cancelling it leaves the part's in place.
  await i.call('wakeAt', { key: 'k', at: '2026-03-02T09:25:00Z' }, ctx(carol));
  assert.equal(await i.call('cancel', { key: 'k' }, ctx(carol)), true);
  assert.equal(await i.call('cancel', { key: 'k' }, ctx(carol)), false);
  // A part of the part is another definition again.
  assert.equal(await i.call('cancel', { key: 'k' }, withAbout(ctx(bob), { person: { id: 'bob' }, from: ['budget', 'ledger'] })), false);
  clock.advance(20 * 60_000);
  assert.deepEqual(heard, [
    ['k', appAbout],
    ['k', partAbout],
  ]);
  // The limit counts every wake of the instance, whatever definition scheduled it.
  await i.call('wakeAt', { key: 'a', at: '2026-03-02T11:00:00Z' }, app);
  await i.call('wakeAt', { key: 'a', at: '2026-03-02T11:00:00Z' }, part);
  await i.call('wakeAt', { key: 'b', at: '2026-03-02T11:00:00Z' }, part);
  await refuses(i.call('wakeAt', { key: 'b', at: '2026-03-02T11:00:00Z' }, app), /3 pending/);
});

test('scheduler: wakes of an app and its part survive the instance stopping, each with its own about', async () => {
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  const p = schedulerProvider({ clock });
  const first = await connect(p, {}, appA, 'scheduler');
  const app = ctx(alice);
  const part = ctx(agentFor(null), undefined, undefined, ['budget']);
  await first.call('wakeAt', { key: 'k', at: '2026-03-02T10:00:00Z' }, app);
  await first.call('wakeAt', { key: 'k', at: '2026-03-02T10:05:00Z' }, part);
  first.dispose?.();
  assert.equal(clock.pending, 0);
  clock.advance(2 * 3600_000);
  const again = await connect(p, {}, appA, 'scheduler');
  clock.advance(0);
  assert.deepEqual(
    p.pending(appA).map((w) => [w.from, w.key, w.held]),
    [
      [[], 'k', true],
      [['budget'], 'k', true],
    ],
  );
  const heard: [string, string][] = [];
  again.subscribe!('wake', (w, about) => heard.push([(w as { at: string }).at, JSON.stringify(about)]));
  await ticks(2);
  assert.deepEqual(heard, [
    ['2026-03-02T10:00:00Z', JSON.stringify(app.about)],
    ['2026-03-02T10:05:00Z', JSON.stringify(part.about)],
  ]);
  assert.deepEqual(p.pending(appA), []);
});

test('scheduler: wakes are kept by the instance, delivered once, and survive the instance stopping', async () => {
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  const p = schedulerProvider({ clock });
  const s1 = await connect(p, {}, appA);
  const s2 = await connect(p, {}, appA);
  const other = await connect(p, {}, appB);
  const heard: string[] = [];
  s1.subscribe!('wake', () => heard.push('s1'));
  s2.subscribe!('wake', () => heard.push('s2'));
  other.subscribe!('wake', () => heard.push('other'));
  await s1.call('wakeAt', { key: 'k', at: '2026-03-02T09:01:00Z' }, ctx());
  // The other instance has its own keys: cancelling its "k" leaves appA's in place.
  assert.equal(await other.call('cancel', { key: 'k' }, ctx()), false);
  clock.advance(60_000);
  assert.deepEqual(heard, ['s1']);

  // Disposing every connection (the instance stopping) releases the clock timers but keeps the wake.
  await s2.call('wakeAt', { key: 'k2', at: '2026-03-02T10:00:00Z' }, ctx());
  s1.dispose?.();
  s2.dispose?.();
  other.dispose?.();
  assert.equal(clock.pending, 0);
  assert.equal(p.pending(appA).length, 1);
  clock.advance(2 * 3600_000);
  assert.equal(heard.length, 1);
  // The instance connecting again re-arms it; the overdue wake is held and delivered to the first listener, still Alice's.
  const s3 = await connect(p, {}, appA);
  clock.advance(0);
  assert.equal(p.pending(appA)[0]!.held, true);
  s3.subscribe!('wake', (w, about) => heard.push(`s3 ${(w as { key: string }).key} ${about?.person?.id}`));
  await ticks(2);
  assert.deepEqual(heard, ['s1', 's3 k2 alice']);
  assert.equal(p.pending(appA).length, 0);
  await refuses(s1.call('wakeAt', { key: 'x', at: '2026-03-02T10:00:00Z' }, ctx()), /disconnected/);
});

test('scheduler: each bound capability of an instance has its own wakes; the limit counts the whole instance', async () => {
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  const p = schedulerProvider({ clock, maxPending: 3 });
  const root = await p.connect({}, { app: appA, alias: 'scheduler', part: [] });
  const part = await p.connect({}, { app: appA, alias: 'scheduler', part: ['budget'] });
  const heard: string[] = [];
  root.subscribe!('wake', (w) => heard.push(`root ${(w as { key: string }).key}`));
  part.subscribe!('wake', (w) => heard.push(`part ${(w as { key: string }).key}`));
  await root.call('wakeAt', { key: 'k', at: '2026-03-02T09:01:00Z' }, ctx());
  await part.call('wakeAt', { key: 'k', at: '2026-03-02T09:02:00Z' }, ctx());
  clock.advance(2 * 60_000);
  assert.deepEqual(heard, ['root k', 'part k']);
  await root.call('wakeAt', { key: 'a', at: '2026-03-02T10:00:00Z' }, ctx());
  await part.call('wakeAt', { key: 'b', at: '2026-03-02T10:00:00Z' }, ctx(bob));
  await root.call('wakeAt', { key: 'c', at: '2026-03-02T10:00:00Z' }, ctx(carol));
  await refuses(part.call('wakeAt', { key: 'd', at: '2026-03-02T10:00:00Z' }, ctx()), /3 pending/);
  assert.equal(await part.call('cancel', { key: 'b' }, ctx()), true);
  await part.call('wakeAt', { key: 'd', at: '2026-03-02T10:00:00Z' }, ctx());
});

test('scheduler: refusals and limits', async () => {
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  const i = await connect(schedulerProvider({ clock, maxPending: 2, adjust: (ms) => ms + 1000 }));
  await refuses(i.call('wakeAt', { key: 'k', at: 'tomorrow' }, ctx()), /datetime/);
  await refuses(i.call('wakeAt', { key: 'k', at: '2026-02-30T00:00:00Z' }, ctx()), /datetime/);
  await refuses(i.call('wakeAt', { key: '', at: '2026-03-02T10:00:00Z' }, ctx()), /empty/);
  await refuses(i.call('wakeAt', { at: '2026-03-02T10:00:00Z' }, ctx()), /key/);
  await refuses(i.call('wakeAt', { key: 'k', at: '2026-03-02T10:00:00Z', repeat: true }, ctx()), /does not take/);
  await refuses(i.call('wakeAt', { key: 'k', at: '9999-12-31T23:59:59Z' }, ctx()), /too far/);
  await refuses(i.call('wakeAt', { key: 'k', at: '2026-03-02T10:00:00Z' }, ctx(alice, aborted())), /cancelled/);
  assert.equal(await i.call('wakeAt', { key: 'a', at: '2026-03-02T10:00:00Z' }, ctx()), '2026-03-02T10:00:01Z');
  await i.call('wakeAt', { key: 'b', at: '2026-03-02T10:00:00Z' }, ctx());
  await refuses(i.call('wakeAt', { key: 'c', at: '2026-03-02T10:00:00Z' }, ctx()), /2 pending/);
  // Replacing an existing key is not a new wake.
  await i.call('wakeAt', { key: 'b', at: '2026-03-02T11:00:00Z' }, ctx());
  await refuses(i.call('snooze', {}, ctx()), /no operation/);
});

test('scheduler: a long wait is re-armed in steps and never fires early', async () => {
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  const i = await connect(schedulerProvider({ clock }));
  const wakes: unknown[] = [];
  i.subscribe!('wake', (w) => wakes.push(w));
  await i.call('wakeAt', { key: 'far', at: '2026-06-02T09:00:00Z' }, ctx());
  clock.advance(91 * 86400_000);
  assert.deepEqual(wakes, []);
  clock.advance(86400_000);
  assert.deepEqual(wakes, [{ key: 'far', at: '2026-06-02T09:00:00Z' }]);
});

test('scheduler: the event\'s at is the time wakeAt returned, also when the host moved the wake later', async () => {
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  const i = await connect(schedulerProvider({ clock, adjust: (ms) => ms + 90_000 }));
  const wakes: { key: string; at: string }[] = [];
  i.subscribe!('wake', (w) => wakes.push(w as { key: string; at: string }));
  const returned = await i.call('wakeAt', { key: 'k', at: '2026-03-02T09:00:30.5Z' }, ctx());
  const past = await i.call('wakeAt', { key: 'p', at: '2020-01-01T00:00:00Z' }, ctx());
  assert.equal(returned, '2026-03-02T09:02:00.500Z');
  assert.equal(past, '2026-03-02T09:01:30Z');
  clock.advance(5 * 60_000);
  assert.deepEqual(wakes, [
    { key: 'p', at: past },
    { key: 'k', at: returned },
  ]);
});

test('scheduler: pending wakes are bounded in bytes per instance', async () => {
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  const p = schedulerProvider({ clock, maxPendingBytes: 2000 });
  const i = await connect(p, {}, appA);
  const other = await connect(p, {}, appB);
  const long = 'k'.repeat(190);
  let n = 0;
  await refuses(
    (async () => {
      for (; n < 100; n++) await i.call('wakeAt', { key: `${long}${String(n).padStart(3, '0')}`, at: '2026-03-02T10:00:00Z' }, ctx());
    })(),
    /take all the room/,
  );
  assert.ok(n > 0 && n < 10);
  // Replacing a key within the budget still works, and another instance has its own room.
  await i.call('wakeAt', { key: `${long}000`, at: '2026-03-02T11:00:00Z' }, ctx());
  await other.call('wakeAt', { key: long, at: '2026-03-02T10:00:00Z' }, ctx());
});
