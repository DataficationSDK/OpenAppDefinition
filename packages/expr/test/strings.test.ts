/**
 * Work on long strings is paid for by their blocks (code points / 1,024), and
 * no operation on a long string takes long within the budget.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ExprEvalError, evaluate } from '../src/index.ts';

function ms(fn: () => void): number {
  const start = process.hrtime.bigint();
  fn();
  return Number(process.hrtime.bigint() - start) / 1e6;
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

describe('long strings within the budget', () => {
  const million = ' '.repeat(1_000_000);
  const bodies = [
    'size(s)',
    'substring(s, 0, 1)',
    'substring(s, -1)',
    'slice(s, 500000, 500001)',
    "replace(s, ' ', '')",
    "replace(s, ' ', 'xy')",
    'reverse(s)',
    'trim(s)',
    "split(s, '')",
    "split(s, ' ')",
    's == t',
    's < t',
    "contains(s, 'x')",
    "indexOf(s, 'x')",
    "startsWith(s, 'x')",
    'upper(s)',
    "padStart(s, 1048576, 'ab')",
    'string(s)',
    "matches(s, 'x')",
    "{'a': 1}[s]",
    's in {}',
    '[s, t].sortBy(x, x)',
    '[s].indexBy(x, x)',
    'min([s, t])',
    'distinct([s, t])',
    "s + 'x'",
    '`${s}`',
    'number(s)',
  ];
  // The string has 976 blocks. A guard against a blow-up only: each case
  // takes well under a second on a quiet machine.
  const GUARD_MS = 20_000;
  for (const body of bodies) {
    it(`${body} on a string of a million code points is charged its blocks`, () => {
      const scope = { s: million, t: `${million.slice(1)}x` };
      // One call costs more than the string's 976 blocks, so the budget
      // allows about a hundred calls whatever the call does.
      const once = evalError(() => evaluate(body, scope, { budget: 976 }));
      assert.equal(once.subcode, 'budget');
      const t = ms(() => {
        try {
          evaluate(`range(20000).map(i, ${body})`, scope);
        } catch (e) {
          assert.ok(e instanceof ExprEvalError, String(e));
          assert.ok(['budget', 'missing', 'range', 'type'].includes(e.subcode), e.subcode);
        }
      });
      assert.ok(t < GUARD_MS, `${t} ms`);
    });
  }

  it('charges nothing for a long string that is only named', () => {
    // range 1, 10 1, ten elements 10, map 1, and per element 1 + let 1 + s 1 + 1 1.
    assert.equal((evaluate('range(10).map(i, let(x, s, 1))', { s: million }, { budget: 53 }) as unknown[]).length, 10);
    assert.equal(evalError(() => evaluate('range(10).map(i, let(x, s, 1))', { s: million }, { budget: 52 })).subcode, 'budget');
    const t = ms(() => evaluate('range(15000).map(i, let(x, s, 1))', { s: million }));
    assert.ok(t < GUARD_MS, `${t} ms`);
  });
});

describe('string operations that avoid building every code point', () => {
  const s = `a😀b${'c'.repeat(3000)}d😀e`;
  it('slices by code point from either end', () => {
    assert.equal(evaluate('substring(s, 1, 3)', { s }), '😀b');
    assert.equal(evaluate('substring(s, -3)', { s }), 'd😀e');
    assert.equal(evaluate('substring(s, -3, -1)', { s }), 'd😀');
    assert.equal(evaluate('slice(s, 0, 2)', { s }), 'a😀');
    assert.equal(evaluate('slice(s, -2, 100000)', { s }), '😀e');
    assert.equal(evaluate('substring(s, 5, 2)', { s }), '');
    assert.equal(evaluate('size(substring(s, 3, 3003))', { s }), 3000);
    assert.equal(evaluate('substring(u, 1)', { u: '\ud800x' }), 'x');
  });

  it('reverses code points, keeping surrogate pairs and lone surrogates', () => {
    assert.equal(evaluate("reverse('ab😀c')", {}), 'c😀ba');
    assert.equal(evaluate('reverse(s)', { s: 'x\ud800y' }), 'y\ud800x');
    // Two lone surrogates in reverse order become a pair.
    assert.equal(evaluate('reverse(s)', { s: '\udc00\ud800' }), '𐀀');
    assert.equal(evaluate('size(reverse(s))', { s }), 3006);
  });

  it('trims only white space at the ends', () => {
    assert.equal(evaluate('trim(s)', { s: '　\t a b  \n' }), 'a b');
    assert.equal(evaluate('trim(s)', { s: '😀 ' }), '😀');
    assert.equal(evaluate("trim('')", {}), '');
  });

  it('replaces literal text, whatever characters it holds', () => {
    assert.equal(evaluate("replace('a.b.c', '.', '$&')", {}), 'a$&b$&c');
    assert.equal(evaluate("replace('x$1y', '$1', '$$')", {}), 'x$$y');
    assert.equal(evaluate("replace('a(b)[c]{d}|e^f$g*h+i?j', '(b)[c]{d}|e^f$g*h+i?', '-')", {}), 'a-j');
    assert.equal(evaluate("replace('aaa', 'aa', 'b')", {}), 'ba');
    assert.equal(evaluate("replace('a\\\\b', '\\\\', '/')", {}), 'a/b');
    assert.equal(evaluate("replace('a/b-c', '/b-', '+')", {}), 'a+c');
  });

  it('still fails replacements whose result is too long before building them', () => {
    const err = evalError(() => evaluate("replace(s, 'a', 'aaa')", { s: 'a'.repeat(600_000) }));
    assert.equal(err.subcode, 'budget');
  });

  it('pads with a long fill without listing its code points', () => {
    assert.equal(evaluate("padStart('x', 4, '😀a')", {}), '😀a😀x');
    assert.equal(evaluate('size(padEnd(s, 5000, f))', { s: 'x', f: '😀'.repeat(3000) }), 5000);
  });
});
