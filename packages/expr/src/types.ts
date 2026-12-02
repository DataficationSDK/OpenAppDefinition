/**
 * Static types, as "Static types" in expressions.md defines them: the type
 * model, types from type references, union, inference, the signature of
 * every function and macro, what is reported, and compatibility.
 *
 * Map types are lazy: the members of a map type built from a schema, a
 * union or `merge` are computed only when they are read, so a named type
 * that refers to itself is expanded only as far as an expression reads it.
 * Static types play no part in evaluation.
 */
import type { Expr, IndexExpr, MacroExpr, MemberExpr } from './ast.ts';
import { ExprSyntaxError } from './errors.ts';
import { parse } from './parser.ts';
import type { PathSegment } from './paths.ts';
import { compareStrings, isMap } from './values.ts';

// The type model

export type KnownKind = 'boolean' | 'number' | 'string' | 'list' | 'map';

export interface SimpleType {
  readonly kind: 'any' | 'null' | 'boolean' | 'number' | 'string';
}

export interface ListType {
  readonly kind: 'list';
  /** The type of every element. */
  readonly element: StaticType;
}

export interface MapType {
  readonly kind: 'map';
  /** A closed map has no members other than the ones it names. */
  readonly closed: boolean;
  /** The type of members an open map does not name; `any` for a closed map. */
  readonly rest: StaticType;
  /** The names of the named members, in a stable order. */
  names(): readonly string[];
  /** The type of a named member, or `undefined` when the map does not name it. */
  member(name: string): StaticType | undefined;
}

export type StaticType = SimpleType | ListType | MapType;

export const ANY: SimpleType = Object.freeze({ kind: 'any' });
export const NULL: SimpleType = Object.freeze({ kind: 'null' });
export const BOOLEAN: SimpleType = Object.freeze({ kind: 'boolean' });
export const NUMBER: SimpleType = Object.freeze({ kind: 'number' });
export const STRING: SimpleType = Object.freeze({ kind: 'string' });

type Lazy<T> = T | (() => T);

function force<T>(v: Lazy<T>): T {
  return typeof v === 'function' ? (v as () => T)() : v;
}

class LazyList implements ListType {
  readonly kind = 'list' as const;
  private value: StaticType | undefined;
  private readonly make: Lazy<StaticType>;

  constructor(make: Lazy<StaticType>) {
    this.make = make;
  }

  get element(): StaticType {
    if (this.value === undefined) {
      this.value = ANY;
      this.value = force(this.make);
    }
    return this.value;
  }
}

class LazyMap implements MapType {
  readonly kind = 'map' as const;
  readonly closed: boolean;
  private nameList: readonly string[] | undefined;
  private nameSet: ReadonlySet<string> | undefined;
  private readonly makeNames: Lazy<readonly string[]>;
  private readonly makeMember: (name: string) => StaticType | undefined;
  private readonly members = new Map<string, StaticType | undefined>();
  private restValue: StaticType | undefined;
  private readonly makeRest: Lazy<StaticType>;

  constructor(closed: boolean, names: Lazy<readonly string[]>, member: (name: string) => StaticType | undefined, rest: Lazy<StaticType>) {
    this.closed = closed;
    this.makeNames = names;
    this.makeMember = member;
    this.makeRest = closed ? ANY : rest;
  }

  get rest(): StaticType {
    if (this.restValue === undefined) {
      this.restValue = ANY;
      this.restValue = force(this.makeRest);
    }
    return this.restValue;
  }

  names(): readonly string[] {
    if (this.nameList === undefined) this.nameList = force(this.makeNames);
    return this.nameList;
  }

  member(name: string): StaticType | undefined {
    if (this.members.has(name)) return this.members.get(name);
    if (this.nameSet === undefined) this.nameSet = new Set(this.names());
    if (!this.nameSet.has(name)) return undefined;
    // A member read while it is being computed (a type that is its own member) is `any`.
    this.members.set(name, ANY);
    const t = this.makeMember(name);
    this.members.set(name, t);
    return t;
  }
}

/** `list<T>`. The element may be given lazily. */
export function listOf(element: Lazy<StaticType>): ListType {
  return new LazyList(element);
}

/**
 * A map type with the given named members (each may be given lazily). It is
 * closed unless `rest` is given, in which case it is open with that rest type.
 */
export function mapOf(members: Readonly<Record<string, Lazy<StaticType>>> | ReadonlyMap<string, Lazy<StaticType>>, rest?: StaticType): MapType {
  const entries = members instanceof Map ? members : new Map(Object.entries(members as Record<string, Lazy<StaticType>>));
  const names = [...entries.keys()];
  return new LazyMap(rest === undefined, names, (n) => {
    const m = entries.get(n);
    return m === undefined ? undefined : force(m);
  }, rest ?? ANY);
}

/** `map<T>`: the open map type with no named members and rest type `T`. */
export function mapOfRest(rest: StaticType): MapType {
  return new LazyMap(false, [], () => undefined, rest);
}

/** A type is known when it is neither `any` nor `null`. */
export function isKnown(t: StaticType): boolean {
  return t.kind !== 'any' && t.kind !== 'null';
}

// Union

/** The union of two types ("Union" in expressions.md). */
export function union(a: StaticType, b: StaticType): StaticType {
  return unionAll([a, b]);
}

/** The union of several types, taken from left to right; `null` for none. */
export function unionAll(types: readonly StaticType[]): StaticType {
  const parts: StaticType[] = [];
  for (const t of types) {
    if (t.kind === 'any') return ANY;
    if (t.kind !== 'null' && !parts.includes(t)) parts.push(t);
  }
  if (parts.length === 0) return NULL;
  const first = parts[0] as StaticType;
  if (parts.length === 1) return first;
  if (!parts.every((p) => p.kind === first.kind)) return ANY;
  if (first.kind !== 'list' && first.kind !== 'map') return first;
  // The same parts give the same union object, so that reading a member of a
  // union of types that refer to themselves comes back to a union already
  // built, and comparisons of such types see the pairs they have compared.
  parts.sort((a, b) => typeId(a) - typeId(b));
  let node = unionMemo;
  for (const p of parts) {
    let next = node.next.get(p);
    if (!next) {
      next = { next: new WeakMap() };
      node.next.set(p, next);
    }
    node = next;
  }
  if (!node.value) node.value = buildUnion(parts);
  return node.value;
}

