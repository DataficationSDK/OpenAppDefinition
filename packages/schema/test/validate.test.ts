import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { schemas, specVersion, validateDocument, versionMarkers } from '../src/index.ts';
import type { DocumentKind } from '../src/index.ts';

const schemaDir = new URL('../../../spec/0.2/schema/', import.meta.url);
const digest = 'sha256-47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU';

function minimal(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.test',
    version: '1.0.0',
    meta: { name: 'Test', description: 'A test definition.' },
    ...extra,
  };
}

test('schemas are read from spec/0.2/schema, not copied', () => {
  for (const [kind, schema] of Object.entries(schemas)) {
    const file = JSON.parse(readFileSync(new URL(`${kind}.schema.json`, schemaDir), 'utf8')) as object;
    assert.deepEqual(schema, file, `${kind} schema differs from the file on disk`);
    assert.equal((schema as { $id: string }).$id, `https://openappdefinition.org/schema/0.2/${kind}.schema.json`);
  }
});

function walkSchema(node: unknown, path: string, visit: (node: Record<string, unknown>, path: string) => void): void {
  if (node === null || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    node.forEach((child, i) => walkSchema(child, `${path}/${i}`, visit));
    return;
  }
  visit(node as Record<string, unknown>, path);
  for (const [key, child] of Object.entries(node)) {
    // const, enum and default hold instance data, not schemas.
    if (key === 'const' || key === 'enum' || key === 'default') continue;
    if (schemaMaps.has(key) && child !== null && typeof child === 'object') {
      for (const [name, sub] of Object.entries(child)) walkSchema(sub, `${path}/${key}/${name}`, visit);
    } else {
      walkSchema(child, `${path}/${key}`, visit);
    }
  }
}

// Keywords whose value is a map of names to schemas rather than a schema.
const schemaMaps = new Set(['properties', 'patternProperties', 'dependentSchemas', '$defs']);

test('every declared property carries a description', () => {
  const missing: string[] = [];
  for (const [kind, schema] of Object.entries(schemas)) {
    walkSchema(schema, kind, (node, path) => {
      // Conditional subschemas restate properties to constrain them; they are not declarations.
      if (/\/(?:if|then|else|dependentSchemas)(?:\/|$)/.test(path)) return;
      const properties = node['properties'];
      if (properties === null || typeof properties !== 'object') return;
      for (const [name, property] of Object.entries(properties)) {
        if (property === false) continue;
        if (typeof (property as Record<string, unknown>)['description'] !== 'string') missing.push(`${path}/properties/${name}`);
      }
    });
  }
  assert.deepEqual(missing, []);
});

test('every oneOf stands alone so branch errors can be attributed', () => {
  const allowed = new Set(['oneOf', 'description', 'title', 'type', '$comment']);
  const offenders: string[] = [];
  for (const [kind, schema] of Object.entries(schemas)) {
    walkSchema(schema, kind, (node, path) => {
      if (!('oneOf' in node)) return;
      const extra = Object.keys(node).filter((key) => !allowed.has(key));
      if (extra.length > 0) offenders.push(`${path}: ${extra.join(', ')}`);
    });
  }
  assert.deepEqual(offenders, []);
});

test('x-oad-kind annotates exactly the expression, path and dynamic value definitions', () => {
  const kinds: Record<string, string> = {};
  for (const [kind, schema] of Object.entries(schemas)) {
    walkSchema(schema, kind, (node, path) => {
      if (typeof node['x-oad-kind'] === 'string') kinds[path] = node['x-oad-kind'];
    });
  }
  assert.deepEqual(kinds, {
    'common/$defs/expression': 'expression',
    'common/$defs/path': 'path',
    'common/$defs/dynamicValue': 'dynamic',
  });
});

