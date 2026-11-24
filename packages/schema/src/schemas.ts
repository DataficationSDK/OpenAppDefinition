import common from '../../../spec/0.2/schema/common.schema.json' with { type: 'json' };
import definition from '../../../spec/0.2/schema/definition.schema.json' with { type: 'json' };
import catalog from '../../../spec/0.2/schema/catalog.schema.json' with { type: 'json' };
import design from '../../../spec/0.2/schema/design.schema.json' with { type: 'json' };
import history from '../../../spec/0.2/schema/history.schema.json' with { type: 'json' };
import signature from '../../../spec/0.2/schema/signature.schema.json' with { type: 'json' };

export type DocumentKind = 'definition' | 'catalog' | 'design' | 'history' | 'signature';

export const documentKinds: readonly DocumentKind[] = ['definition', 'catalog', 'design', 'history', 'signature'];

/** The specification version these schemas describe, and the only one this package reads. */
export const specVersion = '0.2';

/** The top-level key that holds the version marker of each document kind. */
export const versionMarkers: Readonly<Record<DocumentKind, string>> = {
  definition: 'oad',
  catalog: 'oadCatalog',
  design: 'oadDesign',
  history: 'oadHistory',
  signature: 'oadSignature',
};

/** The keyword the OAD schemas use to mark expressions, paths and dynamic values. */
export const OAD_KIND_KEYWORD = 'x-oad-kind';

/** A JSON Schema object as loaded from disk. */
export type SchemaNode = { [key: string]: unknown };

/**
 * The OAD 0.2 JSON Schemas. They are imported as JSON modules from
 * spec/0.2/schema, which stays the single source, so the package needs no
 * filesystem access and a bundler can include them for the browser.
 */
export const schemas: Record<DocumentKind | 'common', object> = {
  common,
  definition,
  catalog,
  design,
  history,
  signature,
};

export function schemaId(kind: DocumentKind | 'common'): string {
  return (schemas[kind] as SchemaNode)['$id'] as string;
}

/** Where a schema node lives: the $id of its document and its JSON Pointer inside it. */
export interface NodeLocation {
  base: string;
  pointer: string;
}

const locations = new WeakMap<object, NodeLocation>();
const documents = new Map<string, SchemaNode>();

export function escapePointerToken(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

export function unescapePointerToken(token: string): string {
  return token.replace(/~1/g, '/').replace(/~0/g, '~');
}

function index(node: unknown, base: string, pointer: string): void {
  if (node === null || typeof node !== 'object') return;
  locations.set(node, { base, pointer });
  if (Array.isArray(node)) {
    node.forEach((child, i) => index(child, base, `${pointer}/${i}`));
  } else {
    for (const [key, child] of Object.entries(node)) index(child, base, `${pointer}/${escapePointerToken(key)}`);
  }
}

for (const schema of Object.values(schemas)) {
  const id = (schema as SchemaNode)['$id'] as string;
  documents.set(id, schema as SchemaNode);
  index(schema, id, '');
}

export function locationOf(node: object): NodeLocation | undefined {
  return locations.get(node);
}

/** The node at a JSON Pointer inside a loaded schema document, the very object `locationOf` knows. Throws when there is none. */
export function nodeAt(base: string, pointer: string): unknown {
  const doc = documents.get(base);
  const node = doc === undefined ? undefined : valueAt(doc, pointer);
  if (node === undefined) throw new Error(`No schema node at ${base}#${pointer}`);
  return node;
}

/** Read the value at a JSON Pointer, or undefined when it does not exist. */
export function valueAt(root: unknown, pointer: string): unknown {
  if (pointer === '') return root;
  let current: unknown = root;
  for (const raw of pointer.slice(1).split('/')) {
    const token = unescapePointerToken(raw);
    if (Array.isArray(current)) {
      current = current[Number(token)];
    } else if (current !== null && typeof current === 'object' && Object.hasOwn(current, token)) {
      current = (current as Record<string, unknown>)[token];
    } else {
      return undefined;
    }
  }
  return current;
}

/** Resolve a $ref against a base URI to the schema node it names. */
export function resolveRef(ref: string, base: string): { node: unknown; base: string; pointer: string } {
  const url = new URL(ref, base);
  const fragment = decodeURIComponent(url.hash.slice(1));
  url.hash = '';
  const docId = url.href;
  const doc = documents.get(docId);
  if (doc === undefined) throw new Error(`Unknown schema document ${docId}`);
  return { node: valueAt(doc, fragment), base: docId, pointer: fragment };
}

/** Follow a chain of plain $ref nodes to the schema that does the work. */
export function dereference(node: unknown, base: string): { node: unknown; base: string } {
  let current = node;
  let currentBase = base;
  for (let hops = 0; hops < 32; hops++) {
    if (current === null || typeof current !== 'object' || Array.isArray(current)) break;
    const ref = (current as SchemaNode)['$ref'];
    if (typeof ref !== 'string') break;
    const next = resolveRef(ref, currentBase);
    current = next.node;
    currentBase = next.base;
  }
  return { node: current, base: currentBase };
}
