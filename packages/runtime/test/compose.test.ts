/**
 * How the parts of an invocation compose: a call held for an answer inside
 * failure handling and inside a confirmed action, `env.invocation` and
 * `env.surface` for each kind of outermost invocation, and what a voice
 * intent's `reply` reads.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, alice, def, loadOk, makeHost, state, ticks } from './helpers.ts';
import type { ApprovalRequest, Decision } from '../src/index.ts';

const VISUAL = { surface: 'visual' } as const;
const HOME = { start: 'home', views: { home: { body: { control: 'core:button', props: { label: 'Go' }, on: { press: { run: 'stash' } } } } } };

function held(answer: () => Record<string, Decision>) {
  const asked: ApprovalRequest[][] = [];
  const approver = { decide: async (rs: ApprovalRequest[]) => (asked.push(rs), answer()) };
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { put: () => true });
  const t = makeHost({ providers: [kv], approver });
  return { ...t, asked, kv };
}

const stashApp = () =>
  def({
    capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
    grants: { kv: { capability: 'kv', scopes: ['lookup.write'], reason: 'Store.', required: false } },
    state: { got: { type: 'any', initial: null }, envs: { type: 'any', initial: [] } },
    actions: {
      stash: {
        description: 'S.',
        steps: [{ call: 'kv.put', with: { key: 'k', value: 'v' }, as: 'r', orElse: '=error.code', onError: [{ append: 'state.envs', value: 'handled' }] }, { set: 'state.got', to: '=r' }],
      },
      confirmed: { description: 'C.', confirm: true, steps: [{ call: 'kv.put', with: { key: 'k', value: 'v' }, once: 'c', as: 'r' }, { set: 'state.got', to: '=r' }] },
    },
    surfaces: { visual: HOME },
  });

test('a held call that ends in grant.denied is a failed step like any other: onError, then orElse', async () => {
  const { host, asked, kv } = held(() => ({ kv: false }));
  const a = await loadOk(host, stashApp(), alice, 'h');
  await a.open('visual');
  const r = await a.invoke('stash', {}, VISUAL);
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(asked.length, 1, 'the call waited while the person was asked');
  assert.equal(state(a)['got'], 'grant.denied');
  assert.deepEqual(state(a)['envs'], ['handled']);
  assert.equal(kv.count('put'), 0);
});

test('a held call inside a confirmed action: confirmed first, then held, granted and recorded once', async () => {
  const { host, asked, kv } = held(() => ({ kv: {} }));
  const a = await loadOk(host, stashApp(), alice, 'h');
  await a.open('visual');
  let confirmations = 0;
  const confirm = async () => (confirmations++, true);
  assert.ok((await a.invoke('confirmed', {}, { ...VISUAL, confirm })).ok);
  assert.ok((await a.invoke('confirmed', {}, { ...VISUAL, confirm })).ok);
  assert.equal(confirmations, 2);
  assert.equal(asked.length, 1);
  assert.equal(kv.count('put'), 1);
  assert.equal(state(a)['got'], true);
});

test('a held call whose session ends during the wait does not go on, even with a failure handler', async () => {
  let release: (d: Record<string, Decision>) => void = () => {};
  const asked: unknown[] = [];
  const approver = { decide: (rs: ApprovalRequest[]) => (asked.push(rs), new Promise<Record<string, Decision>>((r) => (release = r))) };
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { put: () => true });
  const { host } = makeHost({ providers: [kv], approver });
  const a = await loadOk(host, stashApp(), alice, 'h');
  await a.open('visual');
  const pending = a.invoke('stash', {}, VISUAL);
  await ticks();
  assert.equal(asked.length, 1);
  await a.dispose();
  release({ kv: {} });
  const r = await pending;
  assert.equal(r.ok, false);
  assert.equal(kv.count('put'), 0);
});

test('env.invocation names the outermost invocation, and env.surface the surface it came from', async () => {
  const { host, clock } = makeHost();
  const d = def({
    state: {
      seen: { type: 'any', scope: 'shared', initial: [] },
      tasks: { type: 'any', scope: 'shared', initial: [] },
      flag: { type: 'boolean', scope: 'shared', initial: false },
      inv: { type: 'any', derive: 'env.invocation' },
    },
    actions: {
      note: { description: 'N.', steps: [{ append: 'state.seen', value: '=["action", env.surface, env.invocation]' }, { set: 'state.flag', to: true }] },
      inner: { description: 'I.', internal: true, steps: [{ append: 'state.seen', value: '=["inner", env.surface, env.invocation]' }] },
      add: { description: 'A.', steps: [{ append: 'state.tasks', value: { id: 't1' } }] },
    },
    rules: {
      onFlag: { description: 'F.', when: { becomes: 'state.flag' }, do: [{ append: 'state.seen', value: '=["rule", env.surface, env.invocation]' }] },
    },
    flows: {
      life: {
        description: 'L.',
        over: { collection: 'state.tasks', key: 'id', field: 'st' },
        initial: 'new',
        states: { new: { after: { PT1H: { to: 'old', do: [{ append: 'state.seen', value: '=["timer", env.surface, env.invocation]' }] } } }, old: { final: true } },
      },
    },
    surfaces: { visual: { start: 'home', views: { home: { body: { control: 'core:button', props: { label: 'Go' }, on: { press: [{ run: 'inner' }] } } } } } },
  });
  const a = await loadOk(host, d, alice, 'env');
  await a.open('visual');
  const r = await a.invoke('note', {}, { surface: 'visual' });
  assert.ok(r.ok);
  const h = await a.dispatch('/surfaces/visual/views/home/body/on/press', VISUAL);
  assert.ok(h.ok);
  await a.invoke('add', {}, { surface: null });
  clock.advance(3_600_000);
  await a.settled();
  const seen = state(a)['seen'] as [string, string | null, string][];
  const byKind = Object.fromEntries(seen.map((s) => [s[0], s]));
  assert.equal(byKind['action']![1], 'visual');
  assert.equal(host.audit.get(byKind['action']![2])?.kind, 'action');
  assert.equal(byKind['rule']![1], null);
  assert.equal(host.audit.get(byKind['rule']![2])?.kind, 'rule');
  assert.equal(byKind['inner']![1], 'visual');
  assert.equal(host.audit.get(byKind['inner']![2])?.kind, 'handler', 'an action a handler runs names the handler');
  assert.equal(host.audit.get(byKind['timer']![2])?.kind, 'timer');
  assert.equal(state(a)['inv'], null, 'null in derived values');
});

test('a voice reply reads the input after defaults and the output of the action the intent ran', async () => {
  const { host } = makeHost();
  const d = def({
    state: { saved: { type: 'integer', initial: 0 } },
    actions: { deposit: { description: 'D.', input: { amount: { type: 'integer', description: 'a' }, note: { type: 'string', description: 'n', default: 'cash' } }, output: 'integer', steps: [{ set: 'state.saved', to: '=state.saved + input.amount' }, { return: '=state.saved' }] } },
    surfaces: { voice: { intents: { add: { action: 'deposit', examples: ['add {amount}'], reply: '=`Added ${input.amount} in ${input.note}; ${output} saved.`' } } } },
  });
  const a = await loadOk(host, d, alice, 'voice');
  await a.open('voice');
  const r = await a.invoke('deposit', { amount: 5 }, { surface: 'voice', confirm: async () => true });
  assert.ok(r.ok);
  const reply = (d.surfaces as unknown as { voice: { intents: { add: { reply: string } } } }).voice.intents.add.reply;
  assert.equal(a.evaluate(reply, { surface: 'voice', input: r.ok ? r.input : {}, output: r.ok ? r.output : null }), 'Added 5 in cash; 5 saved.');
});
