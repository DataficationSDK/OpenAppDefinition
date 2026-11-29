/**
 * Type references: parsing, resolution, structural validation of JSON
 * values, the types found along a path, static types of type references,
 * and conversion to self-contained standard JSON Schema.
 */
import { ANY, compilePattern, createTypeContext, mapOf, patternError } from '@openappdefinition/expr';
import type { MapType, Pattern, PathSegment, StaticType } from '@openappdefinition/expr';
import type { Diagnostics } from './diagnostics.ts';
import { isDate, isDateTime, isDuration, isUri } from './formats.ts';
import type { Linked } from './link.ts';
import type { Catalog, Definition, FieldMap, TypeRef, TypeSchema } from './model.ts';
import { escapePointerToken, joinPointer } from './pointer.ts';
import { asString, dict, entriesOf, equalityKey, isObject, jsonEqual, own, setOwn } from './util.ts';

export type PrimitiveName = 'string' | 'number' | 'integer' | 'boolean' | 'date' | 'datetime' | 'duration' | 'any';

export const PRIMITIVES: readonly PrimitiveName[] = ['string', 'number', 'integer', 'boolean', 'date', 'datetime', 'duration', 'any'];

export const ALLOWED_FORMATS: readonly string[] = ['date', 'date-time', 'duration', 'uri'];

/**
 * The catalogs a definition or a catalog uses, as resolved: the catalog of
 * each alias of its `uses.catalogs` that resolved, and the aliases that did
 * not resolve.
 */
export interface CatalogLink {
  catalogs: Record<string, Catalog>;
  /** Aliases declared in `uses.catalogs` whose catalog did not resolve. */
  missing: readonly string[];
}

/** Where type names resolve: a definition (with its catalogs) or a catalog (with the catalogs it uses). */
export interface TypeContext {
  kind: 'typeContext';
  /** Types visible as `Name` and `#/types/Name`. */
  types: Record<string, TypeSchema>;
  /** Catalogs visible as `alias:TypeName`. */
  catalogs?: Record<string, Catalog>;
  /**
   * Aliases declared in `uses.catalogs` whose catalog did not resolve. A
   * type reference through one of them is `any` and is not reported.
   */
  missingAliases?: readonly string[];
  /** The catalog id when this is a catalog context. */
  catalogId?: string;
  /** The catalog when this is a catalog context. */
  catalog?: Catalog;
  /** The resolved uses of a catalog reached from this context, so its own aliases resolve. */
  usesOf?: (catalog: Catalog) => CatalogLink | undefined;
}

const declaredCache = new WeakMap<object, readonly string[]>();

/** The aliases a document declares in `uses.catalogs`, found once per document. */
function declaredAliases(doc: unknown): readonly string[] {
  if (!isObject(doc)) return [];
  let list = declaredCache.get(doc);
  if (list === undefined) {
    const catalogs = own(own(doc, 'uses'), 'catalogs');
    list = isObject(catalogs) ? Object.keys(catalogs) : [];
    declaredCache.set(doc, list);
  }
  return list;
}

export function definitionTypeContext(source: Linked | Definition): TypeContext {
  const isLinked = isObject(source) && Object.hasOwn(source, 'definition') && Object.hasOwn(source, 'catalogs');
  const definition = isLinked ? (source as Linked).definition : (source as Definition);
  const types = own(definition, 'types');
  const catalogs = isLinked ? (source as Linked).catalogs : dict<Catalog>();
  const ctx: TypeContext = {
    kind: 'typeContext',
    types: isObject(types) ? (types as Record<string, TypeSchema>) : dict<TypeSchema>(),
    catalogs,
    missingAliases: declaredAliases(definition).filter((a) => !Object.hasOwn(catalogs, a)),
  };
  const links = isLinked ? (source as Linked).catalogLinks : undefined;
  if (links !== undefined) ctx.usesOf = (c) => links.get(c);
  return ctx;
}

/**
 * The type context of a catalog. `link` gives the catalogs its
 * `uses.catalogs` resolved to; without it, every alias the catalog declares
 * counts as unresolved, so references through them are `any`. `usesOf`
 * resolves the uses of catalogs reached from this one.
 */
export function catalogTypeContext(catalog: Catalog, link?: CatalogLink, usesOf?: (catalog: Catalog) => CatalogLink | undefined): TypeContext {
  const types = own(catalog, 'types');
  const resolved = link ?? usesOf?.(catalog);
  const catalogs = resolved !== undefined ? resolved.catalogs : dict<Catalog>();
  const ctx: TypeContext = {
    kind: 'typeContext',
    types: isObject(types) ? (types as Record<string, TypeSchema>) : dict<TypeSchema>(),
    catalogs,
    missingAliases: resolved !== undefined ? resolved.missing : declaredAliases(catalog),
    catalog,
  };
  const id = asString(own(catalog, 'id'));
  if (id !== undefined) ctx.catalogId = id;
  if (usesOf !== undefined) ctx.usesOf = usesOf;
  return ctx;
}

function toContext(source: Linked | TypeContext): TypeContext {
  return isObject(source) && (source as TypeContext).kind === 'typeContext' ? (source as TypeContext) : definitionTypeContext(source as Linked);
}

// Shorthand parsing

export interface ParsedShorthand {
  /** A primitive name or a type name. */
  base: string;
  /** Catalog alias for `alias:TypeName`. */
  alias?: string;
  list: boolean;
  nullable: boolean;
}

const SHORTHAND = /^(?:([a-z][a-zA-Z0-9]*):([A-Z][a-zA-Z0-9]*)|(string|number|integer|boolean|date|datetime|duration|any|[A-Z][a-zA-Z0-9]*))(\[\])?(\?)?$/;

/** Parses a shorthand type reference such as `Transaction[]?` or `finance:Transaction`. */
export function parseTypeRef(ref: string): ParsedShorthand | undefined {
  if (typeof ref !== 'string' || ref.length > 256) return undefined;
  const m = SHORTHAND.exec(ref);
  if (m === null) return undefined;
  const out: ParsedShorthand = { base: m[2] ?? m[3]!, list: m[4] !== undefined, nullable: m[5] !== undefined };
  if (m[1] !== undefined) out.alias = m[1];
  return out;
}

// Resolution

export type ResolvedType =
  | { kind: 'any' }
  | { kind: 'primitive'; name: Exclude<PrimitiveName, 'any'> }
  | { kind: 'list'; items: ResolvedType }
  | { kind: 'nullable'; inner: ResolvedType }
  | { kind: 'schema'; schema: TypeSchema; context: TypeContext; name?: string };

export interface Resolution {
  type?: ResolvedType;
  error?: string;
  /**
   * True when the reference goes through a catalog alias whose catalog did
   * not resolve. `type` is then `any`, and the reference is not reported.
   */
  unavailable?: boolean;
}

const missingSets = new WeakMap<readonly string[], Set<string>>();

function missingSet(list: readonly string[]): Set<string> {
  let set = missingSets.get(list);
  if (set === undefined) {
    set = new Set(list);
    missingSets.set(list, set);
  }
  return set;
}

/** The type context of a catalog reached from `ctx` through an alias. */
function innerContext(ctx: TypeContext, catalog: Catalog): TypeContext {
  return catalogTypeContext(catalog, ctx.usesOf?.(catalog), ctx.usesOf);
}

