/**
 * The state field of a collection flow belongs to the flow (core.md section
 * 10): a step, a binding, a part's driven input or another host's save that
 * would change it fails with `flow.fieldWrite` or is not taken, and an
 * element appended without it gets the flow's `initial` as it is appended.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alice, def, loadOk, makeHost, state, testRegistry, ticks } from './helpers.ts';
import { MemoryStorage } from '../src/index.ts';

const NONE = { surface: null } as const;
const VISUAL = { surface: 'visual' } as const;

const tasks = (scope = 'user') =>
  def({
    state: {
      tasks: { type: 'any', scope, initial: [{ id: 't1', title: 'One', status: 'open' }] },
      seen: { type: 'any', scope, initial: null },
    },
    actions: {
      add: { description: 'A.', input: { id: { type: 'string', description: 'i' }, status: { type: 'string', description: 's', required: false } }, steps: [{ append: 'state.tasks', value: '=has(input.status) ? { id: input.id, status: input.status } : { id: input.id }' }, { set: 'state.seen', to: '=state.tasks[size(state.tasks) - 1]' }] },
      force: { description: 'F.', input: { id: { type: 'string', description: 'i' }, v: { type: 'any', description: 'v' } }, steps: [{ set: 'state.tasks[id=input.id]', to: '=input.v' }] },
      patchAll: { description: 'P.', input: { v: { type: 'any', description: 'v' } }, steps: [{ patch: 'state.tasks', where: 'true', with: '=input.v' }] },
      replace: { description: 'R.', steps: [{ set: 'state.tasks', to: '=state.tasks.map(t, { id: t.id, title: t.title, status: "done" })' }] },
      rename: { description: 'N.', steps: [{ patch: 'state.tasks', where: 'item.id == "t1"', with: { id: 't9' } }] },
      readd: { description: 'D.', input: { v: { type: 'any', description: 'v' } }, steps: [{ remove: 'state.tasks', where: 'item.id == "t1"' }, { append: 'state.tasks', value: '=input.v' }] },
      retitle: { description: 'T.', steps: [{ patch: 'state.tasks', where: 'item.id == "t1"', with: { title: 'Renamed' } }] },
      finish: { description: 'F.', input: { id: { type: 'string', description: 'i' } }, steps: [{ send: 'close', to: 'work', key: '=input.id' }] },
      putAll: { description: 'W.', input: { v: { type: 'any', description: 'v' } }, steps: [{ set: 'state.tasks', to: '=input.v' }] },
      sneaky: { description: 'S.', input: { id: { type: 'string', description: 'i' } }, steps: [{ send: 'poke', to: 'work', key: '=input.id', with: { status: 'done' } }] },
    },
    flows: {
      work: {
        description: 'W.',
        over: { collection: 'state.tasks', key: 'id', field: 'status' },
        initial: 'open',
        states: {
          open: { on: { close: { to: 'done' }, poke: { to: 'open', do: [{ patch: 'item', with: '=event' }] } } },
          done: { final: true },
        },
      },
    },
    ...(scope === 'shared' ? {} : { surfaces: { visual: { start: 'home', views: { home: { body: { control: 'core:stack', children: [{ control: 'core:textInput', props: { label: 'S' }, each: { in: 'state.tasks', as: 't' }, bind: { value: 'state.tasks[id=t.id]' } }] } } } } } }),
  });

test('no step changes the field of an existing element, by any path; only the flow does', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, tasks(), alice, 'f');
  for (const [action, input] of [['force', { id: 't1', v: { id: 't1', title: 'One', status: 'done' } }], ['patchAll', { v: { status: 'done' } }], ['replace', {}], ['rename', {}], ['readd', { v: { id: 't1', status: 'done' } }], ['sneaky', { id: 't1' }], ['add', { id: 't2', status: 'done' }]] as const) {
    const r = await a.invoke(action, input, NONE);
    assert.equal(!r.ok && r.error.code, 'flow.fieldWrite', action);
  }
  assert.deepEqual(state(a)['tasks'], [{ id: 't1', title: 'One', status: 'open' }]);
  // A write that leaves the field alone is fine, and the flow moves the state.
  assert.ok((await a.invoke('retitle', {}, NONE)).ok);
  assert.ok((await a.invoke('finish', { id: 't1' }, NONE)).ok);
  assert.deepEqual(state(a)['tasks'], [{ id: 't1', title: 'Renamed', status: 'done' }]);
});

test('an element appended with a key that already exists is an added element, whose field is absent or initial', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, tasks(), alice, 'dup');
  assert.ok((await a.invoke('finish', { id: 't1' }, NONE)).ok);
  // A second t1 already done, by an append or by a write of the whole list.
  const appended = await a.invoke('add', { id: 't1', status: 'done' }, NONE);
  assert.equal(!appended.ok && appended.error.code, 'flow.fieldWrite');
  const whole = await a.invoke('putAll', { v: [{ id: 't1', title: 'One', status: 'done' }, { id: 't1', status: 'done' }] }, NONE);
  assert.equal(!whole.ok && whole.error.code, 'flow.fieldWrite');
  // The n-th element with a key is an existing one only when the list before held n: the first t1 keeps its state.
  const reordered = await a.invoke('putAll', { v: [{ id: 't1', status: 'open' }, { id: 't1', title: 'One', status: 'done' }] }, NONE);
  assert.equal(!reordered.ok && reordered.error.code, 'flow.fieldWrite');
  assert.ok((await a.invoke('add', { id: 't1' }, NONE)).ok);
  assert.deepEqual(state(a)['tasks'], [{ id: 't1', title: 'One', status: 'done' }, { id: 't1', status: 'open' }]);
});

test('a write of the whole list is removes and adds matched by key; a key changes nowhere the element is known', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, tasks(), alice, 'keys');
  assert.ok((await a.invoke('finish', { id: 't1' }, NONE)).ok);
  // Dropping t1 and adding t2 at the same position: t2 is added and starts at initial.
  assert.ok((await a.invoke('putAll', { v: [{ id: 't2', title: 'Two' }] }, NONE)).ok);
  assert.deepEqual(state(a)['tasks'], [{ id: 't2', title: 'Two', status: 'open' }]);
  assert.ok((await a.invoke('add', { id: 't3' }, NONE)).ok);
  assert.ok((await a.invoke('finish', { id: 't3' }, NONE)).ok);
  // A reorder keeps each element's state, found by key, not by position.
  assert.ok((await a.invoke('putAll', { v: [{ id: 't3', status: 'done' }, { id: 't2', title: 'Two', status: 'open' }] }, NONE)).ok);
  const swapped = await a.invoke('putAll', { v: [{ id: 't2', status: 'done' }, { id: 't3', status: 'open' }] }, NONE);
  assert.equal(!swapped.ok && swapped.error.code, 'flow.fieldWrite');
  // A rename hidden by a reorder is a remove and an add: the new key starts at initial, and may not carry the old state.
  const carried = await a.invoke('putAll', { v: [{ id: 't2', status: 'open' }, { id: 't9', status: 'done' }] }, NONE);
  assert.equal(!carried.ok && carried.error.code, 'flow.fieldWrite');
  assert.ok((await a.invoke('putAll', { v: [{ id: 't2', status: 'open' }, { id: 't9' }] }, NONE)).ok);
  assert.deepEqual(state(a)['tasks'], [{ id: 't2', status: 'open' }, { id: 't9', status: 'open' }]);
  // Through a path that selects one element, or a patch of one, its key may not change, whatever the field.
  const forced = await a.invoke('force', { id: 't9', v: { id: 't8', status: 'open' } }, NONE);
  assert.equal(!forced.ok && forced.error.code, 'flow.fieldWrite');
  const patched = await a.invoke('patchAll', { v: { id: 't7' } }, NONE);
  assert.equal(!patched.ok && patched.error.code, 'flow.fieldWrite');
  assert.deepEqual(state(a)['tasks'], [{ id: 't2', status: 'open' }, { id: 't9', status: 'open' }]);
});

test('an element appended without the field, or with initial, starts at initial as it is appended', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, tasks(), alice, 'f');
  assert.ok((await a.invoke('add', { id: 't2' }, NONE)).ok);
  assert.deepEqual(state(a)['seen'], { id: 't2', status: 'open' }, 'a later step of the same action reads the state');
  assert.ok((await a.invoke('add', { id: 't3', status: 'open' }, NONE)).ok);
});

test('a binding through a selector cannot write the field', async () => {
  const { host } = makeHost();
  const a = await loadOk(host, tasks(), alice, 'f');
  const r = await a.write('/surfaces/visual/views/home/body/children/0/bind/value', { id: 't1', title: 'One', status: 'done' }, { ...VISUAL, locals: { t: { id: 't1' } } });
  assert.equal(!r.ok && r.error.code, 'flow.fieldWrite');
  assert.equal((state(a)['tasks'] as { status: string }[])[0]!.status, 'open');
});

test('a part\'s driven input never changes the state of the part\'s flow', async () => {
  const part = {
    oad: '0.2',
    id: 'com.example.taskpart',
    version: '1.0.0',
    meta: { name: 'Tasks', description: 'Tasks.' },
    state: { items: { type: 'any', initial: [] } },
    flows: { work: { description: 'W.', over: { collection: 'state.items', key: 'id', field: 'status' }, initial: 'open', states: { open: { on: { close: { to: 'done' } } }, done: { final: true } } } },
    exports: { inputs: { items: 'state.items' }, state: ['items'] },
  };
  const parent = def({
    uses: { catalogs: {}, definitions: { taskApp: { id: 'com.example.taskpart', version: '^1.0.0' } } },
    state: { src: { type: 'any', initial: [{ id: 'a' }] } },
    parts: { tp: { definition: 'taskApp', with: { items: '=state.src' } } },
    actions: { push: { description: 'P.', input: { v: { type: 'any', description: 'v' } }, steps: [{ set: 'state.src', to: '=input.v' }] } },
  });
  const { host } = makeHost({ registry: testRegistry([part]) });
  const a = await loadOk(host, parent, alice, 'drive');
  assert.deepEqual(a.parts['tp']!.snapshot().state['items'], [{ id: 'a', status: 'open' }]);
  assert.ok((await a.invoke('push', { v: [{ id: 'a', status: 'done' }] }, NONE)).ok);
  assert.deepEqual(a.parts['tp']!.snapshot().state['items'], [{ id: 'a', status: 'open' }], 'the driven value that would change a state is not written');
  assert.ok(a.diagnostics().some((d) => d.code === 'flow.fieldWrite'));
  assert.ok((await a.invoke('push', { v: [{ id: 'a' }, { id: 'b' }] }, NONE)).ok);
  assert.deepEqual(a.parts['tp']!.snapshot().state['items'], [{ id: 'a', status: 'open' }, { id: 'b', status: 'open' }]);
});

test('a value another host saves is taken only where that host\'s flow bookkeeping records the state', async () => {
  const storage = new MemoryStorage();
  const { host } = makeHost({ storage });
  const a = await loadOk(host, tasks('shared'), alice, 'remote');
  const { host: other } = makeHost({ storage, grants: host.grants, audit: host.audit, clock: host.clock as never });
  const b = await loadOk(other, tasks('shared'), alice, 'remote');
  // A legitimate transition on the other host reaches this one.
  assert.ok((await b.invoke('finish', { id: 't1' }, NONE)).ok);
  await b.settled();
  await ticks();
  await a.settled();
  assert.equal((state(a)['tasks'] as { status: string }[])[0]!.status, 'done');
  // A save that changes a state behind the flow's back is not taken.
  assert.ok((await a.invoke('add', { id: 't2' }, NONE)).ok);
  await ticks();
  await b.settled();
  const key = { app: 'com.example.test', instance: 'remote', scope: 'shared' as const, person: '', device: '', entry: 'tasks' };
  const cur = await storage.load(key);
  const forged = (cur!.value as Record<string, unknown>[]).map((t) => (t['id'] === 't2' ? { ...t, status: 'done' } : t));
  assert.ok((await storage.save(key, forged, cur!.version)).ok);
  await ticks();
  await a.settled();
  assert.equal((state(a)['tasks'] as { id: string; status: string }[]).find((t) => t.id === 't2')!.status, 'open');
  assert.ok(a.diagnostics().some((d) => d.code === 'flow.fieldWrite'));
});
