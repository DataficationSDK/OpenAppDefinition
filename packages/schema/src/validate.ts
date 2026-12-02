import type { ErrorObject, ValidateFunction } from 'ajv/dist/2020.js';
import { compileValidator } from './compile.ts';
import {
  OAD_KIND_KEYWORD,
  dereference,
  escapePointerToken,
  locationOf,
  schemaId,
  specVersion,
  valueAt,
  versionMarkers,
} from './schemas.ts';
import type { DocumentKind, SchemaNode } from './schemas.ts';

export interface SchemaIssue {
  pointer: string;
  message: string;
  keyword: string;
}

export { OAD_KIND_KEYWORD };

/** The title the schemas give the version marker of each document kind (oad, oadCatalog, ...). */
const VERSION_MARKER_TITLE = 'version marker';

const validators = new Map<string, ValidateFunction | undefined>();

/**
 * A validator for the schema node at base#pointer, asked for once, or
 * undefined when this build holds none for it (a page holds only the
 * validators compiled ahead for it). Every caller copes with undefined.
 */
export function validatorAt(base: string, pointer: string): ValidateFunction | undefined {
  const key = `${base}#${pointer}`;
  if (validators.has(key)) return validators.get(key);
  const validate = compileValidator(base, pointer);
  validators.set(key, validate);
  return validate;
}