// Where the definition schema puts an expression, a path or a dynamic value.
// Tools find these through the x-oad-kind annotations, so a position added or
// removed here changes what they see.
test('the definition schema marks every expression, path and dynamic value position', () => {
  const marked = new Set(['expression', 'path', 'statePath', 'writeTarget', 'bindTarget', 'dynamicValue']);
  const elsewhere: string[] = [];
  for (const kind of ['catalog', 'design', 'history', 'signature'] as const) {
    walkSchema(schemas[kind], kind, (node, path) => {
      if (typeof node['$ref'] === 'string' && /#\/\$defs\/(?:expression|path|statePath|writeTarget|bindTarget|dynamicValue)$/.test(node['$ref'])) elsewhere.push(path);
    });
  }
  assert.deepEqual(elsewhere, [], 'only definitions hold expressions');
  const found: string[] = [];
  walkSchema(schemas.definition, '', (node, path) => {
    const ref = node['$ref'];
    if (typeof ref !== 'string') return;
    const match = /^common\.schema\.json#\/\$defs\/(\w+)$/.exec(ref);
    if (match === null || !marked.has(match[1]!)) return;
    found.push(`${path.replace(/^\/\$defs\//, '').replace(/\/properties\//g, '/')} ${match[1]}`);
  });
  assert.deepEqual(found, [
    'capability/config dynamicValue',
    'capabilityGrant/where expression',
    'storedState/initial dynamicValue',
    'derivedState/derive expression',
    'stateSource/with dynamicValue',
    'stateSource/when expression',
    'action/allow expression',
    'requirement/that expression',
    'requirement/message dynamicValue',
    'confirmMessage/message dynamicValue',
    'done/message dynamicValue',
    'setStep/set writeTarget',
    'setStep/to dynamicValue',
    'appendStep/append writeTarget',
    'appendStep/value dynamicValue',
    'removeStep/remove writeTarget',
    'removeStep/where expression',
    'patchStep/patch writeTarget',
    'patchStep/where expression',
    'patchStep/with dynamicValue',
    'letStep/to dynamicValue',
    'refreshStep/refresh statePath',
    'callStep/with dynamicValue',
    'callStep/once dynamicValue',
    'callStep/orElse dynamicValue',
    'runStep/with dynamicValue',
    'runStep/orElse dynamicValue',
    'codeStep/with dynamicValue',
    'codeStep/orElse dynamicValue',
    'sendStep/key dynamicValue',
    'sendStep/with dynamicValue',
    'emitStep/with dynamicValue',
    'ifStep/if expression',
    'eachStep/each expression',
    'returnStep/return dynamicValue',
    'failStep/message dynamicValue',
    'handlerCallStep/with dynamicValue',
    'handlerCallStep/once dynamicValue',
    'handlerCallStep/orElse dynamicValue',
    'handlerRunStep/with dynamicValue',
    'handlerRunStep/orElse dynamicValue',
    'handlerCodeStep/with dynamicValue',
    'handlerCodeStep/orElse dynamicValue',
    'handlerIfStep/if expression',
    'handlerEachStep/each expression',
    'navigateStep/with dynamicValue',
    'rule/if expression',
    'becomesTrigger/becomes expression',
    'changesTrigger/changes statePath',
    'flowOver/collection statePath',
    'transition/if expression',
    'transition/allow expression',
    'part/with/additionalProperties dynamicValue',
    'grantAttenuation/where expression',
    'exports/inputs/additionalProperties statePath',
    'navigationSection/label dynamicValue',
    'navigationSection/when expression',
    'navigationSection/with dynamicValue',
    'navigationSection/count dynamicValue',
    'navigationGroup/group dynamicValue',
    'navigationGroup/when expression',
    'view/title dynamicValue',
    'viewStateEntry/initial dynamicValue',
    'controlNode/props/additionalProperties dynamicValue',
    'controlNode/bind/additionalProperties bindTarget',
    'controlNode/when expression',
    'nodeEach/in expression',
    'nodeEach/key expression',
    'partNode/when expression',
    'voiceSurface/greeting dynamicValue',
    'voiceSurface/announce/additionalProperties dynamicValue',
    'voiceIntent/reply dynamicValue',
  ]);
});

test('a step that fails reports against the branch its key selects', () => {
  const doc = minimal({
    actions: {
      go: {
        description: 'Go.',
        steps: [{ call: 'bank.list', with: {}, as: 'Rows', onError: [{ set: 'state.x' }] }],
      },
    },
  });
  const { valid, issues } = validateDocument('definition', doc);
  assert.equal(valid, false);
  assert.deepEqual(
    issues.map((i) => [i.pointer, i.keyword]),
    [
      ['/actions/go/steps/0/as', 'pattern'],
      ['/actions/go/steps/0/onError/0', 'required'],
    ],
  );
  assert.match(issues[1]!.message, /'to'/);
});

test('issues are de-duplicated and do not dump every oneOf branch', () => {
  const doc = minimal({ actions: { go: { description: 'Go.', steps: [{ emit: 'Bad Name' }, { emit: 'Bad Name' }] } } });
  const { issues } = validateDocument('definition', doc);
  assert.equal(issues.length, 2);
  assert.deepEqual(issues.map((i) => i.pointer), ['/actions/go/steps/0/emit', '/actions/go/steps/1/emit']);
});

test('a non-object where a node is expected gets one clear issue', () => {
  const doc = minimal({
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    surfaces: { visual: { start: 'home', views: { home: { body: 'core:text' } } } },
  });
  const { issues } = validateDocument('definition', doc);
  assert.deepEqual(issues, [{ pointer: '/surfaces/visual/views/home/body', message: 'must be an object', keyword: 'type' }]);
});

const requiredColors: Record<string, string> = {
  surface: '#ffffff',
  text: '#1f1f1f',
  textMuted: '#5f6368',
  outline: '#c4c7c5',
  accent: '#0b57d0',
  onAccent: '#ffffff',
  neutral: '#5f6368',
  info: '#0b57d0',
  success: '#146c2e',
  warning: '#b06000',
  danger: '#b3261e',
};
for (let i = 1; i <= 8; i++) requiredColors[`category${i}`] = `#${String(i).repeat(6)}`;

function design(): {
  [key: string]: unknown;
  tokens: { color: Record<string, string>; space: Record<string, number>; type: Record<string, Record<string, unknown>>; radius: Record<string, number>; motion: Record<string, unknown> };
  modes: Record<string, Record<string, Record<string, unknown>>>;
} {
  return {
    $schema: 'https://openappdefinition.org/schema/0.2/design.schema.json',
    oadDesign: '0.2',
    id: 'com.example.brand',
    version: '2.0.0',
    meta: { name: 'Example Brand', description: 'House style.', publisher: 'Example', license: 'CC-BY-4.0' },
    tokens: {
      color: { ...requiredColors, brandGlow: '#0b57d080' },
      space: { small: 4, medium: 12, large: 24, huge: 48 },
      type: { body: { family: 'Inter', size: 16, weight: 400, lineHeight: 1.5 }, code: { family: 'monospace', size: 14, weight: 400 } },
      radius: { medium: 8 },
      motion: { quick: 120, slow: 0 },
    },
    modes: {
      dark: { color: { surface: '#121212', text: '#f1f1f1' } },
      highContrast: { color: { outline: '#000000' }, space: { small: 6 }, motion: { quick: 0 } },
    },
    variants: { 'org.openappdefinition.core:button': { primary: { emphasis: 'high' } } },
    catalogs: [{ id: 'com.example.brand-controls', version: '^1.0.0' }],
    agent: { toolNaming: 'camelCase', errorStyle: 'Say what failed and what to try next.' },
  };
}

test('design systems: tokens, required minimum, modes and value formats', () => {
  assert.deepEqual(validateDocument('design', design()), { valid: true, issues: [] });
  const pointers = (doc: unknown): string[] => validateDocument('design', doc).issues.map((i) => i.pointer);

  const missingColor = design();
  delete missingColor.tokens.color['category8'];
  assert.deepEqual(validateDocument('design', missingColor).issues, [
    { pointer: '/tokens/color', message: "must have required property 'category8'", keyword: 'required' },
  ]);
  const missingSpace = design();
  delete missingSpace.tokens.space['large'];
  assert.deepEqual(pointers(missingSpace), ['/tokens/space']);
  const noTokens = design() as Record<string, unknown>;
  delete noTokens['tokens'];
  assert.deepEqual(pointers(noTokens), ['']);

  const stringMotion = design();
  stringMotion.tokens.motion['quick'] = '120ms';
  assert.deepEqual(pointers(stringMotion), ['/tokens/motion/quick']);
  const negativeMotion = design();
  negativeMotion.tokens.motion['quick'] = -1;
  assert.deepEqual(pointers(negativeMotion), ['/tokens/motion/quick']);

  for (const color of ['blue', '#fff', '#ffff', '#12345', 'rgb(0,0,0)']) {
    const bad = design();
    bad.tokens.color['accent'] = color;
    assert.deepEqual(pointers(bad), ['/tokens/color/accent'], color);
  }
  const badLineHeight = design();
  badLineHeight.tokens.type['body']!['lineHeight'] = 0;
  assert.deepEqual(pointers(badLineHeight), ['/tokens/type/body/lineHeight']);

  const badMode = design();
  badMode.modes['dark']!['color']!['surface'] = 'black';
  assert.deepEqual(pointers(badMode), ['/modes/dark/color/surface']);
  const modeName = design();
  modeName.modes['High Contrast'] = {};
  assert.deepEqual(pointers(modeName), ['/modes/High Contrast']);
  const modeGroup = design();
  modeGroup.modes['dark']!['elevation'] = {};
  assert.deepEqual(pointers(modeGroup), ['/modes/dark/elevation']);

  const unknownGroup = design();
  (unknownGroup.tokens as Record<string, unknown>)['elevation'] = {};
  assert.deepEqual(pointers(unknownGroup), ['/tokens/elevation']);

  const shadows = design();
  (shadows.tokens as Record<string, unknown>)['shadow'] = { low: { offset: 1, blur: 3, opacity: 0.2 }, high: { offset: 8, blur: 18, opacity: 0.2 } };
  shadows.modes['dark']!['shadow'] = { low: { offset: 1, blur: 3, opacity: 0.5 } };
  assert.deepEqual(pointers(shadows), [], 'levels of shadow, in the base tokens and in a mode');
  const badShadow = design();
  (badShadow.tokens as Record<string, unknown>)['shadow'] = { low: { offset: 1, blur: 3, opacity: 1.5 } };
  assert.deepEqual(pointers(badShadow), ['/tokens/shadow/low/opacity']);
});

const history = {
  $schema: 'https://openappdefinition.org/schema/0.2/history.schema.json',
  oadHistory: '0.2',
  id: 'com.example.trip-savings',
  base: { version: '0.9.0', digest },
  entries: [
    {
      version: '1.0.0',
      at: '2026-03-01T12:00:00Z',
      by: { kind: 'person', id: 'user:42' },
      intent: 'Make a savings tracker for my trip.',
      patch: [{ op: 'add', path: '/state/goal', value: { type: 'number', initial: 5000 } }],
      digest,
    },
    {
      version: '1.1.0',
      at: '2026-03-02T08:30:15.250Z',
      by: { kind: 'agent', id: 'agent:builder' },
      intent: 'Also remind me weekly.',
      patch: [
        { op: 'test', path: '/version', value: '1.0.0' },
        { op: 'replace', path: '/version', value: '1.1.0' },
        { op: 'move', from: '/rules/a', path: '/rules/b' },
        { op: 'copy', from: '/rules/b', path: '/rules/c' },
        { op: 'remove', path: '/rules/c' },
      ],
      digest,
    },
  ],
};

test('history sidecars are objects with a marker, id, optional base and entries', () => {
  assert.deepEqual(validateDocument('history', history), { valid: true, issues: [] });
  const { base: _base, $schema: _schema, ...withoutBase } = history;
  assert.deepEqual(validateDocument('history', withoutBase), { valid: true, issues: [] });
  const pointers = (doc: unknown): string[] => validateDocument('history', doc).issues.map((i) => i.pointer);

  assert.deepEqual(validateDocument('history', history.entries).issues, [{ pointer: '', message: 'must be object', keyword: 'type' }]);
  const { oadHistory: _marker, ...noMarker } = history;
  assert.deepEqual(pointers(noMarker), ['']);
  assert.deepEqual(pointers({ ...history, oadHistory: '0.3' }), ['/oadHistory']);
  const { id: _id, ...noId } = history;
  assert.deepEqual(pointers(noId), ['']);
  assert.deepEqual(pointers({ ...history, base: { version: '0.9.0' } }), ['/base']);
  assert.deepEqual(pointers({ ...history, note: 'x' }), ['/note']);

  const bad = structuredClone(history);
  (bad.entries[0]!.patch as unknown[])[0] = { op: 'add', path: '/state/goal' };
  bad.entries[1]!.at = '2026-03-02 08:30';
  const { issues } = validateDocument('history', bad);
  assert.deepEqual(issues.map((i) => i.pointer), ['/entries/0/patch/0', '/entries/1/at']);
  assert.match(issues[0]!.message, /'value'/);
  const unknownOp = { ...history, entries: [{ ...history.entries[0]!, patch: [{ op: 'merge', path: '' }] }] };
  assert.deepEqual(pointers(unknownOp), ['/entries/0/patch/0/op']);
});

const signature = {
  $schema: 'https://openappdefinition.org/schema/0.2/signature.schema.json',
  oadSignature: '0.2',
  digest,
  signatures: [
    {
      keyId: 'example-2026',
      algorithm: 'ed25519',
      value: 'A'.repeat(86),
      signedAt: '2026-03-01T12:00:00Z',
      signer: 'com.example',
    },
  ],
};

test('signature sidecars carry the oadSignature marker', () => {
  assert.deepEqual(validateDocument('signature', signature), { valid: true, issues: [] });
  const pointers = (doc: unknown): string[] => validateDocument('signature', doc).issues.map((i) => i.pointer);
  const { oadSignature: _marker, ...noMarker } = signature;
  assert.deepEqual(validateDocument('signature', noMarker).issues, [
    { pointer: '', message: "must have required property 'oadSignature'", keyword: 'required' },
  ]);
  assert.deepEqual(pointers({ ...signature, oadSignature: '1.0' }), ['/oadSignature']);
  const bad = structuredClone(signature);
  bad.signatures[0]!.algorithm = 'rsa';
  assert.deepEqual(pointers(bad), ['/signatures/0/algorithm']);
  assert.deepEqual(pointers({ ...signature, signatures: [] }), ['/signatures']);
});

test('$schema is allowed at the top level of every document kind, and only there', () => {
  const uri = 'https://openappdefinition.org/schema/0.2/definition.schema.json';
  assert.deepEqual(validateDocument('definition', minimal({ $schema: uri })), { valid: true, issues: [] });
  assert.deepEqual(validateDocument('definition', minimal({ $schema: '../schema/definition.schema.json' })), { valid: true, issues: [] });
  assert.deepEqual(validateDocument('definition', minimal({ $schema: 'definition schema.json' })).issues.map((i) => i.pointer), ['/$schema']);
  assert.deepEqual(validateDocument('definition', minimal({ $schema: 42 })).issues.map((i) => i.pointer), ['/$schema']);
  const nested = minimal({ meta: { name: 'Test', description: 'A test.', $schema: uri } });
  assert.deepEqual(validateDocument('definition', nested).issues.map((i) => i.pointer), ['/meta/$schema']);
  const catalog = { $schema: uri, oadCatalog: '0.2', id: 'com.example.c', version: '1.0.0', meta: { name: 'C', description: 'D' }, contracts: {} };
  assert.deepEqual(validateDocument('catalog', catalog), { valid: true, issues: [] });
  for (const kind of ['definition', 'catalog', 'design', 'history', 'signature'] as const) {
    const properties = (schemas[kind] as { properties: Record<string, unknown> }).properties;
    assert.ok('$schema' in properties, `${kind} accepts $schema`);
  }
});

test('names reject the reserved words, and local names also reject expression roots', () => {
  for (const word of ['true', 'false', 'null', 'in']) {
    const doc = minimal({ state: { [word]: { type: 'number' } } });
    assert.deepEqual(validateDocument('definition', doc).issues.map((i) => i.pointer), [`/state/${word}`], word);
  }
  // Words that merely start with a reserved word are ordinary names.
  assert.equal(validateDocument('definition', minimal({ state: { inner: { type: 'number' }, nullable: { type: 'number' }, trueCount: { type: 'number' } } })).valid, true);
  for (const as of ['state', 'item', 'index', 'error', 'event', 'sources', 'null']) {
    const doc = minimal({ actions: { go: { description: 'Go.', steps: [{ each: 'state.list', as, do: [] }] } } });
    assert.deepEqual(validateDocument('definition', doc).issues.map((i) => i.pointer), ['/actions/go/steps/0/as'], as);
  }
  const refs = minimal({
    uses: { catalogs: { in: { id: 'com.example.c', version: '^1.0.0' } } },
  });
  assert.deepEqual(validateDocument('definition', refs).issues.map((i) => i.pointer), ['/uses/catalogs/in']);
  const contract = minimal({ capabilities: { bank: { contract: 'null:accounts', description: 'Bank.' } } });
  assert.deepEqual(validateDocument('definition', contract).issues.map((i) => i.pointer), ['/capabilities/bank/contract']);
  const operation = minimal({ actions: { go: { description: 'Go.', steps: [{ call: 'bank.in' }] } } });
  assert.deepEqual(validateDocument('definition', operation).issues.map((i) => i.pointer), ['/actions/go/steps/0/call']);
});

test('paths follow the path grammar, and only write and binding targets take selectors', () => {
  const set = (target: string): boolean =>
    validateDocument('definition', minimal({ actions: { go: { description: 'Go.', steps: [{ set: target, to: 1 }] } } })).valid;
  for (const ok of [
    'state.x', 'state.form.amount', 'state.x.in', 'state.x._y', 'item', 'item.status', 'view.draft', 'view.draft.title',
    'state.answers[id=item.id].note', 'state.a[ id = input.id ]', 'state.lines[id=input.ids[0]]', "state.tags[name='a]b']",
    'state.inspections[id=input.inspectionId].checks[key=input.check].result', 'item[id=input.id]',
  ]) assert.equal(set(ok), true, ok);
  // After the first [ the schema checks nothing: the selector grammar is left to
  // validation, which reports expression.syntax, so the pattern stays linear.
  for (const left of ['state.x[0]', 'state.x[]', 'state.x[=1]', 'state.x[id]', 'state.x[id=1', 'state.x[id=1]garbage']) {
    assert.equal(set(left), true, left);
  }
  for (const bad of [
    'state.$meta', 'state', 'state.null', 'goal', 'sources.x', 'items.x', 'state..x', '$state.x',
    'view', 'view.null', 'state.x [id=1]', 'null[id=1]', 'sources[id=1]', 'state.x.', `state.${'a'.repeat(10000)}`,
  ]) assert.equal(set(bad), false, bad);

  const bind = (target: string): string[] =>
    validateDocument('definition', minimal({
      uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
      surfaces: { visual: { start: 'home', views: { home: { body: { control: 'core:textInput', bind: { value: target } } } } } },
    })).issues.map((i) => i.pointer);
  for (const ok of ['state.name', 'view.draft', 'state.answers[id=a.id].note']) assert.deepEqual(bind(ok), [], ok);
  for (const bad of ['item.name', 'sources.name', '=state.name']) assert.deepEqual(bind(bad), ['/surfaces/visual/views/home/body/bind/value'], bad);

  // Selectors are allowed only in write and binding targets.
  const elsewhere = minimal({
    state: { list: { type: 'any', initial: [] } },
    rules: { watch: { description: 'Watch.', when: { changes: 'state.list[id=1]' }, do: [] } },
    flows: { f: { description: 'F.', over: { collection: 'state.list[id=1].x', key: 'id', field: 's' }, initial: 'a', states: { a: { final: true } } } },
    exports: { inputs: { x: 'state.list[id=1]' } },
    actions: { go: { description: 'Go.', steps: [{ refresh: 'state.list[id=1]' }] } },
  });
  assert.deepEqual(validateDocument('definition', elsewhere).issues.map((i) => i.pointer), [
    '/actions/go/steps/0/refresh',
    '/exports/inputs/x',
    '/flows/f/over/collection',
    '/rules/watch/when/changes',
  ]);
});

test('history entries may record who approved the change', () => {
  const approved = structuredClone(history);
  (approved.entries[1] as Record<string, unknown>)['approvedBy'] = { kind: 'person', id: 'user:42' };
  assert.deepEqual(validateDocument('history', approved), { valid: true, issues: [] });
  const pointers = (approvedBy: unknown): string[] => {
    const doc = structuredClone(history);
    (doc.entries[1] as Record<string, unknown>)['approvedBy'] = approvedBy;
    return validateDocument('history', doc).issues.map((i) => i.pointer);
  };
  assert.deepEqual(pointers({ kind: 'agent', id: 'agent:builder' }), ['/entries/1/approvedBy/kind'], 'only a person approves');
  assert.deepEqual(pointers({ kind: 'person' }), ['/entries/1/approvedBy']);
  assert.deepEqual(pointers({ kind: 'person', id: 'user:42', at: '2026-03-02T08:30:15Z' }), ['/entries/1/approvedBy/at']);
});

test('every document kind accepts exactly its 0.2 version marker, and says which version it reads', () => {
  assert.equal(specVersion, '0.2');
  const documents: Record<DocumentKind, Record<string, unknown>> = {
    definition: minimal(),
    catalog: { oadCatalog: '0.2', id: 'com.example.c', version: '1.0.0', meta: { name: 'C', description: 'D' }, contracts: {} },
    design: design(),
    history,
    signature,
  };
  for (const [kind, doc] of Object.entries(documents) as [DocumentKind, Record<string, unknown>][]) {
    const marker = versionMarkers[kind];
    assert.equal(doc[marker], specVersion, `${kind} uses ${marker}`);
    assert.deepEqual(validateDocument(kind, doc), { valid: true, issues: [] }, kind);
    for (const other of ['0.1', '0.3', '1.0']) {
      const { issues } = validateDocument(kind, { ...doc, [marker]: other });
      assert.equal(issues.length, 1, `${kind} ${other}`);
      assert.equal(issues[0]!.pointer, `/${marker}`);
      assert.match(issues[0]!.message, /reads OAD 0\.2 documents only/);
      assert.match(issues[0]!.message, new RegExp(`"${other.replace('.', '\\.')}"`));
    }
  }
  // A document of another version is not checked further: only its marker is reported.
  const older = minimal({ oad: '0.1', actions: { go: { description: 'Go.', confirm: 'yes', steps: [{ let: 'x' }] } } });
  assert.deepEqual(validateDocument('definition', older).issues.map((i) => i.pointer), ['/oad']);
  const unmarked = { oad: 2, id: 'X', version: '1', meta: {} };
  assert.deepEqual([...new Set(validateDocument('definition', unmarked).issues.map((i) => i.pointer))], ['/oad']);
});

test('the published core catalog and default design system validate', () => {
  const coreDir = new URL('../../../catalogs/core/', import.meta.url);
  const read = (file: string): unknown => JSON.parse(readFileSync(new URL(file, coreDir), 'utf8'));
  assert.deepEqual(validateDocument('catalog', read('core.oadcatalog.json')), { valid: true, issues: [] });
  assert.deepEqual(validateDocument('design', read('default.oaddesign.json')), { valid: true, issues: [] });
});

test('actions take require entries and confirm as a boolean or an object with a message', () => {
  const action = (extra: Record<string, unknown>): string[] =>
    validateDocument('definition', minimal({ actions: { go: { description: 'Go.', steps: [], ...extra } } })).issues.map((i) => `${i.pointer} ${i.keyword}`);
  assert.deepEqual(action({ confirm: true }), []);
  assert.deepEqual(action({ confirm: false }), []);
  assert.deepEqual(action({ confirm: { message: '=`Delete ${input.name}?`' } }), []);
  assert.deepEqual(action({ require: [] }), []);
  assert.deepEqual(action({ require: [{ that: 'input.n > 0', message: '=`Got ${input.n}`' }] }), []);
  assert.deepEqual(action({ confirm: 'yes' }), ['/actions/go/confirm type']);
  assert.deepEqual(action({ confirm: { message: 'Sure?', note: 'x' } }), ['/actions/go/confirm/note additionalProperties']);
  assert.deepEqual(action({ require: [{ that: 'true', message: 'x', code: 'a.b' }] }), ['/actions/go/require/0/code additionalProperties']);
  assert.deepEqual(action({ require: [{ message: 'x' }] }), ['/actions/go/require/0 required']);
});

test('actions take done as an object with a message only', () => {
  const action = (extra: Record<string, unknown>): string[] =>
    validateDocument('definition', minimal({ actions: { go: { description: 'Go.', steps: [], ...extra } } })).issues.map((i) => `${i.pointer} ${i.keyword}`);
  assert.deepEqual(action({ done: { message: 'Saved.' } }), []);
  assert.deepEqual(action({ done: { message: '=`Saved ${output}.`' } }), []);
  assert.deepEqual(action({ done: 'Saved.' }), ['/actions/go/done type']);
  assert.deepEqual(action({ done: {} }), ['/actions/go/done required']);
  assert.deepEqual(action({ done: { message: 'Saved.', tone: 'success' } }), ['/actions/go/done/tone additionalProperties']);
});

test('steps: let, refresh, once, orElse and indexAs are accepted only where they belong', () => {
  const steps = (...list: unknown[]): string[] =>
    validateDocument('definition', minimal({ actions: { go: { description: 'Go.', steps: list } } })).issues.map((i) => i.pointer);
  assert.deepEqual(steps(
    { let: 'total', to: 3 },
    { refresh: 'state.page' },
    { call: 'bank.pay', once: '=`pay:${input.id}`', with: {}, as: 'receipt', orElse: null, onError: [] },
    { run: 'other', as: 'out', orElse: '=error.code' },
    { code: 'score', as: 'points', orElse: 0 },
    { each: 'state.list', as: 'row', indexAs: 'i', do: [{ let: 'label', to: '=`${i}: ${row}`' }] },
  ), []);
  assert.deepEqual(steps({ run: 'other', once: 'k' }), ['/actions/go/steps/0/once']);
  assert.deepEqual(steps({ code: 'score', once: 'k' }), ['/actions/go/steps/0/once']);
  assert.deepEqual(steps({ emit: 'done', orElse: 1 }), ['/actions/go/steps/0/orElse']);
  assert.deepEqual(steps({ let: 'x', to: 1, as: 'y' }), ['/actions/go/steps/0/as']);
  for (const root of ['grants', 'output', 'input', 'view']) {
    assert.deepEqual(steps({ let: root, to: 1 }), ['/actions/go/steps/0/let'], root);
    assert.deepEqual(steps({ each: 'state.list', indexAs: root, do: [] }), ['/actions/go/steps/0/indexAs'], root);
  }
});

test('handler steps accept let and refresh, and keep every step kind for validation to judge', () => {
  const handler = (...list: unknown[]): string[] =>
    validateDocument('definition', minimal({
      uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
      surfaces: { visual: { start: 'home', views: { home: { body: { control: 'core:button', on: { press: list } } } } } },
    })).issues.map((i) => i.pointer);
  assert.deepEqual(handler({ let: 'n', to: '=view.count' }, { set: 'view.count', to: '=n + 1' }, { refresh: 'state.page' }, { navigate: 'back' }), []);
  // A call in a handler is reported by validation (view.handlerStep), so the schema still accepts its shape.
  assert.deepEqual(handler({ call: 'notify.send', once: 'k', orElse: null, onError: [{ navigate: 'back' }] }), []);
  assert.deepEqual(handler({ if: 'true', then: [{ refresh: 'state.page', to: 'x' }] }), ['/surfaces/visual/views/home/body/on/press/0/then/0/to']);
});

test('views take state entries, and node each takes indexAs', () => {
  const view = (extra: Record<string, unknown>, body: Record<string, unknown> = { control: 'core:text', props: { value: 'Hi' } }): string[] =>
    validateDocument('definition', minimal({
      uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
      surfaces: { visual: { start: 'home', views: { home: { ...extra, body } } } },
    })).issues.map((i) => i.pointer);
  assert.deepEqual(view({ state: { draft: { type: 'string?', initial: '=state.name', description: 'Draft.' }, count: { type: 'integer' } } }), []);
  assert.deepEqual(view({ state: { draft: { type: 'string', sensitive: true } } }), ['/surfaces/visual/views/home/state/draft/sensitive']);
  assert.deepEqual(view({ state: { Draft: { type: 'string' } } }), ['/surfaces/visual/views/home/state/Draft']);
  assert.deepEqual(view({}, { control: 'core:text', each: { in: 'state.list', as: 'row', indexAs: 'i', key: 'row.id' }, props: { value: '=row.name' } }), []);
  assert.deepEqual(view({}, { part: 'budget', view: 'summary', each: { in: 'state.list' } }), ['/surfaces/visual/views/home/body/each']);
});

test('state: internal on every kind, and source when and pages', () => {
  const state = (entry: Record<string, unknown>): string[] =>
    validateDocument('definition', minimal({ state: { x: entry } })).issues.map((i) => `${i.pointer} ${i.keyword}`);
  assert.deepEqual(state({ type: 'number', initial: 0, internal: true }), []);
  assert.deepEqual(state({ type: 'number', derive: 'state.y + 1', internal: true, sensitive: false }), []);
  assert.deepEqual(state({ type: 'any', internal: false, source: { call: 'records.list', when: 'state.ready', pages: 50, refresh: { every: 'PT1H' } } }), []);
  assert.deepEqual(state({ type: 'any', source: { call: 'records.list', pages: 1 } }), []);
  assert.deepEqual(state({ type: 'any', source: { call: 'records.list', pages: 0 } }), ['/state/x/source/pages minimum']);
  assert.deepEqual(state({ type: 'any', source: { call: 'records.list', pages: 51 } }), ['/state/x/source/pages maximum']);
  assert.deepEqual(state({ type: 'any', source: { call: 'records.list', when: true } }), ['/state/x/source/when type']);
});

test('grants and part grants take operations lists', () => {
  const doc = (grant: Record<string, unknown>, part: Record<string, unknown> = {}): string[] =>
    validateDocument('definition', minimal({
      uses: { definitions: { budgetApp: { id: 'com.example.budget', version: '^1.0.0' } } },
      grants: { g: { capability: 'bank', scopes: ['transactions.read'], reason: 'Read.', ...grant } },
      parts: { budget: { definition: 'budgetApp', grants: { readSavings: part } } },
    })).issues.map((i) => i.pointer);
  assert.deepEqual(doc({ operations: ['listTransactions', 'transactionPosted'] }, { operations: ['listTransactions'] }), []);
  assert.deepEqual(doc({ operations: ['list', 'list'] }), ['/grants/g/operations']);
  assert.deepEqual(doc({ operations: ['bank.list'] }), ['/grants/g/operations/0']);
  assert.deepEqual(doc({}, { operations: [] }), ['/parts/budget/grants/readSavings/operations']);
});

test('rules: every takes foreground, and becomes takes initial', () => {
  const rule = (when: Record<string, unknown>): string[] =>
    validateDocument('definition', minimal({ rules: { r: { description: 'R.', when, do: [] } } })).issues.map((i) => i.pointer);
  assert.deepEqual(rule({ every: 'PT1M', foreground: true }), []);
  assert.deepEqual(rule({ every: 'PT1M', foreground: false }), []);
  assert.deepEqual(rule({ becomes: 'env.online', initial: true }), []);
  assert.deepEqual(rule({ lifecycle: 'open', foreground: true }), ['/rules/r/when/foreground']);
  assert.deepEqual(rule({ every: 'PT1M', initial: true }), ['/rules/r/when/initial']);
});

test('agent surfaces may name what a part exports in include lists only', () => {
  const agent = (surface: Record<string, unknown>): string[] =>
    validateDocument('definition', minimal({ surfaces: { agent: surface } })).issues.map((i) => i.pointer);
  assert.deepEqual(agent({
    tools: { include: ['save', 'budget.logDeposit'], describe: { save: 'Save it.' } },
    resources: { include: ['goal', 'budget.remaining'] },
    events: { include: ['saved', 'flow:approval', 'budget.goalReached'] },
  }), []);
  assert.deepEqual(agent({ tools: { exclude: ['budget.logDeposit'] } }), ['/surfaces/agent/tools/exclude/0']);
  assert.deepEqual(agent({ tools: { describe: { 'budget.logDeposit': 'x' } } }), ['/surfaces/agent/tools/describe/budget.logDeposit']);
  assert.deepEqual(agent({ events: { include: ['action:save'] } }), ['/surfaces/agent/events/include/0']);
  assert.deepEqual(agent({ resources: { include: ['a.b.c'] } }), ['/surfaces/agent/resources/include/0']);
});

test('voice surfaces: greeting, intents without an action, reply and announce', () => {
  const voice = (surface: Record<string, unknown>): string[] =>
    validateDocument('definition', minimal({ surfaces: { voice: surface } })).issues.map((i) => i.pointer);
  assert.deepEqual(voice({
    greeting: '=`Hello ${user.name}`',
    intents: { status: { examples: ['how am I doing'], reply: '=`${state.left} to go.`' }, save: { action: 'save', examples: ['save {amount}'] } },
    announce: { saved: 'Saved.', 'flow:approval': '=`Now ${event.to}.`' },
  }), []);
  assert.deepEqual(voice({ intents: { status: { reply: 'Hi.' } } }), ['/surfaces/voice/intents/status']);
  assert.deepEqual(voice({ intents: { status: { examples: [] } } }), ['/surfaces/voice/intents/status/examples']);
  assert.deepEqual(voice({ announce: { 'budget.goalReached': 'x' } }), ['/surfaces/voice/announce/budget.goalReached']);
});

test('catalogs: uses, alias references, the personal trait and paging', () => {
  const catalog = (extra: Record<string, unknown>, contract: Record<string, unknown>): string[] =>
    validateDocument('catalog', {
      oadCatalog: '0.2', id: 'com.example.c', version: '1.0.0', meta: { name: 'C', description: 'D' }, ...extra, contracts: { c: contract },
    }).issues.map((i) => i.pointer);
  const uses = { uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } } };
  const capability = (iface: Record<string, unknown>, rest: Record<string, unknown> = {}): Record<string, unknown> => ({
    kind: 'capability', intent: 'Do things.', interface: { scopes: { 'things.read': { description: 'Read.', sensitivity: 'low' } }, ...iface }, ...rest,
  });
  assert.deepEqual(catalog({ ...uses, types: { Doc: { type: 'object', properties: { file: { $ref: 'core:FileRef' } } } } }, capability({
    operations: {
      list: {
        description: 'List.', input: { cursor: { type: 'string?', required: false }, files: { type: 'core:FileRef[]', required: false } },
        output: 'Doc', scope: 'things.read', effect: 'read', paging: { cursor: 'cursor', next: 'next', items: 'items' },
      },
    },
    traits: ['personal', 'offline'],
  }, { requires: [{ contract: 'core:files', scopes: ['files.read'] }, { contract: 'other', scopes: ['x.read'] }] })), []);
  assert.deepEqual(catalog({ uses: { catalogs: {}, design: null } }, capability({})), ['/uses/design']);
  assert.deepEqual(catalog({}, capability({ traits: ['shared'] })), ['/contracts/c/interface/traits/0']);
  assert.deepEqual(catalog({}, capability({
    operations: { list: { description: 'List.', scope: 'things.read', effect: 'read', paging: { cursor: 'cursor', next: 'next', items: 'items', size: 'n' } } },
  })), ['/contracts/c/interface/operations/list/paging/size']);
  assert.deepEqual(catalog({}, capability({}, { requires: [{ contract: 'core:files:x', scopes: ['files.read'] }] })), ['/contracts/c/requires/0/contract']);
});