interface UnionMemo {
  next: WeakMap<StaticType, UnionMemo>;
  value?: StaticType;
}

const unionMemo: UnionMemo = { next: new WeakMap() };
const typeIds = new WeakMap<StaticType, number>();
let lastTypeId = 0;

function typeId(t: StaticType): number {
  let id = typeIds.get(t);
  if (id === undefined) {
    id = ++lastTypeId;
    typeIds.set(t, id);
  }
  return id;
}

/** The union of two or more distinct lists or maps, already sorted. */
function buildUnion(parts: StaticType[]): StaticType {
  if ((parts[0] as StaticType).kind === 'list') return listOf(() => unionAll(parts.map((p) => (p as ListType).element)));
  const maps = parts as MapType[];
  const closed = maps.every((m) => m.closed);
  return new LazyMap(
    closed,
    () => {
      const seen = new Set<string>();
      const out: string[] = [];
      for (const m of maps) for (const n of m.names()) if (!seen.has(n)) {
        seen.add(n);
        out.push(n);
      }
      return out;
    },
    (n) => {
      const ts: StaticType[] = [];
      for (const m of maps) {
        const t = m.member(n);
        if (t !== undefined) ts.push(t);
        else if (!m.closed) ts.push(m.rest);
      }
      return unionAll(ts);
    },
    () => unionAll(maps.filter((m) => !m.closed).map((m) => m.rest)),
  );
}

// Types from type references

/**
 * Resolves a type name, `alias:TypeName`, or the value of a `$ref` (such as
 * `#/types/Name`) to its type reference: a JSON Schema object or a string
 * shorthand. Returns `undefined` when it does not resolve.
 */
export type TypeResolver = (ref: string) => unknown;

const PRIMITIVES: Readonly<Record<string, StaticType>> = {
  string: STRING,
  date: STRING,
  datetime: STRING,
  duration: STRING,
  number: NUMBER,
  integer: NUMBER,
  boolean: BOOLEAN,
  any: ANY,
};

const SCHEMA_TYPES: Readonly<Record<string, StaticType>> = {
  string: STRING,
  number: NUMBER,
  integer: NUMBER,
  boolean: BOOLEAN,
  null: NULL,
};

const hasOwn = Object.prototype.hasOwnProperty;

/**
 * Builds static types from type references. Types built by one context keep
 * their identity: the same schema or name gives the same type object, which
 * lets compatibility checks of types that refer to themselves end early.
 */
export interface TypeContext {
  /** The static type of a type reference ("Types from type references"). */
  fromRef(ref: unknown): StaticType;
  /** The closed map type of a field map: a member for each field, typed by its `type`. */
  fieldMap(fields: unknown): MapType;
}

export function createTypeContext(resolve?: TypeResolver): TypeContext {
  const byName = new Map<string, StaticType>();
  const bySchema = new WeakMap<object, StaticType>();
  const resolving = new Set<string>();

  const named = (name: string): StaticType => {
    const hit = byName.get(name);
    if (hit) return hit;
    if (resolving.has(name)) return ANY;
    let target: unknown;
    try {
      target = resolve?.(name);
    } catch {
      target = undefined;
    }
    if (target === undefined || target === null) return ANY;
    resolving.add(name);
    let t: StaticType;
    try {
      t = fromRef(target);
    } finally {
      resolving.delete(name);
    }
    byName.set(name, t);
    return t;
  };

  const shorthand = (ref: string): StaticType => {
    let s = ref;
    if (s.endsWith('?')) s = s.slice(0, -1);
    if (s.endsWith('[]')) {
      const inner = s.slice(0, -2);
      return listOf(() => shorthandBase(inner));
    }
    return shorthandBase(s);
  };

  const shorthandBase = (s: string): StaticType => {
    if (hasOwn.call(PRIMITIVES, s)) return PRIMITIVES[s] as StaticType;
    if (s === '' || s.endsWith('?') || s.endsWith('[]')) return ANY;
    return named(s);
  };

  const schemaType = (schema: Record<string, unknown>): StaticType => {
    const hit = bySchema.get(schema);
    if (hit) return hit;
    const t = schemaTypeUncached(schema, schema['type']);
    bySchema.set(schema, t);
    return t;
  };

  const schemaTypeUncached = (schema: Record<string, unknown>, type: unknown): StaticType => {
    const ref = schema['$ref'];
    if (typeof ref === 'string') return named(ref);
    if (type === 'object') {
      const props = isMap(schema['properties']) ? (schema['properties'] as Record<string, unknown>) : {};
      const additional = schema['additionalProperties'];
      const closed = additional === false;
      return new LazyMap(
        closed,
        Object.keys(props),
        (n) => (hasOwn.call(props, n) ? fromRef(props[n]) : undefined),
        () => (isMap(additional) ? fromRef(additional) : ANY),
      );
    }
    if (type === 'array') {
      const items = schema['items'];
      return listOf(isMap(items) ? () => fromRef(items) : ANY);
    }
    if (typeof type === 'string' && hasOwn.call(SCHEMA_TYPES, type)) return SCHEMA_TYPES[type] as StaticType;
    if (Array.isArray(type)) {
      const rest = type.filter((x) => x !== 'null');
      if (rest.length === 1 && typeof rest[0] === 'string') return schemaTypeUncached(schema, rest[0]);
      return ANY;
    }
    if (Array.isArray(schema['enum'])) {
      const values = schema['enum'] as unknown[];
      return values.length === 0 ? ANY : unionAll(values.map(jsonType));
    }
    if (hasOwn.call(schema, 'const')) return jsonType(schema['const']);
    if (Array.isArray(schema['oneOf'])) {
      const members = schema['oneOf'] as unknown[];
      return members.length === 0 ? ANY : unionAll(members.map((m) => fromRef(m)));
    }
    return ANY;
  };

  const fromRef = (ref: unknown): StaticType => {
    if (typeof ref === 'string') return shorthand(ref);
    if (isMap(ref)) return schemaType(ref);
    return ANY;
  };

  const fieldMap = (fields: unknown): MapType => {
    const f = isMap(fields) ? (fields as Record<string, unknown>) : {};
    return new LazyMap(true, Object.keys(f), (n) => {
      const field = f[n];
      return isMap(field) ? fromRef((field as Record<string, unknown>)['type']) : ANY;
    }, ANY);
  };

  return { fromRef, fieldMap };
}

