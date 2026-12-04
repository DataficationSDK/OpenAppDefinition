/**
 * Dynamic values: JSON values that may contain expressions. A string that
 * starts with `=` is an expression; a string that starts with `==` is a
 * literal string with the first `=` removed. Arrays and objects are walked.
 */
import { referencesOfAll } from './analysis.ts';
import type { Expr } from './ast.ts';
import { ExprEvalError, ExprSyntaxError } from './errors.ts';
import { asEvalError, evaluate } from './evaluate.ts';
import type { EvalOptions } from './evaluate.ts';
import { parse } from './parser.ts';
import { cloneData, compareStrings, defineEntry, isMap } from './values.ts';
import type { MapValue } from './values.ts';

type Node =
  | { t: 'lit'; v: unknown }
  | { t: 'expr'; e: Expr; ptr: string }
  | { t: 'list'; items: Node[] }
  | { t: 'map'; keys: string[]; vals: Node[]; order: number[] };

declare const compiledValueBrand: unique symbol;

/** An opaque, reusable compiled form of a dynamic value. */
export type CompiledValue = { readonly [compiledValueBrand]: true };

interface Compiled {
  root: Node;
  exprs: Expr[];
}

const compiledNodes = new WeakMap<object, Compiled>();

/** Escapes one JSON Pointer reference token (RFC 6901). */
export function escapePointerToken(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

/** Object keys in ascending code point order, the order in which members are visited. */
function sortedKeys(m: MapValue): string[] {
  return Object.keys(m).sort(compareStrings);
}

function walkValue(value: unknown, ptr: string, visit: (source: string, ptr: string) => void): void {
  if (typeof value === 'string') {
    if (value.startsWith('=') && !value.startsWith('==')) visit(value.slice(1), ptr);
  } else if (Array.isArray(value)) {
    value.forEach((item, i) => walkValue(item, `${ptr}/${i}`, visit));
  } else if (isMap(value)) {
    for (const k of sortedKeys(value)) walkValue(value[k], `${ptr}/${escapePointerToken(k)}`, visit);
  }
}

function compileNode(value: unknown, ptr: string, exprs: Expr[]): Node {
  if (typeof value === 'string') {
    if (value.startsWith('==')) return { t: 'lit', v: value.slice(1) };
    if (value.startsWith('=')) {
      let e: Expr;
      try {
        e = parse(value.slice(1));
      } catch (err) {
        if (err instanceof ExprSyntaxError) {
          throw new ExprSyntaxError(`${err.message} (at ${ptr === '' ? 'the root' : ptr})`, err.pos, ptr);
        }
        throw err;
      }
      exprs.push(e);
      return { t: 'expr', e, ptr };
    }
    return { t: 'lit', v: value };
  }
  // Subtrees with no expression and no escaped string are kept as literals.
  if (!containsSpecialString(value)) return { t: 'lit', v: cloneData(value) };
  if (Array.isArray(value)) {
    return { t: 'list', items: value.map((item, i) => compileNode(item, `${ptr}/${i}`, exprs)) };
  }
  if (isMap(value)) {
    // The output keeps the source's keys; members are compiled and evaluated in code point order.
    const keys = Object.keys(value);
    const order = keys.map((_, i) => i).sort((a, b) => compareStrings(keys[a] as string, keys[b] as string));
    const vals: Node[] = new Array(keys.length);
    for (const i of order) {
      const k = keys[i] as string;
      vals[i] = compileNode(value[k], `${ptr}/${escapePointerToken(k)}`, exprs);
    }
    return { t: 'map', keys, vals, order };
  }
  return { t: 'lit', v: value };
}

/** True if any string inside starts with `=` (an expression or an escaped literal). */
function containsSpecialString(value: unknown): boolean {
  if (typeof value === 'string') return value.startsWith('=');
  if (Array.isArray(value)) return value.some(containsSpecialString);
  if (isMap(value)) return Object.keys(value).some((k) => containsSpecialString(value[k]));
  return false;
}

/** Compiles a dynamic value. Throws `ExprSyntaxError` with `pointer` set to the offending string. */
export function compileValue(value: unknown): CompiledValue {
  const exprs: Expr[] = [];
  const root = compileNode(value, '', exprs);
  const handle = Object.freeze({}) as CompiledValue;
  compiledNodes.set(handle, { root, exprs });
  return handle;
}

function unwrap(compiled: CompiledValue): Compiled {
  const c = compiledNodes.get(compiled as object);
  if (!c) throw new TypeError('not a value returned by compileValue()');
  return c;
}

function evalNode(node: Node, scope: Record<string, unknown>, options: EvalOptions | undefined): unknown {
  switch (node.t) {
    case 'lit':
      return cloneData(node.v);
    case 'expr':
      try {
        const told = options?.onCost;
        return evaluate(node.e, scope, told === undefined ? options : { ...options, onCost: (cost: number) => told(cost, node.ptr) });
      } catch (err) {
        if (err instanceof ExprEvalError && err.pointer === undefined) err.pointer = node.ptr;
        throw err;
      }
    case 'list':
      return node.items.map((n) => evalNode(n, scope, options));
    case 'map': {
      const values: unknown[] = new Array(node.keys.length);
      for (const i of node.order) values[i] = evalNode(node.vals[i] as Node, scope, options);
      const out: MapValue = {};
      node.keys.forEach((k, i) => defineEntry(out, k, values[i]));
      return out;
    }
  }
}

/**
 * Evaluates a compiled dynamic value. Each embedded expression is evaluated
 * with its own budget. Errors carry `pointer` to the failing expression.
 */
export function evaluateValue(compiled: CompiledValue, scope: Record<string, unknown>, options?: EvalOptions): unknown {
  const root = unwrap(compiled).root;
  try {
    return evalNode(root, scope, options);
  } catch (e) {
    throw asEvalError(e);
  }
}

/** Static paths read by all expressions in a compiled dynamic value. */
export function valueReferences(compiled: CompiledValue): string[][] {
  return referencesOfAll(unwrap(compiled).exprs);
}

/** Every embedded expression with its JSON Pointer and its source (without the leading `=`). */
export function valueExpressions(value: unknown): { pointer: string; source: string }[] {
  const out: { pointer: string; source: string }[] = [];
  walkValue(value, '', (source, pointer) => out.push({ pointer, source }));
  return out;
}
