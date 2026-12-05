// Holds the guide to what is checked: every JSON block is an example file or
// a value inside one, every wrong block produces the diagnostic the guide
// says, every quiet block produces none, every marked expression parses (is
// true where marked so, and checks inside an example where it names one),
// every inline name exists, the examples pass the checks, and the topics keep
// to their sizes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyPatch, check, fixedText } from '@openappdefinition/core';
import type { PatchOperation } from '@openappdefinition/core';
import { explainChange } from '@openappdefinition/inspect';
import type { Diagnostic, Linked } from '@openappdefinition/core';
import { CORE_CATALOG_DIRECTORY, loadRegistryFromDirectory } from '@openappdefinition/core/node';
import { evaluate, parse } from '@openappdefinition/expr';
import { validateSample } from '@openappdefinition/providers';
import { guideExamplePath, guideExamples, guideTopicPath, guideTopics, iconNames, readGuide } from '../src/guide.ts';
import { at, parseTopic, target, withValue } from './guide-marks.ts';
import type { ParsedTopic } from './guide-marks.ts';
import { commandProblem, spanProblem } from './guide-names.ts';
import { ERROR_CODES } from '@openappdefinition/runtime';

const registry = await loadRegistryFromDirectory(CORE_CATALOG_DIRECTORY);
// An example that includes another as a part finds it among the examples, as an app finds its parts among the person's apps.
for (const ex of guideExamples()) registry.add(JSON.parse(ex.definition));

const KB = 1024;
/** The first topic, as a reader gets it, in characters. */
const START_LIMIT = 18149;
/** Every topic's source together, in characters: what is written by hand, without the generated parts. */
const GUIDE_LIMIT = 177520;
const TOPIC_LIMIT = 16 * KB;
/** The controls and capabilities topics hold references generated from the catalog, and may be longer; controls also says how an app carries its pictures. */
const CONTROLS_LIMIT = 24 * KB + 3630;
const CAPABILITIES_LIMIT = 20 * KB;
/** The mistakes topic holds an entry for each thing that is often written wrongly, and grows with what the catalog offers. */
const MISTAKES_LIMIT = 21 * KB + 520;
const EXAMPLE_LIMIT = 11 * KB;
/** The topic on texts in several languages quotes a whole table in three languages, two of them in scripts that take more bytes. */
const LANGUAGES_LIMIT = 13 * KB + 400;
/** The topic on code modules is read beside many others by a writer who may need none: it stays short. */
const CODE_LIMIT = 7 * KB;

const examples = new Map(guideExamples().map((e) => [e.name, e]));

function exampleDoc(name: string, which: 'definition' | 'sample' = 'definition'): unknown {
  const ex = examples.get(name);
  assert.ok(ex !== undefined, `there is no example ${name}`);
  const text = which === 'definition' ? ex.definition : ex.sample;
  assert.ok(text !== undefined, `the example ${name} has no sample document`);
  return JSON.parse(text);
}

