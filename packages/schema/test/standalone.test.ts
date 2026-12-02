import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { standaloneValidators } from '../src/standalone.ts';
import { locate, validateDocument } from '../src/index.ts';
import type { DocumentKind, SchemaIssue } from '../src/index.ts';

// The validators compiled ahead must give exactly the issues Ajv's compiled
// validators give in Node. The generated module is loaded in the place of
// `compile.ts` through a module hook, from a data: address, so nothing is
// written anywhere: `validate.ts?ahead=N` is a second copy of the
// validation code whose `./compile.ts` is module N, while `schemas.ts` is
// the one copy both share.

const root = fileURLToPath(new URL('../../../', import.meta.url));
const src = new URL('../src/', import.meta.url);
const requireHere = createRequire(fileURLToPath(new URL('../package.json', import.meta.url)));

const modules = new Map<string, string>();

/** The generated text, with its imports made absolute so that a data: module can load them. */
function loadable(text: string): string {
  return text
    .replace(/from "(ajv\/dist\/runtime\/[\w/-]+\.js)"/g, (_all, spec: string) => `from ${JSON.stringify(pathToFileURL(requireHere.resolve(spec)).href)}`)
    .replace("from './schemas.ts'", `from ${JSON.stringify(new URL('schemas.ts', src).href)}`);
}

registerHooks({
  resolve(specifier, context, next) {
    const ahead = /\?ahead=(\d+)$/.exec(context.parentURL ?? '')?.[1];
    if (ahead !== undefined) {
      if (specifier === './compile.ts') {
        const text = modules.get(ahead);
        if (text === undefined) throw new Error(`no module ${ahead}`);
        return { url: `data:text/javascript;base64,${Buffer.from(loadable(text)).toString('base64')}`, shortCircuit: true };
      }
      if (specifier === './validate.ts' || specifier === './locate.ts') return { url: `${new URL(specifier, src).href}?ahead=${ahead}`, shortCircuit: true };
    }
    return next(specifier, context);
  },
});

type Validate = typeof validateDocument;
type Locate = typeof locate;

async function aheadOf(n: string, kinds?: readonly DocumentKind[]): Promise<{ validate: Validate; locate: Locate }> {
  modules.set(n, standaloneValidators(kinds === undefined ? {} : { kinds }));
  const v = (await import(`${new URL('validate.ts', src).href}?ahead=${n}`)) as { validateDocument: Validate };
  const l = (await import(`${new URL('locate.ts', src).href}?ahead=${n}`)) as { locate: Locate };
  return { validate: v.validateDocument, locate: l.locate };
}

function json(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8'));
}

function filesIn(dir: string, suffix: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesIn(path, suffix));
    else if (entry.name.endsWith(suffix)) out.push(path);
  }
  return out.sort();
}

/** The corpus: every definition under examples/ and the guide's examples, the catalogs there and the core catalog, and the default design. */
function corpus(): { name: string; kind: DocumentKind; doc: unknown }[] {
  const out: { name: string; kind: DocumentKind; doc: unknown }[] = [];
  const definitions = [...filesIn(join(root, 'examples'), '.oad.json'), ...filesIn(join(root, 'packages/authoring/guide/examples'), '.oad.json')];
  for (const f of definitions) out.push({ name: f.slice(root.length), kind: 'definition', doc: json(f) });
  for (const f of [...filesIn(join(root, 'examples'), '.oadcatalog.json'), join(root, 'catalogs/core/core.oadcatalog.json')]) out.push({ name: f.slice(root.length), kind: 'catalog', doc: json(f) });
  out.push({ name: 'catalogs/core/default.oaddesign.json', kind: 'design', doc: json(join(root, 'catalogs/core/default.oaddesign.json')) });
  return out;
}

/** A small deterministic generator, so that the damaged copies are the same on every run. */
function seeded(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 0x100000000;
  };
}

type Obj = Record<string, unknown>;

