/**
 * Paths name writable locations, such as `state.form.amount`. A path is a
 * root name followed by `.name` steps and, where the position allows them,
 * selectors `[field=expression]` that pick the first element of a list that
 * is a map whose `field` equals the value of the expression.
 */
import type { Expr } from './ast.ts';
import { ExprEvalError, ExprSyntaxError } from './errors.ts';
import { evaluate } from './evaluate.ts';
import type { EvalOptions } from './evaluate.ts';
import { isIdentPart, isIdentStart } from './lexer.ts';
import { MAX_SOURCE_LENGTH, RESERVED_WORDS, parse, scanBracketedExpression } from './parser.ts';
import { deepEqual, defineEntry, describeKind, getOwn, isMap } from './values.ts';
import type { MapValue } from './values.ts';

/** Longest accepted path, in code points. */
export const MAX_PATH_LENGTH = 10000;

/** A selector `[field=expr]` as parsed. */
export interface PathSelector {
  /** The member each element is compared on. */
  field: string;
  /** The text of the selector expression, without surrounding whitespace. */
  expr: string;
  /** The parsed selector expression. Positions in it are offsets into `expr`. */
  tree: Expr;
  /** Offset in the path of the selector's `[`. */
  pos: number;
}

/** A step of a parsed path: a name, or a selector. */
export type PathSegment = string | PathSelector;

/** A selector whose expression has been evaluated. */
export interface ResolvedSelector {
  field: string;
  value: unknown;
}

/** A step of a path ready to read or write through: a name, or a selector with its value. */
export type ResolvedSegment = string | ResolvedSelector;

export interface ParsePathOptions {
  /** Whether selectors are allowed at this position. Default false. */
  selectors?: boolean;
}

function codePointLength(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) i++;
    }
    n++;
  }
  return n;
}

function isSpace(c: string | undefined): boolean {
  return c === ' ' || c === '\t' || c === '\n' || c === '\r';
}

/**
 * Parses a path. Without `selectors: true` a path is dotted names only and
 * the result is a list of strings; a selector is then a syntax error. With
 * it, selectors are returned as `PathSelector` objects. Throws
 * `ExprSyntaxError` if the path is malformed.
 */
export function parsePath(source: string): string[];
export function parsePath(source: string, options: { selectors?: false }): string[];
export function parsePath(source: string, options: ParsePathOptions): PathSegment[];
export function parsePath(source: string, options?: ParsePathOptions): PathSegment[] {
  if (typeof source !== 'string' || source === '') throw new ExprSyntaxError('a path must be a non-empty string', 0);
  if (source.length > MAX_PATH_LENGTH && codePointLength(source) > MAX_PATH_LENGTH) {
    throw new ExprSyntaxError(`a path must not be longer than ${MAX_PATH_LENGTH} characters`, MAX_PATH_LENGTH);
  }
  const allowSelectors = options?.selectors === true;
  const out: PathSegment[] = [];
  let i = 0;
  const name = (first: boolean): string => {
    const start = i;
    if (!isIdentStart(source[i])) {
      const c = source[i];
      throw new ExprSyntaxError(
        c === undefined || c === '.' ? 'empty name in path' : `invalid character ${JSON.stringify(c)} in path; paths are dotted names`,
        i,
      );
    }
    while (isIdentPart(source[i])) i++;
    const n = source.slice(start, i);
    if (first && RESERVED_WORDS.has(n)) throw new ExprSyntaxError(`'${n}' cannot start a path`, start);
    return n;
  };
  out.push(name(true));
  while (i < source.length) {
    const c = source[i];
    if (c === '.') {
      i++;
      out.push(name(false));
    } else if (c === '[') {
      if (!allowSelectors) throw new ExprSyntaxError('a selector such as [id=x] is not allowed in this path', i);
      out.push(selector());
    } else {
      throw new ExprSyntaxError(`invalid character ${JSON.stringify(c)} in path; paths are dotted names`, i);
    }
  }
  return out;

  function selector(): PathSelector {
    const open = i;
    i++;
    while (isSpace(source[i])) i++;
    if (!isIdentStart(source[i])) throw new ExprSyntaxError('a selector starts with a field name, as in [id=x]', i);
    const fieldStart = i;
    while (isIdentPart(source[i])) i++;
    const field = source.slice(fieldStart, i);
    while (isSpace(source[i])) i++;
    if (source[i] !== '=' || source[i + 1] === '=') throw new ExprSyntaxError("a selector's field name is followed by a single '=', as in [id=x]", i);
    i++;
    let close: number;
    try {
      close = scanBracketedExpression(source, i);
    } catch (e) {
      if (e instanceof ExprSyntaxError) throw new ExprSyntaxError(`in a selector: ${e.message}`, e.pos);
      throw e;
    }
    const text = source.slice(i, close).replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, '');
    const exprStart = i + (source.slice(i, close).length - source.slice(i, close).replace(/^[ \t\n\r]+/, '').length);
    let tree: Expr;
    try {
      // Parsed on its own, so the limits on expressions apply to it as to any expression.
      if (text.length > MAX_SOURCE_LENGTH && codePointLength(text) > MAX_SOURCE_LENGTH) {
        throw new ExprSyntaxError(`expression is longer than ${MAX_SOURCE_LENGTH} characters`, 0);
      }
      tree = parse(text);
    } catch (e) {
      if (e instanceof ExprSyntaxError) throw new ExprSyntaxError(`in a selector: ${e.message}`, exprStart + e.pos);
      throw e;
    }
    i = close + 1;
    return { field, expr: text, tree, pos: open };
  }
}

