/**
 * Writing through a path (core sections 3.2 and 8.1, "Write targets"): one
 * implementation for stored state, a collection flow's `item` and view
 * state. A write costs what it changes:
 *
 * - only the maps and lists on the path are copied (a list on the path is a
 *   native shallow copy), and only they and the value written are frozen;
 * - only the value written is converted to plain data and checked, against
 *   the type at its place, unless the place cannot be followed or a
 *   container above it constrains its members as a whole (then the whole
 *   entry is checked);
 * - a collection flow's elements are compared only when the write touches
 *   that flow's collection, and only the elements it touched.
 *
 * What a write does is counted (`WriteCost`): the nodes of the value
 * written, the nodes on its path, the elements compared, and the whole
 * entry when it is checked whole. A native pass over a list (a selector
 * looking for its element, the copy of a list on the path) counts one for
 * every `ELEMENTS_PER_UNIT` elements it passes. Each element a `where`
 * looks at counts as a step (see `steps.ts`). A unit of work that writes more than its
 * bound fails as one that runs too many steps does.
 */
import { ExprEvalError, PathNoElementError, setPath, updatePath } from '@openappdefinition/expr';
import type { PathSegment, ResolvedSegment } from '@openappdefinition/expr';
import { elementTypeOf, resolveTypeRef, typeAtPath, validateResolved } from '@openappdefinition/core';
import type { PatternBudget, ResolvedType, TypeRef } from '@openappdefinition/core';
import { RuntimeError } from './errors.ts';
import type { FlowModel } from './compile.ts';
import type { AppNode } from './node.ts';
import { typeProblem } from './fields.ts';
import { deepEqual, deepFreeze, define, getAt, hasOwn, isObject, messageOf, own, toJson } from './util.ts';

/** What one write does to the value at its place. */
export type WriteOp =
  | { kind: 'set'; value: unknown }
  | { kind: 'append'; value: unknown }
  /** Keeps the elements for which `keep` is true. */
  | { kind: 'remove'; keep: (element: unknown, index: number) => boolean }
  /** Shallow-merges into the object at the place. */
  | { kind: 'merge'; with: unknown }
  /** Shallow-merges, into each element for which `pick` gives an object, that object. */
  | { kind: 'mergeWhere'; pick: (element: unknown, index: number) => unknown };

/** Counts the work of writes and fails the unit beyond its bound. */
export interface WriteCost {
  add(n: number): void;
}

/** A flow transition's own write of an element's field, given the flow, the JSON of the key and the new state. */
export type MayWrite = (flow: string, key: string, state: unknown) => boolean;

function invalid(message: string): never {
  throw new RuntimeError('state.invalidValue', message);
}

/** Nodes of a plain value, counted up to `limit`. */
export function nodesOf(value: unknown, limit = 1_000_000): number {
  let n = 0;
  const stack: unknown[] = [value];
  while (stack.length > 0 && n <= limit) {
    const v = stack.pop();
    n++;
    if (Array.isArray(v)) for (const x of v) stack.push(x);
    else if (isObject(v)) for (const k of Object.keys(v)) stack.push(v[k]);
  }
  return n;
}

function data(value: unknown, what: string): unknown {
  try {
    return toJson(value);
  } catch (e) {
    return invalid(`the value for ${what} is not data: ${messageOf(e)}`);
  }
}

function asList(v: unknown, what: string): unknown[] {
  if (v === null || v === undefined) return [];
  if (!Array.isArray(v)) return invalid(`${what} is not a list`);
  return v;
}

function merged(base: unknown, patch: unknown, what: string): Record<string, unknown> {
  if (!isObject(patch)) return invalid(`the patch for ${what} is not an object`);
  if (base !== null && base !== undefined && !isObject(base)) return invalid(`${what} is not an object`);
  const out: Record<string, unknown> = {};
  if (isObject(base)) for (const k of Object.keys(base)) define(out, k, base[k]);
  for (const k of Object.keys(patch)) define(out, k, patch[k]);
  return out;
}

