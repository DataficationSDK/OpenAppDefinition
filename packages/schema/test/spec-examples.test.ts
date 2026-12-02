import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validateDocument } from '../src/index.ts';
import type { DocumentKind, SchemaIssue } from '../src/index.ts';

const specDir = new URL('../../../spec/0.2/', import.meta.url);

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
  'flows', 'code', 'parts', 'exports', 'surfaces', 'assets', 'localization', 'extensions',
]);

/**
 * An example may shorten an asset's data with an ellipsis to fit the page.
 * Such an entry is checked as the same entry without its data, which the
 * specification makes valid.
 */
function withoutShortenedData(value: Record<string, unknown>): Record<string, unknown> {
  const assets = value['assets'];
  if (assets === null || typeof assets !== 'object' || Array.isArray(assets)) return value;
  const out: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(assets as Record<string, unknown>)) {
    const data = entry !== null && typeof entry === 'object' ? (entry as Record<string, unknown>)['data'] : undefined;
    if (typeof data === 'string' && data.endsWith('…')) {
      const { data: _shortened, ...rest } = entry as Record<string, unknown>;
      out[name] = rest;
    } else {
      out[name] = entry;
    }
  }
  return { ...value, assets: out };
}

function minimalDefinition(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.spec-example',
    version: '1.0.0',
    meta: { name: 'Spec example', description: 'Wraps an example from the specification.' },
  };
}

function minimalCatalog(contract: Record<string, unknown>): Record<string, unknown> {
  return {
    oadCatalog: '0.2',
    id: 'com.example.spec-example',
    version: '1.0.0',
    meta: { name: 'Spec example', description: 'Wraps an example from the specification.' },
    contracts: { example: contract },
  };
}

function isStateEntry(value: unknown): boolean {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.hasOwn(value, 'type') && ['initial', 'derive', 'source'].some((k) => Object.hasOwn(value, k));
}

function isFieldMap(value: Record<string, unknown>): boolean {
  const entries = Object.values(value);
  return entries.length > 0 && entries.every((v) => v !== null && typeof v === 'object' && Object.hasOwn(v, 'type'));
}

