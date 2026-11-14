import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MemoryRegistry,
  catalogTypeContext,
  definitionTypeContext,
  fieldMapToJsonSchema,
  isDate,
  isDateTime,
  isDuration,
  isListType,
  link,
  parseDuration,
  parseTypeRef,
  resolveTypeRef,
  toJsonSchema,
  typeAtPath,
  validateValue,
} from '../src/index.ts';
import type { Catalog, Definition, TypeSchema } from '../src/index.ts';

const catalog: Catalog = {
  oadCatalog: '0.2',
  id: 'com.example.fin',
  version: '1.0.0',
  meta: { name: 'Finance', description: 'Finance types.' },
  types: {
    Money: { type: 'object', required: ['amount'], properties: { amount: { type: 'number' }, currency: { $ref: '#/types/Currency' } }, additionalProperties: false },
    Currency: { type: 'string', pattern: '^[A-Z]{3}$' },
  },
  contracts: {},
};

const definition: Definition = {
  oad: '0.2',
  id: 'com.example.typed',
  version: '1.0.0',
  meta: { name: 'Typed', description: 'Types.' },
  uses: { catalogs: { fin: { id: 'com.example.fin', version: '^1.0.0' } } },
  types: {
    Tag: { type: 'string', enum: ['a', 'b'] },
    Invoice: {
      type: 'object',
      required: ['id', 'total'],
      properties: {
        id: { type: 'string' },
        total: { $ref: 'fin:Money' },
        tags: { type: 'array', items: { $ref: '#/types/Tag' } },
        when: { type: 'string', format: 'date' },
        note: { type: ['string', 'null'], maxLength: 3 },
        tree: { $ref: '#/types/Node' },
      },
    },
    Node: { type: 'object', properties: { children: { type: 'array', items: { $ref: '#/types/Node' } } } },
    Shape: {
      oneOf: [
        { type: 'object', required: ['kind'], properties: { kind: { const: 'circle' }, r: { type: 'number' } } },
        { type: 'object', required: ['kind'], properties: { kind: { const: 'square' }, side: { type: 'number' } } },
      ],
    },
  },
};

const { linked } = link(definition, new MemoryRegistry().add(catalog));

test('parseTypeRef reads shorthands', () => {
  assert.deepEqual(parseTypeRef('string'), { base: 'string', list: false, nullable: false });
  assert.deepEqual(parseTypeRef('Invoice[]?'), { base: 'Invoice', list: true, nullable: true });
  assert.deepEqual(parseTypeRef('fin:Money[]'), { base: 'Money', alias: 'fin', list: true, nullable: false });
  assert.equal(parseTypeRef('Invoice?[]'), undefined);
  assert.equal(parseTypeRef('fin:string'), undefined);
  assert.equal(parseTypeRef('x'.repeat(1000)), undefined);
  assert.equal(parseTypeRef(42 as unknown as string), undefined);
});

test('resolveTypeRef reports what does not resolve', () => {
  assert.ok(resolveTypeRef(linked!, 'Invoice').type);
  assert.ok(resolveTypeRef(linked!, 'fin:Money?').type);
  assert.match(resolveTypeRef(linked!, 'Missing').error ?? '', /unknown type/);
  assert.match(resolveTypeRef(linked!, 'bank:Money').error ?? '', /bank is not an alias in uses\.catalogs/);
  // A catalog without uses.catalogs has no aliases to resolve through.
  assert.match(resolveTypeRef(catalogTypeContext(catalog), 'fin:Money').error ?? '', /fin is not an alias in uses\.catalogs/);
});

test('validateValue checks primitives and formats', () => {
  assert.deepEqual(validateValue(linked!, 'integer', 3), []);
  assert.equal(validateValue(linked!, 'integer', 3.5).length, 1);
  assert.deepEqual(validateValue(linked!, 'date', '2024-02-29'), []);
  assert.equal(validateValue(linked!, 'date', '2023-02-29').length, 1);
  assert.deepEqual(validateValue(linked!, 'datetime', '2026-03-01T12:00:00Z'), []);
  assert.deepEqual(validateValue(linked!, 'datetime', '2026-03-01T12:00:00.123+05:30'), []);
  assert.equal(validateValue(linked!, 'datetime', '2026-03-01 12:00:00Z').length, 1);
  assert.deepEqual(validateValue(linked!, 'duration', 'P1Y2M3DT4H5M6.5S'), []);
  assert.equal(validateValue(linked!, 'duration', 'PT').length, 1);
  assert.deepEqual(validateValue(linked!, 'string[]?', null), []);
  assert.equal(validateValue(linked!, 'string[]', ['a', 1])[0]!.pointer, '/1');
  assert.deepEqual(validateValue(linked!, 'any', { anything: [1, 'x'] }), []);
});

