import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ExprEvalError,
  ExprSyntaxError,
  FUNCTION_NAMES,
  GLOBAL_MACRO_NAMES,
  LIST_MACRO_NAMES,
  RESERVED_ROOTS,
  compileValue,
  evaluate,
  evaluateValue,
  freeIdentifiers,
  functionsUsed,
  getPath,
  parse,
  parsePath,
  references,
  setPath,
  valueExpressions,
  valueReferences,
} from '../src/index.ts';
import type { Expr } from '../src/index.ts';

function deepFreeze<T>(v: T): T {
  if (v && typeof v === 'object') {
    for (const k of Object.keys(v)) deepFreeze((v as Record<string, unknown>)[k]);
    Object.freeze(v);
  }
  return v;
}

function evalError(fn: () => unknown): ExprEvalError {
  try {
    fn();
  } catch (e) {
    if (e instanceof ExprEvalError) return e;
    throw e;
  }
  throw new Error('expected ExprEvalError');
}

function syntaxError(fn: () => unknown): ExprSyntaxError {
  try {
    fn();
  } catch (e) {
    if (e instanceof ExprSyntaxError) return e;
    throw e;
  }
  throw new Error('expected ExprSyntaxError');
}

describe('parse', () => {
  it('produces a JSON-serializable tree with kind and pos on every node', () => {
    const tree = parse('state.items.filter(i, i.done).map(i, `${i.name}!`)[0]');
    const copy = JSON.parse(JSON.stringify(tree)) as Expr;
    assert.deepEqual(copy, tree);
    const visit = (n: unknown): void => {
      if (Array.isArray(n)) n.forEach(visit);
      else if (n && typeof n === 'object') {
        const o = n as Record<string, unknown>;
        if ('kind' in o) assert.equal(typeof o.pos, 'number');
        Object.values(o).forEach(visit);
      }
    };
    visit(tree);
    const scope = { state: { items: [{ name: 'a', done: true }] } };
    assert.equal(evaluate(copy, scope), 'a!');
  });

  it('records operator positions', () => {
    const tree = parse('1 + 2 * 3');
    assert.equal(tree.kind, 'binary');
    assert.equal(tree.pos, 2);
    const err = evalError(() => evaluate('10 + 4 / 0', {}));
    assert.equal(err.pos, 7);
    assert.equal(err.subcode, 'divideByZero');
  });

  it('reports syntax error positions', () => {
    const err = syntaxError(() => parse('1 + * 2'));
    assert.equal(err.code, 'expression.syntax');
    assert.equal(err.pos, 4);
    assert.ok(err instanceof Error);
    assert.equal(err.name, 'ExprSyntaxError');
  });

  it('parses every example of the chapter', () => {
    const examples = [
      'state.goal - state.saved',
      'sum(state.deposits.map(d, d.amount))',
      "state.deposits.filter(d, d.date >= startOf(toDate(env.now), 'month')).sumBy(d, d.amount)",
      "'manager' in user.roles",
      "has(state.profile.email) && state.profile.email.endsWith('@example.com')",
      "default(state.form.note, '')",
      '`You saved ${round(state.saved / state.goal * 100)}% of ${state.goal}`',
      'state.tasks.groupBy(t, t.status)',
      "daysBetween(toDate(env.now), state.trip.departs) <= 7 ? 'soon' : 'later'",
      "`Put aside ${formatNumber(state.weekly, {style: 'currency'})} a week`",
      '`Updated ${relativeTime(sources.tickets.updatedAt)}`',
      'let(byItem, state.answers.indexBy(a, a.itemId), state.items.filter(i, !(i.id in byItem)))',
      'merge(item, {done: true, doneAt: env.now})',
      "matches(trim(input.word), '^[a-z]+$')",
      "atTime(addDays(state.deadline, -3), '09:00')",
      "can('approveRequest', {id: item.id})",
    ];
    for (const e of examples) assert.doesNotThrow(() => parse(e), e);
  });

  it('rejects hostile inputs with a syntax error rather than exhausting the stack', () => {
    const inputs = [
      '1+'.repeat(6000) + '1',
      '['.repeat(50000),
      '('.repeat(50000) + '1' + ')'.repeat(50000),
      '-'.repeat(50000) + '1',
      '!'.repeat(50000) + 'true',
      'a' + '.b'.repeat(4000),
      'a' + '[0]'.repeat(3000),
      '`${'.repeat(3000) + '1' + '}`'.repeat(3000),
      'f(' .repeat(3000) + ')'.repeat(3000),
      'true ? 1 : '.repeat(800) + '0',
      'let(a, 1, '.repeat(2000) + 'a' + ')'.repeat(2000),
      'let(a, '.repeat(3000) + '1' + ', a)'.repeat(3000),
      '"' + 'x'.repeat(200000) + '"',
    ];
    for (const src of inputs) {
      assert.throws(() => parse(src), ExprSyntaxError, src.slice(0, 20));
    }
  });
});