/** The static type of a type reference, with a fresh context. */
export function typeFromRef(ref: unknown, resolve?: TypeResolver): StaticType {
  return createTypeContext(resolve).fromRef(ref);
}

/** The static type of a JSON value: scalars by kind, arrays as lists of the union of their elements, objects as closed maps. */
export function jsonType(value: unknown): StaticType {
  if (value === null) return NULL;
  switch (typeof value) {
    case 'boolean':
      return BOOLEAN;
    case 'number':
      return NUMBER;
    case 'string':
      return STRING;
    default:
      break;
  }
  if (Array.isArray(value)) return value.length === 0 ? listOf(ANY) : listOf(unionAll(value.map(jsonType)));
  if (isMap(value)) {
    const o = value as Record<string, unknown>;
    return new LazyMap(true, Object.keys(o).filter((k) => o[k] !== undefined), (n) => jsonType(o[n]), ANY);
  }
  return ANY;
}

// Comparing types

const MAX_COMPARE_DEPTH = 64;
/** Pairs one comparison may examine; past it, the rest is taken as compatible, since only certain faults are reported. */
const MAX_COMPARE_PAIRS = 100_000;

/** A set of pairs of types. */
class PairSet {
  private readonly map = new Map<StaticType, Set<StaticType>>();

  has(a: StaticType, b: StaticType): boolean {
    return this.map.get(a)?.has(b) === true;
  }

  add(a: StaticType, b: StaticType): void {
    let set = this.map.get(a);
    if (!set) {
      set = new Set();
      this.map.set(a, set);
    }
    set.add(b);
  }

  delete(a: StaticType, b: StaticType): void {
    this.map.get(a)?.delete(b);
  }
}

/**
 * True unless `value` is incompatible with `declared` ("Compatible types" in
 * expressions.md). A pair already being compared is taken as compatible, so
 * every comparison ends.
 */
export function isCompatible(value: StaticType, declared: StaticType): boolean {
  const active = new PairSet();
  const proven = new PairSet();
  let visits = 0;
  const go = (v: StaticType, d: StaticType, depth: number): boolean => {
    if (!isKnown(v) || !isKnown(d)) return true;
    if (v.kind !== d.kind) return false;
    if (v === d || depth > MAX_COMPARE_DEPTH || ++visits > MAX_COMPARE_PAIRS) return true;
    if (active.has(v, d) || proven.has(v, d)) return true;
    active.add(v, d);
    let ok = false;
    try {
      ok = check(v, d, depth);
      return ok;
    } finally {
      active.delete(v, d);
      if (ok) proven.add(v, d);
    }
  };
  const check = (v: StaticType, d: StaticType, depth: number): boolean => {
    if (v.kind === 'list') return go(v.element, (d as ListType).element, depth + 1);
    if (v.kind === 'map') {
      const dm = d as MapType;
      for (const n of v.names()) {
        const vt = v.member(n) as StaticType;
        const dt = dm.member(n);
        if (dt !== undefined) {
          if (!go(vt, dt, depth + 1)) return false;
        } else if (dm.closed) {
          return false;
        } else if (!go(vt, dm.rest, depth + 1)) {
          return false;
        }
      }
    }
    return true;
  };
  return go(value, declared, 0);
}

/** Structural equality of static types: same kinds, same members, same closedness and rest types. */
export function sameType(a: StaticType, b: StaticType): boolean {
  const active = new PairSet();
  const proven = new PairSet();
  let visits = 0;
  const go = (x: StaticType, y: StaticType, depth: number): boolean => {
    if (x === y || depth > MAX_COMPARE_DEPTH || ++visits > MAX_COMPARE_PAIRS) return true;
    if (x.kind !== y.kind) return false;
    if (x.kind !== 'list' && x.kind !== 'map') return true;
    if (active.has(x, y) || proven.has(x, y)) return true;
    active.add(x, y);
    let ok = false;
    try {
      ok = check(x, y, depth);
      return ok;
    } finally {
      active.delete(x, y);
      if (ok) proven.add(x, y);
    }
  };
  const check = (x: StaticType, y: StaticType, depth: number): boolean => {
    if (x.kind === 'list') return go(x.element, (y as ListType).element, depth + 1);
    const xm = x as MapType;
    const ym = y as MapType;
    if (xm.closed !== ym.closed) return false;
    const xn = [...xm.names()].sort(compareStrings);
    const yn = [...ym.names()].sort(compareStrings);
    if (xn.length !== yn.length || xn.some((n, i) => n !== yn[i])) return false;
    for (const n of xn) if (!go(xm.member(n) as StaticType, ym.member(n) as StaticType, depth + 1)) return false;
    return xm.closed || go(xm.rest, ym.rest, depth + 1);
  };
  return go(a, b, 0);
}

/** A short description of a type for messages, such as `list<number>` or `{amount: number, memo: string}`. */
export function describeType(t: StaticType, depth = 2): string {
  switch (t.kind) {
    case 'list':
      return depth <= 0 ? 'list<...>' : `list<${describeType(t.element, depth - 1)}>`;
    case 'map': {
      const names = t.names();
      if (depth <= 0) return t.closed ? '{...}' : 'map<...>';
      if (names.length === 0) return t.closed ? '{}' : `map<${describeType(t.rest, depth - 1)}>`;
      const shown = names.slice(0, 8).map((n) => `${n}: ${describeType(t.member(n) as StaticType, depth - 1)}`);
      if (names.length > 8) shown.push('...');
      if (!t.closed) shown.push(`...: ${describeType(t.rest, depth - 1)}`);
      return `{${shown.join(', ')}}`;
    }
    default:
      return t.kind;
  }
}

function article(t: StaticType): string {
  switch (t.kind) {
    case 'list':
      return `a list (${describeType(t, 1)})`;
    case 'map':
      return `a map (${describeType(t, 1)})`;
    case 'any':
      return 'a value of any type';
    default:
      return `a ${t.kind}`;
  }
}

// Checking expressions

export type TypeProblemCode = 'expression.unknownMember' | 'expression.typeMismatch' | 'write.notList';