function namedType(ctx: TypeContext, name: string, alias: string | undefined): Resolution {
  if (alias !== undefined) {
    const catalog = own(ctx.catalogs, alias) as Catalog | undefined;
    if (catalog === undefined) {
      if (ctx.missingAliases !== undefined && missingSet(ctx.missingAliases).has(alias)) return { type: { kind: 'any' }, unavailable: true };
      return { error: `${alias} is not an alias in uses.catalogs, so ${alias}:${name} does not resolve` };
    }
    const inner = innerContext(ctx, catalog);
    const schema = own(inner.types, name);
    if (!isObject(schema)) return { error: `catalog ${alias} has no type ${name}` };
    return { type: { kind: 'schema', schema: schema as TypeSchema, context: inner, name } };
  }
  const schema = own(ctx.types, name);
  if (!isObject(schema)) return { error: `unknown type ${name}` };
  return { type: { kind: 'schema', schema: schema as TypeSchema, context: ctx, name } };
}

/** Resolves a type reference in a context. */
export function resolveTypeRef(source: Linked | TypeContext, ref: TypeRef): Resolution {
  const ctx = toContext(source);
  if (isObject(ref)) return { type: { kind: 'schema', schema: ref as TypeSchema, context: ctx } };
  if (typeof ref !== 'string') return { error: 'a type reference must be a string or a schema object' };
  const parsed = parseTypeRef(ref);
  if (parsed === undefined) return { error: `malformed type reference ${JSON.stringify(ref)}` };
  let base: Resolution;
  if (parsed.alias === undefined && (PRIMITIVES as readonly string[]).includes(parsed.base)) {
    base = { type: parsed.base === 'any' ? { kind: 'any' } : { kind: 'primitive', name: parsed.base as Exclude<PrimitiveName, 'any'> } };
  } else {
    base = namedType(ctx, parsed.base, parsed.alias);
  }
  if (base.type === undefined || base.unavailable === true) return base;
  let type = base.type;
  if (parsed.list) type = { kind: 'list', items: type };
  if (parsed.nullable) type = { kind: 'nullable', inner: type };
  return { type };
}

/** Resolves a schema `$ref` (`#/types/Name`, or `alias:TypeName` of a used catalog). */
function resolveSchemaRef(ctx: TypeContext, ref: string): Resolution {
  const local = /^#\/types\/([A-Z][a-zA-Z0-9]*)$/.exec(ref);
  if (local !== null) return namedType(ctx, local[1]!, undefined);
  const qualified = /^([a-z][a-zA-Z0-9]*):([A-Z][a-zA-Z0-9]*)$/.exec(ref);
  if (qualified !== null) return namedType(ctx, qualified[2]!, qualified[1]!);
  return { error: `unsupported $ref ${JSON.stringify(ref)}` };
}

// Checking type references

/**
 * Reports `type.unresolved` and `type.invalid` for a type reference and,
 * for schema objects, everything nested in it.
 */
export function checkTypeRef(ctx: TypeContext, ref: unknown, pointer: string, diags: Diagnostics): void {
  if (typeof ref === 'string') {
    const r = resolveTypeRef(ctx, ref);
    if (r.error !== undefined) diags.add('type.unresolved', pointer, r.error);
    return;
  }
  if (isObject(ref)) checkSchema(ctx, ref, pointer, diags, 0);
}

function checkSchema(ctx: TypeContext, schema: Record<string, unknown>, pointer: string, diags: Diagnostics, depth: number): void {
  // A checked document is at most 256 levels deep, so this is never reached for one.
  if (depth > 256) {
    diags.add('type.invalid', pointer, 'the type is nested too deeply to check');
    return;
  }
  const ref = schema['$ref'];
  if (typeof ref === 'string') {
    const r = resolveSchemaRef(ctx, ref);
    if (r.error !== undefined) diags.add('type.unresolved', joinPointer(pointer, '$ref'), r.error);
  }
  const format = schema['format'];
  if (typeof format === 'string' && !ALLOWED_FORMATS.includes(format)) {
    diags.add('type.invalid', joinPointer(pointer, 'format'), `format ${JSON.stringify(format)} is not one of ${ALLOWED_FORMATS.join(', ')}`);
  }
  const pattern = schema['pattern'];
  if (typeof pattern === 'string') {
    const problem = patternError(pattern);
    if (problem !== undefined) diags.add('type.invalid', joinPointer(pointer, 'pattern'), `the pattern is outside the pattern dialect: ${problem.message}`);
  }
  for (const key of ['minItems', 'maxItems'] as const) {
    const n = schema[key];
    if (n !== undefined && !(typeof n === 'number' && Number.isInteger(n) && n >= 0)) {
      diags.add('type.invalid', joinPointer(pointer, key), `${key} must be a non-negative integer`);
    }
  }
  const minItems = schema['minItems'];
  const maxItems = schema['maxItems'];
  if (typeof minItems === 'number' && typeof maxItems === 'number' && Number.isInteger(minItems) && Number.isInteger(maxItems) && minItems >= 0 && minItems > maxItems) {
    diags.add('type.invalid', joinPointer(pointer, 'minItems'), `minItems ${minItems} is greater than maxItems ${maxItems}, so no list conforms`);
  }
  for (const [name, sub] of entriesOf(schema['properties'])) {
    if (isObject(sub)) checkSchema(ctx, sub, joinPointer(pointer, 'properties', name), diags, depth + 1);
  }
  if (isObject(schema['items'])) checkSchema(ctx, schema['items'], joinPointer(pointer, 'items'), diags, depth + 1);
  if (isObject(schema['additionalProperties'])) checkSchema(ctx, schema['additionalProperties'], joinPointer(pointer, 'additionalProperties'), diags, depth + 1);
  const oneOf = schema['oneOf'];
  if (Array.isArray(oneOf)) oneOf.forEach((sub, i) => { if (isObject(sub)) checkSchema(ctx, sub, joinPointer(pointer, 'oneOf', i), diags, depth + 1); });
}

/** Reports each known value of a catalog's string type that the type itself does not accept, as `type.invalid`. */
function checkKnown(ctx: TypeContext, schema: Record<string, unknown>, pointer: string, diags: Diagnostics): void {
  const known = schema['known'];
  if (!Array.isArray(known)) return;
  const rest: Record<string, unknown> = {};
  for (const key of Object.keys(schema)) if (key !== 'known' && key !== 'default') setOwn(rest, key, schema[key]);
  const type: ResolvedType = { kind: 'schema', schema: rest as TypeSchema, context: ctx };
  const patterns = new PatternBudget();
  known.forEach((value, i) => {
    const issue = checkValue(type, value, patterns)[0];
    if (issue !== undefined) diags.add('type.invalid', joinPointer(pointer, 'known', i), `the known value ${JSON.stringify(value)} is not a value of the type: ${issue.message}`);
  });
}