/** What a write did: the new root, where it wrote, and what is new. */
export interface Applied {
  root: unknown;
  /** The concrete keys and list indexes of the place, in the root before the write. */
  at: (string | number)[];
  /** The length of the shortest prefix of the path whose value was absent and was created, if any. */
  created: number | undefined;
  before: unknown;
  after: unknown;
  /** For `append`, `mergeWhere`: the indexes in the list at the place of the elements that are new or changed. */
  changed: number[];
}

/** Reads through a resolved path. A selector that selects nothing gives `found: false`; an absent name gives null. */
export function readAt(base: unknown, rest: readonly ResolvedSegment[]): { found: true; value: unknown } | { found: false } {
  let cur: unknown = base;
  for (const seg of rest) {
    if (typeof seg === 'string') {
      cur = isObject(cur) ? (own(cur, seg) ?? null) : null;
      continue;
    }
    if (!Array.isArray(cur)) return { found: false };
    let found: unknown;
    for (const el of cur) {
      if (isObject(el) && hasOwn(el, seg.field) && deepEqual(el[seg.field], seg.value)) {
        found = el;
        break;
      }
    }
    if (found === undefined) return { found: false };
    cur = found;
  }
  return { found: true, value: cur };
}

/**
 * Applies a write to `root` at `rest`. Names create missing intermediate
 * objects; a selector that selects nothing fails with `state.noElement`; an
 * intermediate value that is not an object fails with `state.invalidValue`.
 * Nothing is frozen yet.
 */
export function applyWrite(root: unknown, rest: readonly ResolvedSegment[], op: WriteOp, path: string, cost: WriteCost): Applied {
  const at = locate(root ?? null, rest, cost);
  if (at === undefined) {
    // A selector selects nothing: updatePath tells which.
    try {
      updatePath(root ?? null, rest, (x) => x);
    } catch (e) {
      if (e instanceof PathNoElementError) throw new RuntimeError('state.noElement', `${path} selects no element: ${e.message}`);
      if (e instanceof ExprEvalError) return invalid(`cannot write ${path}: ${e.message}`);
      throw e;
    }
    throw new RuntimeError('state.noElement', `${path} selects no element`);
  }
  let created: number | undefined;
  let cur: unknown = root ?? null;
  for (let i = 0; i < at.length; i++) {
    if (cur === null || cur === undefined) {
      created ??= i;
      cur = undefined;
      continue;
    }
    const k = at[i]!;
    cur = typeof k === 'number' ? (cur as unknown[])[k] : isObject(cur) ? own(cur, k) : undefined;
  }
  if (cur === undefined && created === undefined && at.length > 0) created = at.length;
  const before = cur ?? null;
  const changed: number[] = [];
  let after: unknown;
  switch (op.kind) {
    case 'set': {
      after = data(op.value, path);
      cost.add(nodesOf(after));
      break;
    }
    case 'append': {
      const list = asList(before, path);
      const el = data(op.value, path);
      cost.add(nodesOf(el) + passed(list.length));
      after = [...list, el];
      changed.push(list.length);
      break;
    }
    case 'remove': {
      after = asList(before, path).filter((el, i) => op.keep(el, i));
      break;
    }
    case 'merge': {
      const w = data(op.with, path);
      cost.add(nodesOf(w));
      after = merged(before, w, path);
      break;
    }
    case 'mergeWhere': {
      const list = asList(before, path);
      let copy: unknown[] | undefined;
      for (let i = 0; i < list.length; i++) {
        const w = op.pick(list[i], i);
        if (w === undefined) continue;
        const patch = data(w, path);
        cost.add(nodesOf(patch));
        copy ??= [...list];
        copy[i] = merged(list[i], patch, `an element of ${path}`);
        changed.push(i);
      }
      after = copy ?? list;
      break;
    }
  }
  cost.add(at.length + 1);
  let next: unknown;
  try {
    next = at.length === 0 ? after : setConcrete(root ?? null, at, after, cost);
  } catch (e) {
    if (e instanceof RuntimeError) throw e;
    return invalid(`cannot write ${path}: ${messageOf(e)}`);
  }
  return { root: next, at, created, before, after, changed };
}