function isObj(v: unknown): v is Obj {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Every object and every scalar slot in a document, in document order. */
function places(doc: unknown): { objects: Obj[]; slots: { parent: Obj | unknown[]; key: string | number }[] } {
  const objects: Obj[] = [];
  const slots: { parent: Obj | unknown[]; key: string | number }[] = [];
  const visit = (v: unknown): void => {
    if (Array.isArray(v)) {
      v.forEach((c, i) => {
        if (c === null || typeof c !== 'object') slots.push({ parent: v, key: i });
        visit(c);
      });
    } else if (isObj(v)) {
      objects.push(v);
      for (const [k, c] of Object.entries(v)) {
        if (c === null || typeof c !== 'object') slots.push({ parent: v, key: k });
        visit(c);
      }
    }
  };
  visit(doc);
  return { objects, slots };
}

const DAMAGES = ['remove a member', 'wrong type', 'unknown member', 'outside an enumeration', 'wrong branch'] as const;

/** A damaged copy of `doc`: one fault of the given kind, at a place the seed picks. */
function damaged(doc: unknown, damage: (typeof DAMAGES)[number], seed: number): unknown {
  const copy = structuredClone(doc);
  const next = seeded(seed);
  const pick = <T,>(list: readonly T[]): T | undefined => (list.length === 0 ? undefined : list[Math.floor(next() * list.length)]);
  const { objects, slots } = places(copy);
  switch (damage) {
    case 'remove a member': {
      const o = pick(objects.filter((x) => Object.keys(x).length > 0));
      if (o !== undefined) delete o[pick(Object.keys(o))!];
      break;
    }
    case 'wrong type': {
      const s = pick(slots);
      if (s !== undefined) {
        const v = (s.parent as Obj)[s.key as string];
        (s.parent as Obj)[s.key as string] = typeof v === 'string' ? 42 : typeof v === 'number' ? 'forty-two' : typeof v === 'boolean' ? 'yes' : [];
      }
      break;
    }
    case 'unknown member': {
      const o = pick(objects);
      if (o !== undefined) o['zzUnknownMember'] = true;
      break;
    }
    case 'outside an enumeration': {
      const s = pick(slots.filter((x) => typeof (x.parent as Obj)[x.key as string] === 'string'));
      if (s !== undefined) (s.parent as Obj)[s.key as string] = 'not-one-of-the-values';
      break;
    }
    case 'wrong branch': {
      // A union's branches differ by a key they hold (a step's one key) or by a value (kind, type, op):
      // give an object a second branch's key, or another branch's value.
      const single = objects.filter((x) => Object.keys(x).length === 1);
      const tagged = objects.filter((x) => typeof x['kind'] === 'string' || typeof x['type'] === 'string' || typeof x['op'] === 'string');
      if (next() < 0.5 && single.length > 1) {
        const a = pick(single)!;
        const b = pick(single.filter((x) => Object.keys(x)[0] !== Object.keys(a)[0]));
        if (b !== undefined) a[Object.keys(b)[0]!] = structuredClone(Object.values(b)[0]);
      } else if (tagged.length > 0) {
        const a = pick(tagged)!;
        const tag = typeof a['kind'] === 'string' ? 'kind' : typeof a['type'] === 'string' ? 'type' : 'op';
        const others = [...new Set(tagged.map((x) => x[tag]).filter((v) => typeof v === 'string' && v !== a[tag]))];
        a[tag] = pick(others) ?? 'another-branch';
      }
      break;
    }
  }
  return copy;
}

test('the validators compiled ahead give exactly the issues Node gives, for the corpus and damaged copies of it', async () => {
  const started = performance.now();
  const ahead = await aheadOf('1');
  const made = performance.now() - started;
  let compared = 0;
  let invalid = 0;
  const failedBy = new Map<string, number>();
  const differences: string[] = [];
  const compare = (name: string, kind: DocumentKind, doc: unknown, damage?: string): void => {
    const node = validateDocument(kind, doc);
    const page = ahead.validate(kind, doc);
    compared++;
    if (!node.valid) {
      invalid++;
      if (damage !== undefined) failedBy.set(damage, (failedBy.get(damage) ?? 0) + 1);
    }
    const shown = (issues: SchemaIssue[]): string => JSON.stringify(issues.map((i) => [i.pointer, i.keyword, i.message]));
    if (node.valid !== page.valid || shown(node.issues) !== shown(page.issues)) differences.push(`${name}: Node ${shown(node.issues).slice(0, 300)} ahead ${shown(page.issues).slice(0, 300)}`);
    if (JSON.stringify(locate(kind, doc)) !== JSON.stringify(ahead.locate(kind, doc))) differences.push(`${name}: what locate finds differs`);
  };
  const docs = corpus();
  assert.ok(docs.filter((d) => d.kind === 'definition').length >= 14, 'every example and guide definition is in the corpus');
  for (const { name, kind, doc } of docs) {
    compare(name, kind, doc);
    assert.equal(validateDocument(kind, doc).valid, true, `${name} is valid as it is`);
    for (const damage of DAMAGES) for (let seed = 1; seed <= 4; seed++) compare(`${name}, ${damage} (${seed})`, kind, damaged(doc, damage, seed * 7919 + name.length), damage);
  }
  assert.deepEqual(differences, []);
  // The damage is real: a good share of the damaged copies fail, by every kind of fault.
  assert.ok(invalid > compared / 3, `${invalid} of ${compared} documents are invalid`);
  for (const damage of DAMAGES) assert.ok((failedBy.get(damage) ?? 0) >= 10, `${failedBy.get(damage) ?? 0} copies fail by ${damage}`);
  // Generating the module is a one-off cost of a build; this only catches a blow-up.
  assert.ok(made < 60_000, `made in ${Math.round(made)} ms`);
});

test('every kind of fault the error explanation handles is compared, unions included', async () => {
  const ahead = await aheadOf('1');
  const base = json(join(root, 'packages/authoring/guide/examples/water.oad.json')) as Obj;
  const cases: unknown[] = [
    { ...base, meta: { name: 'x' } },
    { ...base, oad: '0.1' },
    { ...base, actions: { add: { steps: [{ set: { path: 'x', value: 1 }, call: { capability: 'y' } }] } } },
    { ...base, actions: { add: { steps: [{ nothing: 1 }] } } },
    { ...base, actions: { add: { steps: [{ navigate: { view: 'main' } }] } } },
    { ...base, state: { count: { type: 'nope' } } },
    { ...base, state: 7 },
    [],
    null,
  ];
  const keywords = new Set<string>();
  for (const doc of cases) {
    const node = validateDocument('definition', doc);
    assert.deepEqual(ahead.validate('definition', doc), node);
    for (const issue of node.issues) keywords.add(issue.keyword);
  }
  for (const k of ['required', 'oneOf', 'const', 'type']) assert.ok(keywords.has(k), `a ${k} issue is among the cases (${[...keywords].join(', ')})`);
});

test('a module compiled ahead for some kinds of document says the others cannot be checked here, and never throws', async () => {
  const ahead = await aheadOf('2', ['definition']);
  const catalog = json(join(root, 'catalogs/core/core.oadcatalog.json'));
  const result = ahead.validate('catalog', catalog);
  assert.equal(result.valid, false);
  assert.deepEqual(result.issues, [{ pointer: '', keyword: 'unavailable', message: 'catalog documents cannot be checked here' }]);
  assert.deepEqual(ahead.locate('catalog', catalog), []);
  const water = json(join(root, 'packages/authoring/guide/examples/water.oad.json'));
  assert.deepEqual(ahead.validate('definition', water), { valid: true, issues: [] });
});

test('a module compiled ahead for definitions alone checks the design systems a definition carries as Node does', async () => {
  const ahead = await aheadOf('3', ['definition']);
  const meta = (name: string): object => ({ name, description: `${name}.` });
  // The default design system under an id of another publisher: the format's own documents are never carried.
  const design = { ...json(join(root, 'catalogs/core/default.oaddesign.json')) as Record<string, unknown>, id: 'com.example.look' };
  const app = (carried: unknown[]): object => ({ oad: '0.2', id: 'com.example.carrier', version: '1.0.0', meta: meta('Carrier'), included: carried });
  const cases = [
    app([design]),
    app([{ ...design, id: 'org.openappdefinition.design.default' }]),
    app([{ ...design, tokens: { color: {}, space: {} } }]),
    app([{ ...design, modes: 'dark' }]),
    app([{ oad: '0.2', id: 'com.example.part', version: '1.0.0', meta: meta('Part'), included: [] }]),
    app([{ oadCatalog: '0.2', id: 'com.example.c', version: '1.0.0', meta: meta('C'), contracts: {} }]),
  ];
  for (const doc of cases) {
    const copy = JSON.parse(JSON.stringify(doc)) as unknown;
    assert.deepEqual(ahead.validate('definition', copy), validateDocument('definition', copy));
  }
  assert.equal(ahead.validate('definition', JSON.parse(JSON.stringify(cases[0]))).valid, true);
});

test('the generated module compiles no code from strings and imports only Ajv runtime helpers and the schemas', () => {
  const text = standaloneValidators({ kinds: ['definition', 'catalog', 'design'] });
  assert.equal(standaloneValidators({ kinds: ['design', 'catalog', 'definition'] }), text, 'worked out once per set of kinds');
  assert.doesNotMatch(text, /\bnew Function\b|\beval\s*\(|\brequire\(/);
  const imports = [...text.matchAll(/^import .* from (["'])(.+)\1;$/gm)].map((m) => m[2]);
  assert.ok(imports.length >= 2);
  for (const spec of imports) assert.match(spec!, /^(?:ajv\/dist\/runtime\/[\w/-]+\.js|\.\/schemas\.ts)$/);
  assert.match(text, /export function compileValidator\(base, pointer\)/);
  // The schema objects are the loaded ones, never copies written into the code.
  assert.doesNotMatch(text, /const schema\d+ = \{/);
});