export interface TypeProblem {
  code: TypeProblemCode;
  /** Offset of the operation in the expression source (UTF-16 code units). */
  pos: number;
  message: string;
  /** For `expression.unknownMember`: the member that was named. */
  member?: string;
  /**
   * For `expression.unknownMember`: the root-anchored static path of the
   * map that does not name `member`, when it is a chain of member accesses
   * from a root or local name (such as `['state']` for `state.n`), so a
   * validator can report a more specific diagnostic.
   */
  path?: string[];
  /** For problems found in a path: the index of the path segment concerned. */
  segment?: number;
  /** For problems found in a dynamic value: the JSON Pointer of the expression. */
  pointer?: string;
}

/** The static types of the root and local names in scope; names not given have type `any`. */
export type TypeScope =
  | ReadonlyMap<string, StaticType>
  | Readonly<Record<string, StaticType>>
  | ((name: string) => StaticType | undefined);

export interface TypeResult {
  type: StaticType;
  problems: TypeProblem[];
}

function scopeLookup(scope: TypeScope | undefined): (name: string) => StaticType | undefined {
  if (scope === undefined) return () => undefined;
  if (typeof scope === 'function') return scope;
  if (scope instanceof Map) return (n) => scope.get(n);
  const rec = scope as Readonly<Record<string, StaticType>>;
  return (n) => (hasOwn.call(rec, n) ? rec[n] : undefined);
}

interface Bound {
  name: string;
  type: StaticType;
  parent: Bound | null;
}

function lookupBound(b: Bound | null, name: string): StaticType | undefined {
  for (let x = b; x; x = x.parent) if (x.name === name) return x.type;
  return undefined;
}

type ParamSpec = string;

interface Signature {
  params: ParamSpec[];
  min: number;
  /** The result when it does not depend on the arguments. */
  fixed?: StaticType;
  /** The result computed from the argument types, when it depends on them. */
  result?: (args: StaticType[]) => StaticType;
  /** Extra checks; returns a message when the call is certain to fail. */
  check?: (args: StaticType[]) => string | undefined;
  /** Variadic forms are checked by `check` alone. */
  variadic?: boolean;
}

function kindsOf(spec: ParamSpec): { kinds: string[] | null; element: string | null } {
  const s = spec.replace(/\?$/, '');
  if (s === 'any') return { kinds: null, element: null };
  const m = /^list<(\w+)>$/.exec(s);
  if (m) return { kinds: ['list'], element: m[1] === 'any' ? null : (m[1] as string) };
  return { kinds: s.split('|'), element: null };
}

/** Whether a parameter accepts an argument type; types that are not known are accepted. */
function accepts(spec: ParamSpec, t: StaticType): boolean {
  if (!isKnown(t)) return true;
  const { kinds, element } = kindsOf(spec);
  if (kinds && !kinds.includes(t.kind)) return false;
  if (element && t.kind === 'list') {
    const e = t.element;
    if (isKnown(e) && e.kind !== element) return false;
  }
  return true;
}

function elementOf(t: StaticType): StaticType {
  return t.kind === 'list' ? t.element : ANY;
}

function valuesType(m: MapType): StaticType {
  const ts = m.names().map((n) => m.member(n) as StaticType);
  if (!m.closed) ts.push(m.rest);
  return ts.length === 0 ? ANY : unionAll(ts);
}

function mergeType(a: StaticType, b: StaticType): StaticType {
  if (a.kind !== 'map' || b.kind !== 'map') return mapOfRest(ANY);
  const closed = a.closed && b.closed;
  return new LazyMap(
    closed,
    () => {
      const seen = new Set<string>();
      const out: string[] = [];
      for (const n of [...a.names(), ...b.names()]) if (!seen.has(n)) {
        seen.add(n);
        out.push(n);
      }
      return out;
    },
    (n) => {
      const inB = b.member(n);
      if (inB !== undefined) return inB;
      const inA = a.member(n);
      if (inA === undefined) return undefined;
      return b.closed ? inA : union(inA, b.rest);
    },
    () => unionAll([a, b].filter((m) => !m.closed).map((m) => m.rest)),
  );
}

function comparableKind(t: StaticType): 'number' | 'string' | 'other' | 'unknown' {
  if (!isKnown(t)) return 'unknown';
  return t.kind === 'number' || t.kind === 'string' ? t.kind : 'other';
}

function variadicNumbers(args: StaticType[]): string | undefined {
  if (args.length === 1) {
    const t = args[0] as StaticType;
    if (t.kind === 'list') {
      const e = t.element;
      return isKnown(e) && e.kind !== 'number' ? `needs a list of numbers, got ${article(t)}` : undefined;
    }
    return isKnown(t) && t.kind !== 'number' ? `needs a list of numbers or numbers, got ${article(t)}` : undefined;
  }
  for (const t of args) if (isKnown(t) && t.kind !== 'number') return `needs numbers, got ${article(t)}`;
  return undefined;
}

function extremeCheck(args: StaticType[]): string | undefined {
  if (args.length === 1) {
    const t = args[0] as StaticType;
    const k = comparableKind(t.kind === 'list' ? t.element : t);
    if (k === 'other') return `needs numbers or strings, got ${article(t)}`;
    return undefined;
  }
  let seen: string | undefined;
  for (const t of args) {
    const k = comparableKind(t);
    if (k === 'unknown') continue;
    if (k === 'other') return `needs numbers or strings, got ${article(t)}`;
    if (seen !== undefined && seen !== k) return 'needs all numbers or all strings';
    seen = k;
  }
  return undefined;
}

function extremeResult(args: StaticType[]): StaticType {
  if (args.length === 1) {
    const t = args[0] as StaticType;
    if (t.kind === 'list') return t.element;
    return isKnown(t) ? t : ANY;
  }
  const first = args[0] as StaticType;
  if (!args.every((t) => isKnown(t) && t.kind === first.kind)) return ANY;
  return first;
}

function searchCheck(args: StaticType[]): string | undefined {
  const [x, y] = args as [StaticType, StaticType];
  if (isKnown(x) && x.kind !== 'list' && x.kind !== 'string') return `needs a list or a string, got ${article(x)}`;
  if (x.kind === 'string' && isKnown(y) && y.kind !== 'string') return `needs a string to search for in a string, got ${article(y)}`;
  return undefined;
}

/** Each value given to `t` is a string, a number, a boolean (for a blank that chooses a form) or null. */
function textValuesCheck(args: StaticType[]): string | undefined {
  const values = args[1];
  if (values === undefined || values.kind !== 'map') return undefined;
  const types: [string, StaticType][] = values.names().map((n) => [n, values.member(n) as StaticType]);
  if (!values.closed) types.push(['any other member', values.rest]);
  for (const [name, t] of types) {
    if (t.kind === 'list' || t.kind === 'map') return `takes a string, a number, a boolean or null for ${name}, got ${article(t)}`;
  }
  return undefined;
}