/** Elements of a list one native pass (a selector looking for its element, a copy of the list) counts as one unit of write work. */
export const ELEMENTS_PER_UNIT = 64;

function passed(n: number): number {
  return Math.ceil(n / ELEMENTS_PER_UNIT);
}

/**
 * The concrete keys and list indexes a resolved path selects, as
 * `locatePath` finds them, or `undefined` when a selector selects nothing.
 * The elements each selector looks at are counted.
 */
function locate(root: unknown, rest: readonly ResolvedSegment[], cost: WriteCost): (string | number)[] | undefined {
  const out: (string | number)[] = [];
  let cur: unknown = root;
  for (const seg of rest) {
    if (typeof seg === 'string') {
      out.push(seg);
      cur = isObject(cur) ? own(cur, seg) : undefined;
      continue;
    }
    if (!Array.isArray(cur)) return undefined;
    const { field, value } = seg;
    const plain = value === null || typeof value !== 'object';
    let found = -1;
    for (let i = 0; i < cur.length; i++) {
      const el: unknown = cur[i];
      if (!isObject(el) || !hasOwn(el, field)) continue;
      const v = el[field];
      if (v !== undefined && (plain ? v === value : deepEqual(v, value))) {
        found = i;
        break;
      }
    }
    cost.add(passed(found < 0 ? cur.length : found + 1));
    if (found < 0) return undefined;
    out.push(found);
    cur = cur[found];
  }
  return out;
}

/** A copy of `root` with `value` at concrete keys and indexes: only the nodes on the way are copied, each list on the way counted by its length. */
function setConcrete(root: unknown, at: readonly (string | number)[], value: unknown, cost: WriteCost): unknown {
  const step = (node: unknown, i: number): unknown => {
    if (i === at.length) return value;
    const k = at[i]!;
    if (typeof k === 'number') {
      const list = node as unknown[];
      // A spread, not `slice`: slicing a frozen list is several times slower in V8.
      const copy = [...list];
      cost.add(passed(list.length));
      copy[k] = step(list[k], i + 1);
      return copy;
    }
    if (node !== null && node !== undefined && !isObject(node)) throw new Error(`a value on the way is a ${Array.isArray(node) ? 'list' : typeof node}, not an object`);
    const out: Record<string, unknown> = {};
    if (isObject(node)) for (const key of Object.keys(node)) define(out, key, node[key]);
    define(out, k, step(isObject(node) ? own(node, k) : undefined, i + 1));
    return out;
  };
  return step(root, 0);
}

/** Freezes what a write made: the nodes on its path and the new values, leaving shared, already frozen nodes alone. */
export function freezeWrite(applied: Applied): void {
  let cur: unknown = applied.root;
  const at = applied.at;
  for (let i = 0; i <= at.length; i++) {
    if (cur === null || typeof cur !== 'object') break;
    if (i === at.length) {
      // The value at the place: whole when it is new, its new elements when only some are.
      if (Array.isArray(cur) && Array.isArray(applied.before) && cur !== applied.before) {
        for (const el of cur) if (el !== null && typeof el === 'object' && !Object.isFrozen(el)) deepFreeze(el);
        Object.freeze(cur);
      } else deepFreeze(cur);
      break;
    }
    const k = at[i]!;
    const next = typeof k === 'number' ? (cur as unknown[])[k] : own(cur, k);
    Object.freeze(cur);
    cur = next;
  }
}

// The type of the value at a place

/** Schema keywords that constrain a value as a whole, so a change of one member is checked against them whole. */
const WHOLE = ['enum', 'const', 'oneOf', 'anyOf', 'allOf', 'not', 'uniqueItems', 'minProperties', 'maxProperties', 'patternProperties', 'propertyNames', 'dependentRequired', 'if', '$ref'];