test('catalogs: a scope may say whether it is asked or given by use', () => {
  const scopes = (scope: Record<string, unknown>) =>
    validateDocument('catalog', {
      oadCatalog: '0.2', id: 'com.example.c', version: '1.0.0', meta: { name: 'C', description: 'D' },
      contracts: { c: { kind: 'capability', intent: 'Do things.', interface: { scopes: { 'things.pick': { description: 'Pick.', sensitivity: 'low', ...scope } } } } },
    }).issues;
  assert.deepEqual(scopes({}), []);
  assert.deepEqual(scopes({ consent: 'asked' }), []);
  assert.deepEqual(scopes({ consent: 'use' }), []);
  for (const bad of ['given', 'Use', '', true, null, ['use']]) {
    const issues = scopes({ consent: bad });
    assert.deepEqual(issues.map((i) => i.pointer), ['/contracts/c/interface/scopes/things.pick/consent'], JSON.stringify(bad));
  }
  const sensitivity = scopes({ sensitivity: 'extreme' })[0]!;
  const consent = scopes({ consent: 'always' })[0]!;
  assert.equal(consent.keyword, sensitivity.keyword);
});

test('catalogs: a string type among the types may list its known values, and nothing else may', () => {
  const issues = (types: Record<string, unknown>): string[] =>
    validateDocument('catalog', { oadCatalog: '0.2', id: 'com.example.c', version: '1.0.0', meta: { name: 'C', description: 'D' }, types, contracts: {} }).issues.map((i) => i.pointer);
  const named = (extra: Record<string, unknown>) => issues({ Mark: { type: 'string', known: ['dot', 'ring'], ...extra } });
  const refused = (pointers: string[], why: string) => assert.ok(pointers.length > 0 && pointers.every((p) => p.startsWith('/types/Mark')), `${why}: ${pointers.join(', ')}`);
  assert.deepEqual(named({}), []);
  assert.deepEqual(named({ pattern: '^[a-z]+$', minLength: 1, maxLength: 8, default: 'dot', title: 'Mark', description: 'A mark.' }), []);
  assert.deepEqual(issues({ Mark: { type: 'string', known: Array.from({ length: 256 }, (_, i) => `m${i}`) } }), []);
  assert.deepEqual(issues({ Mark: { type: 'string', known: ['x'.repeat(64)] } }), []);
  // The list is 1 to 256 distinct strings of 1 to 64 characters.
  for (const known of [[], ['dot', 'dot'], [''], ['x'.repeat(65)], [1], 'dot', Array.from({ length: 257 }, (_, i) => `m${i}`)]) {
    refused(issues({ Mark: { type: 'string', known } }), JSON.stringify(known).slice(0, 40));
  }
  // Only a string type has known values, and it takes no enum, const, format or structure.
  for (const extra of [{ type: 'number' }, { type: ['string', 'null'] }, { enum: ['dot'] }, { const: 'dot' }, { format: 'uri' }, { items: { type: 'string' } }, { $ref: '#/types/Other' }, { values: ['dot'] }]) {
    refused(named(extra), JSON.stringify(extra));
  }
  refused(issues({ Mark: { known: ['dot'] } }), 'no type');
  // Known values belong to a named type of a catalog: not inside one, nor on a prop's own type, nor in a definition's types.
  assert.ok(issues({ Pair: { type: 'object', properties: { a: { type: 'string', known: ['dot'] } } } }).length > 0);
  const prop = validateDocument('catalog', {
    oadCatalog: '0.2', id: 'com.example.c', version: '1.0.0', meta: { name: 'C', description: 'D' },
    contracts: { mark: { kind: 'control', intent: 'Show a mark.', interface: { props: { name: { type: { type: 'string', known: ['dot'] }, description: 'Which mark.' } } }, surfaces: { visual: { support: 'full' }, voice: { support: 'none' } }, accessibility: { role: 'img' }, implementations: [] } },
  });
  assert.equal(prop.valid, false);
  assert.equal(validateDocument('definition', minimal({ types: { Mark: { type: 'string', known: ['dot'] } } })).valid, false);
});

