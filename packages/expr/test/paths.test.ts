import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ExprEvalError,
  ExprSyntaxError,
  PathNoElementError,
  evaluateSelectors,
  formatPath,
  getPath,
  hasSelectors,
  locatePath,
  parsePath,
  pathReferences,
  setPath,
  updatePath,
} from '../src/index.ts';
import type { PathSelector } from '../src/index.ts';

function syntaxError(fn: () => unknown): ExprSyntaxError {
  try {
    fn();
  } catch (e) {
    if (e instanceof ExprSyntaxError) return e;
    throw e;
  }
  throw new Error('expected ExprSyntaxError');
}

const state = {
  answers: [
    { id: 'a1', note: 'first' },
    'not a map',
    { other: 1 },
    { id: 'a2', note: 'second' },
    { id: 'a2', note: 'duplicate' },
  ],
  inspections: [{ id: 'i1', checks: [{ key: 'brakes', result: null }, { key: 'lights', result: 'ok' }] }],
  form: { amount: 1 },
};

describe('parsing paths with selectors', () => {
  it('returns names only unless selectors are allowed', () => {
    assert.deepEqual(parsePath('state.form.amount'), ['state', 'form', 'amount']);
    const err = syntaxError(() => parsePath('state.answers[id=item.id].note'));
    assert.equal(err.pos, 13);
    assert.match(err.message, /not allowed/);
    assert.throws(() => parsePath('state.answers[id=1]', { selectors: false }), ExprSyntaxError);
  });

  it('returns selectors with their parsed expression', () => {
    const path = parsePath('state.answers[ id = item.id ].note', { selectors: true });
    assert.equal(path.length, 4);
    const sel = path[2] as PathSelector;
    assert.equal(sel.field, 'id');
    assert.equal(sel.expr, 'item.id');
    assert.equal(sel.pos, 13);
    assert.equal(sel.tree.kind, 'member');
    assert.ok(hasSelectors(path));
    assert.ok(!hasSelectors(parsePath('state.a', { selectors: true })));
    assert.equal(formatPath(path), 'state.answers[id=item.id].note');
  });

  it('reports positions of errors inside selector expressions in the path', () => {
    const err = syntaxError(() => parsePath('state.x[id=1 +]', { selectors: true }));
    assert.equal(err.pos, 14);
    assert.match(err.message, /selector/);
  });

  it('applies the expression limits to each selector expression', () => {
    assert.throws(() => parsePath(`state.x[id=${'('.repeat(101)}1${')'.repeat(101)}]`, { selectors: true }), ExprSyntaxError);
    assert.throws(() => parsePath(`state.x[id=${'1+'.repeat(3000)}1]`, { selectors: true }), ExprSyntaxError);
    assert.throws(() => parsePath(`state.x[id=${'['.repeat(50000)}]`, { selectors: true }), ExprSyntaxError);
  });
});

