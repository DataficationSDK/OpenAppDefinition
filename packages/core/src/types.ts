/**
 * Type references: parsing, resolution, structural validation of JSON
 * values, and conversion to self-contained standard JSON Schema.
 */
import type { Diagnostics } from './diagnostics.ts';
import { isDate, isDateTime, isDuration, isUri } from './formats.ts';
import type { Linked } from './link.ts';
import type { Catalog, Definition, FieldMap, TypeRef, TypeSchema } from './model.ts';
import { escapePointerToken, joinPointer } from './pointer.ts';
import { asString, dict, entriesOf, isObject, jsonEqual, own, setOwn } from './util.ts';

export type PrimitiveName = 'string' | 'number' | 'integer' | 'boolean' | 'date' | 'datetime' | 'duration' | 'any';

export const PRIMITIVES: readonly PrimitiveName[] = ['string', 'number', 'integer', 'boolean', 'date', 'datetime', 'duration', 'any'];

export const ALLOWED_FORMATS: readonly string[] = ['date', 'date-time', 'duration', 'uri'];

/** Where type names resolve: a definition (with its catalogs) or a catalog. */
export interface TypeContext {
  kind: 'typeContext';
  /** Types visible as `Name` and `#/types/Name`. */
  types: Record<string, TypeSchema>;
  /** Catalogs visible as `alias:TypeName`. Present only for definitions. */
  catalogs?: Record<string, Catalog>;
  /** The catalog id when this is a catalog context. */
  catalogId?: string;
}

export function definitionTypeContext(source: Linked | Definition): TypeContext {
  const isLinked = isObject(source) && Object.hasOwn(source, 'definition') && Object.hasOwn(source, 'catalogs');
  const definition = isLinked ? (source as Linked).definition : (source as Definition);
  const types = own(definition, 'types');
  return {
    kind: 'typeContext',
    types: isObject(types) ? (types as Record<string, TypeSchema>) : dict<TypeSchema>(),
    catalogs: isLinked ? (source as Linked).catalogs : dict<Catalog>(),
  };
}

export function catalogTypeContext(catalog: Catalog): TypeContext {
  const types = own(catalog, 'types');
  const ctx: TypeContext = { kind: 'typeContext', types: isObject(types) ? (types as Record<string, TypeSchema>) : dict<TypeSchema>() };
  const id = asString(own(catalog, 'id'));
  if (id !== undefined) ctx.catalogId = id;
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
}

function namedType(ctx: TypeContext, name: string, alias: string | undefined): Resolution {
  if (alias !== undefined) {
    if (ctx.catalogs === undefined) return { error: `catalog type ${alias}:${name} cannot be referenced here; use ${name}` };
    const catalog = own(ctx.catalogs, alias) as Catalog | undefined;
    if (catalog === undefined) return { error: `unknown catalog alias ${alias}` };
    const inner = catalogTypeContext(catalog);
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
  if (base.type === undefined) return base;
  let type = base.type;
  if (parsed.list) type = { kind: 'list', items: type };
  if (parsed.nullable) type = { kind: 'nullable', inner: type };
  return { type };
}

/** Resolves a schema `$ref` (`#/types/Name`, or `alias:TypeName` in a definition). */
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
  if (depth > 64) return;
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
  if (typeof pattern === 'string' && compilePattern(pattern) === undefined) {
    diags.add('type.invalid', joinPointer(pointer, 'pattern'), 'pattern is not a valid regular expression');
  }
  for (const [name, sub] of entriesOf(schema['properties'])) {
    if (isObject(sub)) checkSchema(ctx, sub, joinPointer(pointer, 'properties', name), diags, depth + 1);
  }
  if (isObject(schema['items'])) checkSchema(ctx, schema['items'], joinPointer(pointer, 'items'), diags, depth + 1);
  if (isObject(schema['additionalProperties'])) checkSchema(ctx, schema['additionalProperties'], joinPointer(pointer, 'additionalProperties'), diags, depth + 1);
  const oneOf = schema['oneOf'];
  if (Array.isArray(oneOf)) oneOf.forEach((sub, i) => { if (isObject(sub)) checkSchema(ctx, sub, joinPointer(pointer, 'oneOf', i), diags, depth + 1); });
}