function constrainsWhole(t: ResolvedType | undefined): boolean {
  if (t === undefined || t.kind !== 'schema') return false;
  return WHOLE.some((k) => hasOwn(t.schema, k));
}

/** The type at a path (a selector follows the element type of a list). */
function typeAt(t: ResolvedType, segs: readonly ResolvedSegment[]): ResolvedType | undefined {
  return typeAtPath(t, segs as unknown as readonly PathSegment[]);
}

function unwrapNull(t: ResolvedType | undefined): ResolvedType | undefined {
  return t !== undefined && t.kind === 'nullable' ? t.inner : t;
}

function firstIssue(type: ResolvedType, value: unknown, patterns: PatternBudget | undefined): string | undefined {
  const issues = validateResolved(type, value, patterns === undefined ? {} : { patterns });
  if (issues.length === 0) return undefined;
  const i = issues[0]!;
  return `${i.pointer === '' ? 'the value' : i.pointer}: ${i.message}`;
}

/**
 * Checks a write against the entry's type: the value at the place against
 * the type there, or, when the place cannot be followed or a container
 * above it constrains it as a whole, the whole entry. Returns the problem.
 */
export function writeProblem(node: AppNode, type: TypeRef, rest: readonly ResolvedSegment[], applied: Applied, op: WriteOp, patterns: PatternBudget | undefined, cost: WriteCost): string | undefined {
  const whole = (): string | undefined => {
    cost.add(nodesOf(applied.root));
    return typeProblem(node.model.linked, type, applied.root, patterns);
  };
  const resolved = resolveTypeRef(node.model.linked, type).type;
  if (resolved === undefined) return whole();
  if (resolved.kind === 'any') return undefined;
  // Where the value is checked: the shallowest place that was created, or the place written.
  const point = applied.created ?? rest.length;
  for (let j = 0; j < point; j++) {
    const t = j === 0 ? resolved : typeAt(resolved, rest.slice(0, j));
    if (t === undefined) return whole();
    if (unwrapNull(t)?.kind === 'any') return undefined;
    if (constrainsWhole(unwrapNull(t))) return whole();
  }
  const there = point === 0 ? resolved : typeAt(resolved, rest.slice(0, point));
  if (there === undefined) return whole();
  if (unwrapNull(there)?.kind === 'any') return undefined;
  if (point < rest.length) {
    // A created intermediate object holds only what was written into it: check it whole.
    const created = getConcrete(applied.root, applied.at.slice(0, point));
    cost.add(nodesOf(created));
    return firstIssue(there, created, patterns);
  }
  const list = unwrapNull(there);
  const listWhole = constrainsWhole(list) || (list?.kind === 'schema' && (hasOwn(list.schema, 'minItems') || hasOwn(list.schema, 'maxItems')));
  if (op.kind === 'append' || op.kind === 'mergeWhere' || op.kind === 'remove') {
    const element = elementTypeOf(there);
    if (element === undefined || listWhole) {
      cost.add(nodesOf(applied.after));
      return firstIssue(there, applied.after, patterns);
    }
    const items = applied.after as unknown[];
    for (const i of applied.changed) {
      const problem = firstIssue(element, items[i], patterns);
      if (problem !== undefined) return `[${i}]${problem.startsWith('the value') ? '' : ' '}${problem}`;
    }
    return undefined;
  }
  cost.add(nodesOf(applied.after));
  return firstIssue(there, applied.after, patterns);
}

function getConcrete(root: unknown, at: readonly (string | number)[]): unknown {
  let cur = root;
  for (const k of at) cur = typeof k === 'number' ? (cur as unknown[])[k] : own(cur, k);
  return cur;
}

// Collection flows

/** The flows of a node over an entry. */
export function flowsOver(node: AppNode, entry: string): FlowModel[] {
  const out: FlowModel[] = [];
  for (const f of node.model.flows.values()) if (f.collection?.entry === entry) out.push(f);
  return out;
}

function keyOf(el: Record<string, unknown>, key: string): string {
  return JSON.stringify(own(el, key) ?? null);
}

