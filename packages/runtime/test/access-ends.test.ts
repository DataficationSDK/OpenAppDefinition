/**
 * Access that is taken away or runs out ends at once (core section 6.4):
 * the sessions of a principal that no longer holds access end, it is shown
 * nothing further, asked nothing, and nothing runs on its behalf, while
 * everyone else carries on. Work that waits ends with its session or its
 * instance.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, advance, agentFor, alice, bob, carol, def, loadOk, makeHost, openSession, state, ticks } from './helpers.ts';
import type { App, ApprovalContext, ApprovalRequest, Approver, Decision } from '../src/index.ts';

const VISUAL = { surface: 'visual' } as const;

/** Rules record who they ran for in a shared log, so anything run on a removed person's behalf shows. */
function app(): ReturnType<typeof def> {
  return def({
    capabilities: { vault: { contract: 't:vault', description: 'Your vault.' }, desk: { contract: 't:desk', description: 'Desk.', config: { team: 'blue' } } },
    grants: {
      peek: { capability: 'vault', scopes: ['vault.read'], reason: 'Read.' },
      stash: { capability: 'vault', scopes: ['vault.write'], reason: 'Keep.', required: false },
      desk: { capability: 'desk', scopes: ['desk.read'], reason: 'Desk.' },
    },
    state: {
      board: { type: 'string[]', scope: 'shared', initial: [] },
      log: { type: 'string[]', scope: 'shared', initial: [] },
      secret: { type: 'string?', source: { call: 'vault.peek', refresh: { on: ['open'] } } },
    },
    actions: {
      post: { description: 'Post.', input: { text: { type: 'string', description: 'T.' } }, steps: [{ append: 'state.board', value: '=input.text' }] },
      stashIt: { description: 'Stash.', steps: [{ call: 'vault.stash', with: { value: 'x' } }] },
      opened: { description: 'O.', internal: true, steps: [] },
    },
    rules: {
      onOpen: { description: 'O.', when: { lifecycle: 'open' }, do: [{ call: 'vault.stash', with: { value: 'open' }, onError: [] }] },
      tick: { description: 'T.', when: { every: 'PT1M', foreground: true }, do: [{ call: 'vault.stash', with: { value: 'tick' }, onError: [] }] },
      rang: { description: 'R.', when: { event: 'desk.rang' }, do: [{ call: 'vault.stash', with: { value: 'rang' }, onError: [] }] },
    },
    surfaces: { agent: {}, visual: { start: 'home', views: { home: { body: { control: 'core:text', props: { value: 'Hi' } } } } } },
  });
}

class Recorder implements Approver {
  readonly calls: { keys: string[]; who: string }[] = [];
  hold = false;
  private readonly waiting: ((d: Record<string, Decision>) => void)[] = [];
  async decide(rs: ApprovalRequest[], ctx: ApprovalContext): Promise<Record<string, Decision>> {
    this.calls.push({ keys: rs.map((r) => r.key), who: ctx.principal.id });
    if (this.hold) return new Promise((r) => this.waiting.push(r));
    return Object.fromEntries(rs.map((r) => [r.key, {}]));
  }
  answer(keys: string[]): void {
    for (const w of this.waiting.splice(0)) w(Object.fromEntries(keys.map((k) => [k, {}])));
  }
}

function world() {
  const approver = new Recorder();
  const vault = new FakeProvider('test.vault', 'org.openappdefinition.test:vault', { peek: (_i, c) => `secret of ${c.person?.id}`, stash: () => true });
  const desk = new FakeProvider('test.desk', 'org.openappdefinition.test:desk', { status: () => 'open' });
  const t = makeHost({ providers: [vault, desk], approver });
  return { ...t, approver, vault, desk };
}

/** Everything a session is shown, through every way of reading. */
async function shown(s: App): Promise<unknown> {
  const heard: string[][] = [];
  const off = s.subscribe((c) => heard.push(c.changed));
  off();
  return { snapshot: s.snapshot().state, evaluate: s.evaluate('=state.board'), tried: s.tryEvaluate('=state.board').ok, test: s.test('true'), read: s.read('board').ok, grants: s.grants().length, egress: s.egress('https://example.com').allowed };
}

const NOTHING = { snapshot: {}, evaluate: null, tried: false, test: false, read: false, grants: 0, egress: false };

test('a dismissed member is shown nothing, asked nothing, and nothing runs for them; the others carry on', async () => {
  const w = world();
  const a = await loadOk(w.host, app(), alice, 'x');
  const b = await openSession(w.host, a, bob);
  const heard: string[][] = [];
  b.subscribe((c) => heard.push(c.changed));
  await a.open('visual');
  w.host.dismiss(a.ref, bob);
  await a.invoke('post', { text: 'after' }, VISUAL);
  await a.settled();
  assert.deepEqual(heard, [], 'his listener hears nothing more');
  assert.deepEqual(await shown(b), NOTHING);
  // Opening a surface makes nothing active and runs nothing on his behalf.
  const calls = w.vault.calls.length;
  const asked = w.approver.calls.length;
  await b.open('visual');
  assert.deepEqual(await b.ask(), { asked: [], held: [], declined: [] });
  await advance(w.clock, a, 60_000);
  w.desk.emit('rang', {});
  await a.settled();
  assert.ok(w.vault.calls.slice(calls).every((c) => c.person?.id === 'alice'), JSON.stringify(w.vault.calls.slice(calls).map((c) => c.person)));
  assert.equal(w.approver.calls.length, asked);
  const r = await b.invoke('post', { text: 'late' }, VISUAL);
  assert.equal(!r.ok && r.error.code, 'grant.denied');
  // Alice carries on.
  assert.deepEqual(state(a)['board'], ['after']);
  assert.ok((await a.invoke('post', { text: 'more' }, VISUAL)).ok);
});