/** Reports every problem in a `types` object, including chains of `$ref` that never reach a schema. */
export function checkTypes(ctx: TypeContext, types: unknown, pointer: string, diags: Diagnostics): void {
  for (const [name, schema] of entriesOf(types)) {
    if (!isObject(schema)) continue;
    checkSchema(ctx, schema, joinPointer(pointer, name), diags, 0);
    checkKnown(ctx, schema, joinPointer(pointer, name), diags);
  }
  // A type that is only a $ref to another such type, around a loop, has no meaning.
  // Each such type leads to at most one other, so every chain is followed once.
  const names = Object.keys(isObject(types) ? types : {});
  const order = new Map(names.map((n, i) => [n, i]));
  const next = (name: string): string | undefined => {
    const current = own(types, name);
    if (!isObject(current) || typeof current['$ref'] !== 'string') return undefined;
    const m = /^#\/types\/([A-Z][a-zA-Z0-9]*)$/.exec(current['$ref']);
    if (m === null || !order.has(m[1]!)) return undefined;
    const keys = Object.keys(current).filter((k) => k !== '$ref' && k !== 'description' && k !== 'title' && k !== 'default');
    return keys.length > 0 ? undefined : m[1]!;
  };
  const state = new Map<string, 1 | 2>();
  for (const start of names) {
    if (state.has(start)) continue;
    const path: string[] = [];
    let n: string | undefined = start;
    while (n !== undefined && !state.has(n)) {
      state.set(n, 1);
      path.push(n);
      n = next(n);
    }
    if (n !== undefined && state.get(n) === 1) {
      const loop = path.slice(path.indexOf(n));
      const first = loop.reduce((a, b) => (order.get(a)! <= order.get(b)! ? a : b));
      const at = loop.indexOf(first);
      const cycle = [...loop.slice(at), ...loop.slice(0, at), first];
      diags.add('type.cycle', joinPointer(pointer, first, '$ref'), `type ${first} refers to itself through ${listNamesShort(cycle)} without defining a value`);
    }
    for (const p of path) state.set(p, 2);
  }
}

function listNamesShort(names: string[]): string {
  return names.length <= 12 ? names.join(' -> ') : `${names.slice(0, 10).join(' -> ')} -> ... -> ${names[names.length - 1]}`;
}

/** A compiled pattern, or undefined when the text is outside the pattern dialect. Patterns are only ever compiled by the linear-time matcher. */
function patternOf(source: string): Pattern | undefined {
  try {
    return compilePattern(source);
  } catch {
    return undefined;
  }
}

// Value validation

export interface ValueIssue {
  /** JSON Pointer into the value. */
  pointer: string;
  message: string;
  /**
   * Set when the value could not be checked rather than found wrong:
   * `cycle` for a type made only of references that lead back to themselves,
   * `incomplete` when the check could not finish, `patterns` when the pattern
   * budget ran out. Such a value is still reported as not conforming.
   */
  reason?: 'cycle' | 'incomplete' | 'patterns';
}

/**
 * Work that value validation may spend on matching patterns, shared by every
 * check made with the same budget, in the units of the pattern matcher's
 * `testWithin`: work proportional to the time a match takes. Each match may
 * use what is left. A match that would need more is cut short; that value is
 * reported as not conforming, and so is every later pattern check made with
 * the budget, without matching. A hostile document can therefore neither
 * hang a check nor pass one.
 */
export class PatternBudget {
  /** Work units left. */
  remaining: number;
  /** True once a match ran out of room; every later match is refused. */
  exhausted = false;

  constructor(units: number = PatternBudget.DEFAULT) {
    this.remaining = units;
  }

  /**
   * Units in a budget made without a size. Measured with `testWithin` on
   * Node 25 (Apple silicon): from 9.5 ns per unit for the heaviest pattern
   * the dialect allows, `(a|b|c|d){1,1000}x`, to about 23 ns per unit for
   * simple ones, so 150 million units are at most about 3.5 seconds of
   * matching. An ordinary document costs a few units per character matched:
   * a megabyte of strings under patterns stays below 10 million.
   */
  static readonly DEFAULT = 150_000_000;

  /** Matches within what is left: true or false, or null when the budget ran out (now or before). */
  test(pattern: Pattern, input: string): boolean | null {
    if (this.exhausted) return null;
    const { matched, work } = pattern.testWithin(input, this.remaining);
    this.remaining = Math.max(0, this.remaining - work);
    if (matched === null) {
      this.exhausted = true;
      this.remaining = 0;
    }
    return matched;
  }
}

export interface ValidateOptions {
  /** The pattern budget to draw from. Without one, each validation has a fresh budget of the default size. */
  patterns?: PatternBudget;
  /** Checks values that can never change have passed already, which need not be made again. */
  memo?: ValidationMemo;
}

/** One check a value passed: against which schema, in which context, how deep, and how many visits of alternatives it took. */
interface PassedCheck {
  schema: object;
  context: TypeContext;
  depth: number;
  inAlternative: boolean;
  visits: number;
}

/** The most checks remembered for one value. */
const MAX_PASSED_CHECKS = 8;

/**
 * The checks values that can never change have passed, so that the same
 * check of the very same value is not made again. `fixed` says which values
 * can never change: arrays and objects frozen all the way down, holding only
 * data. A check is remembered only when it passed with no issue, used no
 * pattern and was not cut short; one remembered is passed again only against
 * the same schema object in the same type context, no deeper than it was
 * made, and only with as many visits of alternatives left as it took, which
 * are then used up as the check itself would use them. Schemas and type
 * contexts are taken to stay as they are, as everywhere in type checking.
 * The validation's result is the same as without the memo. Values are held
 * weakly; at most a few checks are kept for each value.
 */
export class ValidationMemo {
  readonly fixed: (value: object) => boolean;
  private readonly passed = new WeakMap<object, PassedCheck[]>();
  private readonly sizes = new WeakMap<object, number>();

  constructor(fixed: (value: object) => boolean) {
    this.fixed = fixed;
  }

  /** The visits a check this value passed took, or `undefined` when it has not passed that check. */
  visits(value: object, schema: object, context: TypeContext, depth: number, inAlternative: boolean): number | undefined {
    const list = this.passed.get(value);
    if (list === undefined) return undefined;
    for (const c of list) if (c.schema === schema && c.context === context && c.inAlternative === inAlternative && depth <= c.depth) return c.visits;
    return undefined;
  }

  pass(value: object, check: PassedCheck): void {
    const list = this.passed.get(value);
    if (list === undefined) this.passed.set(value, [check]);
    else if (list.length < MAX_PASSED_CHECKS) list.push(check);
  }

  /** The size of a value as `valueSize` counts it up to `MAX_VALUE_SIZE`, counted once. */
  size(value: object): number {
    let n = this.sizes.get(value);
    if (n === undefined) {
      n = valueSize(value, MAX_VALUE_SIZE, this, false);
      this.sizes.set(value, n);
    }
    return n;
  }
}

const MAX_VALUE_DEPTH = 256;

function codePointLength(s: string): number {
  let n = 0;
  for (const _ of s) n++;
  return n;
}

function kindName(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'object') return 'object';
  return typeof value;
}

function jsonTypeMatches(name: unknown, value: unknown): boolean {
  switch (name) {
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'integer': return typeof value === 'number' && Number.isInteger(value);
    case 'boolean': return typeof value === 'boolean';
    case 'object': return isObject(value);
    case 'array': return Array.isArray(value);
    case 'null': return value === null;
    default: return false;
  }
}

function checkFormat(format: string, value: string): boolean {
  switch (format) {
    case 'date': return isDate(value);
    case 'date-time': return isDateTime(value);
    case 'duration': return isDuration(value);
    case 'uri': return isUri(value);
    default: return true;
  }
}