describe('evaluate', () => {
  it('accepts source text', () => {
    assert.equal(evaluate('state.a + 1', { state: { a: 1 } }), 2);
    assert.equal(evaluate('state.a + 1', { state: { a: 2 } }), 3);
  });

  it('never mutates the scope', () => {
    const scope = deepFreeze({
      state: {
        xs: [3, 1, 2],
        people: [
          { name: 'b', team: 'x' },
          { name: 'a', team: 'y' },
        ],
        m: { b: 1, a: 2 },
      },
    });
    const snapshot = JSON.stringify(scope);
    const exprs = [
      'state.xs.sortBy(x, x)',
      'reverse(state.xs)',
      'state.people.groupBy(p, p.team)',
      'state.people.sortBy(p, p.name)',
      'state.xs + [4]',
      'slice(state.xs, 1)',
      'distinct(state.xs + state.xs)',
      'flatten([state.xs, state.xs])',
      'keys(state.m)',
      'entries(state.m)',
      'state.xs.map(x, x * 2)',
      'state.people.distinctBy(p, p.team)',
      'state.people.minBy(p, p.name)',
      '{"a": state.m}',
      'merge(state.m, {c: 3})',
      'compact(state.m)',
      'enumerate(state.xs)',
      'state.people.indexBy(p, p.name)',
      'let(m, state.m, m.a)',
    ];
    for (const e of exprs) evaluate(e, scope);
    assert.equal(JSON.stringify(scope), snapshot);
  });

  it('returns fresh containers for constructed lists and maps', () => {
    const xs = [1, 2, 3];
    const scope = { xs };
    for (const e of ['xs + []', 'reverse(reverse(xs))', 'xs.filter(x, true)', 'slice(xs, 0)', 'xs.sortBy(x, x)', 'distinct(xs)', 'flatten(xs)', 'let(l, xs, l + [])']) {
      const out = evaluate(e, scope) as number[];
      assert.notEqual(out, xs, e);
      assert.deepEqual(out, xs, e);
      out.push(99);
      assert.deepEqual(xs, [1, 2, 3], e);
    }
  });

  it('returns fresh maps from merge and compact', () => {
    const m = { a: 1 };
    for (const e of ['merge(m, {})', 'merge({}, m)', 'compact(m)']) {
      const out = evaluate(e, { m }) as Record<string, unknown>;
      assert.notEqual(out, m, e);
      assert.deepEqual(out, m, e);
    }
  });

  it('returns existing scope substructures by reference', () => {
    const inner = { a: 1 };
    assert.equal(evaluate('state.inner', { state: { inner } }), inner);
  });

  it('does not expose inherited members or pollute prototypes', () => {
    const out = evaluate('{"__proto__": {"polluted": 1}}', {}) as Record<string, unknown>;
    assert.equal(Object.getPrototypeOf(out), Object.prototype);
    assert.deepEqual(Object.keys(out), ['__proto__']);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);

    const grouped = evaluate('["__proto__", "x"].groupBy(k, k)', {}) as Record<string, unknown>;
    assert.deepEqual(Object.keys(grouped), ['__proto__', 'x']);
    assert.equal(Object.getPrototypeOf(grouped), Object.prototype);

    for (const e of ['state.constructor', 'state.__proto__', 'state.valueOf', 'state["toString"]']) {
      assert.equal(evalError(() => evaluate(e, { state: {} })).subcode, 'missing', e);
    }
    assert.equal(evaluate('has(state.constructor.name)', { state: {} }), false);
  });

  it('accepts maps with a null prototype', () => {
    const state = Object.create(null) as Record<string, unknown>;
    state.a = 1;
    assert.equal(evaluate('state.a + size(state)', { state }), 2);
  });

  it('treats non-plain objects as unsupported values', () => {
    const err = evalError(() => evaluate('state.d.x', { state: { d: new Date(0) } }));
    assert.equal(err.subcode, 'type');
    assert.equal(evalError(() => evaluate('type(state.d)', { state: { d: new Map() } })).subcode, 'type');
  });

  it('treats undefined as absent', () => {
    assert.equal(evalError(() => evaluate('state.u', { state: { u: undefined } })).subcode, 'missing');
    assert.equal(evalError(() => evaluate('u', { u: undefined })).subcode, 'unknownIdentifier');
    assert.equal(evaluate('has(state.u)', { state: { u: undefined } }), false);
    assert.deepEqual(evaluate('keys(state)', { state: { u: undefined, v: 1 } }), ['v']);
  });

  it('enforces the budget option', () => {
    assert.equal(evalError(() => evaluate('[1, 2, 3]', {}, { budget: 3 })).subcode, 'budget');
    assert.deepEqual(evaluate('[1, 2, 3]', {}, { budget: 4 }), [1, 2, 3]);
    assert.throws(() => evaluate('1', {}, { budget: -1 }), TypeError);
  });

  it('calls the effects provider only when an effectful function runs', () => {
    let randoms = 0;
    let uuids = 0;
    const effects = {
      random: () => {
        randoms++;
        return 0.5;
      },
      uuid: () => {
        uuids++;
        return '123e4567-e89b-42d3-a456-426614174000';
      },
    };
    assert.equal(evaluate('1 + 1', {}, { effects }), 2);
    assert.equal(randoms + uuids, 0);
    assert.deepEqual(evaluate('[random(), random(), uuid()]', {}, { effects }), [0.5, 0.5, '123e4567-e89b-42d3-a456-426614174000']);
    assert.equal(randoms, 2);
    assert.equal(uuids, 1);
    assert.equal(evaluate('false && random() > 0', {}), false);
  });

  it('rejects invalid values from the effects provider', () => {
    const bad = { random: () => 1, uuid: () => 'not-a-uuid' };
    assert.equal(evalError(() => evaluate('random()', {}, { effects: bad })).subcode, 'effect');
    assert.equal(evalError(() => evaluate('uuid()', {}, { effects: bad })).subcode, 'effect');
  });

  it('carries code, subcode and position on evaluation errors', () => {
    const err = evalError(() => evaluate('state.a.b', { state: { a: null } }));
    assert.equal(err.code, 'expression.error');
    assert.equal(err.subcode, 'missing');
    assert.equal(err.pos, 7);
    assert.equal(err.name, 'ExprEvalError');
    assert.ok(err instanceof Error);
  });
});

