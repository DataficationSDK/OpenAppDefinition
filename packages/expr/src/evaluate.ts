import type { BinaryExpr, Expr, MacroExpr } from './ast.ts';
import { ExprEvalError } from './errors.ts';
import type { EvalSubcode } from './errors.ts';
import {
  BUILTINS,
  boundedText,
  chargedEqual,
  checkComparable,
  checkUnits,
  compareComparable,
  extraCost,
  finishString,
  finite,
} from './functions.ts';
import type { CallContext, Effects } from './functions.ts';
import { parse } from './parser.ts';
import {
  MAX_STRING_UNITS,
  canonicalKey,
  compareStrings,
  deepSize,
  defineEntry,
  describeKind,
  getOwn,
  isMap,
} from './values.ts';
import type { MapValue } from './values.ts';

export const DEFAULT_BUDGET = 100_000;

export interface EvalOptions {
  /** Cost units available to one evaluation. Default 100000. */
  budget?: number;
  /** Supplies `random()` and `uuid()`. Without it those functions fail with subcode `effect`. */
  effects?: Effects;
}

/** Macro variable bindings, innermost first. */
interface Binding {
  name: string;
  value: unknown;
  parent: Binding | null;
}

const hasOwn = Object.prototype.hasOwnProperty;

function fail(subcode: EvalSubcode, message: string, pos: number): never {
  throw new ExprEvalError(subcode, message, pos);
}

class Evaluator {
  private remaining: number;
  private readonly scope: Record<string, unknown>;
  private readonly effects: Effects | undefined;

  constructor(scope: Record<string, unknown>, options: EvalOptions | undefined) {
    const budget = options?.budget ?? DEFAULT_BUDGET;
    if (typeof budget !== 'number' || !(budget >= 0)) throw new TypeError('budget must be a non-negative number');
    this.remaining = budget;
    this.scope = scope;
    this.effects = options?.effects;
  }

  /** Units left, used to cap the work of metering itself. */
  left(): number {
    return Math.max(0, this.remaining);
  }

  charge(units: number, pos: number): void {
    this.remaining -= units;
    if (this.remaining < 0) fail('budget', 'evaluation exceeded its cost budget', pos);
  }

  eval(node: Expr, env: Binding | null): unknown {
    this.charge(1, node.pos);
    switch (node.kind) {
      case 'literal':
        return node.value;
      case 'ident':
        return this.lookup(node.name, node.pos, env);
      case 'member':
        return this.member(this.eval(node.target, env), node.name, node.pos);
      case 'index':
        return this.index(this.eval(node.target, env), this.eval(node.index, env), node.pos);
      case 'call':
        return this.call(node.name, node.args, null, node.pos, env);
      case 'method':
        return this.call(node.name, node.args, node.target, node.pos, env);
      case 'macro':
        return this.macro(node, env);
      case 'has':
        return this.has(node.path, env);
      case 'default': {
        let v: unknown;
        try {
          v = this.eval(node.value, env);
        } catch (e) {
          if (e instanceof ExprEvalError && e.subcode === 'missing') return this.eval(node.fallback, env);
          throw e;
        }
        return v === null ? this.eval(node.fallback, env) : v;
      }
      case 'unary': {
        const v = this.eval(node.operand, env);
        if (node.op === '!') {
          if (typeof v !== 'boolean') fail('type', `'!' needs a boolean, got ${describeKind(v)}`, node.pos);
          return !v;
        }
        if (typeof v !== 'number') fail('type', `unary '-' needs a number, got ${describeKind(v)}`, node.pos);
        return finite(-v, node.pos, "unary '-'");
      }
      case 'binary':
        return this.binary(node, env);
      case 'conditional': {
        const t = this.eval(node.test, env);
        if (typeof t !== 'boolean') fail('type', `condition must be a boolean, got ${describeKind(t)}`, node.pos);
        return this.eval(t ? node.consequent : node.alternate, env);
      }
      case 'list':
        return node.items.map((item) => this.eval(item, env));
      case 'map': {
        const out: MapValue = {};
        for (const entry of node.entries) defineEntry(out, entry.key, this.eval(entry.value, env));
        return out;
      }
      case 'template': {
        const parts: string[] = [node.strings[0] ?? ''];
        let units = parts[0]?.length ?? 0;
        for (let i = 0; i < node.values.length; i++) {
          const valueNode = node.values[i] as Expr;
          const v = this.eval(valueNode, env);
          const t = this.text(v, valueNode.pos, MAX_STRING_UNITS - units);
          const tail = node.strings[i + 1] ?? '';
          units += t.length + tail.length;
          checkUnits(units, node.pos);
          parts.push(t, tail);
        }
        return finishString(parts.join(''), node.pos, (n) => this.charge(n, node.pos));
      }
      default: {
        const unknownNode: { kind?: unknown; pos?: unknown } = node;
        return fail('type', `unknown expression node kind ${String(unknownNode.kind)}`, Number(unknownNode.pos) || 0);
      }
    }
  }