const ENTRY = (v: StaticType): MapType => mapOf({ key: STRING, value: v });

const SIGNATURES: ReadonlyMap<string, Signature> = new Map<string, Signature>([
  ['size', { params: ['string|list|map'], min: 1, fixed: NUMBER }],
  ['sum', { params: [], min: 1, variadic: true, fixed: NUMBER, check: variadicNumbers }],
  ['avg', { params: [], min: 1, variadic: true, fixed: NUMBER, check: variadicNumbers }],
  ['min', { params: [], min: 1, variadic: true, check: extremeCheck, result: extremeResult }],
  ['max', { params: [], min: 1, variadic: true, check: extremeCheck, result: extremeResult }],
  ['keys', { params: ['map'], min: 1, fixed: listOf(STRING) }],
  ['values', { params: ['map'], min: 1, result: ([m]) => listOf(m?.kind === 'map' ? () => valuesType(m) : ANY) }],
  ['entries', { params: ['map'], min: 1, result: ([m]) => listOf(ENTRY(m?.kind === 'map' ? valuesType(m) : ANY)) }],
  ['merge', { params: ['map', 'map'], min: 2, result: ([a, b]) => mergeType(a ?? ANY, b ?? ANY) }],
  ['compact', { params: ['map'], min: 1, result: ([m]) => (m?.kind === 'map' ? m : mapOfRest(ANY)) }],
  ['reverse', { params: ['list|string'], min: 1, result: ([x]) => (x && (x.kind === 'list' || x.kind === 'string') ? x : ANY) }],
  ['slice', { params: ['list|string', 'number', 'number?'], min: 2, result: ([x]) => (x && (x.kind === 'list' || x.kind === 'string') ? x : ANY) }],
  ['first', { params: ['list'], min: 1, result: ([l]) => elementOf(l ?? ANY) }],
  ['last', { params: ['list'], min: 1, result: ([l]) => elementOf(l ?? ANY) }],
  [
    'flatten',
    {
      params: ['list'],
      min: 1,
      result: ([l]) => {
        const e = elementOf(l ?? ANY);
        if (e.kind === 'list') return listOf(() => e.element);
        return isKnown(e) ? listOf(e) : listOf(ANY);
      },
    },
  ],
  ['distinct', { params: ['list'], min: 1, result: ([l]) => (l?.kind === 'list' ? l : listOf(ANY)) }],
  ['enumerate', { params: ['list'], min: 1, result: ([l]) => listOf(mapOf({ index: NUMBER, value: elementOf(l ?? ANY) })) }],
  ['range', { params: ['number'], min: 1, fixed: listOf(NUMBER) }],
  ['contains', { params: ['list|string', 'any'], min: 2, fixed: BOOLEAN, check: searchCheck }],
  ['indexOf', { params: ['list|string', 'any'], min: 2, fixed: NUMBER, check: searchCheck }],
  ['abs', { params: ['number'], min: 1, fixed: NUMBER }],
  ['floor', { params: ['number'], min: 1, fixed: NUMBER }],
  ['ceil', { params: ['number'], min: 1, fixed: NUMBER }],
  ['round', { params: ['number', 'number?'], min: 1, fixed: NUMBER }],
  ['int', { params: ['number|string'], min: 1, fixed: NUMBER }],
  ['number', { params: ['number|string'], min: 1, fixed: NUMBER }],
  ['string', { params: ['any'], min: 1, fixed: STRING }],
  ['bool', { params: ['boolean|string'], min: 1, fixed: BOOLEAN }],
  ['type', { params: ['any'], min: 1, fixed: STRING }],
  ['startsWith', { params: ['string', 'string'], min: 2, fixed: BOOLEAN }],
  ['endsWith', { params: ['string', 'string'], min: 2, fixed: BOOLEAN }],
  ['lower', { params: ['string'], min: 1, fixed: STRING }],
  ['upper', { params: ['string'], min: 1, fixed: STRING }],
  ['trim', { params: ['string'], min: 1, fixed: STRING }],
  ['split', { params: ['string', 'string'], min: 2, fixed: listOf(STRING) }],
  ['join', { params: ['list<string>', 'string?'], min: 1, fixed: STRING }],
  ['replace', { params: ['string', 'string', 'string'], min: 3, fixed: STRING }],
  ['substring', { params: ['string', 'number', 'number?'], min: 2, fixed: STRING }],
  ['padStart', { params: ['string', 'number', 'string?'], min: 2, fixed: STRING }],
  ['padEnd', { params: ['string', 'number', 'string?'], min: 2, fixed: STRING }],
  ['matches', { params: ['string', 'string'], min: 2, fixed: BOOLEAN }],
  ['addDays', { params: ['string', 'number'], min: 2, fixed: STRING }],
  ['addMonths', { params: ['string', 'number'], min: 2, fixed: STRING }],
  ['addDuration', { params: ['string', 'string'], min: 2, fixed: STRING }],
  ['daysBetween', { params: ['string', 'string'], min: 2, fixed: NUMBER }],
  ['durationBetween', { params: ['string', 'string'], min: 2, fixed: NUMBER }],
  ['datePart', { params: ['string', 'string'], min: 2, fixed: NUMBER }],
  ['startOf', { params: ['string', 'string'], min: 2, fixed: STRING }],
  ['toDate', { params: ['string'], min: 1, fixed: STRING }],
  ['seconds', { params: ['string'], min: 1, fixed: NUMBER }],
  ['atTime', { params: ['string', 'string', 'string?'], min: 2, fixed: STRING }],
  ['dateIn', { params: ['string', 'string?'], min: 1, fixed: STRING }],
  ['formatNumber', { params: ['number', 'map?'], min: 1, fixed: STRING }],
  ['formatDate', { params: ['string', 'string?'], min: 1, fixed: STRING }],
  ['relativeTime', { params: ['string'], min: 1, fixed: STRING }],
  ['plural', { params: ['number', 'map'], min: 2, fixed: STRING }],
  ['random', { params: [], min: 0, fixed: NUMBER }],
  ['uuid', { params: [], min: 0, fixed: STRING }],
  ['can', { params: ['string', 'map?'], min: 1, fixed: BOOLEAN }],
  ['canSend', { params: ['string', 'string', 'any?'], min: 2, fixed: BOOLEAN }],
  ['t', { params: ['string', 'map?'], min: 1, fixed: STRING, check: textValuesCheck }],
]);