/** What every part of one validation shares: the pattern budget, the work left for alternatives, and whether it ran out. */
interface ValidationRun {
  patterns: PatternBudget;
  /** How many times a pattern was tested. */
  patternTests: number;
  memo: ValidationMemo | undefined;
  /** Values that may still be visited inside `oneOf` alternatives, which can multiply. */
  alternatives: number;
  /** True once the alternatives ran out, so the value was not checked completely. */
  incomplete: boolean;
}

/** Work allowed inside `oneOf` alternatives beyond a small multiple of the size of the value: enough for every ordinary type. */
const ALTERNATIVE_BASE = 1_000_000;
const ALTERNATIVE_FACTOR = 16;

/**
 * Most values (counting every array, object and scalar) one validation
 * checks. Parsed JSON is a tree and never comes near it; a value built in
 * memory can share parts, so its size as a tree can be far larger than the
 * memory it takes, and such a value is refused rather than checked for ever.
 */
export const MAX_VALUE_SIZE = 20_000_000;

/**
 * The number of values in a JSON value, counting every array and object, up
 * to just past `limit`. With a memo, a part that can never change is counted
 * once (not the whole value itself when `whole` is false).
 */
function valueSize(value: unknown, limit: number, memo?: ValidationMemo, whole = true): number {
  let n = 0;
  const stack: unknown[] = [value];
  let top = true;
  while (stack.length > 0 && n <= limit) {
    const v = stack.pop();
    if (memo !== undefined && !(top && !whole) && v !== null && typeof v === 'object' && memo.fixed(v)) {
      n += memo.size(v);
      top = false;
      continue;
    }
    top = false;
    n++;
    if (Array.isArray(v)) for (const x of v) stack.push(x);
    else if (isObject(v)) for (const k of Object.keys(v)) stack.push(v[k]);
  }
  return Math.min(n, limit + 1);
}

function isPureRef(schema: Record<string, unknown>): boolean {
  return Object.keys(schema).every((k) => k === '$ref' || k === 'description' || k === 'title' || k === 'default');
}

const enumKeys = new WeakMap<unknown[], Set<string> | null>();

/** The equality keys of an enum's values, or null when one of them has none. */
function enumKeySet(values: unknown[]): Set<string> | null {
  let keys = enumKeys.get(values);
  if (keys === undefined) {
    try {
      keys = new Set(values.map((v) => equalityKey(v)));
    } catch {
      keys = null;
    }
    enumKeys.set(values, keys);
  }
  return keys;
}

/**
 * Checks a value against a type, in time proportional to the size of the
 * value times the depth of the type. It never reports a value as conforming
 * without checking all of it: where it cannot finish (a value nested deeper
 * than 256 levels, alternatives that multiply past their allowance, patterns
 * past their budget), it reports an issue saying so.
 */
class Validator {
  readonly issues: ValueIssue[] = [];
  private readonly run: ValidationRun;
  /** True inside a `oneOf` alternative, where visits are counted. */
  private readonly inAlternative: boolean;

  constructor(run: ValidationRun, inAlternative = false) {
    this.run = run;
    this.inAlternative = inAlternative;
  }

  issue(pointer: string, message: string, reason?: ValueIssue['reason']): void {
    if (this.issues.length >= 100) return;
    const issue: ValueIssue = { pointer, message };
    if (reason !== undefined) issue.reason = reason;
    this.issues.push(issue);
  }

  /** Counts a visit inside an alternative; false when the allowance is used up and the check must stop. */
  private visit(): boolean {
    if (this.run.incomplete) return false;
    if (!this.inAlternative) return true;
    if (--this.run.alternatives < 0) {
      this.run.incomplete = true;
      return false;
    }
    return true;
  }

  resolved(type: ResolvedType, value: unknown, pointer: string, depth: number): void {
    if (!this.visit() || this.issues.length >= 100) return;
    if (depth > MAX_VALUE_DEPTH) {
      this.issue(pointer, `could not be checked completely: it is nested more than ${MAX_VALUE_DEPTH} levels deep`, 'incomplete');
      return;
    }
    switch (type.kind) {
      case 'any':
        return;
      case 'nullable':
        if (value !== null) this.resolved(type.inner, value, pointer, depth);
        return;
      case 'list':
        if (!Array.isArray(value)) {
          this.issue(pointer, `expected an array, found ${kindName(value)}`);
          return;
        }
        for (let i = 0; i < value.length; i++) this.resolved(type.items, value[i], `${pointer}/${i}`, depth + 1);
        return;
      case 'primitive':
        this.primitive(type.name, value, pointer);
        return;
      case 'schema':
        this.schema(type.context, type.schema, value, pointer, depth);
        return;
    }
  }

  primitive(name: Exclude<PrimitiveName, 'any'>, value: unknown, pointer: string): void {
    switch (name) {
      case 'string':
      case 'number':
      case 'integer':
      case 'boolean':
        if (!jsonTypeMatches(name, value)) this.issue(pointer, `expected ${name === 'integer' ? 'an integer' : `a ${name}`}, found ${kindName(value)}`);
        return;
      case 'date':
        if (typeof value !== 'string' || !isDate(value)) this.issue(pointer, 'expected a calendar date YYYY-MM-DD');
        return;
      case 'datetime':
        if (typeof value !== 'string' || !isDateTime(value)) this.issue(pointer, 'expected an ISO 8601 datetime such as 2026-03-01T12:00:00Z');
        return;
      case 'duration':
        if (typeof value !== 'string' || !isDuration(value)) this.issue(pointer, 'expected an ISO 8601 duration such as PT1H');
        return;
    }
  }

  /** Tests a string against a pattern of the restricted dialect, within the pattern budget. */
  pattern(source: string, value: string, pointer: string): void {
    const p = patternOf(source);
    if (p === undefined) {
      // A pattern outside the dialect has no meaning, so no value can be shown to match it.
      this.issue(pointer, `cannot be checked: the pattern ${source} is outside the pattern dialect`);
      return;
    }
    this.run.patternTests++;
    const matched = this.run.patterns.test(p, value);
    if (matched === null) this.issue(pointer, `could not be checked against the pattern ${source}: the validation ran out of room for patterns`, 'patterns');
    else if (!matched) this.issue(pointer, `must match the pattern ${source}`);
  }

  /** Reports the first element equal to an earlier one, comparing as the expression language's equality does. */
  unique(value: unknown[], pointer: string): void {
    const seen = new Map<string, number>();
    for (let i = 0; i < value.length; i++) {
      let key: string;
      try {
        key = equalityKey(value[i]);
      } catch {
        this.issue(`${pointer}/${i}`, 'could not be checked completely: an item is nested too deeply to compare', 'incomplete');
        return;
      }
      const earlier = seen.get(key);
      if (earlier !== undefined) {
        this.issue(`${pointer}/${i}`, `must be unique, but equals item ${earlier}`);
        return;
      }
      seen.set(key, i);
    }
  }

  matches(ctx: TypeContext, schema: TypeSchema, value: unknown, pointer: string, depth: number): boolean {
    const sub = new Validator(this.run, true);
    sub.schema(ctx, schema, value, pointer, depth);
    return sub.issues.length === 0;
  }

