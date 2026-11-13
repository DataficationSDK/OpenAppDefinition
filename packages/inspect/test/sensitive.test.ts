/** An explanation and a change summary are shown and passed around, so they never carry a value of a sensitive entry. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Definition } from '@openappdefinition/core';
import { explain, explainChange, renderChange, renderExplanation } from '../src/index.ts';
import { linkDefinition } from './load.ts';

const MARKERS = ['initial-marker-1', 'default-marker-2', 'literal-marker-3', 'literal-marker-4', 'literal-marker-5', 'default-marker-6', 'literal-marker-7', 'literal-marker-8', 'literal-marker-9', 'list-marker-10'];

function definition(): Record<string, unknown> {
  return {
    oad: '0.1',
    id: 'com.example.secrets',
    version: '1.0.0',
    meta: { name: 'Secrets', description: 'Keeps a code.' },
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.1.0' } } },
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
