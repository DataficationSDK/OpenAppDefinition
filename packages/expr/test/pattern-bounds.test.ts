/**
 * Bounds on the work of patterns: the automaton of every pattern has at most
 * a small constant times its weight states, compiling is proportional to the
 * pattern's length plus its weight, and the worst evaluations the budget
 * allows finish well under a second.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ExprEvalError, compilePattern, evaluate, patternError } from '../src/index.ts';

/** States allowed per unit of weight, plus a constant for the match state and an empty pattern. */
const STATES_PER_WEIGHT = 4;

function bounded(source: string): void {
  if (source.length > 1000) return;
  const p = compilePattern(source);
  assert.ok(p.states <= STATES_PER_WEIGHT * p.weight + 2, `${source.slice(0, 60)}: ${p.states} states for weight ${p.weight}`);
}

function ms(fn: () => void): number {
  const start = process.hrtime.bigint();
  fn();
  return Number(process.hrtime.bigint() - start) / 1e6;
}

/** A small deterministic generator of patterns in the dialect. */
function* generated(count: number): Generator<string> {
  let seed = 12345;
  const rand = (n: number): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  const atoms = ['a', 'b', '.', '\\d', '[a-c]', '[^x]', '^', '$', ''];
  const quantifiers = ['', '', '*', '+', '?', '{2}', '{0,1}', '{1,}', '{0}', '{0,0}', '{2,3}', '{1}', '{0,}'];
  const build = (depth: number): string => {
    const choice = depth <= 0 ? 0 : rand(4);
    if (choice === 0) {
      const a = atoms[rand(atoms.length)] as string;
      return a === '^' || a === '$' || a === '' ? a : a + (quantifiers[rand(quantifiers.length)] as string);
    }
    if (choice === 1) return `(${build(depth - 1)})${quantifiers[rand(quantifiers.length)] as string}`;
    if (choice === 2) return `${build(depth - 1)}${build(depth - 1)}`;
    return `(?:${build(depth - 1)}|${build(depth - 1)})${quantifiers[rand(quantifiers.length)] as string}`;
  };
  let made = 0;
  while (made < count) {
    const source = build(1 + rand(6));
    if (source.length > 1000 || patternError(source)) continue;
    made++;
    yield source;
  }
}

describe('pattern automaton size', () => {
  it('stays within a constant times the weight for generated patterns', () => {
    for (const source of generated(3000)) bounded(source);
  });

  it('stays within a constant times the weight for stacked quantifiers', () => {
    for (const q of ['+', '*', '?', '{1,}', '{0,}', '{0,1}', '{1}']) {
      for (const levels of [1, 2, 10, 30, 160, 330]) bounded(`${'('.repeat(levels)}a${`)${q}`.repeat(levels)}`);
    }
    bounded(`${'('.repeat(150)}a${')+)*'.repeat(75)}`);
    bounded(`${'('.repeat(150)}a${')?)+'.repeat(75)}`);
    bounded(`${'(?:'.repeat(200)}a${')*'.repeat(200)}`);
  });

  it('stays within a constant times the weight for empty alternatives', () => {
    for (const levels of [1, 10, 300]) {
      bounded(`${'('.repeat(levels)}a${'|)'.repeat(levels)}`);
      bounded(`${'('.repeat(levels)}a${'|)*'.repeat(levels)}`);
      bounded(`${'(|'.repeat(levels)}a${')'.repeat(levels)}`);
    }
    bounded(`(${'|'.repeat(900)}a){10}`);
    bounded(`(?:${'a|'.repeat(300)}){10}`);
  });

  it('stays within a constant times the weight for counted repetitions', () => {
    for (const source of ['a{1000}', '(a{100}){100}', '(a|b){1000}', '(a?){1000}', '(a*){1000}', '(a+){1000}', '((a{2,}){2,}){2,}', '(a{0,1000})+', '(a{2,3})*']) {
      bounded(source);
    }
  });

  it('keeps 30 nested plus groups at a handful of states', () => {
    const p = compilePattern(`${'('.repeat(30)}a${')+'.repeat(30)}`);
    assert.equal(p.weight, 1);
    assert.ok(p.states <= 4, `${p.states} states`);
    assert.equal(p.test('xa'), true);
  });
});