  /** Checks a value against a schema; a value that can never change and passed the same check before passes again at once. */
  schema(ctx: TypeContext, schema: TypeSchema, value: unknown, pointer: string, depth: number): void {
    const memo = this.run.memo;
    if (memo === undefined || value === null || typeof value !== 'object' || this.run.incomplete || this.issues.length >= 100 || !memo.fixed(value)) {
      this.schemaOf(ctx, schema, value, pointer, depth);
      return;
    }
    const visits = memo.visits(value, schema, ctx, depth, this.inAlternative);
    if (visits !== undefined && this.run.alternatives >= visits) {
      this.run.alternatives -= visits;
      return;
    }
    const alternatives = this.run.alternatives;
    const issues = this.issues.length;
    const tests = this.run.patternTests;
    this.schemaOf(ctx, schema, value, pointer, depth);
    if (!this.run.incomplete && this.issues.length === issues && this.run.patternTests === tests) {
      memo.pass(value, { schema, context: ctx, depth, inAlternative: this.inAlternative, visits: alternatives - this.run.alternatives });
    }
  }

  private schemaOf(ctx: TypeContext, schema: TypeSchema, value: unknown, pointer: string, depth: number): void {
    // A chain of $ref is followed in a loop, applying each schema's own keywords, so a long chain needs no deep recursion.
    let s: unknown = schema;
    let c = ctx;
    const order = new Map<object, number>();
    const pure: boolean[] = [];
    for (;;) {
      if (!this.visit()) return;
      if (!isObject(s)) return;
      const at = order.get(s);
      if (at !== undefined) {
        // Back at a schema already applied to this value: when every schema of the loop is only a reference, the type never says what a value is.
        if (pure.slice(at).every((x) => x)) this.issue(pointer, 'cannot be checked: its type consists only of references that lead back to themselves', 'cycle');
        return;
      }
      order.set(s, pure.length);
      pure.push(isPureRef(s));
      if (!this.keywords(c, s as TypeSchema, value, pointer, depth)) return;
      const ref = asString(own(s, '$ref'));
      if (ref === undefined) return;
      const r = resolveSchemaRef(c, ref);
      const t = r.type;
      if (t === undefined || t.kind === 'any') return;
      if (t.kind !== 'schema') {
        this.resolved(t, value, pointer, depth);
        return;
      }
      s = t.schema;
      c = t.context;
    }
  }

  /** Applies the keywords of one schema other than `$ref`. False when the value has the wrong kind, so nothing more applies. */
  keywords(ctx: TypeContext, schema: TypeSchema, value: unknown, pointer: string, depth: number): boolean {
    const type = own(schema, 'type');
    if (type !== undefined) {
      const names = Array.isArray(type) ? type : [type];
      if (!names.some((n) => jsonTypeMatches(n, value))) {
        this.issue(pointer, `expected ${names.join(' or ')}, found ${kindName(value)}`);
        return false;
      }
    }
    const en = own(schema, 'enum');
    if (Array.isArray(en)) {
      const keys = enumKeySet(en);
      let found: boolean;
      try {
        found = keys !== null ? keys.has(equalityKey(value)) : en.some((e) => jsonEqual(e, value));
      } catch {
        found = false;
      }
      if (!found) this.issue(pointer, `must be one of ${en.slice(0, 10).map((e) => JSON.stringify(e)).join(', ')}${en.length > 10 ? ` and ${en.length - 10} more` : ''}`);
    }
    if (Object.hasOwn(schema, 'const') && !jsonEqual(schema.const, value)) this.issue(pointer, `must be ${JSON.stringify(schema.const)}`);

    if (typeof value === 'string') {
      const format = asString(own(schema, 'format'));
      if (format !== undefined && !checkFormat(format, value)) this.issue(pointer, `must be a valid ${format}`);
      const min = own(schema, 'minLength');
      const max = own(schema, 'maxLength');
      if (typeof min === 'number' || typeof max === 'number') {
        const length = codePointLength(value);
        if (typeof min === 'number' && length < min) this.issue(pointer, `must be at least ${min} characters long`);
        if (typeof max === 'number' && length > max) this.issue(pointer, `must be at most ${max} characters long`);
      }
      const pattern = asString(own(schema, 'pattern'));
      if (pattern !== undefined) this.pattern(pattern, value, pointer);
    }
    if (typeof value === 'number') {
      const min = own(schema, 'minimum');
      const max = own(schema, 'maximum');
      if (typeof min === 'number' && value < min) this.issue(pointer, `must be at least ${min}`);
      if (typeof max === 'number' && value > max) this.issue(pointer, `must be at most ${max}`);
    }
    if (isObject(value)) {
      const properties = own(schema, 'properties');
      const required = own(schema, 'required');
      if (Array.isArray(required)) {
        for (const key of required) {
          if (typeof key === 'string' && !Object.hasOwn(value, key)) this.issue(pointer, `is missing the required property ${key}`);
        }
      }
      const additional = own(schema, 'additionalProperties');
      for (const key of Object.keys(value)) {
        const child = `${pointer}/${escapePointerToken(key)}`;
        const prop = own(properties, key);
        if (isObject(prop)) this.nested(ctx, prop as TypeSchema, value[key], child, depth + 1);
        else if (additional === false) this.issue(child, `property ${key} is not allowed`);
        else if (isObject(additional)) this.nested(ctx, additional as TypeSchema, value[key], child, depth + 1);
      }
    }
    if (Array.isArray(value)) {
      const items = own(schema, 'items');
      if (isObject(items)) for (let i = 0; i < value.length; i++) this.nested(ctx, items as TypeSchema, value[i], `${pointer}/${i}`, depth + 1);
      const min = own(schema, 'minItems');
      const max = own(schema, 'maxItems');
      if (typeof min === 'number' && value.length < min) this.issue(pointer, `must have at least ${min} item${min === 1 ? '' : 's'}`);
      if (typeof max === 'number' && value.length > max) this.issue(pointer, `must have at most ${max} item${max === 1 ? '' : 's'}`);
      if (own(schema, 'uniqueItems') === true) this.unique(value, pointer);
    }
    const oneOf = own(schema, 'oneOf');
    if (Array.isArray(oneOf)) {
      let count = 0;
      for (const sub of oneOf) if (isObject(sub) && this.matches(ctx, sub as TypeSchema, value, pointer, depth + 1)) count++;
      if (this.run.incomplete) return false;
      if (count !== 1) this.issue(pointer, count === 0 ? 'matches none of the oneOf variants' : 'matches more than one oneOf variant');
    }
    return true;
  }

  /** A value one level down. */
  private nested(ctx: TypeContext, schema: TypeSchema, value: unknown, pointer: string, depth: number): void {
    if (this.issues.length >= 100) return;
    if (depth > MAX_VALUE_DEPTH) {
      this.issue(pointer, `could not be checked completely: it is nested more than ${MAX_VALUE_DEPTH} levels deep`, 'incomplete');
      return;
    }
    this.schema(ctx, schema, value, pointer, depth);
  }
}