test('validateValue follows local and catalog references', () => {
  const ok = { id: 'i1', total: { amount: 5, currency: 'EUR' }, tags: ['a'], when: '2024-01-01', note: null, tree: { children: [{ children: [] }] } };
  assert.deepEqual(validateValue(linked!, 'Invoice', ok), []);
  const bad = { id: 'i1', total: { amount: 5, currency: 'euro', extra: 1 }, tags: ['c'], when: 'soon', note: 'long' };
  const pointers = validateValue(linked!, 'Invoice', bad).map((i) => i.pointer).sort();
  assert.deepEqual(pointers, ['/note', '/tags/0', '/total/currency', '/total/extra', '/when']);
  assert.equal(validateValue(linked!, 'Invoice', { id: 'x' })[0]!.message, 'is missing the required property total');
});

test('validateValue handles oneOf', () => {
  assert.deepEqual(validateValue(linked!, 'Shape', { kind: 'circle', r: 1 }), []);
  assert.equal(validateValue(linked!, 'Shape', { kind: 'triangle' }).length, 1);
});

test('validateValue never throws and never reads inherited members', () => {
  const hostile = JSON.parse('{"__proto__": {"polluted": true}, "constructor": 1, "id": "x", "total": {"amount": 1}}');
  assert.deepEqual(validateValue(linked!, 'Invoice', hostile), []);
  assert.equal(({} as Record<string, unknown>)['polluted'], undefined);
  let deep: unknown = [];
  for (let i = 0; i < 10000; i++) deep = [deep];
  assert.ok(validateValue(linked!, 'any[]', deep).length <= 1);
  assert.doesNotThrow(() => validateValue(linked!, { type: 'string', pattern: '(' }, 'x'));
  assert.equal(validateValue(linked!, 'Missing', 1).length, 1);
});

test('static queries find list types and nested properties', () => {
  const invoice = resolveTypeRef(linked!, 'Invoice').type;
  assert.equal(isListType(typeAtPath(invoice, ['tags'])), true);
  assert.equal(isListType(typeAtPath(invoice, ['id'])), false);
  assert.equal(isListType(typeAtPath(invoice, ['nope'])), undefined);
  assert.equal(isListType(resolveTypeRef(linked!, 'Tag[]?').type), true);
  assert.equal(isListType(resolveTypeRef(linked!, 'any').type), undefined);
});

test('toJsonSchema produces a self-contained schema', () => {
  const schema = toJsonSchema(linked!, 'Invoice[]?');
  assert.equal(schema['$schema'], 'https://json-schema.org/draft/2020-12/schema');
  assert.deepEqual(schema['anyOf'], [{ type: 'array', items: { $ref: '#/$defs/Invoice' } }, { type: 'null' }]);
  const defs = schema['$defs'] as Record<string, Record<string, unknown>>;
  assert.deepEqual(Object.keys(defs).sort(), ['Invoice', 'Node', 'Tag', 'com.example.fin:Currency', 'com.example.fin:Money']);
  const total = (defs['Invoice']!['properties'] as Record<string, unknown>)['total'];
  assert.deepEqual(total, { $ref: '#/$defs/com.example.fin:Money' });
  assert.deepEqual((defs['com.example.fin:Money']!['properties'] as Record<string, unknown>)['currency'], { $ref: '#/$defs/com.example.fin:Currency' });
  assert.deepEqual(toJsonSchema(linked!, 'datetime'), { $schema: 'https://json-schema.org/draft/2020-12/schema', type: 'string', format: 'date-time' });
  assert.deepEqual(toJsonSchema(linked!, 'Missing'), { $schema: 'https://json-schema.org/draft/2020-12/schema' });
});

test('fieldMapToJsonSchema describes action input', () => {
  const schema = fieldMapToJsonSchema(linked!, {
    amount: { type: 'number', description: 'How much' },
    memo: { type: 'string', required: false },
    kind: { type: 'Tag', default: 'a' },
  });
  assert.equal(schema['type'], 'object');
  assert.equal(schema['additionalProperties'], false);
  assert.deepEqual(schema['required'], ['amount']);
  assert.deepEqual((schema['properties'] as Record<string, unknown>)['kind'], { $ref: '#/$defs/Tag', default: 'a' });
  assert.deepEqual((schema['properties'] as Record<string, unknown>)['amount'], { type: 'number', description: 'How much' });
});

