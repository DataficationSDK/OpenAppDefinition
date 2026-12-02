/**
 * Runs the language-neutral vectors in conformance/0.2/expressions/.
 *
 * Vector shapes (each file is a JSON array):
 *   { name, expr, scope?, budget?, effects?, texts?, expect | expectPattern | error | syntaxError }
 *   { name, value, scope?, expect | error | syntaxError, pointer? }   dynamic values
 *   { name, path, expect | syntaxError }                              paths; a selector is { field, expr }
 *   { name, expr, references, functions, identifiers }                static analysis
 *   { name, expr, types, typeErrors, resultType? }                    static types
 *
 * `texts` is the answer of the provider of `t()` for each key it knows:
 * { key: { entry, language, locale, direction } }. Without it `t()` has no provider.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  ExprEvalError,
  ExprSyntaxError,
  checkExpression,
  compilePattern,
  compileValue,
  createTypeContext,
  describeType,
  evaluate,
  evaluateValue,
  freeIdentifiers,
  functionsUsed,
  parse,
  parsePath,
  references,
  sameType,
} from '../src/index.ts';
import type { EvalOptions, StaticType, TextAnswer } from '../src/index.ts';

interface Vector {
  name: string;
  expr?: string;
  value?: unknown;
  path?: string;
  scope?: Record<string, unknown>;
  budget?: number;
  effects?: { random: number; uuid: string };
  texts?: Record<string, TextAnswer>;
  expect?: unknown;
  error?: string;
  syntaxError?: boolean;
  pointer?: string;
  references?: string[][];
  functions?: string[];
  identifiers?: string[];
  expectPattern?: string;
  types?: Record<string, unknown>;
  typeErrors?: string[];
  resultType?: unknown;
}

const dir = new URL('../../../conformance/0.2/expressions/', import.meta.url);
const files = readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .sort();

function options(v: Vector): EvalOptions {
  const o: EvalOptions = {};
  if (v.budget !== undefined) o.budget = v.budget;
  if (v.effects) {
    const fx = v.effects;
    o.effects = { random: () => fx.random, uuid: () => fx.uuid };
  }
  if (v.texts) {
    const table = v.texts;
    o.texts = { entry: (key) => (Object.hasOwn(table, key) ? (table[key] as TextAnswer) : null) };
  }
  return o;
}

function run(v: Vector): void {
  const scope = v.scope ?? {};

  if (v.references !== undefined) {
    const e = parse(v.expr as string);
    assert.deepEqual(references(e), v.references, 'references');
    assert.deepEqual(functionsUsed(e), v.functions, 'functions');
    assert.deepEqual(freeIdentifiers(e), v.identifiers, 'identifiers');
    return;
  }

  if (v.types !== undefined) {
    const ctx = createTypeContext();
    const scopeTypes = new Map<string, StaticType>();
    for (const [name, ref] of Object.entries(v.types)) scopeTypes.set(name, ctx.fromRef(ref));
    const result = checkExpression(parse(v.expr as string), scopeTypes);
    const codes = result.problems.map((p) => p.code).sort();
    assert.deepEqual(codes, [...(v.typeErrors ?? [])].sort(), result.problems.map((p) => p.message).join('; '));
    if (v.resultType !== undefined) {
      const want = ctx.fromRef(v.resultType);
      assert.ok(sameType(result.type, want), `type is ${describeType(result.type, 4)}, expected ${describeType(want, 4)}`);
    }
    return;
  }

  if (v.path !== undefined) {
    const parsed = (): unknown =>
      parsePath(v.path as string, { selectors: true }).map((s) => (typeof s === 'string' ? s : { field: s.field, expr: s.expr }));
    if (v.syntaxError) assert.throws(parsed, ExprSyntaxError);
    else assert.deepEqual(parsed(), v.expect);
    return;
  }

  const isValue = 'value' in v;
  const exec = (): unknown =>
    isValue ? evaluateValue(compileValue(v.value), scope, options(v)) : evaluate(parse(v.expr as string), scope, options(v));

  if (v.syntaxError) {
    assert.throws(exec, (err: unknown) => {
      assert.ok(err instanceof ExprSyntaxError, `expected ExprSyntaxError, got ${String(err)}`);
      assert.equal(err.code, 'expression.syntax');
      if (v.pointer !== undefined) assert.equal(err.pointer, v.pointer);
      return true;
    });
    return;
  }
  if (v.error !== undefined) {
    assert.throws(exec, (err: unknown) => {
      assert.ok(err instanceof ExprEvalError, `expected ExprEvalError, got ${String(err)}`);
      assert.equal(err.code, 'expression.error');
      assert.equal(err.subcode, v.error, err.message);
      if (v.pointer !== undefined) assert.equal(err.pointer, v.pointer);
      return true;
    });
    return;
  }
  if (v.expectPattern !== undefined) {
    const out = exec();
    assert.equal(typeof out, 'string', `expected a string, got ${JSON.stringify(out)}`);
    assert.ok(compilePattern(v.expectPattern).test(out as string), `${JSON.stringify(out)} does not match ${v.expectPattern}`);
    return;
  }
  assert.ok('expect' in v, 'vector has no expectation');
  // Lists compare in order; maps compare structurally, since maps are unordered.
  assert.deepEqual(exec(), v.expect);
}

let total = 0;
for (const file of files) {
  const vectors = JSON.parse(readFileSync(new URL(file, dir), 'utf8')) as Vector[];
  total += vectors.length;
  describe(`conformance: ${file}`, () => {
    for (const v of vectors) it(v.name, () => run(v));
  });
}

describe('conformance suite', () => {
  it('has broad coverage', () => {
    assert.ok(total >= 250, `only ${total} vectors`);
  });
});
