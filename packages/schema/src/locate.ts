import { escapePointerToken, locationOf, resolveRef, schemaId, schemas } from './schemas.ts';
import type { DocumentKind, SchemaNode } from './schemas.ts';
import { OAD_KIND_KEYWORD, chooseBranch, validatorAt, validatorFor } from './validate.ts';

export interface Located {
  pointer: string;
  kind: 'expression' | 'path' | 'dynamic';
  value: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function pickBranch(branches: unknown[], base: string, instance: unknown): number {
  const decision = chooseBranch(branches, base, instance, '');
  if (decision.kind === 'branch') return decision.index;
  const location = locationOf(branches);
  if (location === undefined) return -1;
  for (let i = 0; i < branches.length; i++) {
    if (validatorAt(location.base, `${location.pointer}/${i}`)?.(instance) === true) return i;
  }
  return -1;
}

function walk(schema: unknown, base: string, instance: unknown, pointer: string, out: Located[], depth: number): void {
  if (!isPlainObject(schema) || instance === undefined || depth > 256) return;
  const node = schema as SchemaNode;
  if (typeof node['$id'] === 'string') base = new URL(node['$id'], base).href;

  const kind = node[OAD_KIND_KEYWORD];
  if (kind === 'expression' || kind === 'path' || kind === 'dynamic') {
    if (kind === 'dynamic' || typeof instance === 'string') out.push({ pointer, kind, value: instance });
    return;
  }

  if (typeof node['$ref'] === 'string') {
    const target = resolveRef(node['$ref'], base);
    walk(target.node, target.base, instance, pointer, out, depth + 1);
  }
  if (Array.isArray(node['allOf'])) {
    for (const sub of node['allOf']) walk(sub, base, instance, pointer, out, depth + 1);
  }
  for (const keyword of ['oneOf', 'anyOf'] as const) {
    const branches = node[keyword];
    if (Array.isArray(branches)) {
      const index = pickBranch(branches, base, instance);
      if (index >= 0) walk(branches[index], base, instance, pointer, out, depth + 1);
    }
  }
  if (isPlainObject(node['if'])) {
    // Without a validator for the condition, neither branch is walked.
    const condition = validatorFor(node['if']);
    if (condition !== undefined) walk(condition(instance) ? node['then'] : node['else'], base, instance, pointer, out, depth + 1);
  }
  if (isPlainObject(instance)) {
    const dependent = node['dependentSchemas'];
    if (isPlainObject(dependent)) {
      for (const [key, sub] of Object.entries(dependent)) {
        if (Object.hasOwn(instance, key)) walk(sub, base, instance, pointer, out, depth + 1);
      }
    }
    const properties = isPlainObject(node['properties']) ? node['properties'] : {};
    const patterns = isPlainObject(node['patternProperties']) ? node['patternProperties'] : {};
    for (const [key, value] of Object.entries(instance)) {
      const childPointer = `${pointer}/${escapePointerToken(key)}`;
      let matched = false;
      if (Object.hasOwn(properties, key)) {
        walk(properties[key], base, value, childPointer, out, depth + 1);
        matched = true;
      }
      for (const [pattern, sub] of Object.entries(patterns)) {
        if (new RegExp(pattern, 'u').test(key)) {
          walk(sub, base, value, childPointer, out, depth + 1);
          matched = true;
        }
      }
      if (!matched) walk(node['additionalProperties'], base, value, childPointer, out, depth + 1);
    }
  }
  if (Array.isArray(instance) && isPlainObject(node['items'])) {
    instance.forEach((value, i) => walk(node['items'], base, value, `${pointer}/${i}`, out, depth + 1));
  }
}

/**
 * Find every expression, path and dynamic value in a document by walking the
 * schema's x-oad-kind annotations alongside the instance. Works best on valid
 * documents; on invalid ones it reports what it can reach.
 */
export function locate(kind: DocumentKind, doc: unknown): Located[] {
  const out: Located[] = [];
  walk(schemas[kind], schemaId(kind), doc, '', out, 0);
  const seen = new Set<string>();
  return out.filter((item) => {
    const key = `${item.kind}\u0000${item.pointer}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