test('the visual surface may list 1 to 12 main sections, each a view, a label, an icon and a condition', () => {
  const views = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`v${i}`, { body: { control: 'core:text' } }]));
  const nav = (navigation: unknown): string[] =>
    validateDocument('definition', minimal({ surfaces: { visual: { start: 'v0', views, navigation } } })).issues.map((i) => i.pointer);
  assert.deepEqual(nav([{ view: 'v0', label: 'Home' }]), []);
  assert.deepEqual(nav([
    { view: 'v0', label: '=`Inbox (${size(state.items)})`', icon: 'chat', when: "contains(user.roles, 'lead')" },
    { view: 'v1', label: { text: 'Any literal' } },
  ]), []);
  assert.deepEqual(nav(Array.from({ length: 12 }, (_, i) => ({ view: `v${i}`, label: `S${i}` }))), []);
  assert.deepEqual(nav(Array.from({ length: 13 }, (_, i) => ({ view: `v${i}`, label: `S${i}` }))), ['/surfaces/visual/navigation']);
  assert.deepEqual(nav([]), ['/surfaces/visual/navigation']);
  assert.deepEqual(nav({ view: 'v0', label: 'Home' }), ['/surfaces/visual/navigation']);
  assert.deepEqual(nav([{ label: 'Home' }]), ['/surfaces/visual/navigation/0']);
  assert.deepEqual(nav([{ view: 'v0' }]), ['/surfaces/visual/navigation/0']);
  assert.deepEqual(nav([{ view: 'Not A Name', label: 'Home' }]), ['/surfaces/visual/navigation/0/view']);
  assert.deepEqual(nav([{ view: 'v0', label: 'Home', icon: 3 }]), ['/surfaces/visual/navigation/0/icon']);
  assert.deepEqual(nav([{ view: 'v0', label: 'Home', when: true }]), ['/surfaces/visual/navigation/0/when']);
  assert.deepEqual(nav([{ view: 'v0', label: 'Home', nope: {} }]), ['/surfaces/visual/navigation/0/nope']);
});

