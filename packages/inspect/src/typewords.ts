/**
 * Type references in words (`Transaction[]?` is "a list of transactions, or
 * nothing") and the coarse kind of value a type holds, used to choose words
 * such as "is after" for dates.
 */
import { parseTypeRef, resolveTypeRef, typeAtPath } from '@openappdefinition/core';
import type { Linked, ResolvedType, TypeRef } from '@openappdefinition/core';
import type { Text } from './model.ts';
import { article, cat, joinList, lit, plural, singular, t, words } from './text.ts';

/** The coarse kind of a value: enough to choose wording, never to validate. */
export type Kind = 'number' | 'string' | 'boolean' | 'date' | 'list' | 'map' | 'null' | 'unknown';

const PRIMITIVE_WORDS: Record<string, [string, string]> = {
  string: ['text', 'text values'],
  number: ['a number', 'numbers'],
  integer: ['a whole number', 'whole numbers'],
  boolean: ['yes or no', 'yes or no values'],
  date: ['a date', 'dates'],
  datetime: ['a date and time', 'dates and times'],
  duration: ['a length of time', 'lengths of time'],
  any: ['any value', 'values of any kind'],
};

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function schemaWords(schema: Record<string, unknown>, many: boolean): string {
  const en = schema['enum'];
  if (Array.isArray(en) && en.length > 0 && en.length <= 8 && en.every((e) => typeof e === 'string' || typeof e === 'number')) {
    return many ? 'values from a fixed set' : 'one of a fixed set of values';
  }
  const ref = schema['$ref'];
  if (typeof ref === 'string') {
    const m = /(?:^#\/types\/|:)([A-Z][a-zA-Z0-9]*)$/.exec(ref);
    if (m !== null) return many ? plural(words(m[1]!)) : `${article(words(m[1]!))} ${words(m[1]!)}`;
  }
  const type = schema['type'];
  const names = (Array.isArray(type) ? type : [type]).filter((n): n is string => typeof n === 'string' && n !== 'null');
  const nullable = Array.isArray(type) && type.includes('null');
  let base: [string, string] | undefined;
  if (names.length === 1) {
    const n = names[0]!;
    const format = schema['format'];
    if (n === 'string' && format === 'date') base = PRIMITIVE_WORDS['date'];
    else if (n === 'string' && format === 'date-time') base = PRIMITIVE_WORDS['datetime'];
    else if (n === 'string' && format === 'duration') base = PRIMITIVE_WORDS['duration'];
    else if (n === 'string' && format === 'uri') base = ['a web address', 'web addresses'];
    else if (n === 'object') base = ['a record', 'records'];
    else if (n === 'array') base = ['a list', 'lists'];
    else base = PRIMITIVE_WORDS[n];
  } else if (Array.isArray(schema['oneOf'])) base = ['one of several shapes of record', 'records of several shapes'];
  const w = base === undefined ? (many ? 'values' : 'a value') : many ? base[1] : base[0];
  return nullable ? `${w}, or nothing` : w;
}

/** A type reference in words. */
export function typeWords(ref: TypeRef | unknown): Text {
  if (isObj(ref)) {
    const en = ref['enum'];
    if (Array.isArray(en) && en.length > 0 && en.length <= 8 && en.every((e) => typeof e === 'string')) {
      return cat('one of ', joinList(en.map((e) => [lit(e as string)]), 'or'));
    }
    return [t(schemaWords(ref, false))];
  }
  if (typeof ref !== 'string') return [t('a value of an unknown type')];
  const parsed = parseTypeRef(ref);
  if (parsed === undefined) return cat('a value of the type ', lit(ref));
  const prim = parsed.alias === undefined ? PRIMITIVE_WORDS[parsed.base] : undefined;
  const w = words(parsed.base);
  const one = prim !== undefined ? prim[0] : singular(w) !== undefined ? w : `${article(w)} ${w}`;
  const many = prim !== undefined ? prim[1] : plural(words(parsed.base));
  let out = parsed.list ? `a list of ${many}` : one;
  if (parsed.nullable) out += ', or nothing';
  return [t(out)];
}


function kindOfResolved(type: ResolvedType | undefined, depth = 0): Kind {
  if (type === undefined || depth > 32) return 'unknown';
  switch (type.kind) {
    case 'any': return 'unknown';
    case 'list': return 'list';
    case 'nullable': return kindOfResolved(type.inner, depth + 1);
    case 'primitive':
      switch (type.name) {
        case 'number':
        case 'integer': return 'number';
        case 'boolean': return 'boolean';
        case 'date':
        case 'datetime': return 'date';
        default: return 'string';
      }
    case 'schema': {
      const s = type.schema as Record<string, unknown>;
      if (typeof s['$ref'] === 'string' && s['type'] === undefined) {
        const r = resolveTypeRef(type.context, s['$ref'].startsWith('#/types/') ? s['$ref'].slice(8) : s['$ref']);
        return kindOfResolved(r.type, depth + 1);
      }
      const ty = s['type'];
      const names = (Array.isArray(ty) ? ty : [ty]).filter((n) => typeof n === 'string' && n !== 'null');
      if (names.length !== 1) return 'unknown';
      const n = names[0];
      if (n === 'string') return s['format'] === 'date' || s['format'] === 'date-time' ? 'date' : 'string';
      if (n === 'number' || n === 'integer') return 'number';
      if (n === 'boolean') return 'boolean';
      if (n === 'array') return 'list';
      if (n === 'object') return 'map';
      return 'unknown';
    }
  }
}

/** The kind of a type reference in a linked definition, optionally after following property names. */
export function kindOfType(linked: Linked | undefined, ref: unknown, path: readonly string[] = []): Kind {
  if (ref === undefined) return 'unknown';
  try {
    const r = linked !== undefined ? resolveTypeRef(linked, ref as TypeRef) : resolveTypeRef({ kind: 'typeContext', types: {} }, ref as TypeRef);
    if (r.type === undefined) return 'unknown';
    return kindOfResolved(path.length === 0 ? r.type : typeAtPath(r.type, path));
  } catch {
    return 'unknown';
  }
}
