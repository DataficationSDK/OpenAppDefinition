/**
 * Keeping a sample document's dates at their distance from today.
 *
 * A sample document may say, at its top level, which day its dates were
 * written for: `"$asOf": "2026-11-13"`. Every value whose declared type is a
 * date or a date-time is then moved by the whole number of weeks from that
 * day to today, so weekdays and the spacing between dates are kept, and
 * nothing moves while today is that day or earlier. Which values are dates
 * is decided by the declared type alone (an operation's output type, a
 * collection's record type as the definition reads it, the starting data of
 * a demonstration provider), never by how a string looks: a date written
 * inside free text is left as it is.
 */
import { definitionTypeContext, resolveTypeRef, validateValue } from '@openappdefinition/core';
import type { Linked, ResolvedType, TypeContext, TypeRef, TypeSchema } from '@openappdefinition/core';
import { define, isObject, msFromIso } from './util.ts';

/** The top-level key of a sample document that gives the day its dates were written for. */
export const SAMPLE_AS_OF = '$asOf';

const MAX_DEPTH = 32;
const DAY_MS = 86_400_000;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Milliseconds of midnight UTC of a `YYYY-MM-DD` date, or NaN when it is not a real calendar date. */
function dateMs(text: string): number {
  const m = DATE.exec(text);
  if (m === null) return Number.NaN;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const ms = Date.UTC(y, mo - 1, d);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return Number.NaN;
  return ms;
}

function dateText(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Why a value cannot be a sample's `$asOf`, or undefined when it can. */
export function asOfProblem(value: unknown): string | undefined {
  if (typeof value !== 'string' || !Number.isFinite(dateMs(value)) || value < '1900-01-01' || value > '9999-12-31') {
    return `${SAMPLE_AS_OF} must be the day the sample's dates were written for, as a date such as "2026-11-13"`;
  }
  return undefined;
}

/**
 * How many days a sample's dates move: the whole weeks from `asOf` to the
 * day of `now` (an instant on the host's clock, in UTC), as days, and 0 when
 * there is no `asOf`, it is not a date, or today is that day or earlier.
 */
export function daysToMove(asOf: unknown, now: string): number {
  if (typeof asOf !== 'string' || asOfProblem(asOf) !== undefined) return 0;
  const today = msFromIso(now);
  if (!Number.isFinite(today)) return 0;
  const days = Math.floor((Math.floor(today / DAY_MS) * DAY_MS - dateMs(asOf)) / DAY_MS);
  return days <= 0 ? 0 : Math.floor(days / 7) * 7;
}

/** A `YYYY-MM-DD` date moved by `days`; anything that is not a date is returned as it is. */
export function moveDate(value: unknown, days: number): unknown {
  if (days === 0 || typeof value !== 'string') return value;
  const ms = dateMs(value);
  return Number.isFinite(ms) ? dateText(ms + days * DAY_MS) : value;
}

/**
 * A date-time moved by `days` on its own calendar: the date part changes,
 * the time and the offset stay as written. Anything that is not a date-time
 * is returned as it is.
 */
export function moveDateTime(value: unknown, days: number): unknown {
  if (days === 0 || typeof value !== 'string' || !Number.isFinite(msFromIso(value))) return value;
  const ms = dateMs(value.slice(0, 10));
  return Number.isFinite(ms) ? `${dateText(ms + days * DAY_MS)}${value.slice(10)}` : value;
}

/** A schema `$ref` (`#/types/Name` or `alias:Name`) as a type reference resolveTypeRef understands. */
function refName(ref: string): string | undefined {
  const local = /^#\/types\/([A-Z][a-zA-Z0-9]*)$/.exec(ref);
  if (local !== null) return local[1];
  return /^[a-z][a-zA-Z0-9]*:[A-Z][a-zA-Z0-9]*$/.test(ref) ? ref : undefined;
}

function moveResolved(t: ResolvedType, value: unknown, days: number, depth: number): unknown {
  if (depth > MAX_DEPTH) return value;
  switch (t.kind) {
    case 'any':
      return value;
    case 'primitive':
      return t.name === 'date' ? moveDate(value, days) : t.name === 'datetime' ? moveDateTime(value, days) : value;
    case 'list':
      return Array.isArray(value) ? value.map((v) => moveResolved(t.items, v, days, depth + 1)) : value;
    case 'nullable':
      return value === null ? null : moveResolved(t.inner, value, days, depth + 1);
    case 'schema':
      return moveSchema(t.schema, t.context, value, days, depth + 1);
  }
}

function moveSchema(schema: TypeSchema, ctx: TypeContext, value: unknown, days: number, depth: number): unknown {
  if (depth > MAX_DEPTH || !isObject(schema)) return value;
  if (typeof schema.$ref === 'string') {
    const name = refName(schema.$ref);
    const r = name === undefined ? undefined : resolveTypeRef(ctx, name).type;
    return r === undefined ? value : moveResolved(r, value, days, depth + 1);
  }
  if (Array.isArray(schema.oneOf)) {
    // The first alternative the value conforms to is the one it is read as.
    for (const option of schema.oneOf) {
      if (validateValue(ctx, option as TypeRef, value).length === 0) return moveSchema(option, ctx, value, days, depth + 1);
    }
    return value;
  }
  if (typeof value === 'string') {
    if (schema.format === 'date') return moveDate(value, days);
    if (schema.format === 'date-time') return moveDateTime(value, days);
    return value;
  }
  if (Array.isArray(value)) return isObject(schema.items) ? value.map((v) => moveSchema(schema.items!, ctx, v, days, depth + 1)) : value;
  if (isObject(value) && (isObject(schema.properties) || isObject(schema.additionalProperties))) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const own = isObject(schema.properties) && Object.prototype.hasOwnProperty.call(schema.properties, k) ? schema.properties[k] : undefined;
      const sub = own ?? (isObject(schema.additionalProperties) ? schema.additionalProperties : undefined);
      define(out, k, sub === undefined ? v : moveSchema(sub, ctx, v, days, depth + 1));
    }
    return out;
  }
  return value;
}

