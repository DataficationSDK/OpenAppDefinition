/**
 * Finding the core catalog's `FileRef` values in an action's input by its
 * declared types: at any depth, inside lists and objects, and through a
 * named type that is itself a `FileRef`. A file reference is meaningful
 * only to the host that issued it, so an agent's input is checked against
 * the host before an action may use one (`HostConfig.fileRefs`).
 */
import { definitionTypeContext, resolveTypeRef, validateValue } from '@openappdefinition/core';
import type { FieldMap, Linked, ResolvedType, TypeContext, TypeRef, TypeSchema } from '@openappdefinition/core';
import { isObject } from './util.ts';

/** The id of the core catalog. */
export const CORE_CATALOG = 'org.openappdefinition.core';
const MAX_DEPTH = 32;

function isCoreFileRef(t: ResolvedType): boolean {
  return t.kind === 'schema' && t.name === 'FileRef' && t.context.catalogId === CORE_CATALOG;
}

/** A schema `$ref` (`#/types/Name` or `alias:Name`) as a type reference `resolveTypeRef` understands. */
function refName(ref: string): string | undefined {
  const local = /^#\/types\/([A-Z][a-zA-Z0-9]*)$/.exec(ref);
  if (local !== null) return local[1];
  return /^[a-z][a-zA-Z0-9]*:[A-Z][a-zA-Z0-9]*$/.test(ref) ? ref : undefined;
}

function walkRef(ctx: TypeContext, ref: TypeRef, value: unknown, depth: number, out: Record<string, unknown>[]): void {
  if (depth > MAX_DEPTH) return;
  const r = resolveTypeRef(ctx, ref);
  if (r.type !== undefined) walkResolved(r.type, value, depth + 1, out);
}

function walkResolved(t: ResolvedType, value: unknown, depth: number, out: Record<string, unknown>[]): void {
  if (depth > MAX_DEPTH) return;
  switch (t.kind) {
    case 'any':
    case 'primitive':
      return;
    case 'list':
      if (Array.isArray(value)) for (const v of value) walkResolved(t.items, v, depth + 1, out);
      return;
    case 'nullable':
      if (value !== null) walkResolved(t.inner, value, depth + 1, out);
      return;
    case 'schema':
      if (isCoreFileRef(t)) {
        if (isObject(value)) out.push(value);
        return;
      }
      walkSchema(t.schema, t.context, value, depth + 1, out);
  }
}

function walkSchema(schema: TypeSchema, ctx: TypeContext, value: unknown, depth: number, out: Record<string, unknown>[]): void {
  if (depth > MAX_DEPTH || !isObject(schema)) return;
  if (typeof schema.$ref === 'string') {
    const name = refName(schema.$ref);
    if (name !== undefined) walkRef(ctx, name, value, depth + 1, out);
    return;
  }
  if (Array.isArray(schema.oneOf)) {
    // The first alternative the value conforms to is the one it is read as.
    for (const option of schema.oneOf) {
      if (validateValue(ctx, option as TypeRef, value).length === 0) {
        walkSchema(option, ctx, value, depth + 1, out);
        return;
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    if (isObject(schema.items)) for (const v of value) walkSchema(schema.items, ctx, v, depth + 1, out);
    return;
  }
  if (isObject(value)) {
    for (const k of Object.keys(value)) {
      const declared = isObject(schema.properties) && Object.prototype.hasOwnProperty.call(schema.properties, k) ? schema.properties[k] : undefined;
      const sub = declared ?? (isObject(schema.additionalProperties) ? schema.additionalProperties : undefined);
      if (sub !== undefined) walkSchema(sub, ctx, value[k], depth + 1, out);
    }
  }
}

/** Every value in `input` at a position whose declared type is the core `FileRef`. `input` has passed validation against `fields`. */
export function fileRefsIn(linked: Linked, fields: FieldMap | undefined, input: Record<string, unknown>): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  if (!isObject(fields)) return out;
  const ctx = definitionTypeContext(linked);
  for (const name of Object.keys(fields)) {
    const field = fields[name];
    if (!isObject(field) || !Object.prototype.hasOwnProperty.call(input, name)) continue;
    walkRef(ctx, field.type, input[name], 0, out);
  }
  return out;
}