/** True if a parsed path has a selector. */
export function hasSelectors(path: readonly PathSegment[]): boolean {
  return path.some((s) => typeof s !== 'string');
}

/**
 * Evaluates the selector expressions of a path in `scope`, from left to
 * right, each with its own budget. Throws the first `ExprEvalError`.
 */
export function evaluateSelectors(path: readonly PathSegment[], scope: Record<string, unknown>, options?: EvalOptions): ResolvedSegment[] {
  return path.map((s) => (typeof s === 'string' ? s : { field: s.field, value: evaluate(s.tree, scope, options) }));
}

/** The index of the first element of `list` that a selector picks, or -1. */
export function selectIndex(list: readonly unknown[], selector: ResolvedSelector): number {
  for (let i = 0; i < list.length; i++) {
    const el = list[i];
    if (!isMap(el)) continue;
    const v = getOwn(el, selector.field);
    if (v !== undefined && deepEqual(v, selector.value)) return i;
  }
  return -1;
}

/**
 * The concrete keys and list indexes of the location a resolved path selects
 * in `root`, or `undefined` when a selector selects nothing. Names are kept
 * even when the value along them is absent.
 */
export function locatePath(root: unknown, path: readonly ResolvedSegment[]): (string | number)[] | undefined {
  const out: (string | number)[] = [];
  let cur: unknown = root;
  for (const seg of path) {
    if (typeof seg === 'string') {
      out.push(seg);
      cur = isMap(cur) ? getOwn(cur, seg) : undefined;
    } else {
      if (!Array.isArray(cur)) return undefined;
      const i = selectIndex(cur, seg);
      if (i < 0) return undefined;
      out.push(i);
      cur = cur[i];
    }
  }
  return out;
}

/**
 * Reads the value at a path of names and resolved selectors. Returns
 * `undefined` if any step is absent or not a map, or a selector selects
 * nothing.
 */
export function getPath(root: unknown, path: readonly ResolvedSegment[]): unknown {
  let cur: unknown = root;
  for (const seg of path) {
    if (typeof seg === 'string') {
      if (!isMap(cur)) return undefined;
      cur = getOwn(cur, seg);
    } else {
      if (!Array.isArray(cur)) return undefined;
      const i = selectIndex(cur, seg);
      if (i < 0) return undefined;
      cur = cur[i];
    }
    if (cur === undefined) return undefined;
  }
  return cur;
}

/**
 * Raised by `setPath` and `updatePath` when a selector selects nothing: the
 * value it applies to is not a list, or no element matches. Hosts report it
 * as `state.noElement`.
 */
export class PathNoElementError extends Error {
  /** Index in the path of the selector that selected nothing. */
  readonly segment: number;

  constructor(segment: number, message: string) {
    super(message);
    this.name = 'PathNoElementError';
    this.segment = segment;
  }
}

function describePrefix(path: readonly ResolvedSegment[], end: number): string {
  let s = '';
  for (let i = 0; i < end; i++) {
    const seg = path[i] as ResolvedSegment;
    s += typeof seg === 'string' ? (i === 0 ? seg : `.${seg}`) : `[${seg.field}=...]`;
  }
  return s || 'root';
}

/**
 * Returns a copy of `root` with `value` written at `path`. Only the maps and
 * lists along the path are copied; everything else is shared. Missing or
 * null steps reached by a name become empty maps. Throws `ExprEvalError`
 * (subcode `type`) if a name is applied to a value that is neither a map,
 * null nor absent, and `PathNoElementError` if a selector selects nothing.
 */
export function setPath<T>(root: T, path: readonly ResolvedSegment[], value: unknown): T {
  return setAt(root, path, 0, () => value) as T;
}

/** As `setPath`, with the new value computed from the current one (`undefined` when absent). */
export function updatePath<T>(root: T, path: readonly ResolvedSegment[], update: (current: unknown) => unknown): T {
  return setAt(root, path, 0, update) as T;
}

function setAt(node: unknown, path: readonly ResolvedSegment[], i: number, update: (current: unknown) => unknown): unknown {
  if (i === path.length) return update(node);
  const seg = path[i] as ResolvedSegment;
  if (typeof seg !== 'string') {
    if (!Array.isArray(node)) {
      throw new PathNoElementError(i, `nothing to select in '${describePrefix(path, i)}': it is ${node === undefined ? 'absent' : `a ${describeKind(node)}, not a list`}`);
    }
    const index = selectIndex(node, seg);
    if (index < 0) throw new PathNoElementError(i, `no element of '${describePrefix(path, i)}' has the selected ${seg.field}`);
    const copy = node.slice();
    copy[index] = setAt(node[index], path, i + 1, update);
    return copy;
  }
  let base: MapValue;
  if (node === undefined || node === null) base = {};
  else if (isMap(node)) base = node;
  else {
    throw new ExprEvalError('type', `cannot write '${describePrefix(path, i + 1)}': '${describePrefix(path, i)}' is a ${describeKind(node)}`, 0);
  }
  const copy: MapValue = {};
  for (const k of Object.keys(base)) defineEntry(copy, k, base[k]);
  defineEntry(copy, seg, setAt(getOwn(base, seg), path, i + 1, update));
  return copy;
}

/** The text of a path. Selector expressions are written as parsed. */
export function formatPath(path: readonly PathSegment[]): string {
  let s = '';
  path.forEach((seg, i) => {
    s += typeof seg === 'string' ? (i === 0 ? seg : `.${seg}`) : `[${seg.field}=${seg.expr}]`;
  });
  return s;
}