  private text(v: unknown, pos: number, maxUnits: number): string {
    this.charge(extraCost([v]), pos);
    const t = boundedText(v, Math.max(0, maxUnits), pos);
    if (t === undefined) fail('type', `cannot convert ${describeKind(v)} to a string`, pos);
    return t;
  }

  private lookup(name: string, pos: number, env: Binding | null): unknown {
    for (let b = env; b; b = b.parent) if (b.name === name) return b.value;
    if (hasOwn.call(this.scope, name)) {
      const v = this.scope[name];
      if (v !== undefined) return v;
    }
    return fail('unknownIdentifier', `unknown identifier '${name}'`, pos);
  }

  private member(target: unknown, name: string, pos: number): unknown {
    if (target === null) fail('missing', `cannot read '${name}' of null`, pos);
    if (!isMap(target)) fail('type', `cannot read '${name}' of a ${describeKind(target)}`, pos);
    const v = getOwn(target, name);
    if (v === undefined) fail('missing', `no key '${name}'`, pos);
    return v;
  }

  private index(target: unknown, key: unknown, pos: number): unknown {
    if (target === null) fail('missing', 'cannot index null', pos);
    if (Array.isArray(target)) {
      if (typeof key !== 'number') fail('type', `list index must be a number, got ${describeKind(key)}`, pos);
      if (!Number.isInteger(key)) fail('range', `list index must be an integer, got ${key}`, pos);
      if (key < 0 || key >= target.length) fail('missing', `index ${key} is out of range for a list of size ${target.length}`, pos);
      const v = target[key];
      if (v === undefined) fail('missing', `no element at index ${key}`, pos);
      return v;
    }
    if (isMap(target)) {
      if (typeof key !== 'string') fail('type', `map key must be a string, got ${describeKind(key)}`, pos);
      return this.member(target, key, pos);
    }
    return fail('type', `cannot index a ${describeKind(target)}`, pos);
  }

  /** Resolves a member or index chain for has(). Returns `undefined` when a step is absent. */
  private resolvePresent(node: Expr, env: Binding | null): { value: unknown } | undefined {
    if (node.kind !== 'member' && node.kind !== 'index') return { value: this.eval(node, env) };
    this.charge(1, node.pos);
    const base = this.resolvePresent(node.target, env);
    if (!base) return undefined;
    const key = node.kind === 'member' ? node.name : this.eval(node.index, env);
    const t = base.value;
    if (t === null) return undefined;
    try {
      return { value: node.kind === 'member' ? this.member(t, key as string, node.pos) : this.index(t, key, node.pos) };
    } catch (e) {
      if (e instanceof ExprEvalError && e.subcode === 'missing') return undefined;
      throw e;
    }
  }

  private has(path: Expr, env: Binding | null): boolean {
    return this.resolvePresent(path, env) !== undefined;
  }