/** Names of the functions that have a signature. */
export const TYPED_FUNCTION_NAMES: readonly string[] = [...SIGNATURES.keys()];

const PREDICATE_MACROS = new Set(['filter', 'all', 'exists', 'find', 'count']);
const ORDER_KEY_MACROS = new Set(['sortBy', 'minBy', 'maxBy']);
const STRING_KEY_MACROS = new Set(['groupBy', 'indexBy']);

/** A global function call as the checker typed it, given to `TypeCheckOptions.onCall`. */
export interface TypedCall {
  /** The function's name. */
  name: string;
  /** The argument expressions. */
  args: readonly Expr[];
  /** The type inferred for each argument, as the checks of the call used it. */
  types: readonly StaticType[];
  /** Offset of the call in its expression's source (UTF-16 code units). */
  pos: number;
  /** For a call inside a dynamic value (`checkValue`): the JSON Pointer of its expression. */
  pointer?: string;
  /** For a call inside a path selector (`checkPath`): the index of the path segment. */
  segment?: number;
}

export interface TypeCheckOptions {
  /**
   * Called once for each call of a global function, after its arguments have been typed in the scope where the call stands (list-macro and `let` variables bound).
   *
   * Every call written `f(...)` counts, `can` and `canSend` included, and
   * also a call of an unknown function; method calls `x.f(...)`, list
   * macros and `has`, `default` and `let` do not. Within one expression the
   * calls come in source order (by position), after the whole expression is
   * typed. The object given is a `TypedCall`: inside a dynamic value it also
   * has `pointer`, and inside a path selector `segment`. The hook cannot
   * change the result; an exception it throws propagates.
   */
  onCall?(call: { name: string; args: readonly Expr[]; types: readonly StaticType[]; pos: number }): void;
}

class Checker {
  readonly problems: TypeProblem[] = [];
  private readonly lookup: (name: string) => StaticType | undefined;
  private readonly reported = new WeakSet<object>();
  /** Global calls typed so far, when a caller asked for them. */
  readonly calls: TypedCall[] | undefined;

  constructor(scope: TypeScope | undefined, collectCalls = false) {
    this.lookup = scopeLookup(scope);
    if (collectCalls) this.calls = [];
  }

  private report(node: Expr, code: TypeProblemCode, message: string, extra?: Partial<TypeProblem>): void {
    if (this.reported.has(node)) return;
    this.reported.add(node);
    this.problems.push({ code, pos: node.pos, message, ...extra });
  }

  /** The root-anchored static path of a chain of member accesses, for messages and specific diagnostics. */
  private staticPath(node: Expr): string[] | undefined {
    if (node.kind === 'ident') return [node.name];
    if (node.kind === 'member') {
      const p = this.staticPath(node.target);
      return p ? [...p, node.name] : undefined;
    }
    if (node.kind === 'index' && node.index.kind === 'literal' && typeof node.index.value === 'string') {
      const p = this.staticPath(node.target);
      return p ? [...p, node.index.value] : undefined;
    }
    return undefined;
  }

  /** Types `x.name` (or `x['name']`) for a target of type `t`. */
  memberType(node: Expr, target: Expr | undefined, t: StaticType, name: string): StaticType {
    switch (t.kind) {
      case 'any':
      case 'null':
        return ANY;
      case 'map': {
        const m = t.member(name);
        if (m !== undefined) return m;
        if (!t.closed) return t.rest;
        const where = target ? this.staticPath(target) : undefined;
        const extra: Partial<TypeProblem> = { member: name };
        if (where) extra.path = where;
        const names = t.names();
        const known = names.length === 0 ? 'it has no members' : `its members are ${names.slice(0, 10).join(', ')}${names.length > 10 ? ', ...' : ''}`;
        this.report(node, 'expression.unknownMember', `${where ? where.join('.') : 'the map'} has no member '${name}' (${known})`, extra);
        return ANY;
      }
      case 'list':
        this.report(node, 'expression.typeMismatch', `cannot read member '${name}' of ${article(t)}; index a list with a number`);
        return ANY;
      default:
        this.report(node, 'expression.typeMismatch', `cannot read member '${name}' of ${article(t)}`);
        return ANY;
    }
  }

  private indexType(node: IndexExpr, env: Bound | null): StaticType {
    const t = this.infer(node.target, env);
    const idx = node.index;
    if (idx.kind === 'literal' && typeof idx.value === 'string') return this.memberType(node, node.target, t, idx.value);
    const k = this.infer(idx, env);
    switch (t.kind) {
      case 'any':
      case 'null':
        return ANY;
      case 'map':
        if (isKnown(k) && k.kind !== 'string') {
          this.report(node, 'expression.typeMismatch', `a map is indexed by a string, got ${article(k)}`);
          return ANY;
        }
        return t.names().length === 0 && !t.closed ? t.rest : ANY;
      case 'list':
        if (isKnown(k) && k.kind !== 'number') {
          this.report(node, 'expression.typeMismatch', `a list is indexed by a number, got ${article(k)}`);
          return ANY;
        }
        return t.element;
      default:
        this.report(node, 'expression.typeMismatch', `cannot index ${article(t)}`);
        return ANY;
    }
  }

