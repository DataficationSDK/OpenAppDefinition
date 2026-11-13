import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schemas, validateDocument } from '../src/index.ts';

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
  modeGroup.modes['dark']!['shadow'] = {};
  assert.deepEqual(pointers(modeGroup), ['/modes/dark/shadow']);

  const unknownGroup = design();
  (unknownGroup.tokens as Record<string, unknown>)['shadow'] = {};
  assert.deepEqual(pointers(unknownGroup), ['/tokens/shadow']);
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

test('paths follow the path grammar and write targets start at state or item', () => {
  const set = (target: string): boolean =>
    validateDocument('definition', minimal({ actions: { go: { description: 'Go.', steps: [{ set: target, to: 1 }] } } })).valid;
  for (const ok of ['state.x', 'state.form.amount', 'state.x.in', 'state.x._y', 'item', 'item.status']) assert.equal(set(ok), true, ok);
  for (const bad of ['state.$meta', 'state', 'state.null', 'goal', 'sources.x', 'items.x', 'state..x', 'state.x[0]', '$state.x']) {
    assert.equal(set(bad), false, bad);
  }
  const bind = minimal({
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    surfaces: { visual: { start: 'home', views: { home: { body: { control: 'core:textInput', bind: { value: 'item.name' } } } } } },
  });
  assert.deepEqual(validateDocument('definition', bind).issues.map((i) => i.pointer), ['/surfaces/visual/views/home/body/bind/value']);
});