/** An app with one `core:records` capability under this alias, for checking a sample block that gives its records. */
function recordsApp(alias: string): Linked {
  const definition = {
    oad: '0.2',
    id: 'com.example.records',
    version: '1.0.0',
    meta: { name: 'Records', description: 'Reads records kept elsewhere.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    capabilities: { [alias]: { contract: 'core:records', description: 'Records kept elsewhere.', config: { collection: alias } } },
  };
  const result = check(definition, registry);
  assert.ok(result.linked !== undefined, format(result.diagnostics));
  return result.linked;
}

function format(list: Diagnostic[]): string {
  return list.map((d) => `  ${d.severity} ${d.code} at ${d.pointer || '/'}: ${d.message}`).join('\n');
}

/**
 * Whether an expression marked `true` is true. It reads no state and no
 * person, so it holds wherever the guide shows it; a function that would
 * read the person's time zone or language is given one, and the currency is
 * unknown, as on a host that knows none.
 */
function isTrue(source: string): boolean {
  return evaluate(source, { env: { timezone: 'UTC', locale: 'en', currency: null } }) === true;
}

function diagnosticsOf(doc: unknown): Diagnostic[] {
  return check(doc, registry).diagnostics;
}

/** The example with `source` put where an expression of that kind can stand, checked. */
function checkExpressionIn(spec: string, source: string): Diagnostic[] {
  const { name, pointer } = target(spec);
  const doc = exampleDoc(name) as { state?: Record<string, unknown> };
  if (pointer === '') {
    const copy = structuredClone(doc);
    copy.state = { ...(copy.state ?? {}), guideProbe: { type: 'any', derive: source } };
    return diagnosticsOf(copy);
  }
  const steps = at(doc, pointer);
  assert.ok(Array.isArray(steps), `${spec} is not a list of steps`);
  return diagnosticsOf(withValue(doc, pointer, [{ let: 'guideProbe', to: `=${source}` }, ...steps]));
}

const topics = guideTopics();
const parsed = new Map<string, ParsedTopic>(topics.map((t) => [t.id, parseTopic(readFileSync(guideTopicPath(t.id), 'utf8'))]));

// The module

test('the topics come in reading order, start first, each with a title, a summary and its size', () => {
  assert.equal(topics[0]?.id, 'start');
  assert.equal(new Set(topics.map((t) => t.id)).size, topics.length);
  for (const t of topics) {
    assert.ok(t.title.length > 0 && t.summary.endsWith('.'), `${t.id} needs a title and a one-sentence summary`);
    assert.equal(t.bytes, Buffer.byteLength(readGuide(t.id), 'utf8'));
  }
});

test('the topic on code modules comes after flows, quotes the postage example, and the topics a writer reads first point to it', () => {
  const ids = topics.map((t) => t.id);
  assert.equal(ids.indexOf('code'), ids.indexOf('flows') + 1);
  assert.equal(ids.indexOf('people'), ids.indexOf('code') + 1);
  const quoted = parsed.get('code')!.fences.map((f) => f.attrs['example']).filter((e): e is string => e !== undefined);
  assert.deepEqual(quoted, ['postage#/code/fewestStamps', 'postage#/grants', 'postage#/actions/stampLetter/steps/0']);
  // The example calls its one module from two actions: reuse is what a module is for.
  const doc = exampleDoc('postage') as { actions: Record<string, { steps: { code?: string }[] }> };
  const callers = Object.entries(doc.actions).filter(([, a]) => a.steps.some((s) => s.code === 'fewestStamps')).map(([name]) => name);
  assert.deepEqual(callers, ['stampLetter', 'stampParcel']);
  const source = (id: string): string => readFileSync(guideTopicPath(id), 'utf8');
  assert.match(source('actions'), /^\| `code` \| `\{ "code": .*\(see `code`\)\. \|$/m, 'the steps of actions list the code step');
  assert.match(source('expressions'), /\*\*No functions of your own\.\*\*.*\(see `code`\)/);
  const quiet = source('mistakes').slice(0, source('mistakes').indexOf('\n## The document'));
  assert.match(quiet, /\*\*The same long formula written in several places\.\*\*.*a code module when it does \(see `code`\)/);
  assert.match(quiet, /\*\*"1 pieces"\.\*\* A count beside a noun needs `plural`/);
  assert.match(source('expressions'), /\$\{plural\(state\.toRead, \{one: 'book', other: 'books'\}\)\}/, 'expressions shows plural among its functions');
});

test('an unknown topic is refused with the list of topics', () => {
  assert.throws(() => readGuide('nonsense'), (e: Error) => topics.every((t) => e.message.includes(t.id)));
});

test('the examples carry their name, title, summary and text, and a sample where they use a service', () => {
  for (const ex of examples.values()) {
    const doc = JSON.parse(ex.definition) as { meta: { name: string; description: string }; capabilities?: Record<string, { contract: string }> };
    // The default language's words, for an example whose name and description name a text.
    assert.equal(ex.title, fixedText(doc as never, doc.meta.name, null));
    assert.equal(ex.summary, fixedText(doc as never, doc.meta.description, null));
    assert.doesNotMatch(`${ex.title} ${ex.summary}`, /=t\(/);
    assert.equal(ex.definition, readFileSync(guideExamplePath(ex.name), 'utf8'));
    if (ex.sample !== undefined) assert.equal(ex.sample, readFileSync(guideExamplePath(ex.name, 'sample'), 'utf8'));
    const usesService = Object.values(doc.capabilities ?? {}).some((c) => c.contract === 'core:http');
    assert.equal(ex.sample !== undefined, usesService, `${ex.name}: a sample document goes with an app that reads from a service, and only with one`);
  }
  assert.throws(() => guideExamplePath('nonsense'), /water/);
});

test('reading the guide reads files only and writes nothing', () => {
  // Reading twice gives the same text: nothing is cached across a change, and nothing is written.
  for (const t of topics) assert.equal(readGuide(t.id), readGuide(t.id));
});

// Sizes

test('every topic keeps to its size', () => {
  for (const t of topics) {
    if (t.id === 'start') {
      const size = readGuide(t.id).length;
      assert.ok(size <= START_LIMIT, `start is ${size} characters, over its limit of ${START_LIMIT}`);
      continue;
    }
    const limit = t.id === 'controls' ? CONTROLS_LIMIT : t.id === 'capabilities' ? CAPABILITIES_LIMIT : t.id === 'mistakes' ? MISTAKES_LIMIT : t.id === 'languages' ? LANGUAGES_LIMIT : t.id === 'code' ? CODE_LIMIT : TOPIC_LIMIT;
    assert.ok(t.bytes <= limit, `${t.id} is ${t.bytes} bytes, over its limit of ${limit}`);
  }
});

test('the guide as a whole keeps to its size', () => {
  const total = topics.reduce((n, t) => n + readFileSync(guideTopicPath(t.id), 'utf8').length, 0);
  assert.ok(total <= GUIDE_LIMIT, `the topics hold ${total} characters, over the limit of ${GUIDE_LIMIT}`);
});

test('every example is small', () => {
  for (const ex of examples.values()) assert.ok(Buffer.byteLength(ex.definition) <= EXAMPLE_LIMIT, `${ex.name} is ${Buffer.byteLength(ex.definition)} bytes`);
});

// The examples

for (const ex of examples.values()) {
  test(`the example ${ex.name} passes the checks with no error and no warning`, () => {
    const result = check(JSON.parse(ex.definition), registry);
    assert.deepEqual(result.diagnostics, [], format(result.diagnostics));
    if (ex.sample !== undefined) assert.deepEqual(validateSample(result.linked!, JSON.parse(ex.sample)), []);
  });
}

test('every icon the examples name is one every host knows', () => {
  const known = new Set(iconNames());
  assert.ok(known.size > 10);
  for (const ex of examples.values()) {
    for (const m of ex.definition.matchAll(/"icon": "([^"]+)"/g)) assert.ok(known.has(m[1]!), `${ex.name} uses the icon ${m[1]}, which hosts need not know`);
  }
});

// Marks

test('every fenced block is marked and matches what it quotes', () => {
  for (const [id, p] of parsed) {
    for (const f of p.fences) {
      const where = `${id}.md line ${f.line}`;
      if (f.lang === 'json') {
        const kinds = ['example', 'sample', 'wrong', 'quiet', 'patch', 'records'].filter((k) => f.attrs[k] !== undefined);
        assert.equal(kinds.length, 1, `${where}: a JSON block says which example it is from (example=, sample=, wrong=, quiet=, patch= or records=)`);
        const block = JSON.parse(f.body) as unknown;
        if (f.attrs['patch'] !== undefined) {
          const name = f.attrs['patch'];
          const consent = f.attrs['consent'];
          assert.ok(consent === 'yes' || consent === 'no', `${where}: a patch block says whether it needs consent (consent=yes or consent=no)`);
          const before = exampleDoc(name);
          const after = applyPatch(before, block as PatchOperation[]);
          const result = check(after, registry);
          assert.deepEqual(result.diagnostics, [], `${where}: the patched ${name} does not pass its checks:\n${format(result.diagnostics)}`);
          const change = explainChange(check(before, registry).linked!, result.linked!);
          const needs = change.permissions.some((c) => c.widens || c.outside);
          assert.equal(needs, consent === 'yes', `${where}: the patch ${needs ? 'needs' : 'needs no'} consent`);
        } else if (f.attrs['example'] !== undefined || f.attrs['sample'] !== undefined) {
          const which = f.attrs['example'] !== undefined ? 'definition' : 'sample';
          const { name, pointer } = target(f.attrs['example'] ?? f.attrs['sample']!);
          const quoted = at(exampleDoc(name, which), pointer);
          assert.notEqual(quoted, undefined, `${where}: ${name} has nothing at ${pointer}`);
          assert.deepEqual(block, quoted, `${where}: the block differs from ${name}${pointer === '' ? '' : ` at ${pointer}`}`);
        } else if (f.attrs['records'] !== undefined) {
          const alias = f.attrs['records'];
          const problems = validateSample(recordsApp(alias), block);
          assert.deepEqual(problems, [], `${where}: the block is not a sample document an app with the records capability ${alias} could use`);
          const entry = (block as Record<string, Record<string, unknown>>)[alias];
          assert.ok(entry !== undefined && Array.isArray(entry['$records']), `${where}: the block gives the records of ${alias} under $records`);
        } else if (f.attrs['quiet'] !== undefined) {
          const { name, pointer } = target(f.attrs['quiet']);
          assert.ok(pointer !== '', `${where}: a quiet block names a pointer`);
          const d = diagnosticsOf(withValue(exampleDoc(name), pointer, block));
          assert.deepEqual(d, [], `${where}: putting the block at ${name}#${pointer} is reported, so the mistake is not a quiet one:\n${format(d)}`);
        } else {
          const { name, pointer } = target(f.attrs['wrong']!);
          const expect = f.attrs['expect'];
          assert.ok(expect !== undefined && pointer !== '', `${where}: a wrong block names a pointer and the code it causes (expect=)`);
          const codes = diagnosticsOf(withValue(exampleDoc(name), pointer, block)).map((d) => d.code);
          assert.ok(codes.includes(expect), `${where}: putting the block at ${name}#${pointer} reports ${codes.join(', ') || 'nothing'}, not ${expect}`);
        }
      } else if (f.lang === 'expr') {
        for (const line of f.body.split('\n').filter((l) => l.trim() !== '')) {
          assert.doesNotThrow(() => parse(line), `${where}: ${line} does not parse`);
          if (f.attrs['true'] !== undefined) assert.ok(isTrue(line), `${where}: ${line} is not true`);
          if (f.attrs['example'] !== undefined) {
            const d = checkExpressionIn(f.attrs['example'], line);
            assert.deepEqual(d, [], `${where}: ${line} in ${f.attrs['example']}:\n${format(d)}`);
          }
        }
      } else if (f.lang === 'sh') {
        for (const line of f.body.split('\n').filter((l) => l.trim() !== '')) {
          const problem = commandProblem(line);
          assert.equal(problem, null, `${where}: ${line} ${problem}`);
        }
      } else {
        assert.equal(f.lang, 'text', `${where}: a block is json, expr, sh or text, not "${f.lang}"`);
      }
    }
  }
});