/** A validator for any node of a loaded schema document, or undefined when this build holds none for it. */
export function validatorFor(node: object): ValidateFunction | undefined {
  const location = locationOf(node);
  if (location === undefined) throw new Error('Schema node is not part of a loaded OAD schema');
  return validatorAt(location.base, location.pointer);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function jsonTypeMatches(type: unknown, value: unknown): boolean {
  const types = Array.isArray(type) ? type : [type];
  return types.some((t) => {
    switch (t) {
      case 'object': return isPlainObject(value);
      case 'array': return Array.isArray(value);
      case 'null': return value === null;
      case 'string': return typeof value === 'string';
      case 'boolean': return typeof value === 'boolean';
      case 'number': return typeof value === 'number';
      case 'integer': return typeof value === 'number' && Number.isInteger(value);
      default: return true;
    }
  });
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export type BranchDecision =
  | { kind: 'branch'; index: number }
  | { kind: 'issue'; pointer: string; message: string; keyword: string }
  | { kind: 'unknown' };

interface BranchShape {
  node: SchemaNode;
  type: unknown;
  required: string[];
  properties: Record<string, SchemaNode>;
}

function branchShape(branch: unknown, base: string): BranchShape {
  const node = dereference(branch, base).node;
  const schema = isPlainObject(node) ? (node as SchemaNode) : {};
  const required = Array.isArray(schema['required']) ? (schema['required'] as string[]) : [];
  const properties = isPlainObject(schema['properties']) ? (schema['properties'] as Record<string, SchemaNode>) : {};
  return { node: schema, type: schema['type'], required, properties };
}

function allowedValues(property: SchemaNode | undefined): unknown[] | undefined {
  if (property === undefined) return undefined;
  if (Object.hasOwn(property, 'const')) return [property['const']];
  if (Array.isArray(property['enum'])) return property['enum'] as unknown[];
  return undefined;
}

function describeTypes(shapes: BranchShape[]): string {
  const names = new Set<string>();
  for (const shape of shapes) {
    const types = Array.isArray(shape.type) ? shape.type : [shape.type];
    for (const t of types) if (typeof t === 'string') names.add(t === 'null' ? 'null' : `${/^[aeiou]/.test(t) ? 'an' : 'a'} ${t}`);
  }
  return [...names].join(' or ');
}

/**
 * Decide which branch of a oneOf an instance was meant to match, using the
 * branches' structure: JSON type, a discriminating first required key, and
 * const or enum values of properties present in the instance.
 */
export function chooseBranch(branches: unknown[], base: string, instance: unknown, pointer: string): BranchDecision {
  const shapes = branches.map((b) => branchShape(b, base));
  const typed = shapes.map((s) => s.type === undefined || jsonTypeMatches(s.type, instance));
  if (!typed.some(Boolean)) {
    return { kind: 'issue', pointer, keyword: 'type', message: `must be ${describeTypes(shapes)}` };
  }
  const indices = shapes.map((_, i) => i).filter((i) => typed[i]);
  if (indices.length === 1) return { kind: 'branch', index: indices[0]! };
  if (!isPlainObject(instance)) return { kind: 'unknown' };

  const common = new Set(shapes[indices[0]!]!.required);
  for (const i of indices) for (const key of [...common]) if (!shapes[i]!.required.includes(key)) common.delete(key);

  // Properties whose const or enum values tell the branches apart, such as kind or op.
  const valueKeys = new Set<string>();
  for (const i of indices) {
    for (const [key, property] of Object.entries(shapes[i]!.properties)) {
      if (allowedValues(property) !== undefined && indices.every((j) => allowedValues(shapes[j]!.properties[key]) !== undefined)) valueKeys.add(key);
    }
  }
  for (const key of valueKeys) {
    if (!Object.hasOwn(instance, key)) {
      return { kind: 'issue', pointer, keyword: 'required', message: `must have required property '${key}'` };
    }
    const value = instance[key];
    if (!indices.some((i) => allowedValues(shapes[i]!.properties[key])!.some((v) => sameJson(v, value)))) {
      const all = indices.flatMap((i) => allowedValues(shapes[i]!.properties[key])!).map((v) => JSON.stringify(v));
      return { kind: 'issue', pointer: `${pointer}/${escapePointerToken(key)}`, keyword: 'enum', message: `must be one of: ${[...new Set(all)].join(', ')}` };
    }
  }

  const discriminator = (i: number): string | undefined => {
    const first = shapes[i]!.required[0];
    return first !== undefined && !common.has(first) ? first : undefined;
  };
  const candidates = indices.filter((i) => {
    for (const key of valueKeys) {
      if (!allowedValues(shapes[i]!.properties[key])!.some((v) => sameJson(v, instance[key]))) return false;
    }
    const d = discriminator(i);
    return d === undefined || Object.hasOwn(instance, d);
  });
  const strong = candidates.filter((i) => discriminator(i) !== undefined);
  if (strong.length === 1) return { kind: 'branch', index: strong[0]! };
  if (strong.length > 1) {
    const keys = strong.map((i) => `'${discriminator(i)!}'`).join(', ');
    return { kind: 'issue', pointer, keyword: 'oneOf', message: `must have only one of the keys ${keys}` };
  }
  if (candidates.length === 1) return { kind: 'branch', index: candidates[0]! };
  if (candidates.length === 0 && indices.every((i) => discriminator(i) !== undefined)) {
    const keys = indices.map((i) => `'${discriminator(i)!}'`).join(', ');
    return { kind: 'issue', pointer, keyword: 'oneOf', message: `must have exactly one of the keys ${keys}` };
  }
  return { kind: 'unknown' };
}

/**
 * Whether `path` is one of the claimed pointers or lies under one. It looks up
 * the path and each of its ancestors, so the cost follows the depth of the
 * path and not the number of claimed pointers: a document with thousands of
 * faults is reported in time proportional to its size.
 */
function isClaimed(claimed: ReadonlySet<string>, path: string): boolean {
  if (claimed.has(path) || claimed.has('')) return true;
  for (let i = path.indexOf('/', 1); i !== -1; i = path.indexOf('/', i + 1)) {
    if (claimed.has(path.slice(0, i))) return true;
  }
  return false;
}

function depth(path: string): number {
  return path === '' ? 0 : path.split('/').length;
}

function friendly(error: ErrorObject, prefix: string): SchemaIssue | undefined {
  const base = prefix + error.instancePath;
  const parent = (error.parentSchema ?? {}) as SchemaNode;
  const params = error.params as Record<string, unknown>;
  const at = (pointer: string, message: string): SchemaIssue => ({ pointer, message, keyword: error.keyword });
  if (error.keyword === 'if' || error.keyword === 'propertyNames') return undefined;
  if (error.propertyName !== undefined) {
    const pointer = `${base}/${escapePointerToken(error.propertyName)}`;
    const inner = friendly({ ...error, propertyName: undefined }, prefix);
    return at(pointer, `invalid name '${error.propertyName}': ${inner?.message ?? error.message ?? 'not allowed'}`);
  }
  switch (error.keyword) {
    case 'additionalProperties':
      return at(`${base}/${escapePointerToken(String(params['additionalProperty']))}`, `unknown property '${String(params['additionalProperty'])}'`);
    case 'unevaluatedProperties':
      return at(`${base}/${escapePointerToken(String(params['unevaluatedProperty']))}`, `unknown property '${String(params['unevaluatedProperty'])}'`);
    case 'false schema': {
      // The one false schema a definition's carried copies meet: a carried definition may not carry copies of its own.
      if (/^\/included\/\d+\/included$/.test(base)) return at(base, 'a carried definition has no included of its own: a tool that writes the carried form lifts the copies of copies to the one list');
      const name = base.slice(base.lastIndexOf('/') + 1);
      return at(base, `property '${name}' is not allowed together with the other properties of this object`);
    }
    case 'required':
      return at(base, `must have required property '${String(params['missingProperty'])}'`);
    case 'const':
      if (parent['title'] === VERSION_MARKER_TITLE) {
        const allowed = String(params['allowedValue']);
        return at(base, `must be ${JSON.stringify(allowed)}: this implementation reads OAD ${allowed} documents only, and this document is marked ${JSON.stringify(error.data)}`);
      }
      return at(base, `must be ${JSON.stringify(params['allowedValue'])}`);
    case 'enum':
      return at(base, `must be one of: ${(params['allowedValues'] as unknown[]).map((v) => JSON.stringify(v)).join(', ')}`);
    case 'not': {
      const schema = error.schema as SchemaNode;
      if (schema !== null && typeof schema === 'object' && Object.hasOwn(schema, 'const')) return at(base, `must not be ${JSON.stringify(schema['const'])}`);
      return at(base, 'must not match the excluded schema');
    }
    case 'pattern': {
      if (parent['x-oad-kind'] === 'expression') {
        return at(base, 'must be an expression written without a leading =');
      }
      const title = typeof parent['title'] === 'string' ? parent['title'] : undefined;
      const pattern = String(params['pattern']);
      if (title === undefined) return at(base, `must match pattern ${pattern}`);
      return at(base, pattern.length <= 40 ? `must be a valid ${title} (pattern ${pattern})` : `must be a valid ${title}`);
    }
    default:
      return at(base, error.message ?? `fails ${error.keyword}`);
  }
}

function collect(validate: ValidateFunction, data: unknown, prefix: string): SchemaIssue[] {
  if (validate(data)) return [];
  const errors = [...(validate.errors ?? [])];
  const issues: SchemaIssue[] = [];
  const claimed = new Set<string>();
  // Outermost first. At equal depth Ajv reports an inner oneOf before the one
  // that contains it, so later errors win ties.
  const oneOfs = errors
    .map((error, order) => ({ error, order }))
    .filter(({ error }) => error.keyword === 'oneOf')
    .sort((a, b) => depth(a.error.instancePath) - depth(b.error.instancePath) || b.order - a.order)
    .map(({ error }) => error);
  for (const error of oneOfs) {
    if (isClaimed(claimed, error.instancePath)) continue;
    claimed.add(error.instancePath);
    const pointer = prefix + error.instancePath;
    const branches = error.schema as unknown[];
    const location = locationOf(branches);
    const instance = valueAt(data, error.instancePath);
    if (location === undefined) {
      issues.push({ pointer, keyword: 'oneOf', message: error.message ?? 'must match exactly one allowed shape' });
      continue;
    }
    let decision = chooseBranch(branches, location.base, instance, pointer);
    if (decision.kind === 'unknown') {
      // Fall back to the branch that produces the fewest errors.
      let best = -1;
      let fewest = Infinity;
      branches.forEach((_, i) => {
        const v = validatorAt(location.base, `${location.pointer}/${i}`);
        if (v === undefined) return;
        const count = v(instance) ? 0 : (v.errors?.length ?? 0);
        if (count < fewest) { fewest = count; best = i; }
      });
      decision = best >= 0 ? { kind: 'branch', index: best } : decision;
    }
    const chosen = decision.kind === 'branch' ? validatorAt(location.base, `${location.pointer}/${decision.index}`) : undefined;
    if (chosen !== undefined) {
      const sub = collect(chosen, instance, pointer);
      issues.push(...(sub.length > 0 ? sub : [{ pointer, keyword: 'oneOf', message: 'matches more than one allowed shape' }]));
    } else if (decision.kind === 'issue') {
      const hint = decision.keyword === 'oneOf' && isPlainObject(instance) && Object.hasOwn(instance, 'navigate')
        ? ' (navigate is only allowed in visual event handlers)'
        : '';
      issues.push({ pointer: decision.pointer, keyword: decision.keyword, message: decision.message + hint });
    } else {
      issues.push({ pointer, keyword: 'oneOf', message: error.message ?? 'must match exactly one allowed shape' });
    }
  }
  for (const error of errors) {
    if (error.keyword === 'oneOf') continue;
    if (isClaimed(claimed, error.instancePath)) continue;
    const issue = friendly(error, prefix);
    if (issue !== undefined) issues.push(issue);
  }
  return issues;
}

function dedupe(issues: SchemaIssue[]): SchemaIssue[] {
  // A string such as a write target is checked by the general pattern it
  // references and by its own narrower one. Ajv reports the referenced
  // pattern first; the last pattern issue at a pointer is the specific one.
  const lastPattern = new Map<string, number>();
  issues.forEach((issue, i) => {
    if (issue.keyword === 'pattern') lastPattern.set(issue.pointer, i);
  });
  const seen = new Set<string>();
  const out: SchemaIssue[] = [];
  for (const [i, issue] of issues.entries()) {
    if (issue.keyword === 'pattern' && lastPattern.get(issue.pointer) !== i) continue;
    const key = `${issue.pointer}\u0000${issue.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(issue);
  }
  return out.sort((a, b) => (a.pointer < b.pointer ? -1 : a.pointer > b.pointer ? 1 : 0));
}

/**
 * Validate a document of the given kind against its OAD 0.2 schema. A
 * document whose version marker is present but is not 0.2 is in a format
 * this implementation does not read, so only the marker is reported.
 */
export function validateDocument(kind: DocumentKind, doc: unknown): { valid: boolean; issues: SchemaIssue[] } {
  const root = validatorAt(schemaId(kind), '');
  // A build that holds no validator for this kind of document cannot say it is valid.
  if (root === undefined) return { valid: false, issues: [{ pointer: '', keyword: 'unavailable', message: `${kind} documents cannot be checked here` }] };
  let issues = dedupe(collect(root, doc, ''));
  const marker = versionMarkers[kind];
  if (isPlainObject(doc) && Object.hasOwn(doc, marker) && doc[marker] !== specVersion) {
    const pointer = `/${escapePointerToken(marker)}`;
    issues = issues.filter((issue) => issue.pointer === pointer);
  }
  return { valid: issues.length === 0, issues };
}