test('a definition type context works without linking', () => {
  const ctx = definitionTypeContext(definition);
  assert.ok(resolveTypeRef(ctx, 'Tag').type);
  // fin is declared in uses.catalogs but was not resolved, so a reference through it is any and is not reported.
  const r = resolveTypeRef(ctx, 'fin:Money');
  assert.equal(r.error, undefined);
  assert.equal(r.unavailable, true);
  assert.deepEqual(r.type, { kind: 'any' });
  assert.match(resolveTypeRef(ctx, 'other:Money').error ?? '', /other is not an alias/);
});

test('format recognizers', () => {
  assert.equal(isDate('2024-13-01'), false);
  assert.equal(isDateTime('2024-01-01T24:00:00Z'), false);
  assert.equal(isDuration('-P1W'), true);
  assert.equal(isDuration('P1.5D'), false);
  assert.equal(parseDuration('PT1M')!.minutes, 1);
  assert.equal(parseDuration('P1M')!.months, 1);
});

test('patterns use the restricted dialect, and matching is bounded by a budget', async () => {
  const { PatternBudget, checkTypeRef } = await import('../src/types.ts');
  const { Diagnostics } = await import('../src/diagnostics.ts');
  const diags = new Diagnostics();
  // Valid ECMAScript, outside the dialect: lookahead and backreferences.
  checkTypeRef(definitionTypeContext(definition), { type: 'string', pattern: '^(?=a)a$' }, '/t', diags);
  checkTypeRef(definitionTypeContext(definition), { type: 'string', pattern: '^(a)\\1$' }, '/u', diags);
  assert.deepEqual(diags.list.map((d) => `${d.code} ${d.pointer}`), ['type.invalid /t/pattern', 'type.invalid /u/pattern']);
  const ctx = definitionTypeContext(definition);
  assert.deepEqual(validateValue(ctx, { type: 'string', pattern: '^[a-z]+$' }, 'abc'), []);
  assert.equal(validateValue(ctx, { type: 'string', pattern: '^[a-z]+$' }, 'abc1').length, 1);
  // A pattern outside the dialect matches nothing, so a value is never taken to conform to it.
  assert.match(validateValue(ctx, { type: 'string', pattern: '^(?=a)a$' }, 'a')[0]!.message, /outside the pattern dialect/);
  // A heavy pattern over a long string stops when the budget runs out, instead of running for a long time.
  const heavy: TypeSchema = { type: 'string', pattern: '(a|b|c|d){1,1000}x' };
  const long = 'a'.repeat(200_000);
  const started = Date.now();
  const budget = new PatternBudget(10_000_000);
  const issues = validateValue(ctx, heavy, long, { patterns: budget });
  assert.ok(Date.now() - started < 2000, 'matching stays within its budget');
  assert.match(issues[0]!.message, /ran out of room for patterns/);
  assert.equal(issues[0]!.reason, 'patterns');
  // Every later pattern check with the same budget is refused the same way, without matching.
  assert.match(validateValue(ctx, { type: 'string', pattern: '^a$' }, 'a', { patterns: budget })[0]!.message, /ran out of room for patterns/);
  // The budget pays for the work done, not for an estimate: long values under a wide pattern cost little.
  const wide: TypeSchema = { type: 'string', pattern: '^[A-Za-z0-9 .,]{0,1000}$' };
  const shared = new PatternBudget(1_000_000);
  for (let i = 0; i < 400; i++) assert.deepEqual(validateValue(ctx, wide, 'hello world '.repeat(40), { patterns: shared }), []);
  assert.ok(shared.remaining > 0 && !shared.exhausted);
  const drawn = new PatternBudget(1000);
  assert.deepEqual(validateValue(ctx, { type: 'string', pattern: '^a+$' }, 'aaa', { patterns: drawn }), []);
  assert.ok(drawn.remaining < 1000);
});