  infer(node: Expr, env: Bound | null): StaticType {
    switch (node.kind) {
      case 'literal':
        return node.value === null ? NULL : typeof node.value === 'boolean' ? BOOLEAN : typeof node.value === 'number' ? NUMBER : STRING;
      case 'template':
        for (const v of node.values) this.infer(v, env);
        return STRING;
      case 'list':
        return node.items.length === 0 ? listOf(ANY) : listOf(unionAll(node.items.map((i) => this.infer(i, env))));
      case 'map': {
        const members = new Map<string, StaticType>();
        for (const e of node.entries) members.set(e.key, this.infer(e.value, env));
        return mapOf(members);
      }
      case 'ident':
        return lookupBound(env, node.name) ?? this.lookup(node.name) ?? ANY;
      case 'member':
        return this.memberType(node, node.target, this.infer(node.target, env), node.name);
      case 'index':
        return this.indexType(node, env);
      case 'has':
        this.infer(node.path, env);
        return BOOLEAN;
      case 'default':
        return union(this.infer(node.value, env), this.infer(node.fallback, env));
      case 'let': {
        const v = this.infer(node.value, env);
        return this.infer(node.body, { name: node.name, type: v, parent: env });
      }
      case 'unary': {
        const t = this.infer(node.operand, env);
        const want = node.op === '!' ? 'boolean' : 'number';
        if (isKnown(t) && t.kind !== want) this.report(node, 'expression.typeMismatch', `'${node.op}' needs a ${want}, got ${article(t)}`);
        return node.op === '!' ? BOOLEAN : NUMBER;
      }
      case 'binary':
        return this.binary(node, env);
      case 'conditional': {
        const c = this.infer(node.test, env);
        if (isKnown(c) && c.kind !== 'boolean') this.report(node, 'expression.typeMismatch', `the condition of '? :' must be a boolean, got ${article(c)}`);
        return union(this.infer(node.consequent, env), this.infer(node.alternate, env));
      }
      case 'call': {
        const types = node.args.map((a) => this.infer(a, env));
        this.calls?.push({ name: node.name, args: node.args, types, pos: node.pos });
        return this.call(node, node.name, types);
      }
      case 'method': {
        const target = this.infer(node.target, env);
        return this.call(node, node.name, [target, ...node.args.map((a) => this.infer(a, env))]);
      }
      case 'macro':
        return this.macro(node, env);
      default:
        return ANY;
    }
  }

  private binary(node: Expr & { kind: 'binary' }, env: Bound | null): StaticType {
    const l = this.infer(node.left, env);
    const r = this.infer(node.right, env);
    const { op } = node;
    const mismatch = (message: string): void => this.report(node, 'expression.typeMismatch', message);
    switch (op) {
      case '&&':
      case '||':
        for (const t of [l, r]) if (isKnown(t) && t.kind !== 'boolean') {
          mismatch(`'${op}' needs booleans, got ${article(t)}`);
          break;
        }
        return BOOLEAN;
      case '==':
      case '!=':
        return BOOLEAN;
      case '<':
      case '<=':
      case '>':
      case '>=': {
        const kl = comparableKind(l);
        const kr = comparableKind(r);
        if (kl === 'other' || kr === 'other') mismatch(`'${op}' compares numbers or strings, got ${article(kl === 'other' ? l : r)}`);
        else if ((kl === 'number' && kr === 'string') || (kl === 'string' && kr === 'number')) mismatch(`'${op}' cannot compare a number with a string`);
        return BOOLEAN;
      }
      case 'in':
        if (isKnown(r) && r.kind !== 'list' && r.kind !== 'map') mismatch(`'in' needs a list or a map on the right, got ${article(r)}`);
        else if (r.kind === 'map' && isKnown(l) && l.kind !== 'string') mismatch(`map keys are strings, got ${article(l)} on the left of 'in'`);
        return BOOLEAN;
      case '+': {
        const bad = [l, r].find((t) => t.kind === 'boolean' || t.kind === 'map');
        if (bad) {
          mismatch(`'+' cannot be applied to ${article(bad)}`);
          return ANY;
        }
        if (isKnown(l) && isKnown(r) && l.kind !== r.kind) {
          mismatch(`'+' cannot combine ${article(l)} and ${article(r)}; convert with string() or use a template`);
          return ANY;
        }
        if (l.kind === 'number' || r.kind === 'number') return NUMBER;
        if (l.kind === 'string' || r.kind === 'string') return STRING;
        if (l.kind === 'list' && r.kind === 'list') return listOf(() => union(l.element, r.element));
        if (l.kind === 'list' || r.kind === 'list') return listOf(ANY);
        return ANY;
      }
      default:
        for (const t of [l, r]) if (isKnown(t) && t.kind !== 'number') {
          mismatch(`'${op}' needs numbers, got ${article(t)}`);
          break;
        }
        return NUMBER;
    }
  }

  private call(node: Expr, name: string, args: StaticType[]): StaticType {
    const sig = SIGNATURES.get(name);
    if (!sig) return ANY;
    const failed = sig.fixed ?? ANY;
    const max = sig.variadic ? Infinity : sig.params.length;
    if (args.length < sig.min || args.length > max) {
      const expected = sig.min === max ? `${sig.min}` : max === Infinity ? `at least ${sig.min}` : `${sig.min} to ${max}`;
      this.report(node, 'expression.typeMismatch', `${name}() takes ${expected} argument${expected === '1' ? '' : 's'}, got ${args.length}`);
      return failed;
    }
    for (let i = 0; i < args.length && !sig.variadic; i++) {
      const spec = sig.params[i] as ParamSpec;
      const t = args[i] as StaticType;
      if (!accepts(spec, t)) {
        const what = spec.replace(/\?$/, '').replace(/\|/g, ' or ');
        this.report(node, 'expression.typeMismatch', `argument ${i + 1} of ${name}() must be a ${what}, got ${article(t)}`);
        return failed;
      }
    }
    const extra = sig.check?.(args);
    if (extra !== undefined) {
      this.report(node, 'expression.typeMismatch', `${name}() ${extra}`);
      return failed;
    }
    return sig.fixed ?? (sig.result ? sig.result(args) : ANY);
  }

  private macro(node: MacroExpr, env: Bound | null): StaticType {
    const r = this.infer(node.target, env);
    let failed = false;
    if (isKnown(r) && r.kind !== 'list') {
      this.report(node, 'expression.typeMismatch', `${node.name}() needs a list, got ${article(r)}`);
      failed = true;
    }
    const t = elementOf(r);
    // The body is checked as though the list had an element.
    const b = this.infer(node.body, { name: node.variable, type: t, parent: env });
    const name = node.name;
    if (!failed && isKnown(b)) {
      let message: string | undefined;
      if (PREDICATE_MACROS.has(name) && b.kind !== 'boolean') message = `the condition of ${name}() must be a boolean, got ${article(b)}`;
      else if (ORDER_KEY_MACROS.has(name) && b.kind !== 'number' && b.kind !== 'string') message = `the key of ${name}() must be a number or a string, got ${article(b)}`;
      else if (STRING_KEY_MACROS.has(name) && b.kind !== 'string') message = `the key of ${name}() must be a string, got ${article(b)}`;
      else if (name === 'sumBy' && b.kind !== 'number') message = `the values of sumBy() must be numbers, got ${article(b)}`;
      if (message) {
        this.report(node, 'expression.typeMismatch', message);
        failed = true;
      }
    }
    switch (name) {
      case 'all':
      case 'exists':
        return BOOLEAN;
      case 'count':
      case 'sumBy':
        return NUMBER;
      default:
        break;
    }
    if (failed) return ANY;
    switch (name) {
      case 'map':
        return listOf(b);
      case 'filter':
      case 'sortBy':
      case 'distinctBy':
        return listOf(t);
      case 'find':
      case 'minBy':
      case 'maxBy':
        return t;
      case 'groupBy':
        return mapOfRest(listOf(t));
      case 'indexBy':
        return mapOfRest(t);
      default:
        return ANY;
    }
  }
}