describe('resource limits', () => {
  const big = 'x'.repeat(1_000_000);
  const shapes: [string, Record<string, unknown>][] = [
    ['size(join(range(2000).map(i, s), ""))', { s: big }],
    ['range(2000).map(i, `${s}${s}`).size()', { s: big }],
    ['range(2000).map(i, `${s}`).size()', { s: big }],
    ['{"a": range(2000).map(i, `<${s}>`)}', { s: big }],
    ['replace(replace(replace(replace(t, "a", u), "a", u), "a", u), "a", u)', { t: 'a'.repeat(1000), u: 'a'.repeat(10) }],
    ['size(string(range(2000).map(i, s)))', { s: big }],
    ['size(s + s)', { s: big }],
    ['range(2000).map(i, upper(s)).size()', { s: 'ß'.repeat(600_000) }],
    ['range(2000).map(i, padEnd(s, 1048576)).size()', { s: big }],
    ['range(1000).map(i, xs == ys).size()', { xs: Array.from({ length: 50_000 }, (_, i) => i), ys: Array.from({ length: 50_000 }, (_, i) => i) }],
    ['range(1000).map(i, distinct(xs)).size()', { xs: Array.from({ length: 2000 }, () => big) }],
    ['range(1000).map(i, flatten(xs)).size()', { xs: Array.from({ length: 2000 }, () => Array.from({ length: 1000 }, () => 1)) }],
    ['size(split(s, ""))', { s: big }],
  ];
  for (const [expr, scope] of shapes) {
    it(`fails only with ExprEvalError: ${expr}`, () => {
      try {
        evaluate(expr, scope);
      } catch (e) {
        assert.ok(e instanceof ExprEvalError, `escaped ${String(e)}`);
        assert.equal(e.subcode, 'budget');
        return;
      }
      assert.fail('expected the evaluation to exceed a limit');
    });
  }

  it('converts stack exhaustion on deeply nested scope data into a budget error', () => {
    let deep: unknown = [];
    for (let i = 0; i < 200_000; i++) deep = [deep];
    let other: unknown = [];
    for (let i = 0; i < 200_000; i++) other = [other];
    for (const expr of ['a == b', 'string(a)', 'distinct([a, b])']) {
      try {
        evaluate(expr, { a: deep, b: other }, { budget: Number.MAX_SAFE_INTEGER });
      } catch (e) {
        assert.ok(e instanceof ExprEvalError, `escaped ${String(e)}`);
        continue;
      }
    }
    const cv = compileValue({ x: '=string(a)' });
    try {
      evaluateValue(cv, { a: deep }, { budget: Number.MAX_SAFE_INTEGER });
    } catch (e) {
      assert.ok(e instanceof ExprEvalError, `escaped ${String(e)}`);
    }
  });
});

