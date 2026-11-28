import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createPublicKey, verify } from 'node:crypto';
import type { JsonWebKey } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { locate, validateDocument } from '@openappdefinition/schema';
import type { DocumentKind } from '@openappdefinition/schema';
import { parse, parsePath, valueExpressions } from '@openappdefinition/expr';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type JsonObject = { [key: string]: Json };

const examplesDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function readJson(path: string): Json {
  return JSON.parse(readFileSync(path, 'utf8')) as Json;
}

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Every app folder under examples/, each holding <name>.oad.json. */
function appNames(): string[] {
  return readdirSync(examplesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(examplesDir, entry.name, `${entry.name}.oad.json`)))
    .map((entry) => entry.name)
    .sort();
}

function definitionPath(name: string): string {
  return join(examplesDir, name, `${name}.oad.json`);
}

function catalogFiles(): string[] {
  const dir = join(examplesDir, 'catalogs');
  return readdirSync(dir).filter((file) => file.endsWith('.oadcatalog.json')).map((file) => join(dir, file)).sort();
}

function signatureFiles(): string[] {
  const dir = join(examplesDir, 'catalogs');
  return readdirSync(dir).filter((file) => file.endsWith('.sig.json')).map((file) => join(dir, file)).sort();
}

function documents(): { kind: DocumentKind; path: string }[] {
  return [
    ...appNames().map((name) => ({ kind: 'definition' as const, path: definitionPath(name) })),
    ...catalogFiles().map((path) => ({ kind: 'catalog' as const, path })),
    ...signatureFiles().map((path) => ({ kind: 'signature' as const, path })),
  ];
}