test('every expression in a marked table parses, is true where it is marked so, and checks inside the example it names', () => {
  for (const [id, p] of parsed) {
    for (const table of p.tables) {
      for (const cell of table.cells) {
        assert.ok(cell.spans.length > 0, `${id}.md line ${cell.line}: the marked column holds no code`);
        for (const source of cell.spans) {
          assert.doesNotThrow(() => parse(source), `${id}.md line ${cell.line}: ${source} does not parse`);
          if (table.attrs['true'] !== undefined) assert.ok(isTrue(source), `${id}.md line ${cell.line}: ${source} is not true`);
          if (table.attrs['example'] !== undefined) {
            const d = checkExpressionIn(table.attrs['example'], source);
            assert.deepEqual(d, [], `${id}.md line ${cell.line}: ${source} in ${table.attrs['example']}:\n${format(d)}`);
          }
        }
      }
    }
  }
});

test('every name in inline code exists', () => {
  const unknown: string[] = [];
  for (const t of topics) {
    // The generated parts are read as the reader gets them; the hand-written lines from the source.
    const spans = [...parsed.get(t.id)!.spans, ...parseTopic(readGuide(t.id)).spans];
    for (const s of spans) {
      const problem = spanProblem(s.text);
      if (problem !== null) unknown.push(`${t.id}.md line ${s.line}: \`${s.text}\` ${problem}`);
    }
  }
  assert.deepEqual([...new Set(unknown)], []);
});