/** Runs a validation to the end, adding an issue when it could not be completed. */
function validate(type: ResolvedType, value: unknown, patterns: PatternBudget, partial?: (v: Validator) => void, memo?: ValidationMemo): ValueIssue[] {
  const size = valueSize(value, MAX_VALUE_SIZE, memo);
  if (size > MAX_VALUE_SIZE) return [{ pointer: '', message: `could not be checked completely: it holds more than ${MAX_VALUE_SIZE} values`, reason: 'incomplete' }];
  const run: ValidationRun = { patterns, patternTests: 0, memo, alternatives: ALTERNATIVE_BASE + ALTERNATIVE_FACTOR * size, incomplete: false };
  const v = new Validator(run);
  if (partial !== undefined) partial(v);
  else v.resolved(type, value, '', 0);
  if (run.incomplete) {
    v.issues.length = Math.min(v.issues.length, 99);
    v.issues.push({ pointer: '', message: 'could not be checked completely: its type has too many alternatives to check against a value this large', reason: 'incomplete' });
  }
  return v.issues;
}

/** Structural conformance of a JSON value to a type, in a type context. Without a pattern budget, the call has one of its own. */
export function validateValueIn(ctx: TypeContext, typeRef: TypeRef, value: unknown, options: ValidateOptions = {}): ValueIssue[] {
  const r = resolveTypeRef(ctx, typeRef);
  if (r.type === undefined) return [{ pointer: '', message: `type cannot be checked: ${r.error ?? 'unresolved'}`, reason: 'incomplete' }];
  return validateResolved(r.type, value, options);
}

/** Structural conformance of a JSON value to a resolved type. Without a pattern budget, the call has one of its own. Never throws. */
export function validateResolved(type: ResolvedType, value: unknown, options: ValidateOptions = {}): ValueIssue[] {
  return checkValue(type, value, options.patterns ?? new PatternBudget(), options.memo);
}

/** Structural conformance to a resolved type, drawing on a given pattern budget. Never throws. */
export function checkValue(type: ResolvedType, value: unknown, patterns: PatternBudget, memo?: ValidationMemo): ValueIssue[] {
  try {
    return validate(type, value, patterns, undefined, memo);
  } catch (e) {
    return [{ pointer: '', message: `could not be checked: ${e instanceof Error ? e.message : String(e)}`, reason: 'incomplete' }];
  }
}

/**
 * Conformance of a partial object value, as a `patch` step's `with` is
 * compared: each member it names is checked against the type of that member,
 * and members it leaves out are not required. A member that a closed object
 * type does not name is an issue. When the type is not an object type that
 * can be followed, only a value of the wrong kind is reported.
 */
export function validatePartial(type: ResolvedType, value: Record<string, unknown>, options: ValidateOptions = {}): ValueIssue[] {
  return checkPartial(type, value, options.patterns ?? new PatternBudget());
}

/** `validatePartial` drawing on a given pattern budget. */
export function checkPartial(type: ResolvedType, value: Record<string, unknown>, patterns: PatternBudget): ValueIssue[] {
  const t = unwrapNullable(type);
  if (t === undefined || t.kind === 'any') return [];
  if (t.kind !== 'schema') return checkValue(t, value, patterns);
  const schemaType = own(t.schema, 'type');
  if (schemaType !== undefined && !(Array.isArray(schemaType) ? schemaType : [schemaType]).includes('object')) return checkValue(t, value, patterns);
  if (own(t.schema, 'properties') === undefined && own(t.schema, 'additionalProperties') === undefined) return [];
  const out: ValueIssue[] = [];
  for (const key of Object.keys(value)) {
    const member = memberType(t, key);
    const pointer = `/${escapePointerToken(key)}`;
    if (member === 'closed') {
      out.push({ pointer, message: `property ${key} is not allowed` });
      continue;
    }
    if (member === undefined) continue;
    for (const issue of checkValue(member, value[key], patterns)) {
      const shifted: ValueIssue = { pointer: pointer + issue.pointer, message: issue.message };
      if (issue.reason !== undefined) shifted.reason = issue.reason;
      out.push(shifted);
    }
  }
  return out;
}

/**
 * Structural conformance of a JSON value to a type reference used in a
 * linked definition. Returns no issues when the value conforms. Without a
 * pattern budget, the call has one of its own. Never throws.
 */
export function validateValue(linked: Linked | TypeContext, typeRef: TypeRef, value: unknown, options: ValidateOptions = {}): ValueIssue[] {
  try {
    return validateValueIn(toContext(linked), typeRef, value, options);
  } catch (e) {
    return [{ pointer: '', message: `value cannot be checked: ${e instanceof Error ? e.message : String(e)}`, reason: 'incomplete' }];
  }
}

// Static shape queries

/** Resolves named references until a structural type is reached. */
function unwrap(type: ResolvedType | undefined): ResolvedType | undefined {
  // Follows references without other structure; a loop of them has no structure and is unknown.
  const seen = new Set<object>();
  let t = type;
  while (t !== undefined && t.kind === 'schema') {
    const ref = asString(own(t.schema, '$ref'));
    if (ref === undefined || own(t.schema, 'type') !== undefined || own(t.schema, 'properties') !== undefined) return t;
    if (seen.has(t.schema)) return undefined;
    seen.add(t.schema);
    t = resolveSchemaRef(t.context, ref).type;
  }
  return t;
}

/** Whether a type is a list: true, false, or undefined when it cannot be told statically. */
export function isListType(type: ResolvedType | undefined): boolean | undefined {
  const t = unwrap(type);
  if (t === undefined) return undefined;
  switch (t.kind) {
    case 'any': return undefined;
    case 'list': return true;
    case 'nullable': return isListType(t.inner);
    case 'primitive': return false;
    case 'schema': {
      const ty = own(t.schema, 'type');
      if (ty === undefined) return undefined;
      const names = (Array.isArray(ty) ? ty : [ty]).filter((n) => n !== 'null');
      if (names.length === 0) return false;
      if (names.every((n) => n === 'array')) return true;
      if (names.includes('array')) return undefined;
      return false;
    }
  }
}

function unwrapNullable(type: ResolvedType | undefined): ResolvedType | undefined {
  let t = unwrap(type);
  if (t !== undefined && t.kind === 'nullable') t = unwrap(t.inner);
  return t;
}

/** The values a type lists as known, with the type, reached through names and nullability; undefined for a type that lists none. */
export function knownValues(type: ResolvedType | undefined): { values: readonly string[]; type: ResolvedType & { kind: 'schema' } } | undefined {
  const t = unwrapNullable(type);
  if (t === undefined || t.kind !== 'schema') return undefined;
  const known = own(t.schema, 'known');
  if (!Array.isArray(known)) return undefined;
  return { values: known.filter((v): v is string => typeof v === 'string'), type: t };
}

/** The type of member `name` of an object type: its schema, `closed` when a closed object has no such member, or undefined when unknown. */
function memberType(t: ResolvedType & { kind: 'schema' }, name: string): ResolvedType | 'closed' | undefined {
  const prop = own(own(t.schema, 'properties'), name);
  if (isObject(prop)) return { kind: 'schema', schema: prop as TypeSchema, context: t.context };
  const additional = own(t.schema, 'additionalProperties');
  if (isObject(additional)) return { kind: 'schema', schema: additional as TypeSchema, context: t.context };
  if (additional === false) return 'closed';
  return undefined;
}

/** The element type of a list type, or undefined when it cannot be followed. */
function elementType(type: ResolvedType | undefined): ResolvedType | undefined {
  const t = unwrapNullable(type);
  if (t === undefined) return undefined;
  if (t.kind === 'list') return t.items;
  if (t.kind === 'schema' && isListType(t) === true) {
    const items = own(t.schema, 'items');
    return isObject(items) ? { kind: 'schema', schema: items as TypeSchema, context: t.context } : { kind: 'any' };
  }
  return undefined;
}

