/**
 * `onCost` tells what an evaluation cost: for an evaluation that gives a
 * value, the least budget with which it gives that value, to the unit; for
 * one that runs out, more than its budget. Telling it changes no result and
 * no error.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_BUDGET, ExprEvalError, compileValue, evaluate, evaluateValue } from '../src/index.ts';
import type { CanRequest, QuestionContext, Questions } from '../src/index.ts';

/** The result of an evaluation, or the subcode and position of its error. */
function outcome(run: () => unknown): { value: unknown } | { error: string; pos: number } {
  try {
    return { value: run() };
  } catch (e) {
    if (e instanceof ExprEvalError) return { error: e.subcode, pos: e.pos };
    throw e;
  }
}

/** The cost `onCost` tells for one evaluation with the default budget. */
function costOf(source: string, scope: Record<string, unknown>, extra: { questions?: Questions } = {}): number {
  const told: number[] = [];
  evaluate(source, scope, { ...extra, onCost: (c) => told.push(c) });
  assert.equal(told.length, 1, 'told once');
  return told[0]!;
}

const questions: Questions = {
  can(request: CanRequest, ctx: QuestionContext) {
    return ctx.test(String(request.action === 'open' ? 'size(scope.items.filter(i, i > 3)) > 2' : 'false'), { scope: ctx.scope });
  },
  canSend() {
    return false;
  },
};

const longText = 'x'.repeat(5000);
const SHAPES: { name: string; source: string; scope: Record<string, unknown>; extra?: { questions?: Questions } }[] = [
  { name: 'arithmetic and a comparison', source: '(a + b) * 3 > 10 && a != b', scope: { a: 4, b: 2 } },
  { name: 'nested list macros', source: 'range(40).map(i, range(30).filter(j, (i + j) % 7 == 0).size())', scope: {} },
  { name: 'shapes of a scene', source: 'range(300).map(i, {kind: "rect", x: i / 300.0, y: 0.5, w: 0.002, h: 0.1, fill: i % 2 == 0 ? "text" : "accent"})', scope: {} },
  { name: 'long strings and equality', source: '[t + "a", t + "b"].filter(s, s == t + "b").size() == 1 && t.contains("xx")', scope: { t: longText } },
  { name: 'a pattern built at run time', source: 'words.filter(w, w.matches("^" + start + "[a-z]+$")).size()', scope: { words: ['apple', 'avocado', 'banana', 'apricot'], start: 'a' } },
  { name: 'sorting and grouping by keys', source: 'items.sortBy(i, -i).groupBy(i, string(i % 3))', scope: { items: Array.from({ length: 200 }, (_, i) => i) } },
  { name: 'a guard a host evaluates at the caller\'s expense', source: 'can("open") ? "yes" : "no"', scope: { items: [1, 2, 3, 4, 5, 6] }, extra: { questions } },
];

describe('onCost', () => {
  for (const shape of SHAPES) {
    it(`is the least budget that lets the evaluation finish: ${shape.name}`, () => {
      const extra = shape.extra ?? {};
      const plain = outcome(() => evaluate(shape.source, shape.scope, extra));
      assert.ok('value' in plain, 'it evaluates within the default budget');
      const cost = costOf(shape.source, shape.scope, extra);
      assert.ok(Number.isSafeInteger(cost) && cost > 0, `a whole number of units: ${cost}`);
      // The least budget: with it the same value; with one unit less, the budget error.
      assert.deepEqual(outcome(() => evaluate(shape.source, shape.scope, { ...extra, budget: cost })), plain);
      const short = outcome(() => evaluate(shape.source, shape.scope, { ...extra, budget: cost - 1 }));
      assert.ok('error' in short && short.error === 'budget', `one unit less fails with budget: ${JSON.stringify(short)}`);
      // The cost does not depend on the budget the evaluation had.
      const told: number[] = [];
      evaluate(shape.source, shape.scope, { ...extra, budget: cost + 12_345, onCost: (c) => told.push(c) });
      assert.deepEqual(told, [cost]);
    });
  }

  it('agrees with the worked examples of the specification', () => {
    const examples: [string, number][] = [['1 + 2', 3], ['size([1, 2])', 6], ['[1, 2, 3].map(x, x)', 11], ["'a' in ['a', 'b']", 7], ['[[1, 2]] == [[1, 2]]', 12], ["padStart('', 2048)", 5]];
    for (const [source, cost] of examples) assert.equal(costOf(source, {}), cost, source);
  });

  it('changes no result and no error, and is told more than the budget when the budget runs out', () => {
    const source = 'range(20000).map(i, {kind: "circle", x: i, y: i, r: 1})';
    const without = outcome(() => evaluate(source, {}));
    const told: number[] = [];
    const withIt = outcome(() => evaluate(source, {}, { onCost: (c) => told.push(c) }));
    assert.deepEqual(withIt, without);
    assert.ok('error' in without && without.error === 'budget');
    assert.equal(told.length, 1);
    assert.ok(told[0]! > DEFAULT_BUDGET, `more than the budget: ${told[0]}`);
    for (const source of ['1 / 0', 'missing.field', 'size(1)', 'nothing(1)']) {
      const a = outcome(() => evaluate(source, { missing: {} }));
      const seen: number[] = [];
      const b = outcome(() => evaluate(source, { missing: {} }, { onCost: (c) => seen.push(c) }));
      assert.deepEqual(b, a, source);
      assert.ok('error' in a, source);
      assert.equal(seen.length, 1, source);
      assert.ok(seen[0]! <= DEFAULT_BUDGET, source);
    }
  });

  it('is told for each expression of a dynamic value with its pointer, each against its own budget', () => {
    const value = { label: 'Board', scene: ['=range(200).map(i, {kind: "dot", x: i})', { kind: 'group', shapes: '=range(3).map(i, i * 2)' }], count: '=size(items)' };
    const compiled = compileValue(value);
    const plain = evaluateValue(compiled, { items: [1, 2] });
    const told: { cost: number; pointer: string | undefined }[] = [];
    const value2 = evaluateValue(compiled, { items: [1, 2] }, { onCost: (cost, pointer) => told.push({ cost, pointer }) });
    assert.deepEqual(value2, plain);
    assert.deepEqual(told.map((t) => t.pointer).sort(), ['/count', '/scene/0', '/scene/1/shapes']);
    for (const t of told) {
      const source = t.pointer === '/count' ? 'size(items)' : t.pointer === '/scene/0' ? 'range(200).map(i, {kind: "dot", x: i})' : 'range(3).map(i, i * 2)';
      assert.equal(t.cost, costOf(source, { items: [1, 2] }), t.pointer);
    }
  });
});
