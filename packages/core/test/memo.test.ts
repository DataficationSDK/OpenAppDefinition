/**
 * A validation memo: checks that values which can never change passed are
 * not made again. Every validation gives the same issues with the memo as
 * without it: for values that pass and that do not, against another schema
 * than the one a value passed, deeper than where it passed, with patterns
 * and their budget, with alternatives that multiply past their allowance,
 * and with values too large to check.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PatternBudget, ValidationMemo, definitionTypeContext, validateValue } from '../src/index.ts';
import type { Definition, TypeContext, TypeSchema } from '../src/index.ts';

const definition = {
  oad: '0.2',
  id: 'com.example.memo',
  version: '1.0.0',
  meta: { name: 'Memo', description: 'Types for the memo.' },
  types: {
    Point: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } }, required: ['x', 'y'], additionalProperties: false },
    Shape: {
      type: 'object',
      oneOf: [
        { type: 'object', properties: { kind: { const: 'path' }, id: { type: 'string' }, points: { type: 'array', items: { $ref: '#/types/Point' } } }, required: ['kind'], additionalProperties: false },
        { type: 'object', properties: { kind: { const: 'dot' }, x: { type: 'number' }, y: { type: 'number' } }, required: ['kind'], additionalProperties: false },
      ],
    },
    Code: { type: 'string', pattern: '^[a-z]+[0-9]*$' },
  },
} as unknown as Definition;

function deepFreeze<T>(v: T): T {
  if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const x of Object.values(v as object)) deepFreeze(x);
  }
  return v;
}

const fixed = (v: object): boolean => Object.isFrozen(v);

/** Validates with the memo and without; the issues must be the same. */
function same(ctx: TypeContext, memo: ValidationMemo, type: Parameters<typeof validateValue>[1], value: unknown, patterns?: () => PatternBudget): ReturnType<typeof validateValue> {
  const plain = validateValue(ctx, type, value, patterns === undefined ? {} : { patterns: patterns() });
  const memoed = validateValue(ctx, type, value, patterns === undefined ? { memo } : { memo, patterns: patterns() });
  assert.deepEqual(memoed, plain);
  return plain;
}

test('with a memo, values that pass and values that do not give the same issues, once and again, whole and in part', () => {
  const ctx = definitionTypeContext(definition);
  const memo = new ValidationMemo(fixed);
  const points = deepFreeze(Array.from({ length: 300 }, (_, i) => ({ x: i, y: -i })));
  const good = deepFreeze({ kind: 'path', id: 'p', points });
  const bad = deepFreeze({ kind: 'path', id: 'q', points: [...points, { x: 'no', y: 1 }] });
  for (let round = 0; round < 3; round++) {
    assert.deepEqual(same(ctx, memo, 'Shape', good), []);
    assert.equal(same(ctx, memo, 'Shape', bad).length, 1);
    assert.deepEqual(same(ctx, memo, 'Shape[]', [good, good, { kind: 'dot', x: 1, y: 2 }]), []);
    assert.equal(same(ctx, memo, 'Shape[]', [good, bad]).length, 1);
    assert.deepEqual(same(ctx, memo, 'Point[]', points), []);
    const pointsSchema = ((definition as unknown as { types: { Shape: { oneOf: { properties: { points: object } }[] } } }).types.Shape.oneOf[0]!.properties.points);
    assert.notEqual(memo.visits(points, pointsSchema, ctx, 0, true), undefined, 'the points passed their check inside the shape, and it is remembered');
    // The same value against other types: what it passed before is not taken for them.
    assert.ok(same(ctx, memo, 'string[]', points).length > 0);
    assert.ok(same(ctx, memo, { type: 'array', items: { type: 'object', properties: { x: { type: 'string' } } } } as TypeSchema, points).length > 0);
    assert.ok(same(ctx, memo, { type: 'array', maxItems: 10 } as TypeSchema, points).length > 0);
    // A value that is not frozen is never taken to be the same as before.
    const open = { kind: 'path', points: [{ x: 1, y: 1 }] };
    assert.deepEqual(same(ctx, memo, 'Shape', open), []);
    (open.points[0] as { x: unknown }).x = 'changed';
    assert.equal(same(ctx, memo, 'Shape', open).length, 1);
  }
});

test('with a memo, patterns give the same issues, also when their budget runs out', () => {
  const ctx = definitionTypeContext(definition);
  const memo = new ValidationMemo(fixed);
  const codes = deepFreeze(Array.from({ length: 50 }, (_, i) => `code${i}`));
  for (let round = 0; round < 3; round++) {
    assert.deepEqual(same(ctx, memo, 'Code[]', codes), []);
    assert.equal(same(ctx, memo, 'Code[]', deepFreeze([...codes, 'NOT A CODE'])).length, 1);
    const tight = same(ctx, memo, 'Code[]', codes, () => new PatternBudget(40));
    assert.ok(tight.some((i) => i.reason === 'patterns'), 'the budget runs out: reported, with the memo as without');
  }
});

test('with a memo, alternatives that multiply are cut off where they are without it, from the deepest value to the smallest', () => {
  const ctx = definitionTypeContext(definition);
  const memo = new ValidationMemo(fixed);
  const types: TypeSchema[] = [{ type: 'number' }];
  const values: unknown[] = [1];
  for (let i = 1; i <= 24; i++) {
    types.push({ oneOf: [{ type: 'array', items: types[i - 1] }, { type: 'array', items: types[i - 1], maxItems: 1000000 }] } as TypeSchema);
    values.push(deepFreeze([values[i - 1]]));
  }
  let incomplete = 0;
  let complete = 0;
  for (const order of [[...values.keys()].reverse(), [...values.keys()], [...values.keys()].reverse()]) {
    for (const i of order) {
      const issues = same(ctx, memo, types[i]!, values[i]);
      if (issues.some((x) => x.reason === 'incomplete')) incomplete++;
      else if (issues.length === 0) complete++;
    }
  }
  assert.ok(incomplete > 0 && complete > 0, `some cut off (${incomplete}), some checked to the end (${complete})`);
});

test('with a memo, a value too large to check is refused as it is without it, its parts counted once', () => {
  const ctx = definitionTypeContext(definition);
  const memo = new ValidationMemo(fixed);
  const ROWS = { type: 'array', items: { type: 'array', items: { type: 'number' } } } as TypeSchema;
  const row = deepFreeze(Array.from({ length: 5000 }, (_, i) => i));
  const small = deepFreeze(Array.from({ length: 100 }, () => row));
  assert.deepEqual(same(ctx, memo, ROWS, small), []);
  const large = deepFreeze(Array.from({ length: 5000 }, () => row));
  const issues = same(ctx, memo, ROWS, large);
  assert.match(issues[0]!.message, /holds more than/);
});