/** RFC 8785 canonical JSON, enough for documents made of plain JSON data. */
function canonicalize(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  if (isObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalize(value[key] as Json)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function digestOf(value: Json): string {
  return `sha256-${createHash('sha256').update(canonicalize(value), 'utf8').digest('base64url')}`;
}

test('every app folder has a definition, a README and sample data', () => {
  const names = appNames();
  assert.ok(names.length >= 10, `expected at least ten example apps, found ${names.length}`);
  for (const name of names) {
    assert.ok(existsSync(join(examplesDir, name, 'README.md')), `${name} has no README.md`);
    assert.ok(existsSync(join(examplesDir, name, 'sample-data.json')), `${name} has no sample-data.json`);
  }
});

for (const { kind, path } of documents()) {
  const label = relative(examplesDir, path);

  test(`${label} validates against the ${kind} schema`, () => {
    const result = validateDocument(kind, readJson(path));
    const detail = result.issues.map((issue) => `  ${issue.pointer || '/'}: ${issue.message}`).join('\n');
    assert.ok(result.valid, `schema issues:\n${detail}`);
  });

  if (kind === 'signature') continue;

  test(`${label}: every expression, path and dynamic value parses`, () => {
    const located = locate(kind, readJson(path));
    const problems: string[] = [];
    for (const item of located) {
      try {
        if (item.kind === 'expression') parse(item.value as string);
        // Selectors such as [id=x] are allowed in the targets of set, append, remove and patch steps and in bind (expressions.md, "Paths").
        else if (item.kind === 'path') parsePath(item.value as string, { selectors: /\/(set|append|remove|patch)$|\/bind\//.test(item.pointer) });
        else for (const expression of valueExpressions(item.value)) parse(expression.source);
      } catch (error) {
        problems.push(`  ${item.pointer}: ${(error as Error).message}`);
      }
    }
    assert.deepEqual(problems, [], `unparseable:\n${problems.join('\n')}`);
    if (kind === 'definition') assert.ok(located.length > 0, 'found no expressions at all, which suggests locate could not walk the document');
  });
}

/** Every alias.operation a definition calls from a step or reads as a state source. */
function operationsCalled(node: Json, out: Set<string>): Set<string> {
  if (Array.isArray(node)) {
    for (const child of node) operationsCalled(child, out);
  } else if (isObject(node)) {
    const call = node['call'];
    if (typeof call === 'string' && /^[a-z][a-zA-Z0-9]*\.[a-z][a-zA-Z0-9]*$/.test(call)) out.add(call);
    for (const [key, child] of Object.entries(node)) {
      // Expressions and literal data never hold calls; only walk structure.
      if (key !== 'call') operationsCalled(child as Json, out);
    }
  }
  return out;
}

/** Operations a definition uses, including those its parts call through mapped capabilities. */
function operationsUsed(path: string): Set<string> {
  const doc = readJson(path) as JsonObject;
  const used = operationsCalled(doc, new Set<string>());
  const parts = isObject(doc['parts']) ? doc['parts'] : {};
  const definitions = isObject(doc['uses']) && isObject(doc['uses']['definitions']) ? doc['uses']['definitions'] : {};
  for (const part of Object.values(parts)) {
    if (!isObject(part)) continue;
    const use = definitions[part['definition'] as string];
    if (!isObject(use) || typeof use['source'] !== 'string') continue;
    const partPath = resolve(dirname(path), use['source']);
    const mapping = isObject(part['capabilities']) ? part['capabilities'] : {};
    for (const op of operationsUsed(partPath)) {
      const [alias, operation] = op.split('.') as [string, string];
      const parentAlias = typeof mapping[alias] === 'string' ? (mapping[alias] as string) : alias;
      used.add(`${parentAlias}.${operation}`);
    }
  }
  return used;
}

for (const name of appNames()) {
  test(`${name}: sample data covers every operation the app uses`, () => {
    const samples = readJson(join(examplesDir, name, 'sample-data.json'));
    assert.ok(isObject(samples), 'sample-data.json must be an object keyed by capability alias');
    // The scheduler and notifications are served by the host itself: a sample answer would replace them, so no wake would
    // come and no notification would reach the host's own list.
    const doc = readJson(definitionPath(name)) as JsonObject;
    const capabilities = isObject(doc['capabilities']) ? doc['capabilities'] : {};
    const byHost = (alias: string): boolean => isObject(capabilities[alias]) && ['core:scheduler', 'core:notify'].includes(capabilities[alias]['contract'] as string);
    // Records given under `$records` answer every operation of a records capability, people under `$people` every
    // operation of a directory, and the starting data of a demonstration provider under `$demo` every operation of its contract.
    const givesRecords = (alias: string): boolean =>
      isObject(capabilities[alias]) &&
      isObject(samples[alias]) &&
      ((capabilities[alias]['contract'] === 'core:records' && Object.hasOwn(samples[alias], '$records')) ||
        (capabilities[alias]['contract'] === 'core:directory' && Object.hasOwn(samples[alias], '$people')) ||
        Object.hasOwn(samples[alias], '$demo'));
    // Saving a file is answered by the person in the host's own sheet, never by a sample.
    const byPerson = (alias: string, operation: string): boolean => isObject(capabilities[alias]) && capabilities[alias]['contract'] === 'core:files' && operation === 'save';
    const missing = [...operationsUsed(definitionPath(name))].filter((op) => {
      const [alias, operation] = op.split('.') as [string, string];
      if (byHost(alias) || givesRecords(alias) || byPerson(alias, operation)) return false;
      const byAlias = samples[alias];
      return !isObject(byAlias) || !Object.hasOwn(byAlias, operation);
    });
    assert.deepEqual(missing, [], `no sample output for: ${missing.join(', ')}`);
    for (const alias of Object.keys(samples)) assert.equal(byHost(alias), false, `${alias} is served by the host itself and has no sample`);
  });
}

test('digests pinned between examples match the documents they name', () => {
  const byId = new Map<string, Json>();
  for (const name of appNames()) {
    const doc = readJson(definitionPath(name)) as JsonObject;
    byId.set(doc['id'] as string, doc);
  }
  let checked = 0;
  for (const name of appNames()) {
    const doc = readJson(definitionPath(name)) as JsonObject;
    const uses = isObject(doc['uses']) && isObject(doc['uses']['definitions']) ? doc['uses']['definitions'] : {};
    const pins: { id: string; digest: string; where: string }[] = [];
    for (const [alias, use] of Object.entries(uses)) {
      if (isObject(use) && typeof use['digest'] === 'string') pins.push({ id: use['id'] as string, digest: use['digest'], where: `/uses/definitions/${alias}` });
    }
    const meta = doc['meta'];
    if (isObject(meta) && isObject(meta['derivedFrom']) && typeof meta['derivedFrom']['digest'] === 'string') {
      pins.push({ id: meta['derivedFrom']['id'] as string, digest: meta['derivedFrom']['digest'], where: '/meta/derivedFrom' });
    }
    for (const pin of pins) {
      const target = byId.get(pin.id);
      if (target === undefined) continue;
      assert.equal(pin.digest, digestOf(target), `${name}${pin.where} pins a digest that does not match ${pin.id}`);
      checked++;
    }
  }
  assert.ok(checked > 0, 'expected at least one pinned digest between examples');
});

/**
 * Public key of the example vendor's signing key, as a JWK. Hosts establish
 * trust in keys by their own policy; the example pins it here.
 */
const vendorKeys: Record<string, JsonWebKey> = {};
const keyFile = join(examplesDir, 'catalogs', 'keys.json');
if (existsSync(keyFile)) Object.assign(vendorKeys, readJson(keyFile));

for (const path of signatureFiles()) {
  test(`${relative(examplesDir, path)} signs the current digest of its catalog`, () => {
    const sidecar = readJson(path) as JsonObject;
    const documentPath = path.replace(/\.sig\.json$/, '.json');
    assert.ok(existsSync(documentPath), `no document beside ${path}`);
    assert.equal(sidecar['digest'], digestOf(readJson(documentPath)), 'the sidecar digest does not match the catalog');
    const signatures = sidecar['signatures'] as JsonObject[];
    for (const signature of signatures) {
      const jwk = vendorKeys[signature['keyId'] as string];
      assert.ok(jwk !== undefined, `no pinned key for ${String(signature['keyId'])}`);
      const key = createPublicKey({ key: jwk, format: 'jwk' });
      const ok = verify(null, Buffer.from(sidecar['digest'] as string, 'utf8'), key, Buffer.from(signature['value'] as string, 'base64url'));
      assert.ok(ok, `signature by ${String(signature['keyId'])} does not verify`);
    }
  });
}