test('a main section may open its view with input, show a count and repeat for each element of a list; a group holds 1 to 12 of them under a heading and no group', () => {
  const views = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`v${i}`, { body: { control: 'core:text' } }]));
  const nav = (navigation: unknown): string[] =>
    validateDocument('definition', minimal({ surfaces: { visual: { start: 'v0', views, navigation } } })).issues.map((i) => i.pointer);
  const repeated = { each: { in: 'state.channels', as: 'c', indexAs: 'i', key: 'c.id' }, view: 'v1', with: { id: '=c.id' }, label: '=c.name', count: '=c.unread' };
  assert.deepEqual(nav([{ view: 'v0', label: 'Home', with: { tab: 'all' }, count: 3 }, repeated]), []);
  assert.deepEqual(nav([{ view: 'v0', label: 'Home' }, { group: 'Channels', when: 'size(state.channels) > 0', sections: [repeated, { view: 'v2', label: 'New channel', icon: 'add' }] }]), []);
  assert.deepEqual(nav([{ group: '=state.heading', sections: Array.from({ length: 12 }, (_, i) => ({ view: `v${i}`, label: `S${i}` })) }]), []);
  assert.deepEqual(nav([{ group: 'G', sections: Array.from({ length: 13 }, (_, i) => ({ view: `v${i}`, label: `S${i}` })) }]), ['/surfaces/visual/navigation/0/sections']);
  assert.deepEqual(nav([{ group: 'G', sections: [] }]), ['/surfaces/visual/navigation/0/sections']);
  assert.deepEqual(nav([{ group: 'G' }]), ['/surfaces/visual/navigation/0']);
  const nested = nav([{ group: 'Outer', sections: [{ group: 'Inner', sections: [{ view: 'v0', label: 'Home' }] }] }]);
  assert.ok(nested.length > 0 && nested.every((p) => p.startsWith('/surfaces/visual/navigation/0/sections/0')) && nested.includes('/surfaces/visual/navigation/0/sections/0/group'), `a group in a group is refused at the inner group: ${nested.join(', ')}`);
  assert.deepEqual(nav([{ group: 'G', view: 'v0', label: 'Home', sections: [{ view: 'v0', label: 'Home' }] }]), ['/surfaces/visual/navigation/0']);
  assert.deepEqual(nav([{ group: 'G', icon: 'star', sections: [{ view: 'v0', label: 'Home' }] }]), ['/surfaces/visual/navigation/0/icon']);
  assert.deepEqual(nav([{ view: 'v0', label: 'Home', each: { as: 'c' } }]), ['/surfaces/visual/navigation/0/each']);
  assert.deepEqual(nav([{ view: 'v0', label: 'Home', each: { in: 'state.channels', as: 'Not A Name' } }]), ['/surfaces/visual/navigation/0/each/as']);
  assert.deepEqual(nav([{ view: 'v0', label: 'Home', when: 'true', each: { in: 'state.x', nope: 1 } }]), ['/surfaces/visual/navigation/0/each/nope']);
});