/**
 * The type found by following a path from a type: a name follows an object
 * property, and a selector (`[field=expression]`, given as an object) follows
 * the element type of a list. Undefined when the type cannot be followed:
 * `any`, an untyped or mixed schema, a union, or a member the type does not
 * name.
 */
export function typeAtPath(type: ResolvedType | undefined, segments: readonly (string | PathSegment)[]): ResolvedType | undefined {
  let current = type;
  for (const seg of segments) {
    if (typeof seg !== 'string') {
      current = elementType(current);
      if (current === undefined) return undefined;
      continue;
    }
    const t = unwrapNullable(current);
    if (t === undefined || t.kind !== 'schema') return undefined;
    const member = memberType(t, seg);
    if (member === undefined || member === 'closed') return undefined;
    current = member;
  }
  return current;
}

/** The element type of a list type reached by `typeAtPath`, or undefined when it cannot be followed. */
export function elementTypeOf(type: ResolvedType | undefined): ResolvedType | undefined {
  return elementType(type);
}

// Static types

/**
 * Static types (expressions.md, "Types from type references") of type
 * references written in a type context and in the catalogs reached from it.
 * Names resolve where the reference was written: a `$ref` inside a catalog
 * type resolves in that catalog, and an alias in a catalog through that
 * catalog's own uses. Types built by one instance keep their identity, so
 * types that refer to themselves compare in bounded time.
 */
export interface StaticTypes {
  /** The static type of a type reference written in `ctx`, by default the root context. */
  fromRef(ref: unknown, ctx?: TypeContext): StaticType;
  /** The closed map type of a field map written in `ctx`, by default the root context. */
  fieldMap(fields: unknown, ctx?: TypeContext): MapType;
}

const QUALIFIED = /^@(\d+):([\s\S]*)$/;

/** Members of one `oneOf` the engine builds a union from at once; larger lists are grouped. */
const ONE_OF_GROUP = 32;

/** An `enum` with more values than one union is built from, in a schema whose static type the enum gives. */
function largeEnum(schema: Record<string, unknown>): boolean {
  const values = schema['enum'];
  return Array.isArray(values) && values.length > ONE_OF_GROUP && schema['$ref'] === undefined && schema['type'] === undefined;
}

/** A `oneOf` list split into nested groups of at most `ONE_OF_GROUP` members, which give the same union. */
function groupOneOf(members: unknown[]): unknown[] {
  let level = members;
  while (level.length > ONE_OF_GROUP) {
    const next: unknown[] = [];
    for (let i = 0; i < level.length; i += ONE_OF_GROUP) next.push({ oneOf: level.slice(i, i + ONE_OF_GROUP) });
    level = next;
  }
  return level;
}

export function staticTypes(root: TypeContext): StaticTypes {
  const contexts: TypeContext[] = [root];
  const byKey = new Map<object, number>();
  const qualifiedSchemas: WeakMap<object, unknown>[] = [new WeakMap()];
  const keyOf = (ctx: TypeContext): object => ctx.catalog ?? ctx.types;
  byKey.set(keyOf(root), 0);

  const indexOf = (ctx: TypeContext): number => {
    const key = keyOf(ctx);
    let n = byKey.get(key);
    if (n === undefined) {
      n = contexts.length;
      contexts.push(ctx);
      qualifiedSchemas.push(new WeakMap());
      byKey.set(key, n);
    }
    return n;
  };

  /** Whether a schema holds, at any depth, a `oneOf` with more members than one union is built from. */
  const largeOneOf = new WeakMap<object, boolean>();
  const hasLargeOneOf = (schema: unknown, depth = 0): boolean => {
    if (!isObject(schema) || depth > 256) return false;
    const hit = largeOneOf.get(schema);
    if (hit !== undefined) return hit;
    largeOneOf.set(schema, false);
    const nested = (v: unknown): boolean => hasLargeOneOf(v, depth + 1);
    const oneOf = schema['oneOf'];
    const props = schema['properties'];
    const found =
      largeEnum(schema) ||
      (Array.isArray(oneOf) && (oneOf.length > ONE_OF_GROUP || oneOf.some(nested))) ||
      (isObject(props) && Object.keys(props).some((k) => nested(props[k]))) ||
      nested(schema['items']) ||
      nested(schema['additionalProperties']);
    largeOneOf.set(schema, found);
    return found;
  };

  /**
   * A copy of a schema whose `$ref`s name the context they were written in,
   * and whose large `oneOf` lists are split into nested groups. The union of
   * the members is the same however they are grouped, and a group that does
   * not name a member is passed over at once, so reading the members of a
   * union of thousands of types costs time in proportion to its size. A
   * schema of the root context that needs neither is used as it is.
   */
  const qualify = (schema: unknown, n: number, depth = 0): unknown => {
    // A checked document is at most 256 levels deep, so a schema in it is qualified all the way down.
    if (!isObject(schema) || depth > 256) return schema;
    if (n === 0 && !hasLargeOneOf(schema)) return schema;
    const cache = qualifiedSchemas[n]!;
    const hit = cache.get(schema);
    if (hit !== undefined) return hit;
    const out: Record<string, unknown> = {};
    cache.set(schema, out);
    if (largeEnum(schema)) {
      // A large enum gives the union of the types of its values, which the same values as constants give in groups.
      setOwn(out, 'oneOf', groupOneOf((schema['enum'] as unknown[]).map((value) => ({ const: value }))));
      return out;
    }
    for (const key of Object.keys(schema)) {
      const v = schema[key];
      if (key === '$ref' && typeof v === 'string' && n > 0) setOwn(out, key, `@${n}:${v}`);
      else if (key === 'properties' && isObject(v)) {
        const props: Record<string, unknown> = {};
        for (const name of Object.keys(v)) setOwn(props, name, qualify(v[name], n, depth + 1));
        setOwn(out, key, props);
      } else if ((key === 'items' || key === 'additionalProperties') && isObject(v)) setOwn(out, key, qualify(v, n, depth + 1));
      else if (key === 'oneOf' && Array.isArray(v)) setOwn(out, key, groupOneOf(v.map((m) => qualify(m, n, depth + 1))));
      else setOwn(out, key, v);
    }
    return out;
  };

  const qualifyRef = (ref: unknown, ctx: TypeContext): unknown => {
    const n = indexOf(ctx);
    if (n === 0) return qualify(ref, 0);
    if (typeof ref === 'string') {
      const parsed = parseTypeRef(ref);
      if (parsed === undefined || (parsed.alias === undefined && (PRIMITIVES as readonly string[]).includes(parsed.base))) return ref;
      return `@${n}:${ref}`;
    }
    return qualify(ref, n);
  };

  const resolve = (ref: string): unknown => {
    let ctx = root;
    let name = ref;
    const m = QUALIFIED.exec(ref);
    if (m !== null) {
      ctx = contexts[Number(m[1])] ?? root;
      name = m[2]!;
    }
    // The engine asks for a type name, `alias:TypeName`, or a `$ref` value.
    const r = name.startsWith('#/') ? resolveSchemaRef(ctx, name) : resolveTypeRef(ctx, name);
    let t = r.type;
    // A chain of plain references is followed here, in a loop, so the engine never recurses along it.
    const seen = new Set<object>();
    while (t !== undefined && t.kind === 'schema' && isPureRef(t.schema as Record<string, unknown>) && typeof t.schema.$ref === 'string') {
      if (seen.has(t.schema)) return undefined;
      seen.add(t.schema);
      t = resolveSchemaRef(t.context, t.schema.$ref).type;
    }
    if (t === undefined || t.kind !== 'schema') return undefined;
    return qualifyRef(t.schema, t.context);
  };

  const engine = createTypeContext(resolve);
  return {
    fromRef: (ref, ctx = root) => {
      try {
        return engine.fromRef(qualifyRef(ref, ctx));
      } catch {
        return ANY;
      }
    },
    fieldMap: (fields, ctx = root) => {
      const members = new Map<string, () => StaticType>();
      for (const [name, field] of entriesOf(fields)) {
        members.set(name, () => {
          if (!isObject(field)) return ANY;
          try {
            return engine.fromRef(qualifyRef(field['type'], ctx));
          } catch {
            return ANY;
          }
        });
      }
      return mapOf(members);
    },
  };
}