/** Wrap an example into the smallest complete document that contains it. */
export function wrap(text: string): { kind: DocumentKind; doc: unknown; anchor: string } {
  const trimmed = text.trim();
  const fragment = trimmed.startsWith('"');
  const value = withoutShortenedData(JSON.parse(fragment ? `{${trimmed}}` : trimmed) as Record<string, unknown>);
  if (!fragment) {
    if ('oad' in value) return { kind: 'definition', doc: value, anchor: '' };
    if ('oadCatalog' in value) return { kind: 'catalog', doc: value, anchor: '' };
    if ('oadDesign' in value) return { kind: 'design', doc: value, anchor: '' };
    // A field map may itself have a field named kind, so test for it first.
    if (isFieldMap(value)) {
      const doc = { ...minimalDefinition(), actions: { example: { description: 'Example action.', input: value, steps: [] } } };
      return { kind: 'definition', doc, anchor: '/actions/example/input' };
    }
    if (value['kind'] === 'control' || value['kind'] === 'capability') {
      return { kind: 'catalog', doc: minimalCatalog(value), anchor: '/contracts/example' };
    }
    throw new Error('Unrecognized example shape');
  }
  const keys = Object.keys(value);
  if (keys.every((k) => definitionKeys.has(k))) {
    return { kind: 'definition', doc: { ...minimalDefinition(), ...value }, anchor: '' };
  }
  if (keys.length === 1 && isStateEntry(value[keys[0]!])) {
    return { kind: 'definition', doc: { ...minimalDefinition(), state: value }, anchor: '/state' };
  }
  if (keys.length === 1 && keys[0] === 'voice') {
    return { kind: 'definition', doc: { ...minimalDefinition(), surfaces: value }, anchor: '/surfaces' };
  }
  if (keys.length === 1 && keys[0] === 'navigation') {
    const entries = value['navigation'] as { view: string }[];
    const views = Object.fromEntries(entries.map((e) => [e.view, { body: { control: 'core:text' } }]));
    const visual = { start: entries[0]!.view, views, navigation: entries };
    return { kind: 'definition', doc: { ...minimalDefinition(), surfaces: { visual } }, anchor: '/surfaces/visual' };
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
 * the specification text, identified by a marker string in the example, and
 * listed with the pointer of the offending value in the wrapped document. When
 * the text is fixed, the entry here must be removed, and this test fails until
 * it is.
 */
const knownDefects: { file: string; marker: string; pointer: string; reason: string }[] = [];

const examples = [...extractJsonBlocks('core.md'), ...extractJsonBlocks('contracts.md')];

function defectFor(example: Example): (typeof knownDefects)[number] | undefined {
  return knownDefects.find((d) => d.file === example.file && example.text.includes(d.marker));
}

function find(file: string, marker: string): Example {
  const found = examples.filter((e) => e.file === file && e.text.includes(marker));
  assert.equal(found.length, 1, `expected exactly one ${file} example containing ${marker}`);
  return found[0]!;
}

test('the specification contains JSON examples', () => {
  assert.ok(examples.length >= 20, `found only ${examples.length} examples`);
});

test('every known defect matches exactly one example', () => {
  for (const defect of knownDefects) find(defect.file, defect.marker);
});

for (const example of examples) {
  const key = `${example.file}#${example.index}`;
  const defect = defectFor(example);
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

test('the revised examples are present and exercise the new constructs', () => {
  const fieldMap = wrap(find('core.md', '"Deposit or withdrawal"').text);
  assert.equal(fieldMap.kind, 'definition');
  assert.deepEqual(Object.keys((fieldMap.doc as { actions: { example: { input: object } } }).actions.example.input), ['amount', 'memo', 'kind']);

  const roles = wrap(find('core.md', 'Decides requests that waited too long').text);
  assert.deepEqual(validateDocument(roles.kind, roles.doc), { valid: true, issues: [] });
  assert.equal(validateDocument(roles.kind, { ...(roles.doc as object), roles: { manager: {} } }).valid, false, 'roles require a description');

  const grants = wrap(find('core.md', '"readTickets"').text);
  assert.deepEqual(validateDocument(grants.kind, grants.doc), { valid: true, issues: [] });
  const narrowed = (grants.doc as { grants: Record<string, Record<string, unknown>> }).grants;
  assert.deepEqual(narrowed['lookUpManagers']!['operations'], ['manager'], 'a grant request narrowed to operations');

  const actions = wrap(find('core.md', '"startOver"').text);
  assert.deepEqual(validateDocument(actions.kind, actions.doc), { valid: true, issues: [] });
  const declared = (actions.doc as { actions: Record<string, Record<string, unknown>> }).actions;
  assert.ok(Array.isArray(declared['setGoal']!['require']), 'an action with require entries');
  assert.ok(typeof declared['startOver']!['confirm'] === 'object', 'an action whose confirm carries a message');

  const source = wrap(find('core.md', '"openTickets"').text);
  assert.equal(source.anchor, '/state');
  assert.deepEqual(validateDocument(source.kind, source.doc), { valid: true, issues: [] });
  const sourced = (source.doc as { state: { openTickets: { source: Record<string, unknown> } } }).state.openTickets.source;
  assert.equal(typeof sourced['when'], 'string');
  assert.equal(sourced['pages'], 10);

  const rules = wrap(find('core.md', '"celebrateGoal"').text);
  assert.deepEqual(validateDocument(rules.kind, rules.doc), { valid: true, issues: [] });

  const voice = wrap(find('core.md', '"announce"').text);
  assert.deepEqual(validateDocument(voice.kind, voice.doc), { valid: true, issues: [] });
  const intents = (voice.doc as { surfaces: { voice: { intents: Record<string, Record<string, unknown>> } } }).surfaces.voice.intents;
  assert.ok(Object.values(intents).some((intent) => !('action' in intent)), 'an intent that only replies');

  const visual = wrap(find('core.md', 'core:badge').text);
  assert.deepEqual(validateDocument(visual.kind, visual.doc), { valid: true, issues: [] });
  const home = (visual.doc as { surfaces: { visual: { views: { home: { state: object; body: { children: Record<string, unknown>[] } } } } } })
    .surfaces.visual.views.home;
  assert.ok(home.state, 'the view declares view state');
  const children = home.body.children;
  assert.ok(children.some((c) => (c['bind'] as Record<string, string> | undefined)?.['value'] === 'view.draftGoal'), 'a binding to view state');
  assert.ok(children.some((c) => c['control'] === 'core:list' && !('each' in c)), 'the list is fed by a prop, not by each');
  assert.ok(children.some((c) => c['control'] === 'core:badge' && 'each' in c), 'the badge repeats with each');

  const outputs = wrap(find('contracts.md', '"outputs"').text);
  assert.deepEqual(validateDocument(outputs.kind, outputs.doc), { valid: true, issues: [] });

  const usesCatalogs = wrap(find('contracts.md', '"ClaimLine"').text);
  assert.equal(usesCatalogs.kind, 'catalog');
  assert.deepEqual(validateDocument(usesCatalogs.kind, usesCatalogs.doc), { valid: true, issues: [] });
  assert.ok((usesCatalogs.doc as { uses: object }).uses, 'a catalog that uses another catalog');

  // The design example defines every required color and space token, and modes.
  const design = wrap(find('contracts.md', '"modes"').text).doc as { tokens: { color: Record<string, string> }; modes: object };
  assert.ok(design.modes);
  assert.deepEqual(validateDocument('design', design), { valid: true, issues: [] });
});

function format(issues: SchemaIssue[]): string {
  return issues.map((i) => `  ${i.pointer || '/'}: ${i.message} [${i.keyword}]`).join('\n');
}
