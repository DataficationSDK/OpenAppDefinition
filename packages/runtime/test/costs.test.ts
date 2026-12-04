/**
 * `HostConfig.costs`: told the cost of each evaluation of an expression of
 * the definition, with its source, whether it is one of a dynamic value,
 * and its part; never changing what an app does. A derived entry that reads
 * nothing a frame changes is not evaluated again on each frame.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate } from '@openappdefinition/expr';
import type { ExpressionCost } from '../src/index.ts';
import { def, loadOk, makeHost } from './helpers.ts';

const ctx = { surface: null } as const;
const BOARD = 'range(500).map(i, {x: i, y: i % 7})';

const appDef = def({
  state: {
    frame: { type: 'integer', initial: 0 },
    board: { type: 'any', derive: BOARD },
    moved: { type: 'integer', derive: 'state.frame * 2' },
  },
  actions: { step: { description: 'Next frame.', steps: [{ set: 'state.frame', to: '=state.frame + 1' }] } },
});

/** The cost of `source` evaluated on its own. */
function costOf(source: string, scope: Record<string, unknown> = {}): number {
  let cost = -1;
  evaluate(source, scope, { onCost: (c) => (cost = c) });
  return cost;
}

test('costs is told each evaluation, its source and its cost, and a derived entry is evaluated again only when what it reads changes', async () => {
  const told: ExpressionCost[] = [];
  const { host } = makeHost({ costs: (c) => told.push(c) });
  const app = await loadOk(host, appDef);
  const scene = { scene: ['=size(state.board) + state.moved', '=state.frame'], label: 'Board' };
  const values: unknown[] = [];
  let boardAfterFirst = 0;
  for (let i = 0; i < 4; i++) {
    values.push(app.evaluate(scene));
    assert.ok((await app.invoke('step', {}, ctx)).ok);
    if (i === 0) boardAfterFirst = told.filter((c) => c.source === BOARD).length;
  }
  assert.deepEqual(values, [0, 1, 2, 3].map((f) => ({ scene: [500 + 2 * f, f], label: 'Board' })));
  const of = (source: string): ExpressionCost[] => told.filter((c) => c.source === source);
  // Each frame evaluates the scene's two expressions, each on its own.
  assert.equal(of('size(state.board) + state.moved').length, 4);
  assert.equal(of('state.frame').length, 4);
  assert.ok(of('state.frame').every((c) => c.dynamic && c.part.length === 0));
  // The board reads nothing a frame changes: it is worked out in the first frame (for the session's reads and for the step's),
  // and never again; what reads the frame is worked out on each.
  assert.ok(boardAfterFirst >= 1 && boardAfterFirst <= 2, String(boardAfterFirst));
  assert.equal(of(BOARD).length, boardAfterFirst);
  assert.equal(of(BOARD)[0]!.dynamic, false);
  assert.equal(of(BOARD)[0]!.cost, costOf(BOARD));
  assert.ok(of('state.frame * 2').length >= 4);
  assert.ok(of('state.frame + 1').every((c) => c.dynamic), 'a step value is told too');
  assert.equal(of('state.frame + 1').length, 4);
});

test('costs changes nothing an app does, and what it throws is dropped', async () => {
  const plain = await loadOk(makeHost().host, appDef);
  const throwing = await loadOk(
    makeHost({
      costs: () => {
        throw new Error('not now');
      },
    }).host,
    appDef,
  );
  for (const app of [plain, throwing]) {
    assert.ok((await app.invoke('step', {}, ctx)).ok);
    assert.deepEqual(app.tryEvaluate({ a: '=state.moved', b: '=size(state.board)' }), { ok: true, value: { a: 2, b: 500 } });
    const bad = app.tryEvaluate('=size(range(200000))');
    assert.equal(bad.ok, false);
    assert.match(!bad.ok ? bad.error.message : '', /^budget: /);
  }
});

test('an evaluation that runs out of its budget is told more than the budget', async () => {
  const told: ExpressionCost[] = [];
  const app = await loadOk(makeHost({ costs: (c) => told.push(c) }).host, appDef);
  assert.equal(app.tryEvaluate('=size(range(60000))').ok, false);
  const c = told.find((x) => x.source === 'size(range(60000))');
  assert.ok(c !== undefined && c.cost > 100_000, JSON.stringify(c));
});
