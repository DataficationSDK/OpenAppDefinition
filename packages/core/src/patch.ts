/**
 * JSON Patch (RFC 6902): apply, diff and invert. Documents are treated as
 * immutable JSON values. Object keys such as `__proto__` and `constructor`
 * are ordinary data: every object this module builds holds them as own
 * properties and no prototype is ever written.
 */
import { formatPointer, parsePointer } from './pointer.ts';

export type PatchOperation =
  | { op: 'add'; path: string; value: unknown }
  | { op: 'remove'; path: string }
  | { op: 'replace'; path: string; value: unknown }
  | { op: 'move'; from: string; path: string }
  | { op: 'copy'; from: string; path: string }
  | { op: 'test'; path: string; value: unknown };

/**
 * Raised when a patch cannot be applied. `code` is one of
 * `patch.invalidOperation`, `patch.pathNotFound`, `patch.testFailed` and
 * `patch.invalidTarget`. `index` is the failing operation's position, or -1
 * when the patch is not an array.
 */
export class PatchError extends Error {
  code: string;
  index: number;
  op: unknown;

  constructor(code: string, message: string, index: number, op: unknown) {
    super(index >= 0 ? `operation ${index}: ${message}` : message);
    this.name = 'PatchError';
    this.code = code;
    this.index = index;
    this.op = op;
  }
}

type Obj = Record<string, unknown>;

const INDEX_RE = /^(?:0|[1-9][0-9]*)$/;
const MAX_DEPTH = 10000;
const DIFF_DEPTH = 64;

