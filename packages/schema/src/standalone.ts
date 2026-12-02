/**
 * The validators compiled ahead, as the text of a module that can stand in
 * for `compile.ts` in a bundle for a page that may not compile code from
 * strings. For a build tool on Node only: nothing the package's index
 * imports reaches this module, so Ajv's compiler never ends up in a page.
 *
 * The module holds, as plain code, the validator for the root of each kind
 * of document asked for and for every place a caller can ask about inside
 * the schemas those documents use: each branch of a `oneOf` or an `anyOf`
 * (the error explanation picks one to explain a failed union) and each `if`.
 * Ajv writes the code (its standalone mode) from the very instance
 * `compile.ts` uses, configured the same way, so the issues are the same.
 * The schema objects the code refers to are the ones `schemas.ts` loaded,
 * not copies, so that an error's `schema` and `parentSchema` are known to
 * `locationOf` exactly as they are in Node. Any other location is answered
 * with undefined, which every caller copes with.
 */
import { _ } from 'ajv/dist/2020.js';
// A CommonJS module: its namespace's default is `module.exports`, whose `default` is the function.
import standalone from 'ajv/dist/standalone/index.js';
import { createAjv } from './compile.ts';
import { documentKinds, escapePointerToken, locationOf, schemaId, schemas } from './schemas.ts';
import type { DocumentKind } from './schemas.ts';

export interface StandaloneOptions {
  /** The kinds of document the module can check. Default: every kind. Unions and conditions inside the schemas they use are always included. */
  kinds?: readonly DocumentKind[];
}

const made = new Map<string, string>();

/** Every place in a schema document a caller may ask a validator for, as JSON Pointers: each branch of a union and each condition. */
function askedPlaces(node: unknown, pointer: string, out: string[]): void {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    node.forEach((child, i) => askedPlaces(child, `${pointer}/${i}`, out));
    return;
  }
  for (const [key, child] of Object.entries(node)) {
    const at = `${pointer}/${escapePointerToken(key)}`;
    if ((key === 'oneOf' || key === 'anyOf') && Array.isArray(child)) child.forEach((_branch, i) => out.push(`${at}/${i}`));
    if (key === 'if' && child !== null && typeof child === 'object' && !Array.isArray(child)) out.push(at);
    askedPlaces(child, at, out);
  }
}

/** The other schema documents a document refers to with `$ref`, directly or through them. */
function referencedDocuments(base: string): Set<string> {
  const ids = new Set(Object.keys(schemas).map((name) => schemaId(name as DocumentKind | 'common')));
  const out = new Set<string>();
  const queue = [base];
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i]!;
    const refs: string[] = [];
    collectRefs(schemas[(Object.keys(schemas) as (DocumentKind | 'common')[]).find((name) => schemaId(name) === current)!], refs);
    for (const ref of refs) {
      const target = new URL(ref, current);
      target.hash = '';
      if (target.href === current || !ids.has(target.href) || out.has(target.href)) continue;
      out.add(target.href);
      queue.push(target.href);
    }
  }
  return out;
}

function collectRefs(node: unknown, out: string[]): void {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) collectRefs(child, out);
    return;
  }
  for (const [key, child] of Object.entries(node)) {
    if (key === '$ref' && typeof child === 'string') out.push(child);
    else collectRefs(child, out);
  }
}

interface ScopeName {
  value?: { ref?: unknown; code?: unknown };
}

/**
 * The text of an ES module that exports `compileValidator(base, pointer)`
 * as `compile.ts` does, with every validator compiled ahead. It imports
 * Ajv's small runtime helpers and `./schemas.ts`, so it is meant to be
 * bundled in the place of `src/compile.ts`. Worked out once per process for
 * each set of kinds.
 */
export function standaloneValidators(options: StandaloneOptions = {}): string {
  const kinds = [...new Set(options.kinds ?? documentKinds)].sort();
  const cacheKey = kinds.join(',');
  const cached = made.get(cacheKey);
  if (cached !== undefined) return cached;

  const ajv = createAjv({ code: { source: true, esm: true } });
  const keys: string[] = [];
  const bases = new Set<string>();
  for (const kind of kinds) {
    keys.push(schemaId(kind));
    bases.add(schemaId(kind));
  }
  if (kinds.length > 0) bases.add(schemaId('common'));
  // A document a schema refers to is used too: a definition carries design systems in its included.
  for (const base of [...bases]) for (const used of referencedDocuments(base)) bases.add(used);
  for (const name of Object.keys(schemas) as (DocumentKind | 'common')[]) {
    const base = schemaId(name);
    if (!bases.has(base)) continue;
    const places: string[] = [];
    askedPlaces(schemas[name], '', places);
    for (const pointer of places) keys.push(`${base}#${pointer}`);
  }

  // Compile every validator first, so that each schema object the code refers to is known before any code is written.
  for (const key of keys) if (ajv.getSchema(key) === undefined) throw new Error(`no schema at ${key}`);
  const values = (ajv.scope as unknown as { _values: Record<string, Map<unknown, ScopeName> | undefined> })._values['schema'];
  if (values === undefined) throw new Error('Ajv kept no schema values; its standalone mode has changed');
  for (const name of values.values()) {
    const ref = name.value?.ref;
    const location = ref !== null && typeof ref === 'object' ? locationOf(ref) : undefined;
    if (location !== undefined && name.value !== undefined) name.value = { ...name.value, code: _`__oadNodeAt(${location.base}, ${location.pointer})` };
  }

  const refs: Record<string, string> = {};
  keys.forEach((key, i) => (refs[`v${i}`] = key));
  let code = standalone.default(ajv, refs).replace(/^"use strict";/, '');
  const helpers = new Map<string, string>();
  code = code.replace(/require\("(ajv\/dist\/runtime\/[\w/-]+)"\)/g, (_all: string, spec: string) => {
    let local = helpers.get(spec);
    if (local === undefined) {
      local = `__oadRuntime${helpers.size}`;
      helpers.set(spec, local);
    }
    return local;
  });
  if (/\brequire\(/.test(code)) throw new Error('the validators compiled ahead still require a module');
  const imports = [...helpers].map(([spec, local]) => `import ${local} from ${JSON.stringify(`${spec}.js`)};`);
  const table = keys.map((key, i) => `[${JSON.stringify(key)}, v${i}]`).join(',\n');
  const text = [
    '// Validators compiled ahead from the OAD schemas. Written by a build tool; do not edit.',
    ...imports,
    "import { nodeAt as __oadNodeAt } from './schemas.ts';",
    code,
    `const table = new Map([\n${table}\n]);`,
    '/** A validator compiled ahead for the schema node at base#pointer, or undefined when none was. */',
    'export function compileValidator(base, pointer) {',
    '  return table.get(pointer === "" ? base : `${base}#${pointer}`);',
    '}',
    '',
  ].join('\n');
  made.set(cacheKey, text);
  return text;
}