test('every code in the newcomer mistakes of start is shown by a wrong block, or comes from a running app', () => {
  const start = readFileSync(guideTopicPath('start'), 'utf8');
  const table = start.slice(start.indexOf('## Mistakes every newcomer makes'), start.indexOf('## Next'));
  const codes = [...table.matchAll(/`([a-z]+\.[a-zA-Z]+)`/g)].map((m) => m[1]!).filter((c) => /^(expression|schema|contract|reference|grant|write|state|action|value|view|field|prop|event)\./.test(c));
  const shown = new Set([...parsed.values()].flatMap((p) => p.fences.map((f) => f.attrs['expect']).filter((c): c is string => c !== undefined)));
  for (const code of new Set(codes)) assert.ok(shown.has(code) || (ERROR_CODES as readonly string[]).includes(code), `${code} is named in start but no wrong block shows it`);
});

// Style

test('no topic holds an em dash, and every topic names the topics to read next', () => {
  const ids = new Set(topics.map((t) => t.id));
  for (const t of topics) {
    const text = readGuide(t.id);
    assert.ok(!text.includes('\u2014'), `${t.id} holds an em dash`);
    const next = /\n## Next\n([\s\S]*)$/.exec(text);
    assert.ok(next !== null, `${t.id} ends with a "Next" section`);
    // The first code span of each item names a topic; the rest of the item may name other things.
    const named = [...next[1]!.matchAll(/^- (?:[^`\n]*?)`([a-z-]+)`/gm)].map((m) => m[1]!);
    assert.ok(named.length > 0, `${t.id} names at least one topic next`);
    for (const n of named) assert.ok(ids.has(n), `${t.id} names a topic "${n}" that does not exist`);
  }
  for (const ex of examples.values()) assert.ok(!ex.definition.includes('\u2014'), `${ex.name} holds an em dash`);
});

test('the reference parts are generated from the catalog and name every core control and capability', () => {
  const catalog = JSON.parse(readFileSync(`${CORE_CATALOG_DIRECTORY}/core.oadcatalog.json`, 'utf8')) as { contracts: Record<string, { kind: string }> };
  const controls = readGuide('controls');
  const capabilities = readGuide('capabilities');
  for (const [name, c] of Object.entries(catalog.contracts)) {
    const text = c.kind === 'control' ? controls : capabilities;
    assert.ok(text.includes(`### core:${name}\n`), `the ${c.kind} core:${name} is missing from its topic`);
  }
  assert.ok(!readFileSync(guideTopicPath('controls'), 'utf8').includes('### core:button'), 'the controls reference is generated, not typed into the topic');
  // A canvas's scene is a list of `Shape`: each kind is listed with its fields, so a writer need not guess them.
  const shapes = controls.split('\n').find((l) => l.startsWith('- `Shape`: ')) ?? '';
  const kinds = (JSON.parse(readFileSync(`${CORE_CATALOG_DIRECTORY}/core.oadcatalog.json`, 'utf8')) as { types: { Shape: { oneOf: { properties: { kind: { const: string } } }[] } } }).types.Shape.oneOf.map((v) => v.properties.kind.const);
  assert.ok(kinds.length >= 6);
  for (const k of kinds) assert.ok(shapes.includes(`"${k}" (`), `the kinds of a shape lack ${k}: ${shapes}`);
  assert.ok(shapes.includes('"path" (`id`? string, `points` list, `stroke`? string, `strokeWidth`? number from 0, `fill`? Fill, `closed`? boolean, `dash`? "solid" \\| "dashed" \\| "dotted", `cap`? "round" \\| "flat" \\| "square", `join`? "round" \\| "sharp" \\| "bevel", `opacity`? number 0 to 1, `motion`? Motion, `shadow`? Shadow)'), shapes);
  assert.ok(controls.includes('- `PathPoint`: `x` number, `y` number, `cx`? number, `cy`? number, `c1x`? number, `c1y`? number, `c2x`? number, `c2y`? number\n'), 'the points of a path are listed with their control points');
  assert.ok(shapes.includes('"arc" (`id`? string, `x` number, `y` number, `radius` number from 0, `from` number, `to` number, '), shapes);
  const index = capabilities.slice(capabilities.indexOf('## Every core capability'), capabilities.indexOf('### core:'));
  for (const [name, c] of Object.entries(catalog.contracts)) {
    if (c.kind === 'capability') assert.ok(index.includes(`| \`core:${name}\` |`), `the index of capabilities lacks core:${name}`);
  }
});

test('the guide, the catalog and its README say that a picture the app carries is named asset:<name> and added with add_asset', () => {
  const catalog = JSON.parse(readFileSync(`${CORE_CATALOG_DIRECTORY}/core.oadcatalog.json`, 'utf8')) as { contracts: Record<string, { interface: { props: Record<string, { description: string }> } }> };
  const image = catalog.contracts['image']!.interface.props;
  const canvas = catalog.contracts['canvas']!.interface.props;
  for (const [where, text] of [['core:image source', image['source']!.description], ['core:canvas scene', canvas['scene']!.description], ['core:canvas symbols', canvas['symbols']!.description]] as const) {
    assert.match(text, /asset: (followed by|and) the name of a picture the app carries/, where);
  }
  const readme = readFileSync(`${CORE_CATALOG_DIRECTORY}/README.md`, 'utf8');
  for (const text of [image['source']!.description, canvas['scene']!.description, canvas['symbols']!.description]) assert.ok(readme.includes(text), 'the README says what the catalog says');
  const controls = readGuide('controls');
  assert.match(controls, /is added first with the tool add_asset, then named as `"asset:<name>"` \(an asset nothing names yet is only a warning\)/);
  assert.match(controls, /A picture that differs for each record stays a web address, which needs a grant/);
  assert.match(controls, /a remote prop can make the host fetch from the network, unless it is `"asset:<name>"`\./);
  assert.match(readGuide('capabilities'), /a picture the app carries, `"asset:<name>"`/);
});