/** True when two type references are written the same way, ignoring property order. */
export function sameTypeRef(a: unknown, b: unknown): boolean {
  return jsonEqual(a, b);
}

// JSON Schema export

const JSON_SCHEMA_DIALECT = 'https://json-schema.org/draft/2020-12/schema';

class SchemaExporter {
  readonly defs = dict<unknown>();
  /** Named types met but not yet exported. They are exported one after another, so a long chain of names needs no deep recursion. */
  private readonly pending: { ctx: TypeContext; schema: TypeSchema; key: string }[] = [];

  key(ctx: TypeContext, name: string): string {
    return ctx.catalogId !== undefined ? `${ctx.catalogId}:${name}` : name;
  }

  named(ctx: TypeContext, name: string, schema: TypeSchema): Record<string, unknown> {
    const key = this.key(ctx, name);
    if (!Object.hasOwn(this.defs, key)) {
      setOwn(this.defs, key, {});
      this.pending.push({ ctx, schema, key });
    }
    return { $ref: `#/$defs/${escapePointerToken(key)}` };
  }

  resolved(type: ResolvedType, depth: number): Record<string, unknown> {
    switch (type.kind) {
      case 'any': return {};
      case 'primitive':
        switch (type.name) {
          case 'date': return { type: 'string', format: 'date' };
          case 'datetime': return { type: 'string', format: 'date-time' };
          case 'duration': return { type: 'string', format: 'duration' };
          default: return { type: type.name };
        }
      case 'list': return { type: 'array', items: this.resolved(type.items, depth + 1) };
      case 'nullable': {
        const inner = this.resolved(type.inner, depth + 1);
        if (Object.keys(inner).length === 0) return inner;
        return { anyOf: [inner, { type: 'null' }] };
      }
      case 'schema':
        if (type.name !== undefined) return this.named(type.context, type.name, type.schema);
        return this.schema(type.context, type.schema, depth);
    }
  }

  schema(ctx: TypeContext, schema: TypeSchema, depth: number): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (!isObject(schema)) return out;
    // A checked document is at most 256 levels deep, so this is never reached for one; past it nothing is accepted.
    if (depth > 256) return { not: {} };
    for (const key of Object.keys(schema)) {
      const value = (schema as Record<string, unknown>)[key];
      switch (key) {
        case '$ref': {
          const r = typeof value === 'string' ? resolveSchemaRef(ctx, value) : { error: 'bad $ref' };
          if (r.type !== undefined) {
            const resolved = this.resolved(r.type, depth + 1);
            for (const k of Object.keys(resolved)) setOwn(out, k, resolved[k]);
          }
          break;
        }
        case 'properties': {
          const props: Record<string, unknown> = {};
          for (const [name, sub] of entriesOf(value)) setOwn(props, name, this.schema(ctx, sub as TypeSchema, depth + 1));
          out['properties'] = props;
          break;
        }
        case 'items':
        case 'additionalProperties':
          out[key] = isObject(value) ? this.schema(ctx, value as TypeSchema, depth + 1) : value;
          break;
        case 'oneOf':
          out[key] = Array.isArray(value) ? value.map((sub) => this.schema(ctx, sub as TypeSchema, depth + 1)) : value;
          break;
        case 'known':
          // Known values do not limit a value; JSON Schema says the same with examples.
          out['examples'] = value;
          break;
        default:
          setOwn(out, key, value);
      }
    }
    return out;
  }

  fieldMap(ctx: TypeContext, fields: FieldMap): Record<string, unknown> {
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const [name, field] of entriesOf(fields)) {
      const r = resolveTypeRef(ctx, own(field, 'type') as TypeRef);
      const prop = r.type !== undefined ? this.resolved(r.type, 0) : {};
      const description = asString(own(field, 'description'));
      if (description !== undefined) prop['description'] = description;
      if (hasDefault(field)) prop['default'] = own(field, 'default');
      setOwn(properties, name, prop);
      if (isRequiredField(field)) required.push(name);
    }
    const out: Record<string, unknown> = { type: 'object', properties, additionalProperties: false };
    if (required.length > 0) out['required'] = required;
    return out;
  }

  finish(root: Record<string, unknown>): Record<string, unknown> {
    while (this.pending.length > 0) {
      const { ctx, schema, key } = this.pending.pop()!;
      setOwn(this.defs, key, this.schema(ctx, schema, 0));
    }
    const out: Record<string, unknown> = { $schema: JSON_SCHEMA_DIALECT, ...root };
    if (Object.keys(this.defs).length > 0) {
      const defs: Record<string, unknown> = {};
      for (const key of Object.keys(this.defs).sort()) setOwn(defs, key, this.defs[key]);
      out['$defs'] = defs;
    }
    return out;
  }
}

function hasDefault(field: unknown): boolean {
  return isObject(field) && Object.hasOwn(field, 'default');
}

/** Whether a field must be supplied: `required` defaults to true, and a field with a default is optional. */
export function isRequiredField(field: unknown): boolean {
  if (hasDefault(field)) return false;
  return own(field, 'required') !== false;
}

/**
 * A self-contained JSON Schema (2020-12) for a type reference. Named types
 * are collected under `$defs`: definition types by name, catalog types as
 * `catalogId:TypeName`. Unresolved references become `{}`. Never throws.
 */
export function toJsonSchema(linked: Linked | TypeContext, typeRef: TypeRef): Record<string, unknown> {
  const exporter = new SchemaExporter();
  try {
    const r = resolveTypeRef(toContext(linked), typeRef);
    return exporter.finish(r.type !== undefined ? exporter.resolved(r.type, 0) : {});
  } catch {
    // A schema that could not be made accepts nothing, rather than everything.
    return { $schema: JSON_SCHEMA_DIALECT, not: {} };
  }
}

/** A JSON Schema (2020-12) object schema for a field map, such as an action input. Never throws. */
export function fieldMapToJsonSchema(linked: Linked | TypeContext, fields: FieldMap | undefined): Record<string, unknown> {
  const exporter = new SchemaExporter();
  try {
    return exporter.finish(exporter.fieldMap(toContext(linked), fields ?? {}));
  } catch {
    // A schema that could not be made accepts nothing, rather than every object.
    return { $schema: JSON_SCHEMA_DIALECT, not: {} };
  }
}
