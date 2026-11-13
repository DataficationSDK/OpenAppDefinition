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
import type { Catalog, Definition } from '../src/index.ts';

const catalog: Catalog = {
  oadCatalog: '0.1',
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
  oad: '0.1',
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
  assert.match(resolveTypeRef(linked!, 'bank:Money').error ?? '', /unknown catalog alias/);
  assert.match(resolveTypeRef(catalogTypeContext(catalog), 'fin:Money').error ?? '', /cannot be referenced/);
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
  assert.match(resolveTypeRef(ctx, 'fin:Money').error ?? '', /unknown catalog alias/);
});

test('format recognizers', () => {
  assert.equal(isDate('2024-13-01'), false);
  assert.equal(isDateTime('2024-01-01T24:00:00Z'), false);
  assert.equal(isDuration('-P1W'), true);
  assert.equal(isDuration('P1.5D'), false);
  assert.equal(parseDuration('PT1M')!.minutes, 1);
  assert.equal(parseDuration('P1M')!.months, 1);
});