/** Reports every problem in a `types` object, including chains of `$ref` that never reach a schema. */
export function checkTypes(ctx: TypeContext, types: unknown, pointer: string, diags: Diagnostics): void {
  for (const [name, schema] of entriesOf(types)) {
    if (isObject(schema)) checkSchema(ctx, schema, joinPointer(pointer, name), diags, 0);
  }
  // A type that is only a $ref to another such type, around a loop, has no meaning.
  const reported = new Set<string>();
  for (const [name] of entriesOf(types)) {
    if (reported.has(name)) continue;
    const seen = new Set<string>([name]);
    let current = own(types, name);
    for (;;) {
      if (!isObject(current) || typeof current['$ref'] !== 'string') break;
      const m = /^#\/types\/([A-Z][a-zA-Z0-9]*)$/.exec(current['$ref']);
      if (m === null) break;
      const keys = Object.keys(current).filter((k) => k !== '$ref' && k !== 'description' && k !== 'title' && k !== 'default');
      if (keys.length > 0) break;
      if (seen.has(m[1]!)) {
        if (m[1] === name) {
          diags.add('type.cycle', joinPointer(pointer, name, '$ref'), `type ${name} refers to itself through ${[...seen, name].join(' -> ')} without defining a value`);
          for (const member of seen) reported.add(member);
        }
        break;
      }
      seen.add(m[1]!);
      current = own(types, m[1]!);
    }
  }
}

const patternCache = new Map<string, RegExp | null>();

function compilePattern(pattern: string): RegExp | undefined {
  let re = patternCache.get(pattern);
  if (re === undefined) {
    try {
      re = new RegExp(pattern, 'u');
    } catch {
      re = null;
    }
    if (patternCache.size > 1000) patternCache.clear();
    patternCache.set(pattern, re);
  }
  return re ?? undefined;
}

// Value validation

export interface ValueIssue {
  /** JSON Pointer into the value. */
  pointer: string;
  message: string;
}

const MAX_VALUE_DEPTH = 256;
const MAX_REF_DEPTH = 64;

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

class Validator {
  readonly issues: ValueIssue[] = [];
  private budget = 100000;

  issue(pointer: string, message: string): void {
    if (this.issues.length < 100) this.issues.push({ pointer, message });
  }

  resolved(type: ResolvedType, value: unknown, pointer: string, depth: number, refs: number): void {
    if (--this.budget < 0) return;
    if (depth > MAX_VALUE_DEPTH) {
      this.issue(pointer, 'value is nested too deeply to check');
      return;
    }
    switch (type.kind) {
      case 'any':
        return;
      case 'nullable':
        if (value !== null) this.resolved(type.inner, value, pointer, depth, refs);
        return;
      case 'list':
        if (!Array.isArray(value)) {
          this.issue(pointer, `expected an array, found ${kindName(value)}`);
          return;
        }
        value.forEach((item, i) => this.resolved(type.items, item, `${pointer}/${i}`, depth + 1, refs));
        return;
      case 'primitive':
        this.primitive(type.name, value, pointer);
        return;
      case 'schema':
        this.schema(type.context, type.schema, value, pointer, depth, refs);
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

  matches(ctx: TypeContext, schema: TypeSchema, value: unknown, depth: number, refs: number): boolean {
    const sub = new Validator();
    sub.budget = Math.min(this.budget, 10000);
    sub.schema(ctx, schema, value, '', depth, refs);
    this.budget -= 1;
    return sub.issues.length === 0;
  }

  schema(ctx: TypeContext, schema: TypeSchema, value: unknown, pointer: string, depth: number, refs: number): void {
    if (!isObject(schema)) return;
    const ref = asString(own(schema, '$ref'));
    if (ref !== undefined) {
      if (refs > MAX_REF_DEPTH) {
        this.issue(pointer, 'type references nest too deeply to check');
        return;
      }
      const r = resolveSchemaRef(ctx, ref);
      if (r.type !== undefined) this.resolved(r.type, value, pointer, depth, refs + 1);
    }
    const type = own(schema, 'type');
    if (type !== undefined) {
      const names = Array.isArray(type) ? type : [type];
      if (!names.some((n) => jsonTypeMatches(n, value))) {
        this.issue(pointer, `expected ${names.join(' or ')}, found ${kindName(value)}`);
        return;
      }
    }
    const en = own(schema, 'enum');
    if (Array.isArray(en) && !en.some((e) => jsonEqual(e, value))) this.issue(pointer, `must be one of ${en.map((e) => JSON.stringify(e)).join(', ')}`);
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
      if (pattern !== undefined) {
        const re = compilePattern(pattern);
        if (re !== undefined && !re.test(value)) this.issue(pointer, `must match the pattern ${pattern}`);
      }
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
        if (isObject(prop)) this.schema(ctx, prop as TypeSchema, value[key], child, depth + 1, refs);
        else if (additional === false) this.issue(child, `property ${key} is not allowed`);
        else if (isObject(additional)) this.schema(ctx, additional as TypeSchema, value[key], child, depth + 1, refs);
      }
    }
    if (Array.isArray(value)) {
      const items = own(schema, 'items');
      if (isObject(items)) value.forEach((item, i) => this.schema(ctx, items as TypeSchema, item, `${pointer}/${i}`, depth + 1, refs));
    }
    const oneOf = own(schema, 'oneOf');
    if (Array.isArray(oneOf)) {
      const count = oneOf.filter((sub) => isObject(sub) && this.matches(ctx, sub as TypeSchema, value, depth + 1, refs)).length;
      if (count !== 1) this.issue(pointer, count === 0 ? 'matches none of the oneOf variants' : 'matches more than one oneOf variant');
    }
  }
}

