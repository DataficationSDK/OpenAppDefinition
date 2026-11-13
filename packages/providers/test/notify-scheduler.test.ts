import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ManualClock } from '@openappdefinition/runtime';
import { notifyProvider, schedulerProvider } from '../src/index.ts';
import type { Notification } from '../src/index.ts';
import { aborted, agentFor, alice, appA, appB, appFor, connect, counter, ctx, refuses, ticks } from './helpers.ts';

test('notify: send goes to the acting person, sendTo to the named principal, both into the outbox', async () => {
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  const delivered: Notification[] = [];
  const p = notifyProvider({ clock, newId: counter('ntf'), deliver: (n) => void delivered.push(n) });
  const heard: string[] = [];
  p.onNotification((n) => heard.push(n.id));
  const i = await connect(p, {}, appA, 'notify');
  assert.equal(await i.call('send', { title: 'Hello', body: 'Detail', view: 'home', urgency: 'high' }, ctx()), 'ntf-1');
  // A rule acts as the app on behalf of the person; an agent acts for a person too.
  assert.equal(await i.call('send', { title: 'From a rule' }, ctx(appFor(alice))), 'ntf-2');
  assert.equal(await i.call('send', { title: 'From an agent' }, ctx(agentFor(alice))), 'ntf-3');
  assert.equal(await i.call('sendTo', { to: 'bob', title: 'Please approve' }, ctx()), 'ntf-4');
  const box = p.outbox();
  assert.deepEqual(
    box.map((n) => [n.id, n.to, n.kind, n.from.id, n.urgency]),
    [
      ['ntf-1', 'alice', 'self', 'alice', 'high'],
      ['ntf-2', 'alice', 'self', 'app-1', 'normal'],
      ['ntf-3', 'alice', 'self', 'agent-1', 'normal'],
      ['ntf-4', 'bob', 'other', 'alice', 'normal'],
    ],
  );
  assert.deepEqual(box[0], { id: 'ntf-1', at: '2026-03-02T09:00:00Z', app: appA, alias: 'notify', from: { id: 'alice', kind: 'person' }, to: 'alice', kind: 'self', title: 'Hello', body: 'Detail', view: 'home', urgency: 'high' });
  assert.equal(delivered.length, 4);
  assert.deepEqual(heard, ['ntf-1', 'ntf-2', 'ntf-3', 'ntf-4']);
  // The outbox is a copy.
  box[0]!.title = 'changed';
  assert.equal(p.outbox()[0]!.title, 'Hello');
});

test('notify: refusals, a bounded outbox, failing sinks and cancellation', async () => {
  const p = notifyProvider({ clock: new ManualClock(), newId: counter(), outboxSize: 2, canNotify: (to) => to !== 'stranger' });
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
  await refuses(i.call('send', { title: 'x' }, ctx(agentFor(null))), /does not act for a person/);
  await refuses(i.call('send', { title: 'x' }, ctx(appFor(agentFor(null)))), /does not act for a person/);
  assert.equal(p.outbox().length, 0);
  for (let n = 0; n < 3; n++) await i.call('send', { title: `n${n}` }, ctx());
  assert.deepEqual(p.outbox().map((n) => n.title), ['n1', 'n2']);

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

test('scheduler: wakes are kept per instance, delivered once, and survive the last session', async () => {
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

  // Disposing every session releases the clock timers but keeps the wake.
  await s2.call('wakeAt', { key: 'k2', at: '2026-03-02T10:00:00Z' }, ctx());
  s1.dispose?.();
  s2.dispose?.();
  other.dispose?.();
  assert.equal(clock.pending, 0);
  assert.equal(p.pending(appA).length, 1);
  clock.advance(2 * 3600_000);
  assert.equal(heard.length, 1);
  // A new session of the instance re-arms it; the overdue wake is held and delivered to the first listener.
  const s3 = await connect(p, {}, appA);
  clock.advance(0);
  assert.equal(p.pending(appA)[0]!.held, true);
  s3.subscribe!('wake', (w) => heard.push(`s3 ${(w as { key: string }).key}`));
  await ticks(2);
  assert.deepEqual(heard, ['s1', 's3 k2']);
  assert.equal(p.pending(appA).length, 0);
  await refuses(s1.call('wakeAt', { key: 'x', at: '2026-03-02T10:00:00Z' }, ctx()), /disconnected/);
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
