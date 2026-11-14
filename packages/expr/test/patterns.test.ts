import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ExprEvalError,
  ExprSyntaxError,
  MAX_PATTERN_LENGTH,
  MAX_PATTERN_WEIGHT,
  compilePattern,
  evaluate,
  parse,
  patternError,
} from '../src/index.ts';

function timed<T>(fn: () => T): { value: T; ms: number } {
  const start = process.hrtime.bigint();
  const value = fn();
  return { value, ms: Number(process.hrtime.bigint() - start) / 1e6 };
}

describe('compilePattern', () => {
  it('compiles once and tests many strings', () => {
    const p = compilePattern('^[A-Z]{3}-[0-9]{4}$');
    assert.equal(p.source, '^[A-Z]{3}-[0-9]{4}$');
    assert.equal(p.weight, 10);
    assert.equal(p.test('ABC-1234'), true);
    assert.equal(p.test('ABC-12345'), false);
    assert.equal(p.test(''), false);
    assert.equal(compilePattern('^[A-Z]{3}-[0-9]{4}$'), p, 'compiled patterns are cached');
  });

  it('computes weights by the rules of the dialect', () => {
    const cases: [string, number][] = [
      ['', 0],
      ['a', 1],
      ['^a$', 3],
      ['.', 1],
      ['\\d', 1],
      ['[a-z0-9_]', 1],
      ['ab|cd', 4],
      ['(ab)', 2],
      ['(?:ab)*', 2],
      ['(ab)+', 2],
      ['(ab)?', 2],
      ['a{5}', 5],
      ['a{0}', 1],
      ['a{5,}', 5],
      ['a{0,}', 1],
      ['a{2,7}', 7],
      ['a{0,0}', 0],
      ['(a{10}){10}', 100],
      ['(a|bc){3}', 9],
      ['(a{100}){100}', 10000],
    ];
    for (const [source, weight] of cases) assert.equal(compilePattern(source).weight, weight, source);
  });

  it('reports patterns outside the dialect as syntax errors with a position in the pattern', () => {
    const err = patternError('ab(?=c)');
    assert.ok(err instanceof ExprSyntaxError);
    assert.equal(err.code, 'expression.syntax');
    assert.equal(err.pos, 2);
    assert.match(err.message, /invalid pattern/);
    assert.equal(patternError('ab'), undefined);
    assert.equal(patternError('[a-z]+')?.message, undefined);
    assert.ok(patternError('a'.repeat(MAX_PATTERN_LENGTH + 1)));
    assert.equal(patternError('a'.repeat(MAX_PATTERN_LENGTH)), undefined);
    assert.ok(patternError(`(a{100}){${MAX_PATTERN_WEIGHT / 100 + 1}}`));
    assert.throws(() => compilePattern(1 as unknown as string), ExprSyntaxError);
  });

  it('counts the pattern length in code points', () => {
    assert.equal(patternError('😀'.repeat(MAX_PATTERN_LENGTH)), undefined);
    assert.ok(patternError('😀'.repeat(MAX_PATTERN_LENGTH + 1)));
  });

  it('matches input that contains lone surrogates as code points', () => {
    assert.equal(compilePattern('^.$').test('\ud800'), true);
    assert.equal(compilePattern('^[\\u{1F600}]$').test('\ud83d'), false);
  });
});