/** Structural conformance of a JSON value to a type, in a type context. */
export function validateValueIn(ctx: TypeContext, typeRef: TypeRef, value: unknown): ValueIssue[] {
  const r = resolveTypeRef(ctx, typeRef);
  if (r.type === undefined) return [{ pointer: '', message: `type cannot be checked: ${r.error ?? 'unresolved'}` }];
  const v = new Validator();
  v.resolved(r.type, value, '', 0, 0);
  return v.issues;
}

/**
 * Structural conformance of a JSON value to a type reference used in a
 * linked definition. Returns no issues when the value conforms. Never throws.
 */
export function validateValue(linked: Linked | TypeContext, typeRef: TypeRef, value: unknown): ValueIssue[] {
  try {
    return validateValueIn(toContext(linked), typeRef, value);
  } catch (e) {
    return [{ pointer: '', message: `value cannot be checked: ${e instanceof Error ? e.message : String(e)}` }];
  }
}

// Static shape queries

/** Resolves named references until a structural type is reached. */
function unwrap(type: ResolvedType | undefined, hops = 0): ResolvedType | undefined {
  if (type === undefined || hops > MAX_REF_DEPTH) return undefined;
  if (type.kind === 'schema') {
    const ref = asString(own(type.schema, '$ref'));
    if (ref !== undefined && own(type.schema, 'type') === undefined && own(type.schema, 'properties') === undefined) {
      return unwrap(resolveSchemaRef(type.context, ref).type, hops + 1);
    }
  }
  return type;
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

/** The type found by following object property names, or undefined when unknown. */
export function typeAtPath(type: ResolvedType | undefined, segments: readonly string[]): ResolvedType | undefined {
  let current = type;
  for (const seg of segments) {
    let t = unwrap(current);
    if (t !== undefined && t.kind === 'nullable') t = unwrap(t.inner);
    if (t === undefined || t.kind !== 'schema') return undefined;
    const prop = own(own(t.schema, 'properties'), seg);
    if (isObject(prop)) {
      current = { kind: 'schema', schema: prop as TypeSchema, context: t.context };
      continue;
    }
    const additional = own(t.schema, 'additionalProperties');
    if (isObject(additional)) {
      current = { kind: 'schema', schema: additional as TypeSchema, context: t.context };
      continue;
    }
    return undefined;
  }
  return current;
}

/** True when two type references are written the same way, ignoring property order. */
export function sameTypeRef(a: unknown, b: unknown): boolean {
  return jsonEqual(a, b);
}

// JSON Schema export

const JSON_SCHEMA_DIALECT = 'https://json-schema.org/draft/2020-12/schema';

class SchemaExporter {
  readonly defs = dict<unknown>();

  key(ctx: TypeContext, name: string): string {
    return ctx.catalogId !== undefined ? `${ctx.catalogId}:${name}` : name;
  }

  named(ctx: TypeContext, name: string, schema: TypeSchema): Record<string, unknown> {
    const key = this.key(ctx, name);
    if (!Object.hasOwn(this.defs, key)) {
      setOwn(this.defs, key, {});
      setOwn(this.defs, key, this.schema(ctx, schema, 0));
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
    if (!isObject(schema) || depth > 64) return out;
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
    return { $schema: JSON_SCHEMA_DIALECT };
  }
}

/** A JSON Schema (2020-12) object schema for a field map, such as an action input. Never throws. */
export function fieldMapToJsonSchema(linked: Linked | TypeContext, fields: FieldMap | undefined): Record<string, unknown> {
  const exporter = new SchemaExporter();
  try {
    return exporter.finish(exporter.fieldMap(toContext(linked), fields ?? {}));
  } catch {
    return { $schema: JSON_SCHEMA_DIALECT, type: 'object' };
  }
}
