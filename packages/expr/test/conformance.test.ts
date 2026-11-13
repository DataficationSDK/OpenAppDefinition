/**
 * Runs the language-neutral vectors in conformance/0.1/expressions/.
 *
 * Vector shapes (each file is a JSON array):
 *   { name, expr, scope?, budget?, effects?, expect | error | syntaxError }
 *   { name, value, scope?, expect | error | syntaxError, pointer? }   dynamic values
 *   { name, path, expect | syntaxError }                              paths
 *   { name, expr, references, functions, identifiers }                static analysis
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { describe, it } from 'node:test';
import {
  ExprEvalError,
  ExprSyntaxError,
  compileValue,
  evaluate,
  evaluateValue,
  freeIdentifiers,
  functionsUsed,
  parse,
  parsePath,
  references,
} from '../src/index.ts';
import type { EvalOptions } from '../src/index.ts';

interface Vector {
  name: string;
  expr?: string;
  value?: unknown;
  path?: string;
  scope?: Record<string, unknown>;
  budget?: number;
  effects?: { random: number; uuid: string };
  expect?: unknown;
  error?: string;
  syntaxError?: boolean;
  pointer?: string;
  references?: string[][];
  functions?: string[];
  identifiers?: string[];
}

const dir = new URL('../../../conformance/0.1/expressions/', import.meta.url);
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

  if (v.path !== undefined) {
    if (v.syntaxError) assert.throws(() => parsePath(v.path as string), ExprSyntaxError);
    else assert.deepEqual(parsePath(v.path), v.expect);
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
  assert.ok('expect' in v, 'vector has no expectation');
  const actual = exec();
  assert.deepEqual(actual, v.expect);
  // Map key order is observable, so it must match too.
  assert.equal(JSON.stringify(actual), JSON.stringify(v.expect), 'key order');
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