  private binary(node: BinaryExpr, env: Binding | null): unknown {
    const { op, pos } = node;
    if (op === '&&' || op === '||') {
      const l = this.eval(node.left, env);
      if (typeof l !== 'boolean') fail('type', `'${op}' needs booleans, got ${describeKind(l)}`, pos);
      if (op === '&&' ? !l : l) return l;
      const r = this.eval(node.right, env);
      if (typeof r !== 'boolean') fail('type', `'${op}' needs booleans, got ${describeKind(r)}`, pos);
      return r;
    }
    const l = this.eval(node.left, env);
    const r = this.eval(node.right, env);
    switch (op) {
      case '==':
        return this.equal(l, r, pos);
      case '!=':
        return !this.equal(l, r, pos);
      case '<':
      case '<=':
      case '>':
      case '>=': {
        let c: number;
        if (typeof l === 'number' && typeof r === 'number') c = l - r;
        else if (typeof l === 'string' && typeof r === 'string') c = compareStrings(l, r);
        else return fail('type', `'${op}' needs two numbers or two strings, got ${describeKind(l)} and ${describeKind(r)}`, pos);
        if (op === '<') return c < 0;
        if (op === '<=') return c <= 0;
        if (op === '>') return c > 0;
        return c >= 0;
      }
      case 'in':
        if (Array.isArray(r)) {
          this.charge(r.length, pos);
          for (const x of r) if (this.equal(x, l, pos)) return true;
          return false;
        }
        if (isMap(r)) {
          if (typeof l !== 'string') fail('type', `map keys are strings, got ${describeKind(l)}`, pos);
          return getOwn(r, l) !== undefined;
        }
        return fail('type', `'in' needs a list or map on the right, got ${describeKind(r)}`, pos);
      case '+':
        if (typeof l === 'number' && typeof r === 'number') return finite(l + r, pos, "'+'");
        if (typeof l === 'string' && typeof r === 'string') {
          checkUnits(l.length + r.length, pos);
          return finishString(l + r, pos, (n) => this.charge(n, pos));
        }
        if (Array.isArray(l) && Array.isArray(r)) {
          this.charge(l.length + r.length, pos);
          return l.concat(r);
        }
        return fail('type', `'+' cannot combine ${describeKind(l)} and ${describeKind(r)}`, pos);
      case '-':
      case '*':
      case '/':
      case '%': {
        if (typeof l !== 'number' || typeof r !== 'number') {
          return fail('type', `'${op}' needs numbers, got ${describeKind(l)} and ${describeKind(r)}`, pos);
        }
        if (op === '-') return finite(l - r, pos, "'-'");
        if (op === '*') return finite(l * r, pos, "'*'");
        if (r === 0) fail('divideByZero', op === '/' ? 'division by zero' : 'modulo by zero', pos);
        return finite(op === '/' ? l / r : l % r, pos, `'${op}'`);
      }
      default:
        return fail('type', `unknown operator ${String(op)}`, pos);
    }
  }

  private equal(a: unknown, b: unknown, pos: number): boolean {
    return chargedEqual(a, b, (n) => this.charge(n, pos), this.left());
  }

  private call(name: string, argNodes: Expr[], target: Expr | null, pos: number, env: Binding | null): unknown {
    const fn = BUILTINS.get(name);
    if (!fn) return fail('unknownFunction', `unknown function '${name}'`, pos);
    const count = argNodes.length + (target ? 1 : 0);
    if (count < fn.min || count > fn.max) {
      const expected = fn.min === fn.max ? `${fn.min}` : fn.max === Infinity ? `at least ${fn.min}` : `${fn.min} to ${fn.max}`;
      fail('arity', `${name}() takes ${expected} argument${expected === '1' ? '' : 's'}, got ${count}`, pos);
    }
    const args: unknown[] = [];
    if (target) args.push(this.eval(target, env));
    for (const a of argNodes) args.push(this.eval(a, env));
    this.charge(extraCost(args), pos);
    const ctx: CallContext = {
      name,
      pos,
      effects: this.effects,
      charge: (units: number) => this.charge(units, pos),
      remaining: () => this.left(),
    };
    return fn.impl(args, ctx);
  }

