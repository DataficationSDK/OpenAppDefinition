/**
 * Validation of values against field maps (action input, operation input,
 * code input, capability config) and type references.
 */
import { validateValue } from '@openappdefinition/core';
import type { FieldMap, Linked, PatternBudget, TypeContext, TypeRef } from '@openappdefinition/core';
import { define, hasOwn, isObject, toJson } from './util.ts';

export type FieldResult = { ok: true; value: Record<string, unknown> } | { ok: false; message: string };

/**
 * Checks an object against a field map: no unknown fields, every required
 * field present, every present field of its type. Absent fields with a
 * `default` get a copy of it. `null` and absent input count as `{}`.
 * `patterns` is the budget the piece of work draws on for pattern checks
 * (one per invocation); a value the validator could not finish checking
 * does not conform.
 */
export function validateFields(ctx: Linked | TypeContext, fields: FieldMap | undefined, value: unknown, patterns?: PatternBudget): FieldResult {
  const map = isObject(fields) ? fields : {};
  if (value === null || value === undefined) value = {};
  if (!isObject(value)) return { ok: false, message: 'the input must be an object' };
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(value)) {
    if (!hasOwn(map, k)) return { ok: false, message: `unknown field ${JSON.stringify(k)}` };
  }
  for (const name of Object.keys(map)) {
    const field = map[name]!;
    if (hasOwn(value, name) && value[name] !== undefined) {
      const issues = validateValue(ctx, field.type, value[name], patterns === undefined ? {} : { patterns });
      if (issues.length > 0) return { ok: false, message: `field ${name}${issues[0]!.pointer}: ${issues[0]!.message}` };
      define(out, name, value[name]);
    } else if (isObject(field) && hasOwn(field, 'default')) {
      define(out, name, toJson(field.default));
    } else if (!isObject(field) || field.required !== false) {
      return { ok: false, message: `missing required field ${name}` };
    }
  }
  return { ok: true, value: out };
}

/** The first problem with a value against a type, or undefined when it conforms. */
export function typeProblem(ctx: Linked | TypeContext, type: TypeRef, value: unknown, patterns?: PatternBudget): string | undefined {
  const issues = validateValue(ctx, type, value, patterns === undefined ? {} : { patterns });
  if (issues.length === 0) return undefined;
  const i = issues[0]!;
  return `${i.pointer === '' ? 'the value' : i.pointer}: ${i.message}`;
}