/** A copy of `value` in which every value its declared `type` reads as a date or a date-time is moved by `days`. */
export function moveDates(ctx: TypeContext, type: TypeRef, value: unknown, days: number): unknown {
  if (days === 0) return value;
  const r = resolveTypeRef(ctx, type).type;
  return r === undefined ? value : moveResolved(r, value, days, 0);
}

/** A record type: a schema and the context its references resolve in. */
export interface RecordType {
  schema: TypeSchema;
  context: TypeContext;
}

/**
 * The type of the records a `core:records` capability's collection holds,
 * as the definition that declares the capability reads them: the item type
 * of the first state entry, in document order, sourced from the
 * capability's `list` (a page whose `items` are the records), else the type
 * of one sourced from its `get`. Undefined when the definition reads the
 * collection into no typed entry.
 */
export function recordTypeOf(node: Linked, alias: string): RecordType | undefined {
  const ctx = definitionTypeContext(node);
  const found: { list?: TypeRef; get?: TypeRef } = {};
  let steps = 0;
  const visit = (v: unknown, depth: number): void => {
    if (depth > MAX_DEPTH || steps++ > 100_000 || (found.list !== undefined && found.get !== undefined)) return;
    if (Array.isArray(v)) {
      for (const x of v) visit(x, depth + 1);
      return;
    }
    if (!isObject(v)) return;
    const source = v['source'];
    if (isObject(source) && (typeof v['type'] === 'string' || isObject(v['type']))) {
      if (source['call'] === `${alias}.list` && found.list === undefined) found.list = v['type'] as TypeRef;
      if (source['call'] === `${alias}.get` && found.get === undefined) found.get = v['type'] as TypeRef;
    }
    for (const x of Object.values(v)) visit(x, depth + 1);
  };
  visit(node.definition, 0);
  const asSchema = (t: ResolvedType | undefined, depth = 0): RecordType | undefined => {
    if (t === undefined || depth > 4) return undefined;
    if (t.kind === 'nullable') return asSchema(t.inner, depth + 1);
    if (t.kind !== 'schema') return undefined;
    const s = t.schema;
    if (typeof s.$ref === 'string') {
      const name = refName(s.$ref);
      return name === undefined ? undefined : asSchema(resolveTypeRef(t.context, name).type, depth + 1);
    }
    return { schema: s, context: t.context };
  };
  if (found.list !== undefined) {
    const page = asSchema(resolveTypeRef(ctx, found.list).type);
    const items = page?.schema.properties?.['items']?.items;
    if (page !== undefined && isObject(items)) return asSchema({ kind: 'schema', schema: items, context: page.context });
  }
  if (found.get !== undefined) return asSchema(resolveTypeRef(ctx, found.get).type);
  return undefined;
}

/** A copy of each record with the values its record type declares dates or date-times moved by `days`. */
export function moveRecords(type: RecordType | undefined, records: unknown, days: number): unknown {
  if (days === 0 || type === undefined || !Array.isArray(records)) return records;
  return records.map((r) => moveSchema(type.schema, type.context, r, days, 0));
}