// Strings built from a pattern's own alphabet: long runs of one construct,
// ended by a character that makes the match fail at the very end. A pattern
// that backtracks exponentially takes seconds on these; a linear one, a few
// milliseconds at most.
function adversarialInputs(pattern: string): string[] {
  const pieces = new Set<string>(['a', 'A', '0', '9', '_', '-', '.', ':', '/', '~', '[', ']', '=', ' ', '+', '|', 'x', 'P', 'T', 'Z', '#']);
  for (const literal of pattern.match(/[A-Za-z]{2,}/g) ?? []) pieces.add(literal);
  const constructs = ['[x=a]', '[x=a]]', '.a', 'a.', '1.', '1-', '-a', '/a', '~0', ' 1.2.3', ' || 1', ' - 1', '1Y', 'a:', 'a]', '[a', 'aa', '00', 'a-a.', 'true.', 'in.'];
  const out: string[] = [];
  for (const prefix of ['', 'state.a', 'state.', 'P', 'PT', 'a', '1.2.3-', '1.2.3+', '#', '/', 'sha256-', '1', 'flow:', 'core:']) {
    for (const unit of [...pieces, ...constructs]) {
      for (const end of ['!', ' ', '\n', '\u0000', ']', '[', '.', '=']) out.push(prefix + unit.repeat(Math.ceil(3000 / unit.length)) + end);
    }
  }
  return out;
}