describe('pattern work against the budget', () => {
  // A guard against a blow-up only: the cases below take well under a second
  // on a quiet machine, and the bound they meet is asserted on counts.
  const GUARD_MS = 20_000;

  it('compiles heavy patterns into automata of bounded size', () => {
    const heavy = ['(a{100}){99}', `${'('.repeat(330)}a${')*'.repeat(330)}`, `(${'|'.repeat(980)}a){10}`, '(?:[a-z0-9_.-]{100}){99}', '(?:(a?){100}){99}'];
    const t = ms(() => {
      for (const source of heavy) {
        // A distinct last character each time, so that nothing comes from the cache.
        for (let i = 0; i < 100; i++) bounded(`${source}${String.fromCharCode(0x4e00 + i)}`);
      }
    });
    assert.ok(t < GUARD_MS, `${t} ms`);
  });

  it('does work on an empty input that does not grow with the automaton', () => {
    const p = compilePattern('(?:(a?){100}){99}z');
    assert.equal(p.weight, 9901);
    assert.ok(p.states > 10_000);
    assert.deepEqual(p.testWithin('', 1e9), { matched: false, work: 1 });
    assert.deepEqual(compilePattern('(?:(a?){100}){99}').testWithin('', 1e9), { matched: true, work: 1 });
  });

  /** A lower bound of what one `matches(s, p)` call is charged: three nodes, the blocks of s, the pattern's charge, and 40 for a pattern known only when used. */
  function charged(p: { weight: number }, input: string, literal: boolean): number {
    const codePoints = [...input].length;
    return 3 + Math.floor(codePoints / 1024) + Math.floor((Math.max(1, p.weight) * codePoints) / 256) + (literal ? 0 : 40);
  }

  // Each worst case: the expression, its scope, and the pattern and input of
  // one of its `matches` calls, with whether the pattern is a literal.
  const worst: [string, Record<string, unknown>, string, string, boolean][] = [
    // Many calls of a heavy literal pattern on an empty string.
    ["range(25000).map(i, matches('', '(?:(a?){100}){99}z'))", {}, '(?:(a?){100}){99}z', '', true],
    // Many calls of a heavy literal pattern on a one-character string.
    ["range(3000).map(i, matches('b', '(?:(a?){100}){99}z'))", {}, '(?:(a?){100}){99}z', 'b', true],
    ["range(30000).map(i, matches('bb', '(?:a?){255}z'))", {}, '(?:a?){255}z', 'bb', true],
    // A heavy pattern on a long string, up to the budget.
    ["matches(s, '(?:(a?){100}){99}z')", { s: 'a'.repeat(2_500) }, '(?:(a?){100}){99}z', 'a'.repeat(2_500), true],
    // A light pattern on a very long string, up to the budget.
    ["matches(s, '(a|b)*z')", { s: 'ab'.repeat(5_000_000) }, '(a|b)*z', 'ab'.repeat(100_000), true],
    // Stacked quantifiers on a long string.
    [`matches(s, '${'('.repeat(330)}a${')*'.repeat(330)}z')`, { s: 'b'.repeat(12_000_000) }, `${'('.repeat(330)}a${')*'.repeat(330)}z`, 'b'.repeat(100_000), true],
    // Distinct heavy patterns built at run time.
    ["range(3000).map(i, matches('', '(?:a{1000}){9}z' + string(i)))", {}, '(?:a{1000}){9}z7', '', false],
    ["range(3000).map(i, matches('x', '(?:(a?){100}){99}z' + string(i)))", {}, '(?:(a?){100}){99}z7', 'x', false],
  ];
  for (const [expr, scope, source, input, literal] of worst) {
    it(`does matching work in proportion to what is charged: ${expr.slice(0, 60)}`, () => {
      // Every matching call does at most about 1,000 units of work (states
      // visited per position) per unit it is charged, so the budget of
      // 100000 bounds the matching work of an evaluation to about 1e8 units.
      const p = compilePattern(source);
      const { work } = p.testWithin(input, 1e12);
      const ratio = work / charged(p, input, literal);
      assert.ok(ratio <= 2_048, `${work} units of work for ${charged(p, input, literal)} charged`);
      const t = ms(() => {
        try {
          evaluate(expr, scope);
        } catch (e) {
          assert.ok(e instanceof ExprEvalError, String(e));
          assert.equal(e.subcode, 'budget');
        }
      });
      assert.ok(t < GUARD_MS, `${t} ms`);
    });
  }
});
