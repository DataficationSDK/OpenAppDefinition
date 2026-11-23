/**
 * What a write costs: only the path is copied, only the value written is
 * converted and checked, and what one unit of work writes in total is
 * bounded (`HostConfig.maxWriteWork`). Every bound here is a count of work,
 * never a time.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alice, def, loadOk, makeHost, state } from './helpers.ts';
import { MemoryStorage } from '../src/index.ts';

const NONE = { surface: null } as const;

const itemsType = { type: 'array', items: { type: 'object', properties: { id: { type: 'integer' }, done: { type: 'boolean' } }, required: ['id'] } };

function listApp() {
  return def({
    state: { items: { type: itemsType, initial: [] } },
    actions: {
      seed: { description: 'Seed.', input: { items: { type: 'any', description: 'items' } }, steps: [{ set: 'state.items', to: '=input.items' }] },
      touch: { description: 'Touch.', input: { ids: { type: 'any', description: 'ids' } }, steps: [{ each: 'input.ids', do: [{ set: 'state.items[id=item].done', to: true }] }] },
      wrong: { description: 'Wrong.', input: { x: { type: 'any', description: 'x' } }, steps: [{ set: 'state.items[id=3].done', to: '=input.x' }] },
    },
  });
}

test('1000 writes through selectors into a list of 100000 elements stay within 3.2 million units of write work', async () => {
  const N = 100_000;
  // The whole entry holds 300001 values: a write that copied or checked it whole would count at least that each time.
  const { host } = makeHost({ maxSteps: 1_000_000, maxWriteWork: 3_200_000 });
  const app = await loadOk(host, listApp(), alice, 'big');
  const seeded = await app.invoke('seed', { items: Array.from({ length: N }, (_, i) => ({ id: i, done: false })) }, NONE);
  assert.equal(seeded.ok, true, seeded.ok ? '' : seeded.error.message);
  // The last elements: each selector looks through the whole list, and the list is copied once per write.
  const ids = Array.from({ length: 1000 }, (_, i) => N - 1 - i);
  const r = await app.invoke('touch', { ids }, NONE);
  assert.equal(r.ok, true, r.ok ? '' : r.error.message);
  const items = state(app)['items'] as { id: number; done: boolean }[];
  assert.equal(items.length, N);
  assert.equal(items[N - 1]!.done, true);
  assert.equal(items[N - 1000]!.done, true);
  assert.equal(items[N - 1001]!.done, false);
  // The value written is checked against the type at its place, so a wrong one still fails.
  const w = await app.invoke('wrong', { x: 'yes' }, NONE);
  assert.equal(w.ok, false);
  if (!w.ok) assert.equal(w.error.code, 'state.invalidValue');
});

test('the nested case: writes through two selectors into an entry of 100000 elements count 50 units each at most', async () => {
  const d = def({
    state: { lists: { type: 'any', initial: [] } },
    actions: {
      seed: { description: 'Seed.', input: { v: { type: 'any', description: 'v' } }, steps: [{ set: 'state.lists', to: '=input.v' }] },
      touch: { description: 'Touch.', input: { n: { type: 'any', description: 'n' } }, steps: [{ each: 'input.n', do: [{ set: 'state.lists[id=0].items[id=0].done', to: '=item % 2 == 0' }] }] },
    },
  });
  // 2000 lists of 50 elements: each write looks at the first list and its first element.
  const v = Array.from({ length: 2000 }, (_, i) => ({ id: i, items: Array.from({ length: 50 }, (_, j) => ({ id: j, done: false })) }));
  // Seeding writes the 306001 values once; 8000 touches within the same bound are at most 50 units each.
  const { host } = makeHost({ maxSteps: 1_000_000, maxWriteWork: 400_000 });
  const app = await loadOk(host, d, alice, 'nested');
  const s = await app.invoke('seed', { v }, NONE);
  assert.equal(s.ok, true, s.ok ? '' : s.error.message);
  const n = Array.from({ length: 8000 }, (_, i) => i + 1);
  const r = await app.invoke('touch', { n }, NONE);
  assert.equal(r.ok, true, r.ok ? '' : r.error.message);
  const lists = state(app)['lists'] as { items: { done: boolean }[] }[];
  assert.equal(lists[0]!.items[0]!.done, true);
});

test('a unit of work that writes more than maxWriteWork fails as one that runs too many steps does, and nothing it wrote remains', async () => {
  const d = def({
    state: { log: { type: 'any', initial: [] }, n: { type: 'integer', initial: 0 } },
    actions: {
      fill: { description: 'Fill.', input: { k: { type: 'integer', description: 'k' } }, steps: [{ set: 'state.n', to: 1 }, { each: 'range(input.k)', do: [{ append: 'state.log', value: '={ i: item, text: "some words" }' }] }] },
      loop: { description: 'Loop.', input: { k: { type: 'integer', description: 'k' } }, steps: [{ each: 'range(input.k)', do: [{ run: 'fill', with: { k: 1 }, orElse: 'null' }] }] },
    },
  });
  const { host } = makeHost({ maxWriteWork: 1000 });
  const app = await loadOk(host, d, alice, 'bounded');
  assert.equal((await app.invoke('fill', { k: 100 }, NONE)).ok, true);
  const r = await app.invoke('fill', { k: 400 }, NONE);
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.error.code, 'action.failed');
    assert.match(r.error.message, /more than 1000 values/);
  }
  assert.equal((state(app)['log'] as unknown[]).length, 100);
  // The bound is for the whole unit, and a handled failure of a nested action does not escape it.
  const l = await app.invoke('loop', { k: 400 }, NONE);
  assert.equal(l.ok, false);
  if (!l.ok) assert.equal(l.error.code, 'action.failed');
  assert.equal((state(app)['log'] as unknown[]).length, 100);
});

test('each element a remove or patch looks at with where counts as a step', async () => {
  const { host } = makeHost({ maxSteps: 500 });
  const items = Array.from({ length: 1000 }, (_, i) => ({ id: i, done: false }));
  const d = def({
    state: { items: { type: itemsType, initial: items } },
    actions: { sweep: { description: 'Sweep.', steps: [{ patch: 'state.items', where: 'item.id % 2 == 0', with: { done: true } }] }, drop: { description: 'Drop.', steps: [{ remove: 'state.items', where: 'item.id > 10' }] } },
  });
  const big = await loadOk(host, d, alice, 'where2');
  const p = await big.invoke('sweep', {}, NONE);
  assert.equal(p.ok, false);
  if (!p.ok) assert.match(p.error.message, /more than 500 steps/);
  const q = await big.invoke('drop', {}, NONE);
  assert.equal(q.ok, false);
  if (!q.ok) assert.match(q.error.message, /more than 500 steps/);
  assert.equal((state(big)['items'] as unknown[]).length, 1000);
});

test('a selector looking through a long list, and the copy of the list on the path, count toward the bound', async () => {
  const storage = new MemoryStorage();
  // Seeding writes 192001 values, on a host whose bound allows it.
  const seeding = makeHost({ storage, maxWriteWork: 1_000_000 });
  const seeder = await loadOk(seeding.host, listApp(), alice, 'scan');
  assert.ok((await seeder.invoke('seed', { items: Array.from({ length: 64_000 }, (_, i) => ({ id: i, done: false })) }, NONE)).ok);
  await seeder.dispose();
  // A host restarted over the same storage with a bound of 1500: a pass over 64000 elements counts 1000.
  const { host } = makeHost({ storage, maxWriteWork: 1500 });
  const app = await loadOk(host, listApp(), alice, 'scan');
  const first = await app.invoke('touch', { ids: [0] }, NONE);
  assert.ok(first.ok, 'the first element: the list is copied, and the selector looks at one element');
  const last = await app.invoke('touch', { ids: [63_999] }, NONE);
  assert.equal(!last.ok && last.error.code, 'action.failed', 'the last element: the selector looks through the whole list as well');
  assert.match(!last.ok ? last.error.message : '', /more than 1500 values/);
});