test('list constraints: minItems, maxItems and uniqueItems', async () => {
  const { Diagnostics } = await import('../src/diagnostics.ts');
  const { checkTypeRef } = await import('../src/types.ts');
  const ctx = definitionTypeContext(definition);
  const list: TypeSchema = { type: 'array', items: { type: 'object' }, minItems: 1, maxItems: 2, uniqueItems: true };
  assert.deepEqual(validateValue(ctx, list, [{ a: 1 }, { a: 2 }]), []);
  assert.equal(validateValue(ctx, list, [])[0]!.message, 'must have at least 1 item');
  assert.equal(validateValue(ctx, list, [{}, { a: 1 }, { b: 2 }])[0]!.message, 'must have at most 2 items');
  // Elements are compared as the expression language compares them: maps by members, in any order.
  assert.equal(validateValue(ctx, list, [{ a: 1, b: 2 }, { b: 2, a: 1 }])[0]!.pointer, '/1');
  const diags = new Diagnostics();
  checkTypeRef(ctx, { type: 'array', minItems: 3, maxItems: 2 }, '/t', diags);
  checkTypeRef(ctx, { type: 'array', minItems: -1 }, '/u', diags);
  assert.deepEqual(diags.list.map((d) => `${d.code} ${d.pointer}`), ['type.invalid /t/minItems', 'type.invalid /u/minItems']);
});

test('typeAtPath follows names and selectors; validatePartial compares only the members a patch names', async () => {
  const { typeAtPath, elementTypeOf, validatePartial, validateResolved } = await import('../src/types.ts');
  const ctx = definitionTypeContext(definition);
  const schema: TypeSchema = { type: 'object', properties: { lines: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, qty: { type: 'integer' } }, additionalProperties: false } } } };
  const root = resolveTypeRef(ctx, schema).type!;
  const selector = { field: 'id', expr: 'x', tree: { kind: 'ident' as const, pos: 0, name: 'x' }, pos: 5 };
  const qty = typeAtPath(root, ['lines', selector, 'qty']);
  assert.ok(qty);
  assert.equal(validateResolved(qty, 'many').length, 1);
  assert.equal(typeAtPath(root, ['lines', 'qty']), undefined, 'a name does not follow a list');
  const element = elementTypeOf(typeAtPath(root, ['lines']))!;
  assert.deepEqual(validatePartial(element, { qty: 2 }), []);
  assert.equal(validatePartial(element, { qty: 'x' })[0]!.pointer, '/qty');
  assert.equal(validatePartial(element, { note: 'x' })[0]!.message, 'property note is not allowed');
});

test('a value is checked to the end: a long list with one wrong item, and a large value inside alternatives', () => {
  const ctx = definitionTypeContext(definition);
  const list: unknown[] = Array.from({ length: 120_000 }, () => 1);
  list.push('not a number');
  assert.deepEqual(validateValue(ctx, 'number[]', list).map((i) => i.pointer), ['/120000']);
  const variants: TypeSchema = { oneOf: [{ type: 'object', properties: { kind: { const: 'a' }, data: { type: 'array', items: { type: 'number' } } } }, { type: 'object', properties: { kind: { const: 'b' } } }] };
  assert.equal(validateValue(ctx, variants, { kind: 'a', data: [...Array.from({ length: 20_000 }, () => 1), 'x'] })[0]!.message, 'matches none of the oneOf variants');
  assert.deepEqual(validateValue(ctx, variants, { kind: 'a', data: Array.from({ length: 20_000 }, () => 1) }), []);
});

test('alternatives that multiply are cut off, and the value is then reported as not checked completely', () => {
  // Each level doubles the work: a value is tried against both alternatives at every level.
  let t: TypeSchema = { type: 'number' };
  for (let i = 0; i < 40; i++) t = { oneOf: [{ type: 'array', items: t }, { type: 'array', items: t, maxItems: 1000000 }] };
  let value: unknown = 1;
  for (let i = 0; i < 40; i++) value = [value];
  const started = Date.now();
  const issues = validateValue(definitionTypeContext(definition), t, value);
  assert.ok(Date.now() - started < 5000);
  assert.ok(issues.some((i) => i.reason === 'incomplete' && /could not be checked completely/.test(i.message)), JSON.stringify(issues));
});

