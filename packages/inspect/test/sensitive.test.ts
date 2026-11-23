/** An explanation and a change summary are shown and passed around, so they never carry a value of a sensitive entry. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Definition } from '@openappdefinition/core';
import { explain, explainChange, renderChange, renderExplanation } from '../src/index.ts';
import { linkDefinition } from './load.ts';

const MARKERS = ['initial-marker-1', 'default-marker-2', 'literal-marker-3', 'literal-marker-4', 'literal-marker-5', 'default-marker-6', 'literal-marker-7', 'literal-marker-8', 'literal-marker-9', 'list-marker-10'];

function definition(): Record<string, unknown> {
  return {
    oad: '0.2',
    id: 'com.example.secrets',
    version: '1.0.0',
    meta: { name: 'Secrets', description: 'Keeps a code.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    types: { Card: { type: 'object', properties: { id: { type: 'string' }, note: { type: 'string' }, status: { type: 'string' } }, required: ['id'] } },
    state: {
      pin: { type: 'string', initial: 'initial-marker-1', sensitive: true, description: 'A code.' },
      blank: { type: 'string', sensitive: true, description: 'Starts with nothing.' },
      codes: { type: 'string[]', initial: ['list-marker-10'], sensitive: true, description: 'Old codes.' },
      cards: { type: 'Card[]', initial: [], sensitive: true, description: 'Cards.' },
      plain: { type: 'string', initial: 'shown-seed', description: 'Not sensitive.' },
    },
    actions: {
      setPin: { description: 'Sets the code.', input: { value: { type: 'string', description: 'The code.', default: 'default-marker-2' } }, steps: [{ set: 'state.pin', to: '=input.value' }] },
      resetPin: { description: 'Resets the code.', steps: [{ set: 'state.pin', to: 'literal-marker-3' }] },
      templatePin: { description: 'Builds a code.', steps: [{ set: 'state.pin', to: '=`literal-marker-4${state.plain}`' }] },
      addCode: { description: 'Keeps a code.', steps: [{ append: 'state.codes', value: 'literal-marker-5' }] },
      viaRun: { description: 'Sets the code another way.', input: { v: { type: 'string', description: 'The code.', default: 'default-marker-6' } }, steps: [{ run: 'setPin', with: { value: '=input.v' } }] },
      dropCode: { description: 'Forgets a code.', steps: [{ remove: 'state.codes', where: "item == 'literal-marker-7'" }] },
      noteCards: { description: 'Notes every card.', steps: [{ patch: 'state.cards', where: "item.id == 'literal-marker-8'", with: { note: 'literal-marker-9' } }] },
      clearPin: { description: 'Clears the code.', steps: [{ set: 'state.pin', to: null }] },
      copyPin: { description: 'Copies the plain value into the code.', steps: [{ set: 'state.pin', to: '=state.plain' }] },
      setPlain: { description: 'Sets the plain value.', input: { v: { type: 'string', description: 'A value.', default: 'shown-default' } }, steps: [{ set: 'state.plain', to: 'shown-literal' }] },
    },
    flows: {
      review: {
        description: 'Cards are reviewed.',
        over: { collection: 'state.cards', key: 'id', field: 'status' },
        initial: 'open',
        states: {
          open: { on: { close: { to: 'closed', do: [{ patch: 'item', with: { note: 'literal-marker-flow' } }] } } },
          closed: { final: true },
        },
      },
    },
  };
}

async function explained(def: Record<string, unknown>): Promise<string> {
  return renderExplanation(explain(await linkDefinition(def as unknown as Definition)), 'text');
}

test('the explanation withholds the initial value of a sensitive entry and says why', async () => {
  const text = await explained(definition());
  assert.ok(!text.includes('initial-marker-1'));
  assert.ok(!text.includes('list-marker-10'));
  assert.match(text, /It starts with a value that is not shown because the entry is sensitive\./);
  // An entry with no initial value is described as before.
  const blank = text.slice(text.indexOf('Blank'));
  assert.match(blank, /Stored\. It starts empty\./);
  // Entries that are not sensitive keep their values.
  assert.ok(text.includes('shown-seed'));
});

test('the explanation withholds literals written into a sensitive entry and defaults that can reach one', async () => {
  const text = await explained(definition());
  for (const m of MARKERS) assert.ok(!text.includes(m), `${m} appears in the explanation`);
  assert.ok(!text.includes('literal-marker-flow'), 'a literal written to an element of a sensitive collection is withheld');
  assert.match(text, /set pin to a value that is not shown because the entry is sensitive/i);
  assert.match(text, /if left out, a value that is not shown because it may be stored in a sensitive entry/);
  // What carries no literal is still described in words.
  assert.match(text, /set pin to the value given/i);
  assert.match(text, /clear pin/i);
  assert.match(text, /set pin to plain/i);
  // Nothing changes for an entry that is not sensitive.
  assert.ok(text.includes('shown-default'));
  assert.ok(text.includes('shown-literal'));
});

test('the change summary withholds a changed initial value, including where the entry was not sensitive before', async () => {
  const before = definition();
  const after = definition();
  ((after['state'] as Record<string, Record<string, unknown>>)['pin']!)['initial'] = 'initial-marker-changed';
  const c1 = renderChange(explainChange(await linkDefinition(before as unknown as Definition), await linkDefinition(after as unknown as Definition)), 'text');
  assert.ok(!c1.includes('initial-marker-1') && !c1.includes('initial-marker-changed'));

  // The entry becomes sensitive: its old value, shown on the before side, is withheld too.
  const was = definition();
  const plainBefore = (was['state'] as Record<string, Record<string, unknown>>)['plain']!;
  plainBefore['initial'] = 'old-plain-marker';
  const now = definition();
  const plainAfter = (now['state'] as Record<string, Record<string, unknown>>)['plain']!;
  plainAfter['initial'] = 'new-plain-marker';
  plainAfter['sensitive'] = true;
  const c2 = renderChange(explainChange(await linkDefinition(was as unknown as Definition), await linkDefinition(now as unknown as Definition)), 'text');
  assert.ok(!c2.includes('old-plain-marker') && !c2.includes('new-plain-marker'), c2);
  assert.match(c2, /plain is now marked sensitive/i);
});

test('the change summary withholds literals in changed steps that write a sensitive entry', async () => {
  const before = definition();
  const after = definition();
  const actions = after['actions'] as Record<string, Record<string, unknown>>;
  actions['resetPin']!['steps'] = [{ set: 'state.pin', to: 'literal-marker-new' }];
  actions['setPin']!['input'] = { value: { type: 'string', description: 'The code.', default: 'default-marker-new' } };
  actions['newAction'] = { description: 'Another.', input: { x: { type: 'string', description: 'X.', default: 'default-marker-added' } }, steps: [{ set: 'state.pin', to: '=input.x' }] };
  const text = renderChange(explainChange(await linkDefinition(before as unknown as Definition), await linkDefinition(after as unknown as Definition)), 'text');
  for (const m of ['literal-marker-3', 'literal-marker-new', 'default-marker-2', 'default-marker-new', 'default-marker-added']) assert.ok(!text.includes(m), `${m} appears in the change summary`);
  assert.match(text, /resetPin|reset pin/i);
});

/** A definition where written values reach sensitive entries indirectly, beside literals that do not. */
function indirect(): Record<string, any> {
  return {
    oad: '0.2',
    id: 'com.example.indirect',
    version: '1.0.0',
    meta: { name: 'Indirect', description: 'Values reach a secret by other ways.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } }, definitions: { v: { id: 'com.example.semantic-part', version: '^1.0.0' } } },
    types: { Req: { type: 'object', properties: { id: { type: 'string' }, status: { type: 'string' }, pin: { type: 'string' }, note: { type: 'string' } }, required: ['id'] } },
    state: {
      pin: { type: 'string?', sensitive: true },
      plain: { type: 'string?' },
      reqs: { type: 'Req[]', scope: 'shared', sensitive: true, initial: [] },
      open: { type: 'Req[]', scope: 'shared', initial: [] },
      token: { type: 'string', sensitive: true, derive: "'derive-marker-1'" },
      mixed: { type: 'string', sensitive: true, derive: "state.plain + 'derive-marker-2'" },
      label: { type: 'string', derive: "state.plain + 'shown-derive'" },
    },
    flows: {
      f: { description: 'F.', over: { collection: 'state.reqs', key: 'id', field: 'status' }, initial: 'a', states: { a: { on: { go: { to: 'b', do: [{ patch: 'item', with: { pin: '=event.pin' } }] } } }, b: { final: true } } },
      g: { description: 'G.', over: { collection: 'state.open', key: 'id', field: 'status' }, initial: 'a', states: { a: { on: { go: { to: 'b', do: [{ patch: 'item', with: { note: '=event.note' } }] } } }, b: { final: true } } },
    },
    actions: {
      store: { description: 'Store.', internal: true, input: { pin: { type: 'string' }, note: { type: 'string' } }, steps: [{ set: 'state.pin', to: '=input.pin' }, { set: 'state.plain', to: '=input.note' }] },
      reset: { description: 'Reset.', steps: [{ run: 'store', with: { pin: 'run-marker-3', note: 'shown-run' } }] },
      viaLet: { description: 'Let.', steps: [{ let: 'x', to: 'let-marker-4' }, { let: 'y', to: 'shown-let' }, { set: 'state.pin', to: '=x' }, { set: 'state.plain', to: '=y' }] },
      viaSend: { description: 'Send.', input: { id: { type: 'string' }, pin: { type: 'string', default: 'default-marker-5' }, other: { type: 'string', default: 'shown-default' } }, steps: [{ send: 'go', to: 'f', key: '=input.id', with: { pin: '=input.pin' } }] },
      viaSend2: { description: 'Send literal.', input: { id: { type: 'string' } }, steps: [{ send: 'go', to: 'f', key: '=input.id', with: { pin: 'send-marker-6' } }, { send: 'go', to: 'g', key: '=input.id', with: { note: 'shown-send' } }] },
    },
  };
}

test('values that reach a sensitive entry indirectly are not shown, and unrelated ones still are', async () => {
  const text = await explained(indirect());
  for (const m of ['derive-marker-1', 'derive-marker-2', 'run-marker-3', 'let-marker-4', 'default-marker-5', 'send-marker-6']) assert.ok(!text.includes(m), `${m} appears in the explanation`);
  for (const m of ['shown-derive', 'shown-run', 'shown-let', 'shown-default', 'shown-send']) assert.ok(text.includes(m), `${m} is missing from the explanation`);
  assert.match(text, /Calculated: a value written in the definition\. The values written in its formula are not shown because the entry is sensitive\./);
  assert.match(text, /Calculated: plain followed by a value written in the definition\. The values written in its formula are not shown because the entry is sensitive\./);
  assert.match(text, /Pin: a value written in the definition, not shown because it may be stored in a sensitive entry/);
  assert.match(text, /Keep a value written in the definition as x for the steps that follow \(the value is not shown because it may be stored in a sensitive entry\)/);
  assert.match(text, /Pin: text \(if left out, a value that is not shown because it may be stored in a sensitive entry\)/);
});

test('a value given to an included app is not shown when the app keeps it in a sensitive entry', async () => {
  const part = (sensitive: boolean): Record<string, unknown> => ({
    oad: '0.2', id: 'com.example.keeper', version: '1.0.0', meta: { name: 'Keeper', description: 'Keeps a key.' },
    state: { apiKey: { type: 'string?', ...(sensitive ? { sensitive: true } : {}) }, title: { type: 'string?' } },
    exports: { inputs: { key: 'state.apiKey', title: 'state.title' } },
  });
  const { MemoryRegistry, link } = await import('@openappdefinition/core');
  for (const sensitive of [true, false]) {
    const reg = new MemoryRegistry();
    reg.add(part(sensitive) as never);
    const def = { oad: '0.2', id: 'com.example.host', version: '1.0.0', meta: { name: 'Host', description: 'Includes a keeper.' }, uses: { definitions: { k: { id: 'com.example.keeper', version: '^1.0.0' } } }, parts: { keeper: { definition: 'k', with: { key: 'part-marker-7', title: 'shown-title' } } } };
    const linked = link(def as never, reg).linked!;
    const text = renderExplanation(explain(linked), 'text');
    assert.equal(text.includes('part-marker-7'), !sensitive, `sensitive: ${sensitive}`);
    assert.ok(text.includes('shown-title'));
    if (sensitive) assert.match(text, /always follows a value written in the definition from this app \(the value is not shown because the included app may keep it in a sensitive entry\)/);
  }
});
