/**
 * Checking values a painter sends against the field maps and types of a
 * contract or a view: event payloads, written prop values and view inputs.
 */
import { isRequiredField, validateValue } from '@openappdefinition/core';
import type { FieldMap, TypeContext, TypeRef, ValidationMemo } from '@openappdefinition/core';
import type { Linked } from '@openappdefinition/core';
import { define, isObject, own, toJson } from './json.ts';
import type { Json } from './types.ts';

/** A problem with a value against a type, or `undefined` when it conforms; with a memo, a check made before on a part that cannot change is not made again. */
export function typeProblem(ctx: TypeContext | Linked, type: TypeRef, value: unknown, memo?: ValidationMemo): string | undefined {
  const issues = validateValue(ctx, type, value, memo === undefined ? {} : { memo });
  if (issues.length === 0) return undefined;
  const first = issues[0]!;
  return `${first.pointer === '' ? 'the value' : first.pointer}: ${first.message}`;
}

export type FieldsOutcome = { ok: true; value: Record<string, Json> } | { ok: false; message: string };

/**
 * Checks an object against a field map: no unknown fields (except those in
 * `ignore`, which are dropped), every required field present, every field of
 * its type, and defaults filled in. `null` and `undefined` count as `{}`.
 */
export function checkFields(ctx: TypeContext | Linked, fields: FieldMap, value: unknown, ignore: ReadonlySet<string> = new Set()): FieldsOutcome {
  const given = value === undefined || value === null ? {} : value;
  if (!isObject(given)) return { ok: false, message: 'the payload must be an object' };
  const out: Record<string, Json> = {};
  for (const name of Object.keys(given)) {
    if (ignore.has(name)) continue;
    if (!Object.hasOwn(fields, name)) return { ok: false, message: `${JSON.stringify(name.slice(0, 64))} is not a field here` };
  }
  for (const [name, field] of Object.entries(fields)) {
    if (!isObject(field)) continue;
    if (!Object.hasOwn(given, name) || given[name] === undefined) {
      if (Object.hasOwn(field, 'default')) define(out, name, toJson(own(field, 'default')));
      else if (isRequiredField(field)) return { ok: false, message: `${name} is required` };
      continue;
    }
    const v = given[name];
    const problem = typeProblem(ctx, field.type, v);
    if (problem !== undefined) return { ok: false, message: `${name}: ${problem}` };
    define(out, name, toJson(v));
  }
  return { ok: true, value: out };
}