describe('static analysis', () => {
  it('reports references, functions and identifiers', () => {
    const e = parse('sum(state.deposits.filter(d, d.date >= input.since).map(d, d.amount)) - state.goal');
    assert.deepEqual(references(e), [
      ['state', 'deposits'],
      ['input', 'since'],
      ['state', 'goal'],
    ]);
    assert.deepEqual(functionsUsed(e), ['sum', 'filter', 'map']);
    assert.deepEqual(freeIdentifiers(e), ['state', 'input']);
  });

  it('treats let names as local to the body', () => {
    const e = parse('let(t, state.items.filter(i, i.open), size(t) + size(other))');
    assert.deepEqual(references(e), [['state', 'items'], ['other']]);
    assert.deepEqual(freeIdentifiers(e), ['state', 'other']);
    assert.deepEqual(functionsUsed(e), ['let', 'filter', 'size']);
  });
});

describe('dynamic values', () => {
  it('compiles once and evaluates against different scopes', () => {
    const cv = compileValue({ amount: '=input.amount * 2', note: 'Deposit', tags: ['==raw', '=input.tag'] });
    assert.deepEqual(evaluateValue(cv, { input: { amount: 2, tag: 'a' } }), { amount: 4, note: 'Deposit', tags: ['=raw', 'a'] });
    assert.deepEqual(evaluateValue(cv, { input: { amount: 5, tag: 'b' } }), { amount: 10, note: 'Deposit', tags: ['=raw', 'b'] });
  });

  it('returns fresh copies of literal parts', () => {
    const source = { list: [1, 2], nested: { a: 'x' } };
    const cv = compileValue(source);
    const first = evaluateValue(cv, {}) as { list: number[] };
    first.list.push(3);
    assert.deepEqual(evaluateValue(cv, {}), { list: [1, 2], nested: { a: 'x' } });
    assert.deepEqual(source, { list: [1, 2], nested: { a: 'x' } });
  });

  it('reports syntax errors with a JSON Pointer', () => {
    const err = syntaxError(() => compileValue({ steps: [{ to: '=1 +' }] }));
    assert.equal(err.pointer, '/steps/0/to');
    assert.match(err.message, /\/steps\/0\/to/);
  });

  it('reports evaluation errors with a JSON Pointer', () => {
    const cv = compileValue({ a: ['=state.missing'] });
    const err = evalError(() => evaluateValue(cv, { state: {} }));
    assert.equal(err.pointer, '/a/0');
    assert.equal(err.subcode, 'missing');
  });

  it('lists references and embedded expressions', () => {
    const value = { 'a/b': '=state.x + state.y', c: ['==not', '=input.z', 'plain'], d: { e: '=state.x' } };
    assert.deepEqual(valueReferences(compileValue(value)), [
      ['state', 'x'],
      ['state', 'y'],
      ['input', 'z'],
    ]);
    assert.deepEqual(valueExpressions(value), [
      { pointer: '/a~1b', source: 'state.x + state.y' },
      { pointer: '/c/1', source: 'input.z' },
      { pointer: '/d/e', source: 'state.x' },
    ]);
    assert.deepEqual(valueExpressions('=bad +'), [{ pointer: '', source: 'bad +' }]);
  });

  it('rejects handles it did not create', () => {
    assert.throws(() => evaluateValue({} as never, {}), TypeError);
  });
});