function stateOf(el: Record<string, unknown>, flow: FlowModel): unknown {
  return hasOwn(el, flow.collection!.field) ? el[flow.collection!.field] : flow.initial;
}

/** An existing element after a write at its place: its key does not change and its field changes only by the flow. */
function sameElement(flow: FlowModel, was: unknown, now: unknown, may: MayWrite | undefined): { element: unknown } | { problem: string } {
  const c = flow.collection!;
  if (!isObject(now) || !isObject(was)) return { element: now };
  if (keyOf(now, c.key) !== keyOf(was, c.key)) return { problem: `the ${c.key} of an element of the flow ${flow.name} cannot change` };
  if (!hasOwn(now, c.field)) return { element: withField(now, c.field, stateOf(was, flow)) };
  if (!deepEqual(now[c.field], stateOf(was, flow)) && may?.(flow.name, keyOf(now, c.key), now[c.field]) !== true) {
    return { problem: `the ${c.field} of an element belongs to the flow ${flow.name} and only its transitions change it` };
  }
  return { element: now };
}

/** An added element: its field is absent (and becomes `initial`) or `initial`. */
function addedElement(flow: FlowModel, now: unknown, may: MayWrite | undefined): { element: unknown } | { problem: string } {
  const c = flow.collection!;
  if (!isObject(now)) return { element: now };
  if (!hasOwn(now, c.field)) return { element: withField(now, c.field, flow.initial) };
  if (now[c.field] !== flow.initial && may?.(flow.name, keyOf(now, c.key), now[c.field]) !== true) {
    return { problem: `an element added to the collection of the flow ${flow.name} starts in ${flow.initial}` };
  }
  return { element: now };
}

function withField(el: Record<string, unknown>, field: string, value: unknown): Record<string, unknown> {
  if (!Object.isFrozen(el)) {
    define(el, field, value);
    return el;
  }
  const copy: Record<string, unknown> = {};
  for (const k of Object.keys(el)) define(copy, k, el[k]);
  define(copy, field, value);
  return copy;
}

/**
 * Compares a whole list before and after a write, element by element by key,
 * in order and with multiplicity: the n-th element with a key is an existing
 * element when the list before held at least n with that key, and every
 * other element is added. Returns the list with fields filled, the keys of
 * the added elements, or the problem.
 */
export function compareByKey(flow: FlowModel, oldList: unknown, newList: unknown[], may: MayWrite | undefined, cost: WriteCost): { list: unknown[]; added: string[] } | { problem: string } {
  const c = flow.collection!;
  const old = new Map<string, Record<string, unknown>[]>();
  if (Array.isArray(oldList)) {
    cost.add(oldList.length);
    for (const el of oldList) {
      if (!isObject(el)) continue;
      const k = keyOf(el, c.key);
      const list = old.get(k);
      if (list === undefined) old.set(k, [el]);
      else list.push(el);
    }
  }
  cost.add(newList.length);
  const seen = new Map<string, number>();
  const added: string[] = [];
  let out: unknown[] | undefined;
  for (let i = 0; i < newList.length; i++) {
    const el = newList[i];
    if (!isObject(el)) continue;
    const k = keyOf(el, c.key);
    const n = seen.get(k) ?? 0;
    seen.set(k, n + 1);
    const was = old.get(k)?.[n];
    const r = was !== undefined ? sameElement(flow, was, el, may) : addedElement(flow, el, may);
    if ('problem' in r) return r;
    if (was === undefined) added.push(k);
    if (r.element !== el) {
      out ??= [...newList];
      out[i] = r.element;
    }
  }
  return { list: out ?? newList, added };
}

/** The keys of the elements each write treated as added, per flow: their bookkeeping starts again. */
export type AddedKeys = Map<string, Set<string>>;

/**
 * The state field of a collection flow belongs to the flow (core section
 * 10). Checks a write of an entry against every flow over it, comparing only
 * what the write touched: the element at the place when the write goes into
 * one element (whose key may not change), the elements a `patch` with
 * `where` merged into or an `append` added, or, for a write of the list or
 * above it, the whole list by key. Fills the field of added elements with
 * `initial`. Returns the root to keep (the same object, possibly with
 * fields filled) or the problem.
 */