describe('reading and writing through selectors', () => {
  const scope = { item: { id: 'a2' }, input: { inspectionId: 'i1', check: 'brakes' } };

  it('evaluates selectors in the scope, each with its own budget', () => {
    const path = parsePath('state.answers[id=item.id].note', { selectors: true });
    assert.deepEqual(evaluateSelectors(path, scope), ['state', 'answers', { field: 'id', value: 'a2' }, 'note']);
    const err = (() => {
      try {
        evaluateSelectors(parsePath('state.answers[id=item.nope]', { selectors: true }), scope);
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    assert.ok(err instanceof ExprEvalError);
    assert.equal(err.subcode, 'missing');
    // Each selector has the whole budget to itself.
    const two = parsePath('state.x[a=size([1, 2])][b=size([1, 2])]', { selectors: true });
    assert.deepEqual(evaluateSelectors(two, {}, { budget: 6 }), ['state', 'x', { field: 'a', value: 2 }, { field: 'b', value: 2 }]);
  });

  it('reads the first element whose field equals the value', () => {
    const root = { state };
    const read = (p: string): unknown => getPath(root, evaluateSelectors(parsePath(p, { selectors: true }), scope));
    assert.equal(read('state.answers[id=item.id].note'), 'second');
    assert.equal(read('state.inspections[id=input.inspectionId].checks[key=input.check].result'), null);
    assert.equal(read("state.answers[id='none'].note"), undefined);
    assert.equal(read('state.form[id=1]'), undefined, 'a selector on a map selects nothing');
    assert.equal(read('state.answers[other=1].other'), 1);
    assert.deepEqual(locatePath(root, evaluateSelectors(parsePath('state.answers[id=item.id].note', { selectors: true }), scope)), ['state', 'answers', 3, 'note']);
    assert.equal(locatePath(root, ['state', 'answers', { field: 'id', value: 'zz' }]), undefined);
  });

  it('compares selector values with deep equality', () => {
    const root = { rows: [{ k: [1, { a: 2 }], v: 'x' }, { k: 1, v: 'y' }] };
    assert.equal(getPath(root, ['rows', { field: 'k', value: [1, { a: 2 }] }, 'v']), 'x');
    assert.equal(getPath(root, ['rows', { field: 'k', value: 1.0 }, 'v']), 'y');
    assert.equal(getPath(root, ['rows', { field: 'k', value: '1' }, 'v']), undefined);
  });

  it('writes through a selector, copying only what is on the path', () => {
    const root = { state };
    const next = setPath(root, ['state', 'answers', { field: 'id', value: 'a2' }, 'note'], 'changed');
    assert.equal(next.state.answers[3] && (next.state.answers[3] as { note: string }).note, 'changed');
    assert.equal((next.state.answers[4] as { note: string }).note, 'duplicate');
    assert.equal(next.state.answers[0], state.answers[0]);
    assert.equal(next.state.inspections, state.inspections);
    assert.equal((state.answers[3] as { note: string }).note, 'second', 'the original is unchanged');
    const nested = updatePath(root, ['state', 'inspections', { field: 'id', value: 'i1' }, 'checks', { field: 'key', value: 'brakes' }, 'result'], (cur) => `${String(cur)}!`);
    assert.equal(nested.state.inspections[0]?.checks[0]?.result, 'null!');
  });

  it('fails with PathNoElementError when a selector selects nothing', () => {
    const root = { state };
    for (const path of [
      ['state', 'answers', { field: 'id', value: 'nope' }, 'note'],
      ['state', 'form', { field: 'id', value: 1 }],
      ['state', 'missing', { field: 'id', value: 1 }],
    ]) {
      assert.throws(
        () => setPath(root, path, 1),
        (e: unknown) => e instanceof PathNoElementError && e.segment === 2 && !/nope/.test(e.message),
      );
    }
  });

  it('keeps writing by plain dotted names working', () => {
    assert.deepEqual(setPath({}, ['a', 'b'], 1), { a: { b: 1 } });
    assert.equal(updatePath({ a: { n: 1 } }, ['a', 'n'], (n) => (n as number) + 1).a.n, 2);
    assert.throws(() => setPath({ a: [1] }, ['a', 'b'], 1), ExprEvalError);
  });

  it('does not pollute prototypes through selectors', () => {
    const root = { xs: [{ id: '__proto__', v: 1 }] };
    const next = setPath(root, ['xs', { field: 'id', value: '__proto__' }, '__proto__'], { polluted: true });
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.deepEqual(Object.keys(next.xs[0] as object), ['id', 'v', '__proto__']);
    assert.equal(getPath(root, ['xs', { field: 'constructor', value: Object }]), undefined);
  });
});

describe('references of a path', () => {
  it('reports the path up to the first selector and the references of every selector', () => {
    assert.deepEqual(pathReferences(parsePath('state.answers[id=item.id].note', { selectors: true })), [['state', 'answers'], ['item', 'id']]);
    assert.deepEqual(pathReferences(parsePath('state.form.amount')), [['state', 'form', 'amount']]);
    assert.deepEqual(
      pathReferences(parsePath('state.inspections[id=input.inspectionId].checks[key=input.check].result', { selectors: true })),
      [['state', 'inspections'], ['input', 'inspectionId'], ['input', 'check']],
    );
    assert.deepEqual(pathReferences(parsePath('state.xs[id=state.xs[0].id]', { selectors: true })), [['state', 'xs']]);
  });
});