describe('linear-time matching', () => {
  // A guard against a blow-up only; the bounds are asserted on the work counted.
  const GUARD_MS = 20_000;
  /** The work bound of one match: at most 1 + 4 x states per position, and as much again at the start. */
  const bound = (states: number, length: number): number => (length + 1) * (4 * states + 1);

  const adversarial: [string, string, boolean][] = [
    ['^(a*)*b$', 'a'.repeat(50_000), false],
    ['^(a|a)*b$', 'a'.repeat(50_000), false],
    ['^(a|aa)+$', `${'a'.repeat(50_000)}c`, false],
    ['^(a+)+$', `${'a'.repeat(50_000)}!`, false],
    ['(x+x+)+y', 'x'.repeat(50_000), false],
    ['^(\\w+\\s?)*$', `${'word '.repeat(10_000)}!`, false],
    ['^(.*a){20}$', 'a'.repeat(5_000) + 'b', false],
    ['^(a?){500}a{500}$', 'a'.repeat(500), true],
    ['([a-z]+)*[0-9]', 'abcdefghij'.repeat(5_000), false],
  ];
  for (const [source, input, want] of adversarial) {
    it(`${source} on ${input.length} code points does work linear in the input`, () => {
      const p = compilePattern(source);
      const { value, ms } = timed(() => p.testWithin(input, 1e12));
      assert.equal(value.matched, want);
      assert.ok(value.work <= bound(p.states, input.length), `${value.work} units of work`);
      assert.ok(ms < GUARD_MS, `took ${ms} ms`);
    });
  }

  it('does work proportional to the weight times the input length', () => {
    const p = compilePattern('(a|b|c|d){100}e');
    const input = 'abcd'.repeat(2_500);
    const short = p.testWithin(input.slice(0, 1_000), 1e12);
    const long = p.testWithin(input, 1e12);
    assert.equal(long.matched, false);
    assert.ok(long.work <= bound(p.states, input.length));
    // Ten times the input, about ten times the work.
    assert.ok(long.work < 11 * short.work, `${short.work} then ${long.work}`);
  });

  it('does not expand repetitions of patterns that only match the empty string', () => {
    const p = compilePattern(`(${'|'.repeat(900)}a){10}`);
    assert.ok(p.states <= 4 * p.weight + 2, `${p.states} states`);
    const { value, ms } = timed(() => p.testWithin('b'.repeat(20_000), 1e12));
    assert.equal(value.matched, true);
    assert.ok(ms < GUARD_MS, `took ${ms} ms`);
    const empty = compilePattern('((){1000}){1000}');
    assert.equal(empty.weight, 0);
    assert.equal(empty.test('x'), true);
  });

  it('bounds matches() inside a macro by the budget', () => {
    const scope = { s: 'a'.repeat(100_000) };
    const { ms } = timed(() => {
      try {
        evaluate("range(1000).map(i, matches(s, '^(a|aa)*b$'))", scope);
      } catch (e) {
        assert.ok(e instanceof ExprEvalError);
        assert.equal(e.subcode, 'budget');
        return;
      }
      assert.fail('expected the budget to run out');
    });
    assert.ok(ms < GUARD_MS, `took ${ms} ms`);
  });

  it('charges 40 for each pattern built at run time', () => {
    // Six nodes, 40 for compiling, and weight 1999 times 2 code points / 256 = 15.
    assert.equal(evaluate("matches('ab', '(a|b){999}' + string(i))", { i: 1 }, { budget: 61 }), false);
    const err = (() => {
      try {
        evaluate("matches('ab', '(a|b){999}' + string(i))", { i: 1 }, { budget: 60 });
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    assert.ok(err instanceof ExprEvalError);
    assert.equal(err.subcode, 'budget');
    const { ms } = timed(() => {
      try {
        evaluate("range(2000).map(i, matches('ab', '(a|b){999}' + string(i)))", {});
      } catch (e) {
        assert.ok(e instanceof ExprEvalError);
      }
    });
    assert.ok(ms < GUARD_MS, `took ${ms} ms`);
  });
});

describe('matches in expressions', () => {
  it('rejects literal patterns outside the dialect when parsing', () => {
    const err = (() => {
      try {
        parse("matches(input.code, 'a(?=b)')");
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    assert.ok(err instanceof ExprSyntaxError);
    assert.equal(err.pos, 20, 'the position of the literal');
    assert.match(err.message, /matches\(\)/);
  });

  it('does not check a pattern that is not a literal until it is used', () => {
    const tree = parse('matches(s, p)');
    const err = (() => {
      try {
        evaluate(tree, { s: 'x', p: '(' });
      } catch (e) {
        return e;
      }
      return undefined;
    })();
    assert.ok(err instanceof ExprEvalError);
    assert.equal(err.subcode, 'range');
  });

  it('does not check a literal in another argument position', () => {
    assert.doesNotThrow(() => parse("matches('(', s)"));
    assert.doesNotThrow(() => parse("'('.matches(s)"));
  });
});