test('uniqueItems decides in linear time, comparing as the expression language does', async () => {
  const { equalityKey } = await import('../src/util.ts');
  const { canonicalize } = await import('../src/canonical.ts');
  const ctx = definitionTypeContext(definition);
  const unique: TypeSchema = { type: 'array', uniqueItems: true };
  assert.deepEqual(validateValue(ctx, unique, Array.from({ length: 50_000 }, (_, i) => `tag${i}`)), []);
  assert.equal(validateValue(ctx, unique, [1, 2, 1.0])[0]!.pointer, '/2', '1 and 1.0 are equal');
  assert.equal(validateValue(ctx, unique, [0, -0])[0]!.pointer, '/1');
  assert.equal(validateValue(ctx, unique, [{ a: 1, b: [1, { c: 2 }] }, { b: [1, { c: 2 }], a: 1 }])[0]!.pointer, '/1', 'maps compare by members in any order');
  assert.deepEqual(validateValue(ctx, unique, [[1, 2], [2, 1]]), [], 'lists compare by position');
  assert.deepEqual(validateValue(ctx, unique, ['é', 'é']), [], 'strings that differ only by normalization stay different');
  assert.deepEqual(validateValue(ctx, unique, ['1', 1, true, 'true', null, 'null']), [], 'values of different kinds differ');
  assert.equal(validateValue(ctx, unique, ['\ud800', '\ud800'])[0]!.pointer, '/1', 'a lone surrogate equals itself');
  for (const v of [1, 1.5, -0, 'x', 'é', [1, 'a'], { b: 1, a: [null, true] }, { 'é': 1, e: 2 }]) assert.equal(equalityKey(v), canonicalize(v));
});

test('a long chain of references is followed to its end, and a loop of references is not a value', () => {
  const types: Record<string, TypeSchema> = {};
  for (let i = 0; i < 5000; i++) types[`T${i}`] = i < 4999 ? { $ref: `#/types/T${i + 1}` } : { type: 'string', minLength: 2 };
  const ctx = definitionTypeContext({ ...definition, types });
  assert.deepEqual(validateValue(ctx, 'T0', 'ok'), []);
  assert.equal(validateValue(ctx, 'T0', 'x').length, 1);
  const loop = definitionTypeContext({ ...definition, types: { A: { $ref: '#/types/B' }, B: { $ref: '#/types/A' } } });
  const issues = validateValue(loop, 'A', 1);
  assert.equal(issues[0]!.reason, 'cycle');
  // A loop through a schema with structure only repeats constraints already applied.
  const fix = definitionTypeContext({ ...definition, types: { A: { $ref: '#/types/B', minLength: 1 }, B: { $ref: '#/types/A' } } });
  assert.deepEqual(validateValue(fix, 'A', 'x'), []);
  assert.equal(validateValue(fix, 'A', '').length, 1);
});

test('a type is checked at every depth a document can hold', async () => {
  const { Diagnostics } = await import('../src/diagnostics.ts');
  const { checkTypeRef } = await import('../src/types.ts');
  let deep: TypeSchema = { type: 'string', pattern: '^(?=a)$' };
  for (let i = 0; i < 70; i++) deep = { type: 'object', properties: { p: deep } };
  let unresolved: TypeSchema = { $ref: '#/types/Nope' };
  for (let i = 0; i < 70; i++) unresolved = { type: 'array', items: unresolved };
  const diags = new Diagnostics();
  checkTypeRef(definitionTypeContext(definition), deep, '/a', diags);
  checkTypeRef(definitionTypeContext(definition), unresolved, '/b', diags);
  assert.deepEqual(diags.list.map((d) => d.code), ['type.invalid', 'type.unresolved']);
});

test('toJsonSchema exports a long chain of named types without deep recursion', async () => {
  const { toJsonSchema } = await import('../src/types.ts');
  const types: Record<string, TypeSchema> = {};
  for (let i = 0; i < 20_000; i++) types[`T${i}`] = i < 19_999 ? { $ref: `#/types/T${i + 1}` } : { type: 'string' };
  const schema = toJsonSchema(definitionTypeContext({ ...definition, types }), 'T0') as { $ref: string; $defs: Record<string, unknown> };
  assert.equal(schema.$ref, '#/$defs/T0');
  assert.deepEqual(schema.$defs['T19999'], { type: 'string' });
  assert.equal(Object.keys(schema.$defs).length, 20_000);
});

test('a value built in memory that shares its parts, and is too large as a tree, is refused rather than checked for ever', async () => {
  const { MAX_VALUE_SIZE } = await import('../src/types.ts');
  let shared: unknown = [1];
  for (let i = 0; i < 40; i++) shared = [shared, shared];
  const started = Date.now();
  const issues = validateValue(definitionTypeContext(definition), 'any', shared);
  assert.ok(Date.now() - started < 10_000);
  assert.equal(issues[0]!.reason, 'incomplete');
  assert.match(issues[0]!.message, new RegExp(String(MAX_VALUE_SIZE)));
});