// Each pattern runs in a worker, so one that backtracks without end is stopped
// after its time bound and reported, instead of hanging the test run.
const patternBoundMs = 750;

function runPatterns(patterns: { path: string; pattern: string }[]): Promise<{ slow: string[]; ran: number }> {
  const source = `
    const { parentPort, workerData } = require('node:worker_threads');
    const adversarialInputs = eval('(' + workerData.inputs + ')');
    workerData.patterns.forEach(({ pattern }, index) => {
      parentPort.postMessage({ index, started: true });
      const regex = new RegExp(pattern, 'u');
      const begun = performance.now();
      for (const input of adversarialInputs(pattern)) regex.test(input);
      parentPort.postMessage({ index, took: performance.now() - begun });
    });
    parentPort.postMessage({ finished: true });
  `;
  return new Promise((resolve, reject) => {
    const slow: string[] = [];
    let ran = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const worker = new Worker(source, { eval: true, workerData: { patterns, inputs: adversarialInputs.toString() } });
    const stop = (): void => {
      if (timer !== undefined) clearTimeout(timer);
      void worker.terminate();
      resolve({ slow, ran });
    };
    worker.on('message', (message: { index?: number; started?: boolean; took?: number; finished?: boolean }) => {
      if (timer !== undefined) clearTimeout(timer);
      if (message.finished === true) return stop();
      const { path } = patterns[message.index!]!;
      if (message.started === true) {
        timer = setTimeout(() => {
          slow.push(`${path}: still running after ${patternBoundMs} ms`);
          stop();
        }, patternBoundMs);
        return;
      }
      ran++;
      if (message.took! > patternBoundMs) slow.push(`${path}: ${Math.round(message.took!)} ms`);
    });
    worker.on('error', reject);
  });
}