/**
 * Infers the static type of a parsed expression and reports the operations
 * that are certain to fail ("What is reported" in expressions.md). Names in
 * `scope` are the root and local names at the expression's position; any
 * other name has type `any`.
 */
export function checkExpression(expr: Expr, scope?: TypeScope, options?: TypeCheckOptions): TypeResult {
  const onCall = options?.onCall;
  const c = new Checker(scope, onCall !== undefined);
  const type = c.infer(expr, null);
  if (onCall && c.calls) report(c.calls, onCall);
  return { type, problems: c.problems };
}

/** Gives each typed call to the hook, in source order (calls are typed after their arguments, so they are sorted by position). */
function report(calls: TypedCall[], onCall: (call: TypedCall) => void): void {
  const ordered = calls.map((call, i) => ({ call, i })).sort((a, b) => a.call.pos - b.call.pos || a.i - b.i);
  for (const { call } of ordered) onCall(call);
}

/** Collects the calls of one expression, to give them to the hook with extra fields. */
function collect(options: TypeCheckOptions | undefined, extra: Partial<TypedCall>): TypeCheckOptions | undefined {
  const onCall = options?.onCall;
  if (!onCall) return undefined;
  return { onCall: (call) => onCall.call(options, { ...call, ...extra }) };
}

/**
 * Types a path ("Path types" in validation.md): a name is a member access,
 * and a selector `[f=e]` gives the element type of the list before it. A
 * selector on a known type that is not a list is `write.notList`, and a
 * selector field that a closed element type does not name is
 * `expression.unknownMember`. Selector expressions are checked as any
 * expression; their problems carry the segment index, with positions
 * relative to the selector expression.
 */
export function checkPath(path: readonly PathSegment[], scope?: TypeScope, options?: TypeCheckOptions): TypeResult {
  const c = new Checker(scope);
  const lookup = scopeLookup(scope);
  const problems: TypeProblem[] = [];
  const root = path[0];
  let t: StaticType = typeof root === 'string' ? (lookup(root) ?? ANY) : ANY;
  const names: string[] = typeof root === 'string' ? [root] : [];
  for (let i = 1; i < path.length; i++) {
    const seg = path[i] as PathSegment;
    if (typeof seg === 'string') {
      const before = c.problems.length;
      const probe: MemberExpr = { kind: 'member', pos: 0, target: { kind: 'ident', pos: 0, name: names[0] ?? '' }, name: seg };
      t = c.memberType(probe, undefined, t, seg);
      for (const p of c.problems.splice(before)) {
        const extra: Partial<TypeProblem> = { segment: i };
        if (p.code === 'expression.unknownMember' && names.length === i) extra.path = [...names];
        const where = names.length === i ? names.join('.') : 'the selected element';
        problems.push({ ...p, ...extra, message: p.message.replace(/^the map/, where) });
      }
      if (names.length === i) names.push(seg);
      continue;
    }
    const sub = checkExpression(seg.tree, scope, collect(options, { segment: i }));
    for (const p of sub.problems) problems.push({ ...p, segment: i });
    if (isKnown(t) && t.kind !== 'list') {
      problems.push({ code: 'write.notList', pos: seg.pos, segment: i, message: `a selector picks an element of a list, but ${names.join('.') || 'this value'} is ${article(t)}` });
      t = ANY;
      continue;
    }
    const e = elementOf(t);
    if (e.kind === 'map' && e.closed && e.member(seg.field) === undefined) {
      problems.push({
        code: 'expression.unknownMember',
        pos: seg.pos,
        segment: i,
        member: seg.field,
        message: `the elements of ${names.join('.') || 'this list'} have no member '${seg.field}' to select on`,
      });
    }
    t = e;
  }
  return { type: t, problems };
}

/**
 * The static type of a dynamic value: as a JSON value, except that each
 * expression in it has its inferred type. Problems carry the JSON Pointer of
 * the expression. Expressions that do not parse have type `any`.
 */
export function checkValue(value: unknown, scope?: TypeScope, options?: TypeCheckOptions): TypeResult {
  const problems: TypeProblem[] = [];
  const go = (v: unknown, ptr: string): StaticType => {
    if (typeof v === 'string') {
      if (v.startsWith('==') || !v.startsWith('=')) return STRING;
      let tree: Expr;
      try {
        tree = parse(v.slice(1));
      } catch (e) {
        if (e instanceof ExprSyntaxError) return ANY;
        throw e;
      }
      const r = checkExpression(tree, scope, collect(options, { pointer: ptr }));
      for (const p of r.problems) problems.push({ ...p, pointer: ptr });
      return r.type;
    }
    if (Array.isArray(v)) return v.length === 0 ? listOf(ANY) : listOf(unionAll(v.map((x, i) => go(x, `${ptr}/${i}`))));
    if (isMap(v)) {
      const o = v as Record<string, unknown>;
      const keys = Object.keys(o).filter((k) => o[k] !== undefined);
      const members = new Map<string, StaticType>();
      for (const k of [...keys].sort(compareStrings)) members.set(k, go(o[k], `${ptr}/${k.replace(/~/g, '~0').replace(/\//g, '~1')}`));
      return mapOf(new Map(keys.map((k) => [k, members.get(k) as StaticType])));
    }
    return jsonType(v);
  };
  const type = go(value, '');
  return { type, problems };
}

/** The signature of a function, as its parameter list and whether its result is fixed; for tooling. */
export function functionSignature(name: string): { params: readonly string[]; min: number; variadic: boolean } | undefined {
  const s = SIGNATURES.get(name);
  return s ? { params: s.params, min: s.min, variadic: s.variadic === true } : undefined;
}