describe('paths', () => {
  it('parses dotted names and reports error positions', () => {
    assert.deepEqual(parsePath('state.form.amount'), ['state', 'form', 'amount']);
    assert.equal(syntaxError(() => parsePath('state.form..x')).pos, 11);
  });

  it('reads own values only', () => {
    const root = { state: { a: { b: 1 }, n: null } };
    assert.equal(getPath(root, ['state', 'a', 'b']), 1);
    assert.equal(getPath(root, ['state', 'n']), null);
    assert.equal(getPath(root, ['state', 'n', 'x']), undefined);
    assert.equal(getPath(root, ['state', 'nope']), undefined);
    assert.equal(getPath(root, ['state', 'constructor']), undefined);
    assert.equal(getPath(root, ['state', 'a', '__proto__']), undefined);
  });

  it('writes immutably with structural sharing', () => {
    const other = { keep: [1] };
    const root = deepFreeze({ state: { form: { amount: 1, note: 'x' }, other } });
    const next = setPath(root, ['state', 'form', 'amount'], 5);
    assert.equal(next.state.form.amount, 5);
    assert.equal(next.state.form.note, 'x');
    assert.equal(root.state.form.amount, 1);
    assert.equal(next.state.other, other);
    assert.notEqual(next.state, root.state);
    assert.deepEqual(Object.keys(next.state), ['form', 'other']);
  });

  it('creates missing steps and refuses to write through non-maps', () => {
    assert.deepEqual(setPath({}, ['a', 'b'], 1), { a: { b: 1 } });
    assert.deepEqual(setPath({ a: null }, ['a', 'b'], 1), { a: { b: 1 } });
    assert.equal(setPath({ a: 1 }, [], 2), 2);
    const err = evalError(() => setPath({ a: [1] }, ['a', 'b'], 1));
    assert.equal(err.subcode, 'type');
  });

  it('does not pollute prototypes', () => {
    const out = setPath({}, ['__proto__', 'polluted'], 1) as Record<string, unknown>;
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.deepEqual(Object.keys(out), ['__proto__']);
    assert.equal(getPath(out, ['__proto__', 'polluted']), 1);
  });
});

describe('reserved roots', () => {
  it('lists every root name a host may supply', () => {
    assert.deepEqual(
      [...RESERVED_ROOTS].sort(),
      ['capabilities', 'env', 'error', 'event', 'flows', 'grants', 'index', 'input', 'item', 'output', 'parts', 'sources', 'state', 'user', 'view'].sort(),
    );
  });
});

describe('exports', () => {
  it('lists every documented function and macro', () => {
    const documented = [
      'size', 'sum', 'avg', 'min', 'max', 'abs', 'floor', 'ceil', 'round', 'int', 'number', 'string', 'bool', 'type',
      'keys', 'values', 'entries', 'reverse', 'slice', 'first', 'last', 'flatten', 'distinct', 'range', 'contains',
      'startsWith', 'endsWith', 'lower', 'upper', 'trim', 'split', 'join', 'replace', 'substring', 'indexOf',
      'padStart', 'padEnd', 'addDays', 'addMonths', 'addDuration', 'daysBetween', 'durationBetween', 'datePart',
      'startOf', 'toDate', 'seconds', 'random', 'uuid', 'merge', 'compact', 'enumerate', 'matches', 'atTime', 'dateIn',
      'formatNumber', 'formatDate', 'relativeTime', 'plural', 'can', 'canSend', 't',
    ];
    assert.deepEqual([...FUNCTION_NAMES].sort(), [...documented].sort());
    assert.deepEqual(
      [...LIST_MACRO_NAMES].sort(),
      ['all', 'count', 'distinctBy', 'exists', 'filter', 'find', 'groupBy', 'indexBy', 'map', 'maxBy', 'minBy', 'sortBy', 'sumBy'].sort(),
    );
    assert.deepEqual([...GLOBAL_MACRO_NAMES], ['has', 'default', 'let']);
  });
});
