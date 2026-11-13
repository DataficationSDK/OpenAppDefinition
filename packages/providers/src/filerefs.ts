/**
 * Finding core `FileRef` values inside an operation output by its declared
 * type, so a scripted provider can replace references a sample invented
 * with references the host's file store issued.
 */
import { catalogTypeContext, resolveTypeRef, validateValue } from '@openappdefinition/core';
import type { Catalog, ResolvedType, TypeContext, TypeRef, TypeSchema } from '@openappdefinition/core';
import { CORE_CATALOG, define, isObject } from './util.ts';

const MAX_DEPTH = 32;

function isCoreFileRef(t: ResolvedType): boolean {
  return t.kind === 'schema' && t.name === 'FileRef' && t.context.catalogId === CORE_CATALOG;
}

/** A schema `$ref` (`#/types/Name` or `alias:Name`) as a type reference resolveTypeRef understands. */
function refName(ref: string): string | undefined {
  const local = /^#\/types\/([A-Z][a-zA-Z0-9]*)$/.exec(ref);
  if (local !== null) return local[1];
  return /^[a-z][a-zA-Z0-9]*:[A-Z][a-zA-Z0-9]*$/.test(ref) ? ref : undefined;
}

function walkResolved(t: ResolvedType, value: unknown, depth: number, found: (ref: Record<string, unknown>) => unknown): unknown {
  if (depth > MAX_DEPTH) return value;
  switch (t.kind) {
    case 'any':
    case 'primitive':
      return value;
    case 'list':
      return Array.isArray(value) ? value.map((v) => walkResolved(t.items, v, depth + 1, found)) : value;
    case 'nullable':
      return value === null ? null : walkResolved(t.inner, value, depth + 1, found);
    case 'schema':
      if (isCoreFileRef(t)) return isObject(value) ? found(value) : value;
      return walkSchema(t.schema, t.context, value, depth + 1, found);
  }
}

function walkRef(ctx: TypeContext, ref: TypeRef, value: unknown, depth: number, found: (ref: Record<string, unknown>) => unknown): unknown {
  const r = resolveTypeRef(ctx, ref);
  return r.type === undefined ? value : walkResolved(r.type, value, depth, found);
}

function walkSchema(schema: TypeSchema, ctx: TypeContext, value: unknown, depth: number, found: (ref: Record<string, unknown>) => unknown): unknown {
  if (depth > MAX_DEPTH || !isObject(schema)) return value;
  if (typeof schema.$ref === 'string') {
    const name = refName(schema.$ref);
    return name === undefined ? value : walkRef(ctx, name, value, depth + 1, found);
  }
  if (Array.isArray(schema.oneOf)) {
    // The first alternative the value conforms to is the one it is read as.
    for (const option of schema.oneOf) {
      if (validateValue(ctx, option as TypeRef, value).length === 0) return walkSchema(option, ctx, value, depth + 1, found);
    }
    return value;
  }
  if (Array.isArray(value)) {
    return isObject(schema.items) ? value.map((v) => walkSchema(schema.items!, ctx, v, depth + 1, found)) : value;
  }
  if (isObject(value) && (isObject(schema.properties) || isObject(schema.additionalProperties))) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const own = isObject(schema.properties) && Object.prototype.hasOwnProperty.call(schema.properties, k) ? schema.properties[k] : undefined;
      const extra = isObject(schema.additionalProperties) ? schema.additionalProperties : undefined;
      const sub = own ?? extra;
      define(out, k, sub === undefined ? v : walkSchema(sub, ctx, v, depth + 1, found));
    }
    return out;
  }
  return value;
}

/** Whether a type is, or contains anywhere inside it, the core FileRef type. */
export function mentionsFileRef(catalog: Catalog, type: TypeRef | undefined): boolean {
  if (type === undefined) return false;
  const seen = new Set<unknown>();
  const visitResolved = (t: ResolvedType, depth: number): boolean => {
    if (depth > MAX_DEPTH) return false;
    if (t.kind === 'list') return visitResolved(t.items, depth + 1);
    if (t.kind === 'nullable') return visitResolved(t.inner, depth + 1);
    if (t.kind !== 'schema') return false;
    if (isCoreFileRef(t)) return true;
    return visitSchema(t.schema, t.context, depth + 1);
  };
  const visitSchema = (s: TypeSchema, ctx: TypeContext, depth: number): boolean => {
    if (depth > MAX_DEPTH || !isObject(s) || seen.has(s)) return false;
    seen.add(s);
    if (typeof s.$ref === 'string') {
      const name = refName(s.$ref);
      const r = name === undefined ? undefined : resolveTypeRef(ctx, name).type;
      return r !== undefined && visitResolved(r, depth + 1);
    }
    const parts: TypeSchema[] = [
      ...(Array.isArray(s.oneOf) ? (s.oneOf as TypeSchema[]) : []),
      ...(isObject(s.items) ? [s.items as TypeSchema] : []),
      ...(isObject(s.properties) ? (Object.values(s.properties) as TypeSchema[]) : []),
      ...(isObject(s.additionalProperties) ? [s.additionalProperties as TypeSchema] : []),
    ];
    return parts.some((p) => visitSchema(p, ctx, depth + 1));
  };
  const r = resolveTypeRef(catalogTypeContext(catalog), type).type;
  return r !== undefined && visitResolved(r, 0);
}

/**
 * A copy of `value` in which every value that the declared `type` reads as
 * a core FileRef is replaced by what `replace` returns for it.
 */
export function replaceFileRefs(catalog: Catalog, type: TypeRef, value: unknown, replace: (ref: Record<string, unknown>) => unknown): unknown {
  return walkRef(catalogTypeContext(catalog), type, value, 0, replace);
}

function escapeXml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);
}

/**
 * A small SVG image that shows a file name, for scripted file references
 * that have no content of their own. The name is untrusted text, so it is
 * escaped, stripped of characters XML cannot hold and shortened.
 */
export function placeholderSvg(name: string): string {
  const clean = name
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    .replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '');
  const chars = Array.from(clean);
  const shown = chars.length > 60 ? `${chars.slice(0, 59).join('')}...` : clean;
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200">' +
    '<rect width="320" height="200" fill="#e5e7eb"/>' +
    `<text x="160" y="105" font-family="sans-serif" font-size="14" fill="#374151" text-anchor="middle">${escapeXml(shown)}</text>` +
    '</svg>'
  );
}