test('no pattern in the schemas takes long on adversarial input', async () => {
  const patterns: { path: string; pattern: string }[] = [];
  for (const [kind, schema] of Object.entries(schemas)) {
    walkSchema(schema, kind, (node, path) => {
      // In typeSchema, pattern is a declared property, so only string values are patterns.
      if (typeof node['pattern'] === 'string') patterns.push({ path, pattern: node['pattern'] });
    });
  }
  assert.ok(patterns.length >= 30, `only ${patterns.length} patterns found`);
  const { slow, ran } = await runPatterns(patterns);
  assert.deepEqual(slow, []);
  assert.equal(ran, patterns.length);
});

test('the adversarial pattern check stops and reports a pattern that backtracks exponentially', async () => {
  const exponential = '^a(?:\\.b|\\[x=[\\s\\S]+?\\])*$';
  const { slow } = await runPatterns([{ path: 'sample', pattern: exponential }]);
  assert.deepEqual(slow, [`sample: still running after ${patternBoundMs} ms`]);
});

test('a long write target with repeated selectors that fails at its end is answered at once', () => {
  const target = `state.a${'[x=a]'.repeat(40)}!`;
  const doc = minimal({ actions: { go: { description: 'Go.', steps: [{ set: target, to: 1 }, { set: `$${target}`, to: 1 }] } } });
  const started = performance.now();
  const { issues } = validateDocument('definition', doc);
  const took = performance.now() - started;
  assert.ok(took < 200, `took ${Math.round(took)} ms`);
  // The first is left to validation, which parses selectors; the second has a bad first name.
  assert.deepEqual(issues.map((i) => i.pointer), ['/actions/go/steps/1/set']);
});

test('a fail code has the form area.problem', () => {
  const fail = (code: string): string[] =>
    validateDocument('definition', minimal({ actions: { go: { description: 'Go.', steps: [{ fail: code, message: 'x' }] } } })).issues.map((i) => i.pointer);
  for (const ok of ['goal.invalid', 'report.lines.tooMany', 'a.inner']) assert.deepEqual(fail(ok), [], ok);
  for (const bad of ['oops', 'goal.', '.invalid', 'goal..invalid', 'Goal.invalid', 'true.x', 'goal.null']) {
    assert.deepEqual(fail(bad), ['/actions/go/steps/0/fail'], bad);
  }
});

test('the time to report many faults follows the size of the document', () => {
  // Each entry below fails a oneOf. Reporting used to compare every fault with
  // every claimed pointer, so eight times the faults took about ninety times as
  // long; now it takes about twenty. The band is wide because machines differ.
  const broken = (count: number): Record<string, unknown> => {
    const state: Record<string, unknown> = {};
    for (let i = 0; i < count; i++) state[`s${i}`] = { type: 5, description: 'd' };
    return minimal({ state });
  };
  const run = (count: number): { took: number; issues: number } => {
    const doc = broken(count);
    let best = Infinity;
    let issues = 0;
    for (let attempt = 0; attempt < 2; attempt++) {
      const started = performance.now();
      issues = validateDocument('definition', doc).issues.length;
      best = Math.min(best, performance.now() - started);
    }
    return { took: best, issues };
  };
  run(50);
  const small = run(500);
  const large = run(4000);
  assert.ok(small.issues >= 500, `${small.issues} issues for 500 faults`);
  assert.equal(large.issues, small.issues * 8);
  const ratio = large.took / small.took;
  assert.ok(ratio < 50, `8 times the faults took ${ratio.toFixed(1)} times as long (${Math.round(small.took)} ms, ${Math.round(large.took)} ms)`);
});