test('an undelegated agent and an access that ran out end the same way', async () => {
  const w = world();
  const a = await loadOk(w.host, app(), alice, 'x');
  const b = await openSession(w.host, a, bob);
  const helper = agentFor(bob, 'helper');
  const ag = await openSession(w.host, a, helper, { via: b });
  assert.ok(ag.read('board').ok);
  assert.ok(b.undelegate(helper).ok);
  assert.deepEqual(await shown(ag), NOTHING);
  assert.ok(b.read('board').ok, 'the person who took it back carries on');
  // Carol's access runs out with time: her session ends when it is next used.
  w.host.admit(a.ref, carol, { expiresAt: '2026-03-02T10:00:00Z' });
  const c = await loadOk(w.host, app(), carol, 'x');
  await c.open('visual');
  assert.ok(c.read('board').ok);
  const calls = w.vault.calls.length;
  await advance(w.clock, a, 2 * 3_600_000);
  await a.settled();
  assert.ok(w.vault.calls.slice(calls).every((x) => x.person?.id !== 'carol'), 'no timed work ran for her once her access ran out');
  assert.deepEqual(await shown(c), NOTHING);
  assert.equal((await c.invoke('post', { text: 'x' }, VISUAL)).ok, false);
});

test('a call waiting for an answer ends when its session ends, when the instance stops, and when the owner updates', async () => {
  for (const how of ['session', 'stop', 'update'] as const) {
    const w = world();
    const a = await loadOk(w.host, app(), alice, 'x');
    const other = await openSession(w.host, a, bob);
    await a.open('visual');
    w.approver.hold = true;
    const pending = a.invoke('stashIt', {}, VISUAL);
    await ticks();
    assert.deepEqual(w.approver.calls.at(-1)?.keys, ['stash']);
    if (how === 'session') await a.dispose();
    if (how === 'stop') {
      await other.dispose();
      await a.dispose();
    }
    if (how === 'update') {
      w.approver.hold = false;
      const v2 = { ...(app() as object), version: '2.0.0' };
      const r = await w.host.load(v2, { principal: alice, instance: 'x' });
      assert.ok(r.ok, how);
      w.approver.hold = true;
    }
    const before = w.storage.dump().length;
    w.approver.answer(['stash']);
    const result = await pending;
    await ticks();
    assert.equal(result.ok, false, how);
    assert.equal(w.vault.count('stash'), 0, `${how}: the provider was not called`);
    assert.equal(w.storage.dump().length, before, `${how}: nothing was saved after`);
  }
});

test('a session that ends while its work runs leaves no values behind, and ending a session with a surface open closes it first', async () => {
  let release: () => void = () => {};
  const vault = new FakeProvider('test.vault', 'org.openappdefinition.test:vault', { peek: () => new Promise((r) => (release = () => r('v'))) });
  const { host } = makeHost({ providers: [vault] });
  const d = def({
    capabilities: { vault: { contract: 't:vault', description: 'V.' } },
    grants: { peek: { capability: 'vault', scopes: ['vault.read'], reason: 'R.' } },
    state: { jot: { type: 'string[]', scope: 'session', initial: [] }, here: { type: 'string[]', scope: 'device', initial: [] }, log: { type: 'string[]', scope: 'shared', initial: [] } },
    actions: { slow: { description: 'S.', steps: [{ call: 'vault.peek', as: 'v' }, { append: 'state.jot', value: '=v' }, { append: 'state.here', value: '=v' }] } },
    rules: { closed: { description: 'C.', when: { lifecycle: 'close' }, do: [{ append: 'state.log', value: '=`close:${user.person.id}`' }] } },
  });
  const keep = await loadOk(host, d, alice, 'x', { device: 'phone' });
  const s = await loadOk(host, d, alice, 'x', { device: 'laptop' });
  const work = s.invoke('slow', {});
  await ticks();
  await s.dispose();
  release();
  assert.equal((await work).ok, false);
  await keep.settled();
  const slots = [...(keep as unknown as { k: { root: { slots: Map<string, unknown> } } }).k.root.slots.keys()];
  assert.ok(!slots.some((k) => k.includes(s.session.id) || k.includes('laptop')), JSON.stringify(slots));
  // Bob's session ends with its page open: its `close` rule runs at its place first.
  const b = await openSession(host, keep, bob);
  await b.open('visual');
  await b.dispose();
  await keep.settled();
  assert.deepEqual(state(keep)['log'], ['close:bob']);
});