function isObj(v: unknown): v is Obj {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function define(o: Obj, key: string, value: unknown): void {
  Object.defineProperty(o, key, { value, writable: true, enumerable: true, configurable: true });
}

function own(o: Obj, key: string): unknown {
  return Object.getOwnPropertyDescriptor(o, key)?.value;
}

function copyObject(o: Obj, skip?: string): Obj {
  const out: Obj = {};
  for (const k of Object.keys(o)) if (k !== skip) define(out, k, own(o, k));
  return out;
}

/** Deep copy of a JSON value with own-property semantics. Iterative, so depth cannot overflow the stack. */
function cloneJson(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  const root: { v: unknown } = { v: undefined };
  const stack: { src: unknown; set: (v: unknown) => void }[] = [{ src: value, set: (v) => { root.v = v; } }];
  while (stack.length > 0) {
    const { src, set } = stack.pop()!;
    if (Array.isArray(src)) {
      const out: unknown[] = new Array(src.length);
      set(out);
      for (let i = 0; i < src.length; i++) {
        const child = src[i];
        if (child !== null && typeof child === 'object') stack.push({ src: child, set: (v) => { out[i] = v; } });
        else out[i] = child;
      }
    } else if (isObj(src)) {
      const out: Obj = {};
      set(out);
      for (const k of Object.keys(src)) {
        const child = own(src, k);
        if (child !== null && typeof child === 'object') {
          define(out, k, undefined);
          stack.push({ src: child, set: (v) => { define(out, k, v); } });
        } else {
          define(out, k, child);
        }
      }
    } else {
      set(src);
    }
  }
  return root.v;
}

/** Deep structural equality of JSON values. Numbers compare by value. Iterative. */
export function deepEqualJson(a: unknown, b: unknown): boolean {
  const stack: [unknown, unknown][] = [[a, b]];
  while (stack.length > 0) {
    const [x, y] = stack.pop()!;
    if (x === y) continue;
    if (x === null || y === null || typeof x !== 'object' || typeof y !== 'object') return false;
    const xa = Array.isArray(x);
    if (xa !== Array.isArray(y)) return false;
    if (xa) {
      const ya = y as unknown[];
      if (x.length !== ya.length) return false;
      for (let i = 0; i < x.length; i++) stack.push([x[i], ya[i]]);
    } else {
      const xo = x as Obj;
      const yo = y as Obj;
      const xk = Object.keys(xo);
      if (xk.length !== Object.keys(yo).length) return false;
      for (const k of xk) {
        if (!Object.hasOwn(yo, k)) return false;
        stack.push([own(xo, k), own(yo, k)]);
      }
    }
  }
  return true;
}

// Applying

interface Ctx {
  index: number;
  op: unknown;
}

function fail(ctx: Ctx, code: string, message: string): never {
  throw new PatchError(code, message, ctx.index, ctx.op);
}

function pointerTokens(ctx: Ctx, value: unknown, field: string): string[] {
  if (typeof value !== 'string') fail(ctx, 'patch.invalidOperation', `'${field}' must be a JSON Pointer string`);
  const tokens = parsePointer(value);
  if (tokens === undefined) fail(ctx, 'patch.invalidOperation', `'${field}' is not a JSON Pointer: ${JSON.stringify(value.slice(0, 80))}`);
  if (tokens.length > MAX_DEPTH) fail(ctx, 'patch.invalidOperation', `'${field}' is deeper than ${MAX_DEPTH}`);
  return tokens;
}

/** Resolves a pointer to its value; fails with `patch.pathNotFound`. */
function getAt(doc: unknown, tokens: string[], ctx: Ctx, pointer: string): unknown {
  let cur = doc;
  for (const t of tokens) {
    if (Array.isArray(cur)) {
      if (!INDEX_RE.test(t) || Number(t) >= cur.length) fail(ctx, 'patch.pathNotFound', `no element at ${pointer}`);
      cur = cur[Number(t)];
    } else if (isObj(cur)) {
      if (!Object.hasOwn(cur, t)) fail(ctx, 'patch.pathNotFound', `no member at ${pointer}`);
      cur = own(cur, t);
    } else {
      fail(ctx, 'patch.pathNotFound', `no value at ${pointer}`);
    }
  }
  return cur;
}

/**
 * Rebuilds `doc` with the container at `parentTokens` replaced by
 * `update(container)`. Containers along the path are copied; everything else
 * is shared.
 */
function updateParent(doc: unknown, parentTokens: string[], ctx: Ctx, pointer: string, update: (parent: unknown) => unknown): unknown {
  const chain: unknown[] = [doc];
  let cur = doc;
  for (const t of parentTokens) {
    if (Array.isArray(cur)) {
      if (!INDEX_RE.test(t) || Number(t) >= cur.length) fail(ctx, 'patch.pathNotFound', `no element on the way to ${pointer}`);
      cur = cur[Number(t)];
    } else if (isObj(cur)) {
      if (!Object.hasOwn(cur, t)) fail(ctx, 'patch.pathNotFound', `no member on the way to ${pointer}`);
      cur = own(cur, t);
    } else {
      fail(ctx, 'patch.pathNotFound', `no container on the way to ${pointer}`);
    }
    chain.push(cur);
  }
  let next = update(cur);
  for (let i = parentTokens.length - 1; i >= 0; i--) {
    const container = chain[i];
    const t = parentTokens[i]!;
    if (Array.isArray(container)) {
      const copy = container.slice();
      copy[Number(t)] = next;
      next = copy;
    } else {
      const copy = copyObject(container as Obj);
      define(copy, t, next);
      next = copy;
    }
  }
  return next;
}

function addAt(doc: unknown, tokens: string[], value: unknown, ctx: Ctx, pointer: string): unknown {
  if (tokens.length === 0) return value;
  const last = tokens[tokens.length - 1]!;
  return updateParent(doc, tokens.slice(0, -1), ctx, pointer, (parent) => {
    if (Array.isArray(parent)) {
      let i: number;
      if (last === '-') i = parent.length;
      else if (!INDEX_RE.test(last)) fail(ctx, 'patch.invalidTarget', `'${last}' is not an array index at ${pointer}`);
      else i = Number(last);
      if (i > parent.length) fail(ctx, 'patch.invalidTarget', `index ${i} is out of range at ${pointer}`);
      const copy = parent.slice();
      copy.splice(i, 0, value);
      return copy;
    }
    if (isObj(parent)) {
      const copy = copyObject(parent);
      define(copy, last, value);
      return copy;
    }
    fail(ctx, 'patch.pathNotFound', `the parent of ${pointer} is not a container`);
  });
}

function removeAt(doc: unknown, tokens: string[], ctx: Ctx, pointer: string): unknown {
  if (tokens.length === 0) fail(ctx, 'patch.invalidTarget', 'cannot remove the whole document');
  const last = tokens[tokens.length - 1]!;
  return updateParent(doc, tokens.slice(0, -1), ctx, pointer, (parent) => {
    if (Array.isArray(parent)) {
      if (!INDEX_RE.test(last) || Number(last) >= parent.length) fail(ctx, 'patch.pathNotFound', `no element at ${pointer}`);
      const copy = parent.slice();
      copy.splice(Number(last), 1);
      return copy;
    }
    if (isObj(parent)) {
      if (!Object.hasOwn(parent, last)) fail(ctx, 'patch.pathNotFound', `no member at ${pointer}`);
      return copyObject(parent, last);
    }
    fail(ctx, 'patch.pathNotFound', `no value at ${pointer}`);
  });
}

function replaceAt(doc: unknown, tokens: string[], value: unknown, ctx: Ctx, pointer: string): unknown {
  getAt(doc, tokens, ctx, pointer);
  if (tokens.length === 0) return value;
  const last = tokens[tokens.length - 1]!;
  return updateParent(doc, tokens.slice(0, -1), ctx, pointer, (parent) => {
    if (Array.isArray(parent)) {
      const copy = parent.slice();
      copy[Number(last)] = value;
      return copy;
    }
    const copy = copyObject(parent as Obj);
    define(copy, last, value);
    return copy;
  });
}

function isProperPrefix(prefix: string[], tokens: string[]): boolean {
  if (prefix.length >= tokens.length) return false;
  for (let i = 0; i < prefix.length; i++) if (prefix[i] !== tokens[i]) return false;
  return true;
}

function sameTokens(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((t, i) => t === b[i]);
}

interface Parsed {
  op: PatchOperation['op'];
  path: string[];
  pathText: string;
  from?: string[];
  fromText?: string;
  value?: unknown;
}

const OPS = new Set(['add', 'remove', 'replace', 'move', 'copy', 'test']);

function parseOp(raw: unknown, ctx: Ctx): Parsed {
  if (!isObj(raw)) fail(ctx, 'patch.invalidOperation', 'an operation must be an object');
  const op = own(raw, 'op');
  if (typeof op !== 'string' || !OPS.has(op)) fail(ctx, 'patch.invalidOperation', `unknown op ${JSON.stringify(op)}`);
  const pathText = own(raw, 'path');
  const path = pointerTokens(ctx, pathText, 'path');
  const out: Parsed = { op: op as PatchOperation['op'], path, pathText: pathText as string };
  if (op === 'add' || op === 'replace' || op === 'test') {
    if (!Object.hasOwn(raw, 'value') || own(raw, 'value') === undefined) fail(ctx, 'patch.invalidOperation', `'${op}' requires a value`);
    out.value = own(raw, 'value');
  }
  if (op === 'move' || op === 'copy') {
    const fromText = own(raw, 'from');
    out.from = pointerTokens(ctx, fromText, 'from');
    out.fromText = fromText as string;
  }
  return out;
}

function applyOne(doc: unknown, p: Parsed, ctx: Ctx): unknown {
  switch (p.op) {
    case 'add':
      return addAt(doc, p.path, cloneJson(p.value), ctx, p.pathText);
    case 'remove':
      return removeAt(doc, p.path, ctx, p.pathText);
    case 'replace':
      return replaceAt(doc, p.path, cloneJson(p.value), ctx, p.pathText);
    case 'move': {
      const from = p.from!;
      if (isProperPrefix(from, p.path)) fail(ctx, 'patch.invalidTarget', `cannot move ${p.fromText} into its own child ${p.pathText}`);
      const value = getAt(doc, from, ctx, p.fromText!);
      if (sameTokens(from, p.path)) return doc;
      return addAt(removeAt(doc, from, ctx, p.fromText!), p.path, value, ctx, p.pathText);
    }
    case 'copy': {
      const value = getAt(doc, p.from!, ctx, p.fromText!);
      return addAt(doc, p.path, cloneJson(value), ctx, p.pathText);
    }
    case 'test': {
      const actual = getAt(doc, p.path, ctx, p.pathText);
      if (!deepEqualJson(actual, p.value)) fail(ctx, 'patch.testFailed', `value at ${p.pathText || 'the root'} differs`);
      return doc;
    }
  }
}

/**
 * Applies an RFC 6902 patch and returns the new document. Neither `doc` nor
 * `ops` is modified; unchanged parts of `doc` are shared with the result.
 * Throws `PatchError` (with the failing operation's index) when the patch is
 * malformed or does not apply.
 */
export function applyPatch<T = unknown>(doc: T, ops: readonly PatchOperation[]): unknown {
  if (!Array.isArray(ops)) throw new PatchError('patch.invalidOperation', 'a patch must be an array of operations', -1, ops);
  let cur: unknown = doc;
  for (let i = 0; i < ops.length; i++) {
    const ctx: Ctx = { index: i, op: ops[i] };
    cur = applyOne(cur, parseOp(ops[i], ctx), ctx);
  }
  return cur;
}

// Diffing

function diffInto(a: unknown, b: unknown, tokens: string[], out: PatchOperation[], depth: number): void {
  if (deepEqualJson(a, b)) return;
  const path = formatPointer(tokens);
  if (depth >= DIFF_DEPTH) {
    out.push({ op: 'replace', path, value: cloneJson(b) });
    return;
  }
  if (isObj(a) && isObj(b)) {
    const ak = Object.keys(a).sort();
    const bk = Object.keys(b).sort();
    for (const k of ak) if (!Object.hasOwn(b, k)) out.push({ op: 'remove', path: formatPointer([...tokens, k]) });
    for (const k of ak) {
      if (Object.hasOwn(b, k)) {
        tokens.push(k);
        diffInto(own(a, k), own(b, k), tokens, out, depth + 1);
        tokens.pop();
      }
    }
    for (const k of bk) if (!Object.hasOwn(a, k)) out.push({ op: 'add', path: formatPointer([...tokens, k]), value: cloneJson(own(b, k)) });
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    const ops = diffArrays(a, b, tokens, depth);
    if (ops.length > 1 && longerThanReplace(ops, { op: 'replace', path, value: b })) {
      out.push({ op: 'replace', path, value: cloneJson(b) });
    } else {
      out.push(...ops);
    }
    return;
  }
  out.push({ op: 'replace', path, value: cloneJson(b) });
}

function longerThanReplace(ops: PatchOperation[], replace: PatchOperation): boolean {
  try {
    return JSON.stringify(ops).length > JSON.stringify(replace).length;
  } catch {
    // Too deep to measure: the wholesale replacement is the safe choice.
    return true;
  }
}

function diffArrays(a: unknown[], b: unknown[], tokens: string[], depth: number): PatchOperation[] {
  const out: PatchOperation[] = [];
  let start = 0;
  while (start < a.length && start < b.length && deepEqualJson(a[start], b[start])) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && deepEqualJson(a[endA - 1], b[endB - 1])) {
    endA--;
    endB--;
  }
  const midA = endA - start;
  const midB = endB - start;
  const paired = Math.min(midA, midB);
  for (let i = 0; i < paired; i++) {
    tokens.push(String(start + i));
    diffInto(a[start + i], b[start + i], tokens, out, depth + 1);
    tokens.pop();
  }
  for (let i = paired; i < midA; i++) out.push({ op: 'remove', path: formatPointer([...tokens, String(start + paired)]) });
  for (let i = paired; i < midB; i++) out.push({ op: 'add', path: formatPointer([...tokens, String(start + i)]), value: cloneJson(b[start + i]) });
  return out;
}