export function checkFlows(node: AppNode, entry: string, before: unknown, rest: readonly ResolvedSegment[], applied: Applied, op: WriteOp, may: MayWrite | undefined, cost: WriteCost, added: AddedKeys): { problem: string } | undefined {
  for (const flow of flowsOver(node, entry)) {
    const cp = flow.collection!.path;
    // Where the write is, relative to the collection: into an element, at the list, above it, or beside it.
    let prefix = 0;
    while (prefix < cp.length && prefix < rest.length && rest[prefix] === cp[prefix]) prefix++;
    if (prefix < cp.length && prefix < rest.length) continue;
    const listBefore = cp.length === 0 ? before : getAt(before, cp);
    if (rest.length > cp.length) {
      // Into one element, whose identity is known: its key may not change.
      const index = applied.at[cp.length];
      if (typeof index !== 'number') continue;
      const list = getConcrete(applied.root, applied.at.slice(0, cp.length)) as unknown[];
      cost.add(1);
      const r = sameElement(flow, (listBefore as unknown[])[index], list[index], may);
      if ('problem' in r) return r;
      if (r.element !== list[index]) list[index] = r.element;
      continue;
    }
    const listAfter = cp.length === 0 ? applied.root : getAt(applied.root, cp);
    if (!Array.isArray(listAfter)) continue;
    if (rest.length === cp.length && (op.kind === 'append' || op.kind === 'mergeWhere' || op.kind === 'remove')) {
      // At the list: positions are kept, so the touched elements are compared where they are.
      for (const i of applied.changed) {
        cost.add(1);
        const r = op.kind === 'append' ? addedElement(flow, listAfter[i], may) : sameElement(flow, (listBefore as unknown[])[i], listAfter[i], may);
        if ('problem' in r) return r;
        if (op.kind === 'append') remember(added, flow.name, keyOf(listAfter[i] as Record<string, unknown>, flow.collection!.key));
        if (r.element !== listAfter[i]) listAfter[i] = r.element;
      }
      continue;
    }
    // At or above the list: removes and adds, matched by key.
    const r = compareByKey(flow, listBefore, listAfter, may, cost);
    if ('problem' in r) return r;
    for (const k of r.added) remember(added, flow.name, k);
    if (r.list !== listAfter) {
      if (cp.length === 0 || rest.length === cp.length) {
        if (cp.length === 0) applied.root = r.list;
        else replaceAt(applied, cp, r.list);
        if (rest.length === cp.length) applied.after = r.list;
      } else replaceAt(applied, cp, r.list);
    }
  }
  return undefined;
}

function remember(added: AddedKeys, flow: string, key: string): void {
  let set = added.get(flow);
  if (set === undefined) {
    set = new Set();
    added.set(flow, set);
  }
  set.add(key);
}

/** Puts a filled list back at its names below the root, copying the maps on the way. */
function replaceAt(applied: Applied, cp: readonly string[], list: unknown[]): void {
  applied.root = setPath(applied.root, cp, list);
  // The maps on the way are new now: the place is still found by its keys.
}

const UNCOUNTED: WriteCost = { add: () => {} };

/**
 * Checks a new value of a whole entry against the flows over it, as a write
 * of the whole list is checked (removes and adds matched by key). Used for
 * a part's driven input and a value another host saved. Returns the value
 * with fields filled and the keys added, or the problem.
 */
export function flowFieldsWhole(node: AppNode, entry: string, before: unknown, after: unknown, may?: MayWrite): { value: unknown; added: AddedKeys } | { problem: string } {
  const applied: Applied = { root: after, at: [], created: undefined, before, after, changed: [] };
  const added: AddedKeys = new Map();
  const r = checkFlows(node, entry, before, [], applied, { kind: 'set', value: after }, may, UNCOUNTED, added);
  return r ?? { value: applied.root, added };
}
