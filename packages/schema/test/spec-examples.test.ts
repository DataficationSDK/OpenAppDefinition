import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateDocument } from '../src/index.ts';
import type { DocumentKind, SchemaIssue } from '../src/index.ts';

const specDir = new URL('../../../spec/0.1/', import.meta.url);

interface Example {
  file: string;
  index: number;
  line: number;
  text: string;
}

function extractJsonBlocks(file: string): Example[] {
  const lines = readFileSync(new URL(file, specDir), 'utf8').split('\n');
  const blocks: Example[] = [];
  let start = -1;
  let body: string[] = [];
  lines.forEach((line, i) => {
    if (start < 0 && line.trim() === '```json') {
      start = i + 1;
      body = [];
    } else if (start >= 0 && line.trim() === '```') {
      blocks.push({ file, index: blocks.length + 1, line: start + 1, text: body.join('\n') });
      start = -1;
    } else if (start >= 0) {
      body.push(line);
    }
  });
  return blocks;
}

const definitionKeys = new Set([
  'uses', 'types', 'roles', 'capabilities', 'grants', 'state', 'actions', 'rules',
  'flows', 'code', 'parts', 'exports', 'surfaces', 'extensions',
]);

function minimalDefinition(): Record<string, unknown> {
  return {
    oad: '0.1',
    id: 'com.example.spec-example',
    version: '1.0.0',
    meta: { name: 'Spec example', description: 'Wraps an example from the specification.' },
  };
}

function minimalCatalog(contract: Record<string, unknown>): Record<string, unknown> {
  return {
    oadCatalog: '0.1',
    id: 'com.example.spec-example',
    version: '1.0.0',
    meta: { name: 'Spec example', description: 'Wraps an example from the specification.' },
    contracts: { example: contract },
  };
}

function isFieldMap(value: Record<string, unknown>): boolean {
  const entries = Object.values(value);
  return entries.length > 0 && entries.every((v) => v !== null && typeof v === 'object' && Object.hasOwn(v, 'type'));
}

/** Wrap an example into the smallest complete document that contains it. */
export function wrap(text: string): { kind: DocumentKind; doc: unknown; anchor: string } {
  const trimmed = text.trim();
  const fragment = trimmed.startsWith('"');
  const value = JSON.parse(fragment ? `{${trimmed}}` : trimmed) as Record<string, unknown>;
  if (!fragment) {
    if ('oad' in value) return { kind: 'definition', doc: value, anchor: '' };
    if ('oadCatalog' in value) return { kind: 'catalog', doc: value, anchor: '' };
    if ('oadDesign' in value) return { kind: 'design', doc: value, anchor: '' };
    if ('kind' in value) return { kind: 'catalog', doc: minimalCatalog(value), anchor: '/contracts/example' };
    if (isFieldMap(value)) {
      const doc = { ...minimalDefinition(), actions: { example: { description: 'Example action.', input: value, steps: [] } } };
      return { kind: 'definition', doc, anchor: '/actions/example/input' };
    }
    throw new Error('Unrecognized example shape');
  }
  const keys = Object.keys(value);
  if (keys.every((k) => definitionKeys.has(k))) {
    return { kind: 'definition', doc: { ...minimalDefinition(), ...value }, anchor: '' };
  }
  if (keys.length === 1 && keys[0] === 'voice') {
    return { kind: 'definition', doc: { ...minimalDefinition(), surfaces: value }, anchor: '/surfaces' };
  }
  if (keys.length === 1 && keys[0] === 'interface') {
    const iface = value['interface'] as Record<string, unknown>;
    const capability = ['config', 'operations', 'scopes', 'traits'].some((k) => k in iface);
    const contract = capability
      ? { kind: 'capability', intent: 'Example capability.', interface: iface }
      : {
          kind: 'control',
          intent: 'Example control.',
          interface: iface,
          surfaces: { visual: { support: 'full' }, voice: { support: 'none' } },
          accessibility: { role: 'group', labelProp: 'label' },
        };
    return { kind: 'catalog', doc: minimalCatalog(contract), anchor: '/contracts/example' };
  }
  throw new Error(`No wrapping rule for fragment keys ${keys.join(', ')}`);
}

/**
 * Examples that cannot validate under a faithful schema. Each is a defect in
 * the specification text, listed with the pointer of the offending value in
 * the wrapped document. When the text is fixed, the matching entry here must
 * be removed, and this test fails until it is.
 */
const knownDefects: Record<string, { pointer: string; reason: string }> = {
  'core.md#2': {
    pointer: '/actions/example/input/amount/required',
    reason: 'The field map example sets required: true together with a default, but a field with a default is not required.',
  },
  'core.md#3': {
    pointer: '/uses/definitions/budgetApp/digest',
    reason: 'The digest placeholder "sha256-..." is not a valid digest.',
  },
};

const examples = [...extractJsonBlocks('core.md'), ...extractJsonBlocks('contracts.md')];

test('the specification contains JSON examples', () => {
  assert.ok(examples.length >= 15, `found only ${examples.length} examples`);
});

for (const example of examples) {
  const key = `${example.file}#${example.index}`;
  const defect = knownDefects[key];
  test(`${key} (line ${example.line}) ${defect ? 'is a known defect' : 'validates'}`, () => {
    const { kind, doc } = wrap(example.text);
    const { valid, issues } = validateDocument(kind, doc);
    if (defect === undefined) {
      assert.ok(valid, `${key} should validate:\n${format(issues)}`);
    } else {
      assert.ok(!valid, `${key} now validates; remove it from knownDefects`);
      assert.ok(
        issues.every((issue) => issue.pointer === defect.pointer || issue.pointer.startsWith(`${defect.pointer}/`)),
        `${key} fails for an unexpected reason:\n${format(issues)}`,
      );
    }
  });
}

function format(issues: SchemaIssue[]): string {
  return issues.map((i) => `  ${i.pointer || '/'}: ${i.message} [${i.keyword}]`).join('\n');
}