/**
 * A patch that turns `a` into `b`: `applyPatch(a, diff(a, b))` deep-equals
 * `b`. Object members are diffed key by key. Arrays keep their common prefix
 * and suffix, diff the elements in between pairwise and add or remove the
 * rest, or are replaced wholesale when that is shorter. A value that differs
 * more than 64 levels down is replaced at that depth.
 */
export function diff(a: unknown, b: unknown): PatchOperation[] {
  const out: PatchOperation[] = [];
  diffInto(a, b, [], out, 0);
  return out;
}

// Inverting

function inverseOf(doc: unknown, p: Parsed, ctx: Ctx): PatchOperation[] {
  const pointer = p.pathText;
  switch (p.op) {
    case 'add': {
      if (p.path.length === 0) return [{ op: 'replace', path: '', value: doc }];
      const parent = getAt(doc, p.path.slice(0, -1), ctx, pointer);
      const last = p.path[p.path.length - 1]!;
      if (Array.isArray(parent)) {
        const i = last === '-' ? parent.length : Number(last);
        return [{ op: 'remove', path: formatPointer([...p.path.slice(0, -1), String(i)]) }];
      }
      if (isObj(parent) && Object.hasOwn(parent, last)) return [{ op: 'replace', path: pointer, value: own(parent, last) }];
      return [{ op: 'remove', path: pointer }];
    }
    case 'remove':
      return [{ op: 'add', path: pointer, value: getAt(doc, p.path, ctx, pointer) }];
    case 'replace':
      return [{ op: 'replace', path: pointer, value: getAt(doc, p.path, ctx, pointer) }];
    case 'move': {
      if (sameTokens(p.from!, p.path)) return [];
      const value = getAt(doc, p.from!, ctx, p.fromText!);
      const removed = removeAt(doc, p.from!, ctx, p.fromText!);
      const undoRemove = inverseOf(doc, { op: 'remove', path: p.from!, pathText: p.fromText! }, ctx);
      const undoAdd = inverseOf(removed, { op: 'add', path: p.path, pathText: pointer, value }, ctx);
      return [...undoAdd, ...undoRemove];
    }
    case 'copy': {
      const value = getAt(doc, p.from!, ctx, p.fromText!);
      return inverseOf(doc, { op: 'add', path: p.path, pathText: pointer, value }, ctx);
    }
    case 'test':
      return [];
  }
}

/**
 * Operations that undo `ops`: applying them to `applyPatch(doc, ops)` yields
 * a document deep-equal to `doc`. Throws `PatchError` when `ops` does not
 * apply to `doc`.
 */
export function invertPatch(doc: unknown, ops: readonly PatchOperation[]): PatchOperation[] {
  if (!Array.isArray(ops)) throw new PatchError('patch.invalidOperation', 'a patch must be an array of operations', -1, ops);
  const inverses: PatchOperation[][] = [];
  let cur: unknown = doc;
  for (let i = 0; i < ops.length; i++) {
    const ctx: Ctx = { index: i, op: ops[i] };
    const p = parseOp(ops[i], ctx);
    const next = applyOne(cur, p, ctx);
    inverses.push(inverseOf(cur, p, ctx).map((op) => ('value' in op ? { ...op, value: cloneJson(op.value) } : op)));
    cur = next;
  }
  const out: PatchOperation[] = [];
  for (let i = inverses.length - 1; i >= 0; i--) out.push(...inverses[i]!);
  return out;
}