  private macro(node: MacroExpr, env: Binding | null): unknown {
    const list = this.eval(node.target, env);
    if (!Array.isArray(list)) fail('type', `${node.name}() needs a list, got ${describeKind(list)}`, node.pos);
    const { variable, body, pos } = node;
    const run = (item: unknown): unknown => {
      this.charge(1, pos);
      return this.eval(body, { name: variable, value: item, parent: env });
    };
    const predicate = (item: unknown): boolean => {
      const v = run(item);
      if (typeof v !== 'boolean') fail('type', `${node.name}() predicate must be a boolean, got ${describeKind(v)}`, body.pos);
      return v;
    };
    switch (node.name) {
      case 'map':
        return list.map(run);
      case 'filter':
        return list.filter(predicate);
      case 'all':
        for (const x of list) if (!predicate(x)) return false;
        return true;
      case 'exists':
        for (const x of list) if (predicate(x)) return true;
        return false;
      case 'find':
        for (const x of list) if (predicate(x)) return x;
        return null;
      case 'count': {
        let n = 0;
        for (const x of list) if (predicate(x)) n++;
        return n;
      }
      case 'sortBy': {
        const keys = list.map(run);
        checkComparable(keys, pos, 'sortBy() keys');
        const order = keys.map((_, i) => i);
        order.sort((a, b) => compareComparable(keys[a], keys[b]) || a - b);
        return order.map((i) => list[i]);
      }
      case 'groupBy': {
        const out: MapValue = {};
        for (const x of list) {
          const k = run(x);
          if (typeof k !== 'string') fail('type', `groupBy() keys must be strings, got ${describeKind(k)}`, body.pos);
          const group = getOwn(out, k);
          if (Array.isArray(group)) group.push(x);
          else defineEntry(out, k, [x]);
        }
        return out;
      }
      case 'sumBy': {
        let total = 0;
        for (const x of list) {
          const v = run(x);
          if (typeof v !== 'number') fail('type', `sumBy() values must be numbers, got ${describeKind(v)}`, body.pos);
          total += v;
        }
        return finite(total, pos, 'sumBy()');
      }
      case 'minBy':
      case 'maxBy': {
        if (list.length === 0) return null;
        const keys = list.map(run);
        checkComparable(keys, pos, `${node.name}() keys`);
        const sign = node.name === 'maxBy' ? 1 : -1;
        let best = 0;
        for (let i = 1; i < keys.length; i++) {
          if (sign * compareComparable(keys[i], keys[best]) > 0) best = i;
        }
        return list[best];
      }
      case 'distinctBy': {
        const seen = new Set<string>();
        const strings = new Map<string, number>();
        const out: unknown[] = [];
        for (const x of list) {
          const key = run(x);
          this.charge(deepSize(key, this.left()), pos);
          const k = canonicalKey(key, strings);
          if (!seen.has(k)) {
            seen.add(k);
            out.push(x);
          }
        }
        return out;
      }
      default:
        return fail('unknownFunction', `unknown macro '${String(node.name)}'`, pos);
    }
  }
}

const cache = new Map<string, Expr>();
const CACHE_LIMIT = 512;

function parseCached(source: string): Expr {
  const hit = cache.get(source);
  if (hit) return hit;
  const e = parse(source);
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(source, e);
  return e;
}

/**
 * Evaluates an expression (a parsed tree or source text without a leading
 * `=`) against a scope of root identifiers. Never mutates the scope.
 */
export function evaluate(expr: Expr | string, scope: Record<string, unknown>, options?: EvalOptions): unknown {
  const tree = typeof expr === 'string' ? parseCached(expr) : expr;
  if (scope === null || typeof scope !== 'object') throw new TypeError('scope must be an object');
  const evaluator = new Evaluator(scope, options);
  try {
    return evaluator.eval(tree, null);
  } catch (e) {
    throw asEvalError(e);
  }
}

/**
 * Turns a host resource failure (stack exhaustion on deeply nested data, or
 * an allocation the host refuses) into a `budget` error, so that nothing but
 * `ExprEvalError` escapes evaluation. Other errors pass through unchanged.
 */
export function asEvalError(e: unknown): unknown {
  if (e instanceof RangeError) {
    return new ExprEvalError('budget', `evaluation exceeded a resource limit of this implementation (${e.message})`, 0);
  }
  return e;
}

