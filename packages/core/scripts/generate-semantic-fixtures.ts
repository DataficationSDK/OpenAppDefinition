/**
 * Generates the semantic conformance fixtures in conformance/0.2/semantic:
 * the registry the fixtures resolve against, the valid definitions, and one
 * invalid document per rule with its manifest entry.
 *
 * The committed fixtures are this script's output; edit the script, not the
 * JSON. Regenerate from packages/core with:
 *
 *   node scripts/generate-semantic-fixtures.ts
 *
 * test/semantic-fixtures.test.ts fails when the committed files differ from
 * what this script produces.
 */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { digestBytesSync, encodeBase64, makeAssetEntry } from '../src/index.ts';
import { gif, jpeg, png, pngHeaderOnly, webpLossless } from '../test/pictures.ts';

type Doc = Record<string, unknown>;

export interface ManifestEntry {
  file: string;
  code: string;
  pointer: string;
  violates: string;
}

/** The folders this script owns; files in them that it does not produce are stale. */
export const FIXTURE_FOLDERS: readonly string[] = ['registry', 'valid', 'invalid'];

const CATALOG_ID = 'com.example.semantic-test';
const CATALOG = { t: { id: CATALOG_ID, version: '^1.0.0' } };
const PART_USE = { budgetApp: { id: 'com.example.semantic-part', version: '^1.0.0' } };
const REQUIRED_COLORS = ['surface', 'text', 'textMuted', 'outline', 'accent', 'onAccent', 'neutral', 'info', 'success', 'warning', 'danger', 'category1', 'category2', 'category3', 'category4', 'category5', 'category6', 'category7', 'category8'];

/** A definition that uses the test catalog as `t`, with `extra.uses` merged into `uses`. */
function definition(id: string, description: string, extra: Doc = {}): Doc {
  const { uses, ...rest } = extra;
  return {
    oad: '0.2',
    id,
    version: '1.0.0',
    meta: { name: 'Semantic fixture', description },
    uses: { catalogs: CATALOG, ...(uses as Doc | undefined) },
    ...rest,
  };
}

const fixture = (description: string, extra: Doc = {}): Doc => definition('com.example.semantic-fixture', description, extra);
const view = (body: Doc, extra: Doc = {}): Doc => ({ visual: { start: 'home', views: { home: { body, ...extra } } } });
const withPart = (extra: Doc = {}): Doc => ({ ...extra, uses: { definitions: PART_USE }, parts: { budget: { definition: 'budgetApp' } } });
const includes = (target: string): Doc => ({ uses: { definitions: { next: { id: target, version: '^1.0.0' } } }, parts: { inner: { definition: 'next' } } });

const store = { contract: 't:store', description: 'Your items.', config: { collection: 'items' } };
const alerts = { contract: 't:alerts', description: 'Tells you things.' };
const surfaces = { visual: { support: 'full' }, voice: { support: 'full' } };

// Registry

function testCatalog(): Doc {
  return {
    oadCatalog: '0.2',
    id: CATALOG_ID,
    version: '1.2.0',
    meta: { name: 'Semantic test catalog', description: 'A small catalog of controls and capabilities used by the semantic conformance fixtures.' },
    types: {
      Item: { type: 'object', required: ['id', 'name'], properties: { id: { type: 'string' }, name: { type: 'string' } }, additionalProperties: false },
      ItemPage: { type: 'object', required: ['items', 'next'], properties: { items: { type: 'array', items: { $ref: '#/types/Item' } }, next: { type: ['string', 'null'] } } },
      Size: { type: 'string', enum: ['small', 'large'] },
    },
    contracts: {
      box: {
        kind: 'control',
        intent: 'Group other nodes.',
        interface: {
          props: {
            label: { type: 'string', description: 'Accessible name.', required: false },
            size: { type: 'Size', description: 'How much room to take.', default: 'small' },
          },
          children: 'many',
        },
        surfaces,
        accessibility: { role: 'group', labelProp: 'label' },
      },
      frame: { kind: 'control', intent: 'Wrap exactly one node.', interface: { children: 'one' }, surfaces, accessibility: { role: 'group' } },
      label: {
        kind: 'control',
        intent: 'Show a line of text.',
        interface: { props: { text: { type: 'string', description: 'The text.' } } },
        surfaces,
        accessibility: { role: 'paragraph' },
      },
      field: {
        kind: 'control',
        intent: 'Edit a line of text.',
        interface: {
          props: {
            value: { type: 'string?', description: 'The text being edited.', bindable: true, required: false },
            label: { type: 'string', description: 'Accessible name.' },
          },
          outputs: { valid: { type: 'boolean', description: 'Whether the text meets its constraints.' } },
          events: { change: { description: 'The person changed the text.', payload: { value: { type: 'string?' } } } },
        },
        surfaces,
        accessibility: { role: 'textbox', labelProp: 'label' },
      },
      button: {
        kind: 'control',
        intent: 'Start an action.',
        interface: {
          props: {
            label: { type: 'string', description: 'What the button does.' },
            icon: { type: 'string', description: 'A symbol shown beside the label.', required: false },
            iconOnly: { type: 'boolean', description: 'Whether only the icon is shown.', default: false },
          },
          events: { press: { description: 'The person activated the button.', payload: {} } },
        },
        surfaces,
        accessibility: { role: 'button', labelProp: 'label' },
      },
      picture: {
        kind: 'control',
        intent: 'Show an image fetched from an address.',
        interface: {
          props: {
            source: { type: 'string', description: 'Image address.', remote: true },
            alt: { type: 'string', description: 'Text alternative.' },
          },
        },
        surfaces: { visual: { support: 'full' }, voice: { support: 'degraded', note: 'Reads the text alternative.', degradeTo: 'label' } },
        accessibility: { role: 'img', labelProp: 'alt' },
      },
      ticker: {
        kind: 'control',
        intent: 'Show headlines that scroll past, read out as a live feed.',
        interface: { props: { label: { type: 'string', description: 'Accessible name.' } } },
        surfaces: { visual: { support: 'full' }, voice: { support: 'none', degradeTo: 'feed' } },
        accessibility: { role: 'marquee', labelProp: 'label' },
      },
      repeat: {
        kind: 'control',
        intent: 'Show one row per item.',
        interface: {
          props: { items: { type: 'any[]', description: 'The items.' } },
          slots: {
            row: { description: 'Template for one row.', scope: { item: 'Item', index: 'integer' }, required: true },
            empty: { description: 'Shown when there are no items.' },
          },
        },
        surfaces,
        accessibility: { role: 'list' },
      },
      feed: {
        kind: 'control',
        intent: 'Show live entries from the network.',
        interface: { props: { label: { type: 'string', description: 'Accessible name.' } } },
        surfaces,
        accessibility: { role: 'feed', labelProp: 'label' },
        requires: [{ contract: 'web', scopes: ['web.read'] }],
      },
      store: {
        kind: 'capability',
        intent: 'Keep items in a remote collection.',
        interface: {
          config: {
            collection: { type: 'string', description: 'Which collection.' },
            limit: { type: 'integer', description: 'Most items to keep.', required: false },
          },
          operations: {
            list: { description: 'List items.', input: { max: { type: 'integer', required: false } }, output: 'Item[]', scope: 'store.read', effect: 'read' },
            page: {
              description: 'List items one page at a time.',
              input: { cursor: { type: 'string?', required: false }, max: { type: 'integer', required: false } },
              output: 'ItemPage',
              scope: 'store.read',
              effect: 'read',
              paging: { cursor: 'cursor', next: 'next', items: 'items' },
            },
            pick: { description: 'Ask the person to pick an item.', output: 'Item?', scope: 'store.read', effect: 'read', interactive: true },
            save: { description: 'Save an item.', input: { item: { type: 'Item' } }, output: 'Item', scope: 'store.write', effect: 'write' },
          },
          events: {
            changed: { description: 'The collection changed.', payload: { id: { type: 'string' } }, scope: 'store.read' },
            saved: { description: 'An item was saved, by this app or another.', payload: { id: { type: 'string' } }, scope: 'store.write' },
          },
          scopes: {
            'store.read': { description: 'Read your items.', sensitivity: 'low' },
            'store.write': { description: 'Change your items.', sensitivity: 'medium' },
          },
          traits: [],
        },
      },
      web: {
        kind: 'capability',
        intent: 'Fetch from one network origin.',
        interface: {
          config: { origin: { type: 'string', description: 'The origin, such as https://example.com.' } },
          operations: {
            get: { description: 'Fetch a path.', input: { path: { type: 'string' } }, output: 'any', scope: 'web.read', effect: 'read' },
            post: { description: 'Send to a path.', input: { path: { type: 'string' }, body: { type: 'any' } }, scope: 'web.send', effect: 'external' },
          },
          scopes: {
            'web.read': { description: 'Fetch from this origin.', sensitivity: 'medium' },
            'web.send': { description: 'Send to this origin.', sensitivity: 'medium' },
          },
          traits: ['egress'],
        },
      },
      clock: {
        kind: 'capability',
        intent: 'Wake the app at a time, even when no surface is open.',
        interface: {
          operations: { wake: { description: 'Wake the app later.', input: { at: { type: 'datetime' } }, scope: 'clock.wake', effect: 'write' } },
          scopes: { 'clock.wake': { description: 'Run while the app is closed.', sensitivity: 'medium' } },
          traits: ['background'],
        },
      },
      vault: {
        kind: 'capability',
        intent: 'Read a secret the person keeps.',
        interface: {
          operations: { read: { description: 'Read the secret.', output: 'string', scope: 'vault.read', effect: 'read' } },
          scopes: { 'vault.read': { description: 'Read your secret.', sensitivity: 'high' } },
          traits: ['personal'],
        },
      },
      alerts: {
        kind: 'capability',
        intent: 'Tell the person something.',
        interface: {
          operations: { send: { description: 'Send an alert.', input: { text: { type: 'string' } }, scope: 'alerts.send', effect: 'external' } },
          scopes: { 'alerts.send': { description: 'Send you alerts.', sensitivity: 'low' } },
          traits: [],
        },
      },
    },
  };
}

const EXTRA_ID = 'com.example.semantic-extra';
const CYCLE_A_ID = 'com.example.semantic-catalog-cycle-a';
const CYCLE_B_ID = 'com.example.semantic-catalog-cycle-b';

/** A catalog that uses the test catalog: alias types, a requirement and a degradation through the alias. */
function extraCatalog(): Doc {
  return {
    oadCatalog: '0.2',
    id: EXTRA_ID,
    version: '1.0.0',
    meta: { name: 'Semantic extra catalog', description: 'Uses the semantic test catalog as t, for references through uses.catalogs.' },
    uses: { catalogs: { t: { id: CATALOG_ID, version: '^1.0.0' } } },
    types: {
      Shelf: { type: 'object', required: ['items'], properties: { items: { type: 'array', items: { $ref: 't:Item' } }, size: { $ref: 't:Size' } } },
    },
    contracts: {
      badge: {
        kind: 'control',
        intent: 'Show a headline from the network.',
        interface: { props: { label: { type: 'string', description: 'Accessible name.' }, item: { type: 't:Item', description: 'The item shown.', required: false } } },
        surfaces: { visual: { support: 'full' }, voice: { support: 'degraded', note: 'Reads the label.', degradeTo: 't:label' } },
        accessibility: { role: 'status', labelProp: 'label' },
        requires: [{ contract: 't:web', scopes: ['web.read'] }],
      },
      shelves: {
        kind: 'capability',
        intent: 'List the shelves of a store, a page at a time.',
        interface: {
          operations: {
            list: {
              description: 'List shelves.',
              input: { after: { type: 'string', required: false } },
              output: { type: 'object', properties: { shelves: { type: 'array', items: { $ref: '#/types/Shelf' } }, more: { type: ['string', 'null'] } } },
              scope: 'shelves.read',
              effect: 'read',
              paging: { cursor: 'after', next: 'more', items: 'shelves' },
            },
          },
          scopes: { 'shelves.read': { description: 'Read the shelves.', sensitivity: 'low' } },
        },
      },
    },
  };
}

const FINANCE_ID = 'com.example.semantic-finance';
const FINANCE = { id: FINANCE_ID, version: '^1.0.0' };

/** Closed catalog types and a bank, for the worked cases of static types in validation.md. */
function financeCatalog(): Doc {
  return {
    oadCatalog: '0.2',
    id: FINANCE_ID,
    version: '1.0.0',
    meta: { name: 'Semantic finance catalog', description: 'Closed types, a bank and a meter, for the fixtures of static types.' },
    types: {
      Transaction: {
        type: 'object',
        required: ['id', 'amount', 'date'],
        properties: { id: { type: 'string' }, amount: { type: 'number' }, date: { type: 'string', format: 'date' }, memo: { type: 'string' } },
        additionalProperties: false,
      },
      Policy: { type: 'object', required: ['version'], properties: { version: { type: 'integer' } }, additionalProperties: false },
      Summary: { type: 'object', required: ['total', 'count'], properties: { total: { type: 'number' }, count: { type: 'integer' } }, additionalProperties: false },
      Pick: { type: 'object', required: ['id'], properties: { id: { type: 'string' }, label: { type: 'string' } }, additionalProperties: false },
    },
    contracts: {
      bank: {
        kind: 'capability',
        intent: 'Read your bank account.',
        interface: {
          operations: {
            listTransactions: {
              description: 'List transactions since a date.',
              input: { since: { type: 'date', required: false } },
              output: 'Transaction[]',
              scope: 'bank.read',
              effect: 'read',
            },
            summary: { description: 'Sum up the account.', output: 'Summary', scope: 'bank.read', effect: 'read' },
          },
          events: { posted: { description: 'A transaction was posted.', payload: { id: { type: 'string' }, amount: { type: 'number' } }, scope: 'bank.read' } },
          scopes: { 'bank.read': { description: 'Read your transactions.', sensitivity: 'low' } },
        },
      },
      meter: {
        kind: 'control',
        intent: 'Show how far a number has come.',
        interface: { props: { value: { type: 'number', description: 'How far.' }, label: { type: 'string', description: 'Accessible name.' } } },
        surfaces,
        accessibility: { role: 'meter', labelProp: 'label' },
      },
      picker: {
        kind: 'control',
        intent: 'Pick a transaction.',
        interface: {
          props: { label: { type: 'string', description: 'Accessible name.' } },
          outputs: { picked: { type: 'Pick?', description: 'What was picked last.' } },
        },
        surfaces,
        accessibility: { role: 'listbox', labelProp: 'label' },
      },
    },
  };
}

// Carried copies: definitions and design systems a file brings along in its included

const CARRIED_TRIP = 'com.example.semantic-carried-trip';
const CARRIED_SAVINGS = 'com.example.semantic-carried-savings';
const CARRIED_DESIGN = 'com.example.semantic-carried-design';
const CARRIED_PART = 'com.example.semantic-carried-part';

/** A savings goal that no registry holds: only the files that carry it have it. */
function carriedSavings(): Doc {
  return definition(CARRIED_SAVINGS, 'A savings goal, carried in the file of the app that includes it.', {
    state: { saved: { type: 'number', initial: 0 } },
    exports: { state: ['saved'] },
  });
}

/** A trip that includes the savings goal; its reference is looked up among the copies of the file that carries both. */
function carriedTrip(): Doc {
  return definition(CARRIED_TRIP, 'A trip that includes the savings goal. Both are carried in one file, which no registry needs to hold.', {
    uses: { definitions: { savings: { id: CARRIED_SAVINGS, version: '^1.0.0' } } },
    parts: { savings: { definition: 'savings' } },
    state: { cost: { type: 'number', initial: 1200 } },
    exports: { state: ['cost'] },
  });
}

/** A design system that no registry holds. */
function carriedDesign(): Doc {
  return {
    oadDesign: '0.2',
    id: CARRIED_DESIGN,
    version: '1.0.0',
    meta: { name: 'Carried design', description: 'A design system carried in the file of the app that names it.' },
    tokens: {
      color: Object.fromEntries(REQUIRED_COLORS.map((n, i) => [n, `#${(0x0f0f0f * (i % 15)).toString(16).padStart(6, '0')}`])),
      space: { small: 4, medium: 8, large: 16 },
    },
  };
}

/** A part at version 1.0.0, carried; the registry holds 1.5.0, which also fits and which does not pass its checks. */
function carriedPart(version: string, broken: boolean): Doc {
  const doc = definition(CARRIED_PART, broken
    ? 'A later version of the carried part, held by the registry only. It reads a state entry that does not exist, so an app that used it would not pass its checks.'
    : 'The carried part at version 1.0.0.', {
    state: broken ? { total: { type: 'number', derive: 'state.missing + 1' } } : { total: { type: 'number', initial: 0 } },
    exports: { state: ['total'] },
  });
  return { ...doc, version };
}

/** A part numbered `n`, for an app that carries more parts than every host accepts. */
function numberedPart(n: number): Doc {
  return definition(`com.example.semantic-carried-n${n}`, `Carried part number ${n}.`);
}

/** Uses and parts for carried definitions, one alias and one part for each. */
function usesCarried(ids: readonly string[]): Doc {
  const definitions: Doc = {};
  const parts: Doc = {};
  ids.forEach((id, i) => {
    definitions[`d${i + 1}`] = { id, version: '^1.0.0' };
    parts[`p${i + 1}`] = { definition: `d${i + 1}` };
  });
  return { uses: { definitions }, parts };
}

function registry(): Record<string, Doc> {
  const files: Record<string, Doc> = {
    'test.oadcatalog.json': testCatalog(),
    'test.oaddesign.json': {
      oadDesign: '0.2',
      id: 'com.example.semantic-design',
      version: '1.0.0',
      meta: { name: 'Semantic test design', description: 'A design system for the semantic fixtures.' },
      tokens: {
        color: Object.fromEntries(REQUIRED_COLORS.map((n, i) => [n, `#${(0x101010 * (i % 15)).toString(16).padStart(6, '0')}`])),
        space: { small: 4, medium: 8, large: 16 },
      },
      variants: { [`${CATALOG_ID}:button`]: { primary: { label: 'Go' } } },
    },
    'part.oad.json': definition('com.example.semantic-part', 'A budget that a parent includes as a part.', {
      capabilities: { alerts: { contract: 't:alerts', description: 'Tells you when the goal is reached.' } },
      grants: {
        sendAlerts: { capability: 'alerts', scopes: ['alerts.send'], reason: 'Tell you when you reach the goal.', rate: { count: 10, per: 'P1D' }, duration: 'P30D' },
        scoring: { code: 'score', reason: 'Scores deposits.' },
      },
      state: {
        goal: { type: 'number', initial: 100 },
        saved: { type: 'number', initial: 0 },
        remaining: { type: 'number', derive: 'state.goal - state.saved' },
      },
      code: {
        score: { description: 'Scores a deposit.', runtime: 'js', input: { n: { type: 'number' } }, output: 'number', source: 'export default function ({ n }) { return n; }' },
      },
      actions: {
        logDeposit: {
          description: 'Record a deposit.',
          input: { amount: { type: 'number' } },
          steps: [
            { set: 'state.saved', to: '=state.saved + input.amount' },
            { if: 'state.saved >= state.goal', then: [{ emit: 'goalReached', with: { saved: '=state.saved' } }, { call: 'alerts.send', with: { text: 'Goal reached' } }] },
          ],
        },
        reset: { description: 'Start over. Not exported.', steps: [{ set: 'state.saved', to: 0 }] },
      },
      exports: { inputs: { goal: 'state.goal' }, state: ['saved', 'remaining'], actions: ['logDeposit'], events: ['goalReached'], views: ['summary'] },
      surfaces: { visual: { start: 'summary', views: { summary: { body: { control: 't:label', props: { text: '=`Saved ${state.saved}`' } } } } } },
    }),
    'extra.oadcatalog.json': extraCatalog(),
    'finance.oadcatalog.json': financeCatalog(),
    'catalog-cycle.oadcatalog.json': {
      oadCatalog: '0.2',
      id: CYCLE_B_ID,
      version: '1.0.0',
      meta: { name: 'Catalog cycle', description: 'Uses the catalog of the catalog-cycle fixture, which uses this one back. It is not in the registry, so on its own this catalog reports that catalog as not found.' },
      uses: { catalogs: { a: { id: CYCLE_A_ID, version: '^1.0.0' } } },
      contracts: { ping: { kind: 'capability', intent: 'Nothing.', interface: { scopes: { 'ping.use': { description: 'Nothing.', sensitivity: 'low' } } } } },
    },
    'broken-part.oad.json': definition('com.example.semantic-broken', 'An included definition that is not itself conforming: it reads a state entry that does not exist.', {
      state: { total: { type: 'number', derive: 'state.missing + 1' } },
    }),
    'cycle-a.oad.json': definition('com.example.semantic-cycle-a', 'Includes cycle-b, which includes this definition again.', includes('com.example.semantic-cycle-b')),
    'cycle-b.oad.json': definition('com.example.semantic-cycle-b', 'Includes cycle-a, which includes this definition again.', includes('com.example.semantic-cycle-a')),
    'carried-part-newer.oad.json': carriedPart('1.5.0', true),
  };
  for (let i = 1; i <= 9; i++) {
    files[`deep-${i}.oad.json`] = definition(`com.example.semantic-deep-${i}`, `Level ${i} of a chain of nine included definitions.`, i < 9 ? includes(`com.example.semantic-deep-${i + 1}`) : {});
  }
  return files;
}

// Valid definitions: no diagnostic at all, not even a warning

/** Tasks with a status, and the action that moves one to another status. */
const tasks: Doc = {
  types: { Task: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' }, status: { type: 'string' } }, required: ['id', 'title', 'status'], additionalProperties: false } },
  state: { tasks: { type: 'Task[]', initial: [{ id: 't1', title: 'Write the plan', status: 'todo' }] } },
  actions: {
    moveTask: {
      description: 'Moves a task to another status.',
      input: { id: { type: 'string', description: 'The task.' }, status: { type: 'string', description: 'Its new status.' } },
      steps: [{ patch: 'state.tasks', where: 'item.id == input.id', with: { status: '=input.status' } }],
    },
  },
};

/** A core:list of the tasks of one status; it has a label, names the moveGroup tasks and handles move unless told otherwise. */
function mover(status: string, leave: { label?: false; group?: false; handles?: false } = {}): Doc {
  return {
    control: 'core:list',
    props: {
      ...(leave.label === false ? {} : { label: status === 'todo' ? 'To do' : 'Done' }),
      ...(leave.group === false ? {} : { moveGroup: 'tasks' }),
      items: `=state.tasks.filter(t, t.status == '${status}')`,
    },
    ...(leave.handles === false ? {} : { on: { move: { run: 'moveTask', with: { id: '=event.item.id', status } } } }),
    slots: { item: { control: 'core:text', props: { value: '=item.title' } } },
  };
}

/** A board of one list for each status, repeated with each and sharing a moveGroup. */
function moveBoard(): Doc {
  return definition('com.example.semantic-move-board', 'A board of lists whose items move between them: one list for each status, repeated with each, sharing a moveGroup.', {
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    types: { ...(tasks['types'] as Doc), Column: { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' } }, required: ['id', 'label'], additionalProperties: false } },
    state: { ...(tasks['state'] as Doc), columns: { type: 'Column[]', initial: [{ id: 'todo', label: 'To do' }, { id: 'doing', label: 'Doing' }, { id: 'done', label: 'Done' }] } },
    actions: tasks['actions'],
    surfaces: view({
      control: 'core:grid',
      props: { columns: 3 },
      children: [{
        control: 'core:list',
        each: { in: 'state.columns', as: 'col' },
        props: { label: '=col.label', moveGroup: 'tasks', items: '=state.tasks.filter(t, t.status == col.id)' },
        on: { move: { run: 'moveTask', with: { id: '=event.item.id', status: '=col.id' } } },
        slots: { item: { control: 'core:text', props: { value: '=item.title' } } },
      }],
    }),
  });
}

/** A board whose columns a person orders: a card moves to another column at a place, or to another place in its own. */
function reorderBoard(): Doc {
  return definition('com.example.semantic-reorder-board', 'A board whose columns a person orders: one reorderable list for each status, repeated with each, sharing a moveGroup.', {
    uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } },
    types: { ...(tasks['types'] as Doc), Column: { type: 'object', properties: { id: { type: 'string' }, label: { type: 'string' } }, required: ['id', 'label'], additionalProperties: false } },
    state: { ...(tasks['state'] as Doc), columns: { type: 'Column[]', initial: [{ id: 'todo', label: 'To do' }, { id: 'done', label: 'Done' }] } },
    surfaces: view({
      control: 'core:grid',
      props: { columns: 2 },
      children: [{
        control: 'core:list',
        each: { in: 'state.columns', as: 'col' },
        props: { label: '=col.label', moveGroup: 'tasks', reorderable: true, items: '=state.tasks.filter(t, t.status == col.id)' },
        on: { move: [
          { patch: 'state.tasks', where: 'item.id == event.item.id', with: { status: '=col.id' } },
          { set: 'state.tasks', to: '=state.tasks.sortBy(t, indexOf(event.order, t.id))' },
        ] },
        slots: { item: { control: 'core:text', props: { value: '=item.title' } } },
      }],
    }),
  });
}

const CORE_USES = { uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } } };

/** An asset entry for a picture built byte by byte, with or without its data. */
function asset(bytes: Uint8Array, withData = true): Doc {
  const made = makeAssetEntry(bytes, { withData });
  if (!made.ok) throw new Error(made.message);
  return { ...made.entry };
}

/** An entry written out from bytes as they are, picture or not. */
function rawAsset(type: string, bytes: Uint8Array): Doc {
  return { type, digest: digestBytesSync(bytes), data: encodeBase64(bytes) };
}

const LOGO = asset(png(4, 4));

const showsImage = (source: string, alt = 'The app logo'): Doc => ({ control: 'core:image', props: { source, alt } });

/** A definition that carries a logo and draws a sprite it names only by digest. */
function assetsCarried(): Doc {
  return definition('com.example.semantic-assets', 'Shows a logo it carries and draws a sprite it names by digest.', {
    ...CORE_USES,
    assets: {
      logo: { ...LOGO, credit: 'Logo made for the conformance fixtures, CC0 1.0.' },
      sprite: { ...asset(gif(2, 2), false), source: 'https://pictures.example/sprite.gif' },
    },
    surfaces: view({ control: 'core:stack', children: [
      showsImage('asset:logo'),
      { control: 'core:canvas', props: { label: 'Board', scene: [{ kind: 'image', x: 0.25, y: 0.25, width: 0.5, height: 0.5, source: 'asset:sprite' }] } },
    ] }, { title: 'Home' }),
  });
}

function valid(): Record<string, Doc> {
  return {
    'minimal.oad.json': {
      oad: '0.2',
      id: 'com.example.semantic-minimal',
      version: '1.0.0',
      meta: { name: 'Minimal', description: 'Only the four required keys, which is semantically clean.' },
    },
    'kitchen-sink.oad.json': kitchenSink(),
    // A remote prop set from an expression is settled when the host loads the
    // content, so it needs no egress grant to be valid.
    'remote-prop-computed.oad.json': definition('com.example.semantic-remote-computed', 'Shows a picture the host already holds, with no network capability at all.', {
      state: { picture: { type: 'string', description: 'Reference to a picture the user chose.' } },
      surfaces: view({ control: 't:picture', props: { source: '=state.picture', alt: 'Chosen picture' } }),
    }),
    // A required config field may be left out: the host supplies it when it binds the capability.
    'config-left-to-host.oad.json': definition('com.example.semantic-config-host', 'Leaves the required collection of a capability for the host to supply.', {
      capabilities: { store: { contract: 't:store', description: 'Your items, in a collection your host names.' } },
      grants: { read: { capability: 'store', scopes: ['store.read'], reason: 'Read your items.' } },
      state: { items: { type: 't:Item[]', source: { call: 'store.list' } } },
    }),
    'steps-and-scope.oad.json': stepsAndScope(),
    'views-and-voice.oad.json': viewsAndVoice(),
    'navigation.oad.json': navigation(),
    'navigation-from-data.oad.json': navigationFromData(),
    'grants-and-parts.oad.json': grantsAndParts(),
    'static-types.oad.json': staticTypes(),
    'static-types-undeclared-output.oad.json': undeclaredOutput(),
    'person-waits.oad.json': personWaits(),
    'action-says-done.oad.json': saysDone(),
    'list-move-board.oad.json': moveBoard(),
    'list-reorder-board.oad.json': reorderBoard(),
    'assets-carried.oad.json': assetsCarried(),
    'localization-texts.oad.json': localizationTexts(),
    'localization-default-only.oad.json': localizationDefaultOnly(),
    'localization-every-place.oad.json': localizationEveryPlace(),
    // The app includes a trip, which includes a savings goal, and names a design system; the file carries all three,
    // in the order a tool writes them, and no registry holds any of them.
    'included-carried.oad.json': definition('com.example.semantic-included', 'Carries the trip it includes, the savings goal the trip includes, and its design system, so the file opens alone.', {
      uses: { definitions: { trip: { id: CARRIED_TRIP, version: '^1.0.0' } }, design: { id: CARRIED_DESIGN, version: '^1.0.0' } },
      parts: { trip: { definition: 'trip' } },
      included: [carriedSavings(), carriedTrip(), carriedDesign()],
    }),
    // The registry holds version 1.5.0 of the part, which fits the range too and fails its checks: the carried 1.0.0 is used.
    'included-before-registry.oad.json': definition('com.example.semantic-included-first', 'Carries version 1.0.0 of its part; the registry holds a higher version that also fits, and the carried copy is the one used.', {
      ...usesCarried([CARRIED_PART]),
      included: [carriedPart('1.0.0', false)],
    }),
  };
}

/**
 * Texts in three languages, each key of the default language named by a
 * fixed-text reference, every language complete, and no translation the same
 * as its default text.
 */
function localizationTexts(): Doc {
  return {
    oad: '0.2',
    id: 'com.example.semantic-localization-texts',
    version: '1.0.0',
    meta: { name: "=t('appName')", description: "=t('appDescription')" },
    state: { trips: { type: 'number', initial: 0, description: "=t('tripsDescription')" } },
    actions: { addTrip: { description: "=t('addTripDescription')", steps: [{ set: 'state.trips', to: '=state.trips + 1' }] } },
    localization: {
      default: 'en',
      strings: {
        en: {
          appName: 'Trip counter',
          appDescription: 'Counts the trips you plan.',
          tripsDescription: 'How many trips are planned',
          addTripDescription: 'Add one planned trip.',
        },
        ar: {
          appName: 'عداد الرحلات',
          appDescription: 'يعد الرحلات التي تخطط لها.',
          tripsDescription: 'عدد الرحلات المخطط لها',
          addTripDescription: 'أضف رحلة مخططًا لها.',
        },
        'zh-Hant': {
          appName: '旅程計數器',
          appDescription: '計算你計劃的旅程。',
          tripsDescription: '已計劃的旅程數目',
          addTripDescription: '新增一個計劃的旅程。',
        },
      },
      notes: {
        appName: 'The name of the app, shown in lists of apps and as the title of its page.',
        appDescription: 'One sentence, shown under the name.',
      },
    },
  };
}

/** A definition that declares the language of its plain texts and carries no table. */
function localizationDefaultOnly(): Doc {
  return {
    oad: '0.2',
    id: 'com.example.semantic-localization-default-only',
    version: '1.0.0',
    meta: { name: 'دفتر الملاحظات', description: 'يحفظ ملاحظاتك القصيرة.' },
    state: { notes: { type: 'string[]', initial: [], description: 'الملاحظات المحفوظة' } },
    localization: { default: 'ar' },
  };
}

/**
 * Texts in English and French, each key named from one kind of place: an
 * expression or a dynamic value at every kind of position, a path selector,
 * a binding's selector, and every fixed-text place. A place whose uses the
 * checks did not find would leave its key unused, and a warning.
 */
function localizationEveryPlace(): Doc {
  const keys: string[] = [];
  /** A call of t in an expression. */
  const k = (key: string): string => {
    keys.push(key);
    return `t('${key}')`;
  };
  /** A dynamic value, or a fixed-text reference: the same spelling. */
  const v = (key: string): string => `=${k(key)}`;
  const doc: Doc = {
    oad: '0.2',
    id: 'com.example.semantic-localization-every-place',
    version: '1.0.0',
    meta: { name: v('appName'), description: v('appDescription') },
    uses: { catalogs: { ...CATALOG, ...CORE_USES.uses.catalogs }, definitions: PART_USE },
    types: {
      Row: { type: 'object', title: v('rowTitle'), description: v('rowDescription'), required: ['id', 'name'], properties: { id: { type: 'string' }, name: { type: 'string' } } },
    },
    roles: { manager: { description: v('managerDescription') } },
    capabilities: {
      store: { contract: 't:store', description: v('storeDescription'), config: { collection: v('storeConfig') } },
      alerts: { contract: 't:alerts', description: v('alertsDescription') },
    },
    grants: {
      items: { capability: 'store', scopes: ['store.read', 'store.write'], reason: v('itemsReason'), where: `default(input.max, 10) <= 50 && ${k('grantWhere')} != ''` },
      tell: { capability: 'alerts', scopes: ['alerts.send'], reason: v('tellReason') },
      scoring: { code: 'score', reason: v('scoringReason') },
    },
    state: {
      note: { type: 'string', initial: v('stateInitial'), description: v('noteDescription') },
      rows: { type: 'Row[]', initial: [] },
      count: { type: 'number', initial: 0 },
      items: { type: 't:Item[]', source: { call: 'store.list', with: { max: `=size(${k('sourceWith')})` }, when: `${k('sourceWhen')} != ''` } },
      greeting: { type: 'string', derive: k('derive') },
    },
    code: {
      score: { description: v('scoreDescription'), runtime: 'js', input: { amount: { type: 'number', description: v('amountDescription') } }, output: 'number', source: 'export default function ({ amount }) { return amount * 2; }' },
    },
    actions: {
      add: {
        description: v('addDescription'),
        input: { name: { type: 'string', description: v('nameDescription') } },
        output: 'string',
        allow: `${k('allow')} != ''`,
        require: [{ that: `${k('requireThat')} != ''`, message: v('requireMessage') }],
        done: { message: v('doneMessage') },
        steps: [
          { set: 'state.note', to: v('setTo') },
          { append: 'state.rows', value: { id: '=uuid()', name: v('appendValue') } },
          { remove: 'state.rows', where: `item.name == ${k('removeWhere')}` },
          { patch: 'state.rows', where: `item.id == ${k('patchWhere')}`, with: { name: v('patchWith') } },
          { patch: `state.rows[id=${k('pathSelector')}]`, with: { name: '=input.name' } },
          { let: 'word', to: v('letTo') },
          { call: 'store.save', with: { item: { id: '=uuid()', name: v('callWith') } }, once: v('callOnce'), onError: [{ fail: 'save.failed', message: v('failMessage') }] },
          { run: 'notify', with: { text: v('runWith') } },
          { code: 'score', with: { amount: `=size(${k('codeWith')})` }, as: 'points', orElse: `=size(${k('codeOrElse')})` },
          { if: `${k('ifStep')} != '' && points > 0`, then: [{ emit: 'noted', with: { text: v('emitWith') } }] },
          { each: `[${k('eachStep')}, word]`, as: 'w', do: [{ set: 'state.note', to: '=w' }] },
          { send: 'begin', to: 'tour' },
          { return: v('returnValue') },
        ],
      },
      clear: { description: v('clearDescription'), confirm: { message: v('confirmMessage') }, steps: [{ set: 'state.note', to: '' }] },
      notify: { description: v('notifyDescription'), internal: true, input: { text: { type: 'string' } }, steps: [{ call: 'alerts.send', with: { text: '=input.text' } }] },
    },
    rules: {
      counted: { description: v('countedDescription'), when: { becomes: `${k('becomes')} == ''` }, if: `${k('ruleIf')} != ''`, do: [{ set: 'state.count', to: `=state.count + size(${k('ruleDo')})` }] },
    },
    flows: {
      tour: {
        description: v('tourDescription'),
        initial: 'idle',
        states: {
          idle: {
            description: v('idleDescription'),
            exit: [{ set: 'state.note', to: v('exitStep') }],
            on: { begin: { to: 'done', if: `${k('transitionIf')} != ''`, allow: `${k('transitionAllow')} != ''`, do: [{ set: 'state.note', to: v('transitionDo') }] } },
          },
          done: { description: v('doneDescription'), final: true, enter: [{ set: 'state.note', to: v('enterStep') }] },
        },
      },
    },
    parts: {
      budget: {
        definition: 'budgetApp',
        with: { goal: `=size(${k('partWith')})` },
        capabilities: { alerts: 'alerts' },
        grants: { sendAlerts: { where: `size(input.text) < 200 && ${k('partGrantWhere')} != ''` }, scoring: false },
      },
    },
    assets: { logo: { ...LOGO, credit: v('logoCredit') } },
    surfaces: {
      agent: { instructions: v('agentInstructions'), tools: { describe: { add: v('addTool') } } },
      visual: {
        start: 'home',
        navigation: [
          { view: 'home', label: v('navLabel'), when: `${k('navWhen')} != ''`, count: `=size(${k('navCount')})` },
          { group: v('navGroup'), when: `${k('navGroupWhen')} != ''`, sections: [
            { each: { in: `[${k('navEachIn')}]`, as: 'w', key: `w + ${k('navEachKey')}` }, view: 'detail', with: { id: v('navWith') }, label: '=w' },
          ] },
        ],
        views: {
          home: {
            title: v('homeTitle'),
            state: { draft: { type: 'string', initial: v('viewStateInitial'), description: v('draftDescription') } },
            body: {
              control: 't:box',
              props: { label: v('boxLabel') },
              children: [
                { control: 't:label', when: `${k('nodeWhen')} != ''`, props: { text: v('labelText') } },
                { control: 't:label', each: { in: `[${k('nodeEachIn')}]`, as: 'w', key: `w + ${k('nodeEachKey')}` }, props: { text: '=w' } },
                { control: 't:field', props: { label: v('fieldLabel') }, bind: { value: `state.rows[id=${k('bindSelector')}].name` } },
                { control: 't:button', props: { label: v('buttonLabel') }, on: { press: [{ navigate: 'detail', with: { id: v('navigateWith') } }, { run: 'add', with: { name: v('handlerRun') } }, { set: 'view.draft', to: v('handlerSet') }] } },
                { control: 't:frame', children: [{ part: 'budget', view: 'summary' }] },
                { control: 'core:image', props: { source: 'asset:logo', alt: v('imageAlt') } },
              ],
            },
          },
          detail: { title: '=view.id', input: { id: { type: 'string', description: v('idDescription') } }, body: { control: 't:label', props: { text: '=view.id' } } },
        },
      },
      voice: {
        greeting: v('voiceGreeting'),
        intents: { add: { action: 'add', examples: ['add {name}'], reply: v('voiceReply') } },
        announce: { noted: v('announce') },
      },
    },
  };
  const words = (key: string): string => key.replace(/[A-Z]/g, (c) => ` ${c.toLowerCase()}`);
  doc['localization'] = {
    default: 'en',
    strings: {
      en: Object.fromEntries(keys.map((key) => [key, `Text of ${words(key)}`])),
      fr: Object.fromEntries(keys.map((key) => [key, `Texte de ${words(key)}`])),
    },
    notes: { appName: 'The name of the app.' },
  };
  return doc;
}

/** Actions that say what they did: the message reads input, the state the steps left and the output, typed or not declared. */
function saysDone(): Doc {
  return definition('com.example.semantic-says-done', 'Saves a note and says so, with the note it made, and clears the list and says how many are left.', {
    types: { Note: { type: 'object', required: ['id', 'text'], properties: { id: { type: 'string' }, text: { type: 'string' } }, additionalProperties: false } },
    state: { notes: { type: 'Note[]', initial: [] } },
    actions: {
      save: {
        description: 'Save a note.',
        input: { text: { type: 'string' } },
        output: 'Note',
        done: { message: '=`Saved "${output.text}", note ${size(state.notes)} of the list.`' },
        steps: [{ let: 'note', to: { id: '=uuid()', text: '=input.text' } }, { append: 'state.notes', value: '=note' }, { return: '=note' }],
      },
      clear: {
        description: 'Clear the list.',
        done: { message: "=output == null && can('save', { text: 'again' }) ? 'The list is empty.' : 'Cleared.'" },
        steps: [{ set: 'state.notes', to: [] }],
      },
      keep: { description: 'Keep the list as it is.', done: { message: '==Nothing changed.' }, steps: [] },
    },
  });
}

/** What waits on a person, and the steps that change something, for the fixtures of `action.waitsOnPerson`. */
const waiting = {
  pick: { call: 'store.pick', as: 'chosen' },
  keep: { set: 'state.picked', to: '=chosen' },
  count: { set: 'state.count', to: '=state.count + 1' },
  save: { call: 'store.save', with: { item: { id: 'a', name: 'A' } } },
};

/** The store capability, its grants and two entries, with more sections. */
function waitsOn(description: string, extra: Doc = {}): Doc {
  return fixture(description, {
    capabilities: { store },
    grants: {
      read: { capability: 'store', scopes: ['store.read'], reason: 'Show your items.' },
      write: { capability: 'store', scopes: ['store.write'], reason: 'Keep your items.' },
    },
    state: { picked: { type: 'any', initial: null }, count: { type: 'integer', initial: 0 } },
    ...extra,
  });
}

const choose = { description: 'Pick an item and keep it.', steps: [waiting.pick, waiting.keep] };
const bump = { description: 'Count one more.', steps: [waiting.count] };
const startOver = { description: 'Start counting again.', confirm: { message: 'This sets the count back to zero.' }, steps: [{ set: 'state.count', to: 0 }] };

/**
 * Steps that wait on a person, each before every change of its work: two
 * in a row; after a read call, a `let` and a `refresh`; after a branch whose
 * change ends the work; with `onError` that writes; in an action that asks
 * for confirmation; and in visual handlers, after a view state write and
 * after the confirmation of the action a handler runs first.
 */
function personWaits(): Doc {
  const doc = waitsOn('Steps that wait on a person, each before every change of its work.', {
    actions: {
      choose,
      chooseTwo: { description: 'Pick two items in a row, then keep the second.', steps: [{ call: 'store.pick', as: 'first' }, waiting.pick, waiting.keep] },
      lookThenChoose: { description: 'Read the items, then pick one.', steps: [{ call: 'store.list', as: 'all' }, { let: 'known', to: '=all' }, { refresh: 'state.items' }, waiting.pick, waiting.keep] },
      chooseUnlessMany: { description: 'Pick an item unless there are many; counting ends the work.', steps: [{ if: 'state.count > 9', then: [waiting.count, { return: null }] }, waiting.pick, waiting.keep] },
      chooseOrNote: { description: 'Pick an item; when that fails, count it.', steps: [{ call: 'store.pick', as: 'chosen', onError: [waiting.count] }, waiting.keep] },
      bump,
      reset: startOver,
      confirmedChoose: { description: 'Confirm, then pick.', confirm: true, steps: [waiting.pick, waiting.keep] },
    },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: { state: { busy: { type: 'boolean', initial: false } }, body: { control: 't:button', props: { label: 'Pick' }, on: { press: [{ set: 'view.busy', to: true }, { run: 'choose' }, { run: 'bump' }] } } },
          start: { body: { control: 't:button', props: { label: 'Start again' }, on: { press: [{ run: 'reset' }, { run: 'bump' }] } } },
        },
      },
    },
  });
  (doc['state'] as Doc)['items'] = { type: 'any', source: { call: 'store.list' } };
  return doc;
}

/**
 * Reads through names whose types are not known: the result of a code
 * module that declares no output, and of an action that declares none but
 * returns a value; an output written into a wider closed type; and the
 * members of a can input that read list-macro and let variables.
 */
function undeclaredOutput(): Doc {
  return definition('com.example.semantic-undeclared-output', 'Reads what a code module and an action give back when they declare no output, binds a control output into a wider type, and asks can about each row.', {
    uses: { catalogs: { ...CATALOG, finance: FINANCE } },
    types: {
      Contact: { type: 'object', required: ['id'], properties: { id: { type: 'string' }, label: { type: 'string' }, note: { type: 'string' } }, additionalProperties: false },
      Row: { type: 'object', properties: { qty: { type: 'integer' }, name: { type: 'string' } }, additionalProperties: false },
    },
    code: { score: { description: 'Scores a word.', runtime: 'js', input: { word: { type: 'string' } }, source: 'export default ({ word }) => ({ score: word.length, bonus: 2 })' } },
    grants: { scoring: { code: 'score', reason: 'Scores words.' } },
    state: {
      bonus: { type: 'number', initial: 0 },
      contact: { type: 'Contact?', initial: null },
      rows: { type: 'Row[]', initial: [] },
    },
    actions: {
      play: {
        description: 'Play a word.',
        input: { word: { type: 'string' } },
        steps: [
          { code: 'score', with: { word: '=input.word' }, as: 'r', orElse: { score: 0 } },
          { set: 'state.bonus', to: '=default(r.bonus, 0)' },
          { if: 'r.score > 3', then: [{ return: { score: '=r.score', bonus: '=default(r.bonus, 0)' } }] },
        ],
      },
      replay: {
        description: 'Play a word again.',
        input: { word: { type: 'string' } },
        steps: [{ run: 'play', with: { word: '=input.word' }, as: 'p', orElse: { score: 0 } }, { set: 'state.bonus', to: '=default(p.bonus, 0)' }],
      },
      take: { description: 'Take some of a row.', input: { qty: { type: 'integer' }, name: { type: 'string' } }, steps: [] },
    },
    rules: { onPlay: { description: 'Keep the bonus.', when: { event: 'action:play' }, do: [{ set: 'state.bonus', to: '=default(event.output.bonus, 0)' }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            body: {
              control: 't:box',
              children: [
                { control: 'finance:picker', props: { label: 'Contact' }, bind: { picked: 'state.contact' } },
                { control: 't:label', props: { text: "=default(state.contact.note, '')" } },
                { control: 't:label', props: { text: "=`${size(state.rows.filter(row, can('take', { qty: row.qty, name: row.name })))} rows`" } },
                { control: 't:label', props: { text: "=`${let(first, state.rows[0], can('take', { qty: first.qty, name: 'x' }))}`" } },
              ],
            },
          },
        },
      },
      voice: { intents: { play: { action: 'play', examples: ['play {word}'], reply: "=`Bonus ${default(output.bonus, 0)}.`" } } },
    },
  });
}

/**
 * Typed roots and local names used as their types allow, and every case that
 * "Worked cases" in validation.md shows is not reported: a string written to
 * a date, null written to a number, a number derived into an integer, a date
 * bound to an optional string prop, a member of an open map, and a source
 * whose output is a different closed map type naming the same members.
 */
function staticTypes(): Doc {
  return definition('com.example.semantic-static-types', 'Reads typed roots and local names only as their types allow, and holds every worked case of static types that is not reported.', {
    uses: { catalogs: { ...CATALOG, finance: FINANCE }, definitions: PART_USE },
    types: {
      Overview: { type: 'object', properties: { total: { type: 'number' }, count: { type: 'integer' } }, additionalProperties: false },
      Settings: { type: 'object' },
      Order: { type: 'object', properties: { id: { type: 'string' }, status: { type: 'string' }, notes: { type: 'array', items: { type: 'string' } } }, additionalProperties: false },
    },
    capabilities: { bank: { contract: 'finance:bank', description: 'Your bank.' } },
    grants: { readBank: { capability: 'bank', scopes: ['bank.read'], reason: 'Read your transactions.', where: 'default(input.amount, 0) < 1000' } },
    state: {
      goal: { type: 'number', initial: 1000 },
      half: { type: 'integer', derive: 'state.goal / 2' },
      lastDate: { type: 'date?', initial: null },
      day: { type: 'date', initial: '2026-01-01' },
      settings: { type: 'Settings', initial: {} },
      theme: { type: 'any', derive: 'state.settings.theme' },
      page: { type: 'Overview', source: { call: 'bank.summary' } },
      deposits: { type: 'finance:Transaction[]', source: { call: 'bank.listTransactions', with: { since: '=state.lastDate' }, when: 'state.goal > 0' } },
      policy: { type: 'finance:Policy', initial: { version: 1 } },
      saved: { type: 'number', derive: 'sum(state.deposits.map(d, d.amount))' },
      latest: { type: 'finance:Transaction?', derive: 'state.deposits.maxBy(d, d.date)' },
      labels: { type: 'string[]', initial: [] },
      startedAt: { type: 'datetime', initial: '=env.now' },
      status: { type: 'string', derive: 'sources.deposits.status' },
      online: { type: 'boolean', derive: 'capabilities.bank.available && grants.readBank.held && env.online' },
      budgetLeft: { type: 'number', derive: 'parts.budget.state.remaining' },
      helper: { type: 'string', derive: "default(user.onBehalfOf.person.name, user.name)" },
      orders: { type: 'Order[]', initial: [] },
    },
    actions: {
      rename: {
        description: 'Rename the goal.',
        input: { label: { type: 'string' } },
        output: 'number',
        allow: "size(input.label) > 0 && user.id != ''",
        require: [{ that: 'state.policy.version >= 1', message: '=`Policy ${state.policy.version} applies.`' }],
        steps: [
          { set: 'state.lastDate', to: '=input.label' },
          { set: 'state.goal', to: '=null' },
          { let: 'n', to: '=size(input.label)' },
          { call: 'bank.listTransactions', with: { since: '=state.day' }, as: 'found' },
          { each: 'found', as: 'tx', indexAs: 'i', do: [{ append: 'state.labels', value: "=`${i}: ${default(tx.memo, '')}`" }] },
          { each: 'found.filter(t, t.amount > 0)', do: [{ append: 'state.labels', value: '=item.id' }] },
          { remove: 'state.labels', where: "item == '' && index >= 0" },
          { return: '=n + size(found)' },
        ],
      },
    },
    rules: {
      onPosted: { description: 'Raise the goal by what was posted.', when: { event: 'bank.posted' }, do: [{ set: 'state.goal', to: '=state.goal + event.amount' }] },
      onRename: { description: 'Keep the label.', when: { event: 'action:rename' }, if: 'event.output > 0', do: [{ append: 'state.labels', value: '=event.input.label' }] },
      onGoal: { description: 'Note a higher goal.', when: { changes: 'state.goal' }, if: 'event.current > event.previous', do: [{ set: 'state.lastDate', to: '=env.today' }] },
    },
    flows: {
      shipping: {
        description: 'Each order is shipped once.',
        over: { collection: 'state.orders', key: 'id', field: 'status' },
        initial: 'open',
        states: {
          // An each that names its element leaves item standing for the order.
          open: { on: { ship: { to: 'shipped', if: "item.id != ''", do: [{ each: 'state.labels', as: 'label', do: [{ append: 'item.notes', value: '=`${item.id}: ${label} (${index})`' }] }] } } },
          shipped: { final: true },
        },
      },
    },
    parts: { budget: { definition: 'budgetApp', with: { goal: '=state.goal' } } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            title: '=`${size(state.labels)} labels`',
            input: { start: { type: 'string', required: false } },
            state: { draft: { type: 'string', initial: "=default(view.start, '')" }, count: { type: 'integer', initial: 0 } },
            body: {
              control: 't:box',
              children: [
                { control: 't:field', props: { label: 'Day' }, bind: { value: 'state.day' } },
                { control: 't:field', props: { label: 'Draft' }, bind: { value: 'view.draft' }, on: { change: { set: 'view.draft', to: "=default(event.value, '')" } } },
                { control: 'finance:meter', props: { value: '=state.saved', label: 'Saved' } },
                { control: 't:label', each: { in: 'state.deposits', as: 'tx', key: 'tx.id' }, when: 'tx.amount > 0', props: { text: '=`${index}: ${tx.date}`' } },
                { control: 't:repeat', props: { items: '=state.deposits' }, slots: { row: { control: 't:label', props: { text: '=`${index}: ${item.name}`' } } } },
                {
                  control: 't:button',
                  props: { label: 'Rename', disabled: "=!can('rename', { label: view.draft })", hidden: '=view.count > 3' },
                  on: { press: [{ run: 'rename', with: { label: '=view.draft' }, as: 'n', orElse: 0 }, { set: 'view.count', to: '=view.count + n' }] },
                },
              ],
            },
          },
        },
      },
      voice: { intents: { rename: { action: 'rename', examples: ['rename to {label}'], reply: '=`Renamed to ${input.label}; ${output} so far.`' } } },
    },
  });
}

function stepsAndScope(): Doc {
  return definition('com.example.semantic-steps', 'Binds local names with let, as and indexAs, supplies fallbacks with orElse, takes an effect once, asks for a source to be read again, writes through selectors, and asks in advance with can and canSend.', {
    types: {
      Line: {
        type: 'object',
        required: ['id', 'qty', 'status'],
        properties: { id: { type: 'string' }, qty: { type: 'integer', minimum: 0 }, status: { type: 'string' }, note: { type: 'string' } },
      },
    },
    capabilities: { store, alerts },
    grants: {
      read: { capability: 'store', scopes: ['store.read'], operations: ['page'], reason: 'Read your items a page at a time.' },
      save: { capability: 'store', scopes: ['store.write'], operations: ['save'], reason: 'Save your items.' },
      tell: { capability: 'alerts', scopes: ['alerts.send'], reason: 'Tell you about orders.' },
    },
    state: {
      lines: { type: 'Line[]', initial: [{ id: 'a', qty: 1, status: 'open' }], description: 'Order lines.' },
      page: { type: 't:ItemPage', source: { call: 'store.page', with: { max: 50 }, when: 'size(state.lines) > 0', pages: 5 } },
      last: { type: 'string?', initial: null },
      tags: { type: { type: 'array', items: { type: 'string', pattern: '^[a-z]+$' }, minItems: 1, maxItems: 5, uniqueItems: true }, initial: ['red', 'blue'] },
    },
    actions: {
      addLine: {
        description: 'Add a line.',
        input: { qty: { type: 'integer' } },
        require: [{ that: 'input.qty > 0', message: '=`Ask for at least one, not ${input.qty}.`' }],
        steps: [
          { let: 'id', to: '=uuid()' },
          { append: 'state.lines', value: { id: '=id', qty: '=input.qty', status: 'open' } },
          { set: 'state.lines[id=id].note', to: 'New' },
          { call: 'store.save', with: { item: { id: '=id', name: 'Line' } }, once: '=`line:${id}`', as: 'saved', orElse: null },
          { set: 'state.last', to: '=saved == null ? null : saved.id' },
          { refresh: 'state.page' },
        ],
      },
      confirmAll: {
        description: 'Confirm every open line.',
        confirm: { message: '=`Confirm ${size(state.lines)} lines?`' },
        steps: [
          {
            each: 'state.lines',
            as: 'line',
            indexAs: 'position',
            do: [
              { patch: 'state.lines[id=line.id]', with: { note: '=`Line ${position + 1}`' } },
              { send: 'confirm', to: 'lines', key: '=line.id' },
            ],
          },
          { run: 'notify', with: { text: 'Confirmed' }, onError: [{ set: 'state.last', to: '=error.code' }] },
        ],
      },
      notify: { description: 'Tell the person.', internal: true, input: { text: { type: 'string' } }, steps: [{ call: 'alerts.send', with: { text: '=input.text' } }] },
      clear: {
        description: 'Remove lines that are done and mark empty ones.',
        steps: [
          { remove: 'state.lines', where: "item.status == 'done'" },
          { patch: 'state.lines', where: 'item.qty == 0', with: { note: '=`Empty line ${index}`' } },
        ],
      },
    },
    flows: {
      lines: {
        description: 'Each line is confirmed once.',
        over: { collection: 'state.lines', key: 'id', field: 'status' },
        initial: 'open',
        states: {
          open: { on: { confirm: { to: 'confirmed', do: [{ patch: 'item', with: { note: '=`Confirmed at ${index}`' } }] } } },
          confirmed: { final: true },
        },
      },
    },
    rules: {
      remind: {
        description: 'Clear the last note every hour while the app is open, when a line can still be added.',
        when: { every: 'PT1H', foreground: true },
        if: "can('addLine', { qty: 1 }) && (state.last == null || canSend('lines', 'confirm', state.last))",
        do: [{ set: 'state.last', to: null }],
      },
    },
  });
}

/** The main sections of an app: a computed label, a condition, an icon, and a view with only optional input. */
function navigation(): Doc {
  const page = (text: string): Doc => ({ body: { control: 't:label', props: { text } } });
  return definition('com.example.semantic-navigation', 'Lists its main sections: one whose label counts the items, one offered only to the finance role, and one whose view takes only optional input; a view with a required input is reached by navigating.', {
    roles: { finance: { description: 'Sees the totals.' } },
    state: { items: { type: 'string[]', initial: [] } },
    surfaces: {
      visual: {
        start: 'items',
        navigation: [
          { view: 'items', label: '=`Items (${size(state.items)})`', icon: 'list' },
          { view: 'totals', label: 'Totals', when: "'finance' in user.roles" },
          { view: 'settings', label: '=env.locale == \'fr\' ? \'Réglages\' : \'Settings\'', icon: 'settings' },
        ],
        views: {
          items: { title: 'Items', body: { control: 't:button', props: { label: 'Open the first' }, on: { press: [{ navigate: 'item', with: { id: '=state.items[0]' } }] } } },
          totals: page('Totals'),
          settings: { input: { section: { type: 'string', required: false } }, ...page('Settings') },
          item: { input: { id: { type: 'string' } }, title: '=view.id', body: { control: 't:label', props: { text: '=view.id' } } },
        },
      },
    },
  });
}

/**
 * Main sections that come from the app's data: one section for each channel,
 * opened with the channel's id and counting its unread messages, in a group
 * under a computed heading, beside a section opened with a fixed input and a
 * repeated section that names its element `item`.
 */
function navigationFromData(): Doc {
  const page = (text: string): Doc => ({ body: { control: 't:label', props: { text } } });
  return definition('com.example.semantic-navigation-from-data', 'Lists a main section for each channel, opened with its id and counting its unread messages, in a group with a section to start a channel; a section opened with a fixed input; and one section for each pinned search.', {
    types: {
      Channel: { type: 'object', required: ['id', 'name'], properties: { id: { type: 'string' }, name: { type: 'string' }, muted: { type: 'boolean' } }, additionalProperties: false },
      Message: { type: 'object', required: ['channelId', 'read'], properties: { channelId: { type: 'string' }, read: { type: 'boolean' } } },
    },
    state: {
      channels: { type: 'Channel[]', initial: [] },
      messages: { type: 'Message[]', initial: [] },
      pinned: { type: 'string[]', initial: [] },
    },
    surfaces: {
      visual: {
        start: 'activity',
        navigation: [
          { view: 'activity', label: 'Activity', icon: 'bell' },
          { group: '=`Channels (${size(state.channels)})`', sections: [
            { each: { in: 'state.channels', as: 'c', indexAs: 'i', key: 'c.id' }, view: 'channel', with: { id: '=c.id' }, label: '=c.name', when: '!default(c.muted, false) && i < 100', count: '=state.messages.count(m, m.channelId == c.id && !m.read)' },
            { view: 'newChannel', label: 'New channel', icon: 'add' },
          ] },
          { view: 'channel', label: 'General', with: { id: 'general' } },
          { group: 'Searches', when: 'size(state.pinned) > 0', sections: [{ each: { in: 'state.pinned' }, view: 'search', with: { q: '=item' }, label: '=`${index + 1}. ${item}`' }] },
        ],
        views: {
          activity: page('Activity'),
          channel: { input: { id: { type: 'string' } }, title: '=view.id', body: { control: 't:label', props: { text: '=view.id' } } },
          newChannel: page('New channel'),
          search: { input: { q: { type: 'string' } }, title: '=view.q', body: { control: 't:label', props: { text: '=view.q' } } },
        },
      },
    },
  });
}

function viewsAndVoice(): Doc {
  return definition('com.example.semantic-views', 'A view with its own state, bindings to view state and to one element of a list, handlers that bind local names and ask for a source to be read again, a fallback that is a complete node, and a voice surface that replies with output and announces events.', {
    types: { Answer: { type: 'object', required: ['id', 'note'], properties: { id: { type: 'string' }, note: { type: 'string' } } } },
    capabilities: { store, vault: { contract: 't:vault', description: 'The secret you keep.' } },
    grants: {
      read: { capability: 'store', scopes: ['store.read'], reason: 'Read your items.' },
      secret: { capability: 'vault', scopes: ['vault.read'], reason: 'Show your secret picture.' },
    },
    state: {
      items: { type: 't:Item[]', source: { call: 'store.list' } },
      secret: { type: 'string', sensitive: true, source: { call: 'vault.read' } },
      answers: { type: 'Answer[]', initial: [{ id: 'q1', note: '' }] },
      saved: { type: 'integer', initial: 0, scope: 'shared' },
      helper: { type: 'integer', initial: 0, internal: true },
    },
    actions: {
      save: {
        description: 'Save a title.',
        input: { title: { type: 'string' } },
        output: 'integer',
        steps: [{ set: 'state.saved', to: '=state.saved + 1' }, { emit: 'saved', with: { title: '=input.title' } }, { return: '=state.saved' }],
      },
      finish: { description: 'Finish the survey.', steps: [{ send: 'finish', to: 'survey' }] },
    },
    flows: { survey: { description: 'The survey runs until it is finished.', initial: 'open', states: { open: { on: { finish: { to: 'done' } } }, done: { final: true } } } },
    surfaces: {
      agent: { resources: { exclude: ['helper'] } },
      visual: {
        start: 'home',
        views: {
          home: {
            title: '=`${state.saved} saved`',
            input: { start: { type: 'string', required: false } },
            state: { draft: { type: 'string', initial: "=default(view.start, '')" }, count: { type: 'integer', initial: 0 } },
            body: {
              control: 't:box',
              children: [
                { control: 't:field', props: { label: 'Title' }, bind: { value: 'view.draft' } },
                { control: 't:field', each: { in: 'state.answers', as: 'answer', indexAs: 'position', key: 'answer.id' }, props: { label: '=`Answer ${position + 1}`' }, bind: { value: 'state.answers[id=answer.id].note' } },
                {
                  control: 't:button',
                  props: { label: 'Save', disabled: "=!can('save', { title: view.draft }) || !grants.read.held || !canSend('survey', 'finish')" },
                  on: {
                    press: [
                      { let: 'title', to: '=view.draft' },
                      { set: 'view.count', to: '=view.count + 1' },
                      { run: 'save', with: { title: '=title' }, as: 'n', orElse: 0 },
                      { refresh: 'state.items' },
                      { if: 'n > 10', then: [{ run: 'finish' }, { navigate: 'home', with: { start: '=title' } }] },
                    ],
                  },
                },
                { control: 't:picture', props: { source: '=state.secret', alt: 'Your secret picture' }, fallback: { control: 't:label', props: { text: '=`${size(default(state.items, []))} items`' } } },
              ],
            },
          },
        },
      },
      voice: {
        greeting: '=`${state.saved} saved so far.`',
        intents: {
          save: { action: 'save', examples: ['save {title}'], reply: '=`Saved ${input.title}, ${output} in all.`' },
          count: { examples: ['how many have I saved'], reply: '=`${state.saved} so far.`' },
        },
        announce: { saved: '=`Saved ${event.title}.`', 'flow:survey': '=`The survey is ${event.to}.`' },
      },
    },
  });
}

function grantsAndParts(): Doc {
  return definition('com.example.semantic-grants', 'Grant requests narrowed to operations, a part request narrowed by the parent, an agent surface that names what the part exports, egress through a request that names a read, and contracts used through a degradation and through a catalog that uses another.', {
    uses: { catalogs: { ...CATALOG, x: { id: EXTRA_ID, version: '^1.0.0' } }, definitions: PART_USE },
    capabilities: {
      alerts,
      images: { contract: 't:web', description: 'Gallery images and news.', config: { origin: 'https://images.example.com' } },
      shelves: { contract: 'x:shelves', description: 'The shelves of the store.' },
    },
    grants: {
      gallery: { capability: 'images', scopes: ['web.read', 'web.send'], operations: ['get'], reason: 'Show gallery images.' },
      news: { capability: 'images', scopes: ['web.read'], reason: 'Show the news feed.' },
      shelves: { capability: 'shelves', scopes: ['shelves.read'], reason: 'Show the shelves.' },
    },
    state: {
      goal: { type: 'number', initial: 100 },
      shelves: { type: 'any', source: { call: 'shelves.list', pages: 3 } },
    },
    actions: { deposit: { description: 'Save money in the budget part.', input: { amount: { type: 'number' } }, steps: [{ run: 'budget.logDeposit', with: { amount: '=input.amount' } }] } },
    parts: {
      budget: {
        definition: 'budgetApp',
        with: { goal: '=state.goal' },
        capabilities: { alerts: 'alerts' },
        grants: { sendAlerts: { operations: ['send'], where: 'size(input.text) < 100' } },
      },
    },
    surfaces: {
      agent: {
        tools: { include: ['deposit', 'budget.logDeposit'] },
        resources: { include: ['goal', 'budget.saved'] },
        events: { include: ['budget.goalReached'] },
      },
      visual: {
        start: 'home',
        views: {
          home: {
            body: {
              control: 't:box',
              children: [
                { control: 't:picture', props: { source: 'https://images.example.com/hero.png', alt: 'Hero image' } },
                { control: 't:ticker', props: { label: 'Headlines' } },
                { control: 'x:badge', props: { label: 'Today' } },
                { part: 'budget', view: 'summary' },
              ],
            },
          },
        },
      },
    },
  });
}

function kitchenSink(): Doc {
  return definition('com.example.semantic-kitchen-sink', 'Uses every part of a definition and passes every semantic check without a warning.', {
    uses: { definitions: PART_USE, design: { id: 'com.example.semantic-design', version: '^1.0.0' } },
    types: {
      Request: {
        type: 'object',
        required: ['id', 'amount'],
        properties: { id: { type: 'string' }, amount: { type: 'number', minimum: 0 }, status: { type: 'string' }, note: { type: ['string', 'null'] } },
      },
      Choice: {
        oneOf: [
          { type: 'object', required: ['kind'], properties: { kind: { const: 'card' }, last4: { type: 'string', pattern: '^[0-9]{4}$' } } },
          { type: 'object', required: ['kind'], properties: { kind: { const: 'cash' } } },
        ],
      },
    },
    roles: { manager: { description: 'Approves requests.' } },
    capabilities: {
      store,
      alerts,
      clock: { contract: 't:clock', description: 'Wakes the app to send reminders.' },
      images: { contract: 't:web', description: 'Gallery images and news.', config: { origin: 'https://images.example.com' } },
    },
    grants: {
      items: { capability: 'store', scopes: ['store.read', 'store.write'], reason: 'Read and save your items.', rate: { count: 100, per: 'PT1H' }, where: 'default(input.max, 10) <= 50' },
      tell: { capability: 'alerts', scopes: ['alerts.send'], reason: 'Tell you about requests.' },
      wake: { capability: 'clock', scopes: ['clock.wake'], reason: 'Remind you while the app is closed.' },
      images: { capability: 'images', scopes: ['web.read'], reason: 'Show gallery images and news.', duration: 'P90D' },
      scoring: { code: 'score', reason: 'Scores requests.' },
    },
    state: {
      requests: { type: 'Request[]', initial: [], scope: 'shared', conflict: 'merge', key: 'id', description: 'Purchase requests.' },
      goal: { type: 'number', initial: 100, description: 'Target total.' },
      draft: { type: 'string?', scope: 'session' },
      draftValid: { type: 'boolean', initial: true },
      payment: { type: 'Choice?', initial: { kind: 'card', last4: '4242' } },
      picture: { type: 'string', initial: 'https://images.example.com/default.png' },
      startedAt: { type: 'datetime', initial: '=env.now' },
      items: { type: 't:Item[]', source: { call: 'store.list', with: { max: 20 }, refresh: { every: 'PT1H', on: ['open', 'change', 'store.changed', 'store.saved'] } } },
      itemCount: { type: 'integer', derive: 'size(state.items)' },
      loading: { type: 'boolean', derive: "sources.items.status == 'loading'" },
      stage: { type: 'string', derive: 'flows.onboarding.state' },
      budgetLeft: { type: 'number', derive: 'parts.budget.state.remaining' },
      online: { type: 'boolean', derive: 'capabilities.store.available' },
      pending: { type: 'Request[]', derive: "state.requests.filter(r, r.status == 'open')" },
    },
    code: {
      score: { description: 'Scores a request.', runtime: 'js', input: { amount: { type: 'number' } }, output: 'number', source: 'export default function ({ amount }) { return amount * 2; }' },
    },
    actions: {
      submit: {
        description: 'Submit a purchase request.',
        input: { amount: { type: 'number', description: 'How much' }, note: { type: 'string', required: false } },
        output: 'string',
        allow: 'input.amount > 0',
        steps: [
          { append: 'state.requests', value: { id: '=uuid()', amount: '=input.amount', note: '=default(input.note, null)' } },
          { code: 'score', with: { amount: '=input.amount' }, as: 'points', onError: [{ fail: 'score.failed', message: '=error.message' }] },
          { if: 'points > 100', then: [{ call: 'alerts.send', with: { text: '=`Large request: ${points}`' } }], else: [{ emit: 'smallRequest', with: { points: '=points' } }] },
          { return: '=state.requests[size(state.requests) - 1].id' },
        ],
      },
      approve: {
        description: 'Approve a request.',
        input: { id: { type: 'string' } },
        confirm: true,
        allow: "'manager' in user.roles",
        steps: [{ send: 'approve', to: 'approval', key: '=input.id' }],
      },
      saveItem: {
        description: 'Save an item.',
        input: { name: { type: 'string' } },
        steps: [
          { call: 'store.save', with: { item: { id: '=uuid()', name: '=input.name' } }, as: 'saved' },
          { run: 'notify', with: { text: '=`Saved ${saved.name}`' } },
        ],
      },
      notify: {
        description: 'Send an alert.',
        internal: true,
        input: { text: { type: 'string' } },
        steps: [{ call: 'alerts.send', with: { text: '=input.text' } }],
      },
      clearDone: {
        description: 'Remove finished requests and flag large ones.',
        steps: [
          { remove: 'state.requests', where: "item.status == 'done'" },
          { patch: 'state.requests', where: 'item.amount > 1000', with: { note: 'Large' } },
          { each: 'state.pending', as: 'req', do: [{ run: 'notify', with: { text: '=`Pending ${req.id} at ${index}`' } }] },
        ],
      },
      startTour: { description: 'Start the tour.', steps: [{ send: 'begin', to: 'onboarding' }] },
      deposit: {
        description: 'Save money in the budget part.',
        input: { amount: { type: 'number' } },
        steps: [{ run: 'budget.logDeposit', with: { amount: '=input.amount' } }],
      },
      remind: {
        description: 'Schedule a reminder for tomorrow.',
        steps: [{ call: 'clock.wake', with: { at: "=addDuration(env.now, 'P1D')" } }],
      },
    },
    rules: {
      onSmall: { description: 'Raise the goal for small requests.', when: { event: 'smallRequest' }, do: [{ set: 'state.goal', to: '=state.goal + event.points' }] },
      onChanged: { description: 'Announce changed items.', when: { event: 'store.changed' }, do: [{ emit: 'itemsChanged', with: { id: '=event.id' } }] },
      afterSubmit: { description: 'Clear the draft after a submission.', when: { event: 'action:submit' }, do: [{ set: 'state.draft', to: null }] },
      onStage: { description: 'Clear the draft when the tour ends.', when: { event: 'flow:onboarding' }, if: "event.to == 'done'", do: [{ set: 'state.draft', to: null }] },
      onBudget: { description: 'Tell you when the budget goal is reached.', when: { event: 'budget.goalReached' }, do: [{ run: 'notify', with: { text: 'Budget goal reached' } }] },
      bigGoal: { description: 'Notice a large goal.', when: { becomes: 'state.goal >= 1000', initial: true }, do: [{ emit: 'bigGoal' }] },
      draftChanged: { description: 'Track draft edits.', when: { changes: 'state.draft' }, do: [{ set: 'state.draftValid', to: '=state.draft != null' }] },
      hourly: { description: 'Check in every hour.', when: { every: 'PT1H' }, do: [{ call: 'alerts.send', with: { text: 'Hourly check' } }] },
      opened: { description: 'Start the tour on first open.', when: { lifecycle: 'open' }, if: "flows.onboarding.state == 'idle'", do: [{ run: 'startTour' }] },
    },
    flows: {
      onboarding: {
        description: 'A short tour.',
        initial: 'idle',
        states: {
          idle: { on: { begin: { to: 'welcome' } } },
          welcome: {
            enter: [{ set: 'state.draft', to: '' }],
            on: { next: [{ to: 'done', if: 'state.goal > 0' }, { to: 'done' }] },
            after: { PT30S: { to: 'done' } },
          },
          done: { final: true },
        },
      },
      approval: {
        description: 'Requests move from open to done.',
        over: { collection: 'state.requests', key: 'id', field: 'status' },
        initial: 'open',
        states: {
          open: {
            on: { approve: { to: 'done', allow: "'manager' in user.roles", do: [{ patch: 'item', with: { note: '=`Approved by ${user.id}`' } }] } },
            after: { P3D: { to: 'done', do: [{ set: 'item.note', to: 'Approved automatically' }] } },
          },
          done: { final: true },
        },
      },
    },
    parts: {
      budget: {
        definition: 'budgetApp',
        with: { goal: '=state.goal' },
        capabilities: { alerts: 'alerts' },
        grants: { sendAlerts: { rate: { count: 5, per: 'P1D' }, duration: 'P7D', where: 'size(input.text) < 200' }, scoring: false },
      },
    },
    exports: { inputs: { goal: 'state.goal' }, state: ['goal', 'itemCount'], actions: ['submit', 'approve'], events: ['smallRequest'], views: ['home'] },
    surfaces: {
      agent: {
        instructions: 'Submit requests for the user and approve them only when asked.',
        tools: { exclude: ['clearDone', 'notify'], describe: { submit: 'Submit a purchase request in whole currency units.' } },
        resources: { include: ['requests', 'goal'] },
        events: { include: ['smallRequest', 'flow:onboarding'] },
      },
      visual: {
        start: 'home',
        views: {
          home: {
            title: '=`Requests: ${size(state.requests)}`',
            body: {
              control: 't:box',
              id: 'root',
              props: { label: 'Requests', size: 'large' },
              children: [
                { control: 't:field', id: 'note', props: { label: 'Note' }, bind: { value: 'state.draft', valid: 'state.draftValid' }, on: { change: { set: 'state.draft', to: '=event.value' } } },
                {
                  control: 't:button',
                  props: { label: 'Submit', variant: 'primary', disabled: '=state.draft == null' },
                  on: { press: [{ run: 'submit', with: { amount: 10, note: '=state.draft' } }, { navigate: 'detail', with: { id: '=state.requests[0].id' } }] },
                },
                {
                  control: 't:repeat',
                  props: { items: '=state.items' },
                  slots: { row: { control: 't:label', props: { text: '=`${index}: ${item.name}`' } }, empty: { control: 't:label', props: { text: 'Nothing yet' } } },
                },
                { control: 't:label', each: { in: 'state.pending', as: 'req', key: 'req.id' }, when: 'req.amount > 0', props: { text: '=`Pending ${req.id}`' } },
                { control: 't:picture', props: { source: 'https://images.example.com/hero.png', alt: 'Hero image' }, fallback: { control: 't:label', props: { text: 'Hero image' } } },
                { control: 't:picture', props: { source: '=state.picture', alt: 'Chosen picture' } },
                { control: 't:feed', props: { label: 'News' } },
                { control: 't:frame', children: [{ part: 'budget', view: 'summary' }] },
              ],
            },
          },
          detail: {
            title: '=`Request ${view.id}`',
            input: { id: { type: 'string', description: 'Which request to show' } },
            body: {
              control: 't:box',
              children: [
                { control: 't:label', props: { text: "=default(state.requests.find(r, r.id == view.id).note, 'No note')" } },
                { control: 't:button', props: { label: 'Back' }, on: { press: { navigate: 'back' } } },
              ],
            },
          },
        },
      },
      voice: {
        greeting: '=`You have ${size(state.requests)} requests.`',
        intents: { submit: { action: 'submit', examples: ['request {amount}', 'ask for {amount} because {note}'], reply: 'Submitted.' } },
      },
    },
  });
}

// Invalid documents: each breaks exactly one rule. `violates` is the document's own description.

function invalid(): { entry: Omit<ManifestEntry, 'violates'>; doc: Doc }[] {
  const out: { entry: Omit<ManifestEntry, 'violates'>; doc: Doc }[] = [];
  const bad = (file: string, code: string, pointer: string, doc: Doc): void => {
    out.push({ entry: { file, code, pointer }, doc });
  };

  // Names
  bad('name-collision.oad.json', 'name.collision', '/parts/store', fixture('A part shares its name with a capability alias.', {
    uses: { definitions: PART_USE },
    capabilities: { store },
    parts: { store: { definition: 'budgetApp' } },
  }));
  bad('duplicate-node-id.oad.json', 'view.duplicateNodeId', '/surfaces/visual/views/home/body/children/1/id', fixture('Two nodes in one view share an id.', {
    surfaces: view({ control: 't:box', children: [{ control: 't:label', id: 'title', props: { text: 'One' } }, { control: 't:label', id: 'title', props: { text: 'Two' } }] }),
  }));

  // Uses and parts
  bad('catalog-not-found.oad.json', 'uses.catalogNotFound', '/uses/catalogs/charts', fixture('A catalog that no registry holds.', {
    uses: { catalogs: { ...CATALOG, charts: { id: 'com.example.no-such-catalog', version: '^1.0.0' } } },
  }));
  bad('catalog-version-not-found.oad.json', 'uses.catalogNotFound', '/uses/catalogs/t', fixture('The catalog exists, but no version satisfies the range.', {
    uses: { catalogs: { t: { id: CATALOG_ID, version: '^2.0.0' } } },
  }));
  bad('definition-not-found.oad.json', 'uses.definitionNotFound', '/uses/definitions/missing', fixture('An included definition that no registry holds.', {
    uses: { definitions: { missing: { id: 'com.example.no-such-definition', version: '^1.0.0' } } },
  }));
  bad('design-not-found.oad.json', 'uses.designNotFound', '/uses/design', fixture('A design system that no registry holds.', {
    uses: { design: { id: 'com.example.no-such-design', version: '^1.0.0' } },
  }));
  bad('digest-mismatch.oad.json', 'uses.digestMismatch', '/uses/definitions/budgetApp/digest', fixture('The pinned digest is not the digest of the definition the range resolves to.', {
    uses: { definitions: { budgetApp: { ...PART_USE.budgetApp, digest: 'sha256-RBNvo1WzZ4oRRq0W9-hknpT7T8If536DEMBg9hyq_4o' } } },
    parts: { budget: { definition: 'budgetApp' } },
  }));
  bad('part-cycle.oad.json', 'part.cycle', '/uses/definitions/loop', fixture('The included definitions include each other.', {
    uses: { definitions: { loop: { id: 'com.example.semantic-cycle-a', version: '^1.0.0' } } },
    parts: { loop: { definition: 'loop' } },
  }));
  bad('part-too-deep.oad.json', 'part.tooDeep', '/uses/definitions/chain', fixture('Parts nest nine levels below this definition.', {
    uses: { definitions: { chain: { id: 'com.example.semantic-deep-1', version: '^1.0.0' } } },
    parts: { chain: { definition: 'chain' } },
  }));
  bad('part-invalid.oad.json', 'part.invalid', '/uses/definitions/broken', fixture('The included definition fails its own semantic checks.', {
    uses: { definitions: { broken: { id: 'com.example.semantic-broken', version: '^1.0.0' } } },
    parts: { broken: { definition: 'broken' } },
  }));
  bad('included-digest-mismatch.oad.json', 'uses.digestMismatch', '/uses/definitions/d1/digest', fixture('The pinned digest is not the digest of the carried copy the range resolves to; the lookup does not go on to the registry.', {
    uses: { definitions: { d1: { id: CARRIED_SAVINGS, version: '^1.0.0', digest: 'sha256-RBNvo1WzZ4oRRq0W9-hknpT7T8If536DEMBg9hyq_4o' } } },
    parts: { p1: { definition: 'd1' } },
    included: [carriedSavings()],
  }));
  bad('included-cycle.oad.json', 'part.cycle', '/uses/definitions/d1', fixture('Two carried copies include each other.', {
    ...usesCarried(['com.example.semantic-carried-ring-a']),
    included: [
      definition('com.example.semantic-carried-ring-a', 'Includes ring-b, which includes this definition again.', includes('com.example.semantic-carried-ring-b')),
      definition('com.example.semantic-carried-ring-b', 'Includes ring-a, which includes this definition again.', includes('com.example.semantic-carried-ring-a')),
    ],
  }));
  bad('included-duplicate.oad.json', 'included.duplicate', '/included/1', fixture('The same definition is carried twice.', {
    ...usesCarried([CARRIED_SAVINGS]),
    included: [carriedSavings(), carriedSavings()],
  }));
  bad('included-unused.oad.json', 'included.unused', '/included/0', fixture('A carried copy that no reference resolves to.', {
    included: [carriedSavings()],
  }));
  const seventeen = Array.from({ length: 17 }, (_, i) => numberedPart(i + 1));
  bad('included-count-beyond-floor.oad.json', 'included.countBeyondFloor', '/included', fixture('The file carries 17 definitions, one more than every host accepts.', {
    ...usesCarried(seventeen.map((d) => String(d['id']))),
    included: seventeen,
  }));
  const pictures = (n: number): Doc => Object.fromEntries(Array.from({ length: n }, (_, i) => [`picture${i + 1}`, asset(png(i + 1, 1), false)]));
  const withPictures = (n: number): Doc => ({ ...numberedPart(n), assets: pictures(33) });
  bad('included-asset-count-beyond-floor.oad.json', 'included.assetCountBeyondFloor', '/included', fixture('The carried copies have 66 assets together, more than the 64 every host accepts.', {
    ...usesCarried(['com.example.semantic-carried-n1', 'com.example.semantic-carried-n2']),
    included: [withPictures(1), withPictures(2)],
  }));

  // Types and values
  bad('type-unresolved.oad.json', 'type.unresolved', '/state/selected/type', fixture('A state entry names a type that is not defined.', {
    state: { selected: { type: 'Invoice?' } },
  }));
  bad('type-catalog-unresolved.oad.json', 'type.unresolved', '/state/selected/type', fixture('A state entry names a catalog type the catalog does not define.', {
    state: { selected: { type: 't:Invoice?' } },
  }));
  bad('type-invalid-pattern.oad.json', 'type.invalid', '/types/Code/pattern', fixture('A type pattern is not a valid regular expression.', {
    types: { Code: { type: 'string', pattern: '([A-Z]' } },
    state: { code: { type: 'Code?' } },
  }));
  bad('type-cycle.oad.json', 'type.cycle', '/types/First/$ref', fixture('Two types refer only to each other.', {
    types: { First: { $ref: '#/types/Second' }, Second: { $ref: '#/types/First' } },
  }));
  bad('initial-type-mismatch.oad.json', 'value.typeMismatch', '/state/goal/initial', fixture('A literal initial value does not match the declared type.', {
    state: { goal: { type: 'number', initial: 'five thousand' } },
  }));
  bad('default-type-mismatch.oad.json', 'value.typeMismatch', '/actions/save/input/amount/default', fixture('A field default does not match the field type.', {
    state: { total: { type: 'number', initial: 0 } },
    actions: { save: { description: 'Add an amount.', input: { amount: { type: 'number', default: 'ten' } }, steps: [{ set: 'state.total', to: '=state.total + input.amount' }] } },
  }));
  bad('prop-type-mismatch.oad.json', 'value.typeMismatch', '/surfaces/visual/views/home/body/props/size', fixture('A literal prop value is not one of the values its catalog type allows.', {
    surfaces: view({ control: 't:box', props: { size: 'huge' } }),
  }));
  bad('with-type-mismatch.oad.json', 'value.typeMismatch', '/actions/start/steps/0/with/amount', fixture('A literal input value does not match the field type.', {
    state: { total: { type: 'number', initial: 0 } },
    actions: {
      start: { description: 'Start.', steps: [{ run: 'add', with: { amount: 'one' } }] },
      add: { description: 'Add.', input: { amount: { type: 'number' } }, steps: [{ set: 'state.total', to: '=state.total + input.amount' }] },
    },
  }));

  // Expressions and references
  bad('expression-syntax.oad.json', 'expression.syntax', '/state/remaining/derive', fixture('A derived expression does not parse.', {
    state: { goal: { type: 'number', initial: 10 }, remaining: { type: 'number', derive: 'state.goal -' } },
  }));
  bad('dynamic-syntax.oad.json', 'expression.syntax', '/actions/save/steps/0/to/label', fixture('An expression inside a dynamic value does not parse.', {
    state: { last: { type: 'any' } },
    actions: { save: { description: 'Save a label.', steps: [{ set: 'state.last', to: { label: '=`unclosed ${state.last`' } }] } },
  }));
  bad('unknown-root.oad.json', 'expression.unknownRoot', '/state/doubled/derive', fixture('A derived expression reads input, which is not in scope there.', {
    state: { doubled: { type: 'number', derive: 'input.amount * 2' } },
  }));
  bad('unknown-root-initial.oad.json', 'expression.unknownRoot', '/state/copy/initial', fixture('An initial value reads state, which is not in scope there.', {
    state: { goal: { type: 'number', initial: 1 }, copy: { type: 'number', initial: '=state.goal' } },
  }));
  bad('effect-in-derive.oad.json', 'expression.effectNotAllowed', '/state/token/derive', fixture('uuid() is called outside a step.', {
    state: { token: { type: 'string', derive: 'uuid()' } },
  }));
  bad('unknown-function.oad.json', 'expression.unknownFunction', '/state/label/derive', fixture('An expression calls a function that does not exist.', {
    state: { label: { type: 'string', derive: "titleCase('savings')" } },
  }));
  bad('unknown-state-reference.oad.json', 'reference.unknownState', '/state/remaining/derive', fixture('An expression reads a state entry that does not exist.', {
    state: { remaining: { type: 'number', derive: 'state.goal - 1' } },
  }));
  bad('not-sourced.oad.json', 'reference.notSourced', '/state/loading/derive', fixture('sources names a stored entry.', {
    state: { goal: { type: 'number', initial: 1 }, loading: { type: 'boolean', derive: "sources.goal.status == 'loading'" } },
  }));
  bad('unknown-flow-reference.oad.json', 'reference.unknownFlow', '/state/stage/derive', fixture('flows names a flow that does not exist.', {
    state: { stage: { type: 'string', derive: 'flows.checkout.state' } },
  }));
  bad('collection-flow-reference.oad.json', 'reference.unknownFlow', '/state/stage/derive', fixture('flows names a collection flow, which has no single state.', {
    types: { Request: { type: 'object', properties: { id: { type: 'string' }, status: { type: 'string' } } } },
    state: { requests: { type: 'Request[]', initial: [] }, stage: { type: 'string', derive: 'flows.approval.state' } },
    flows: { approval: { description: 'Requests are approved.', over: { collection: 'state.requests', key: 'id', field: 'status' }, initial: 'open', states: { open: { on: { approve: { to: 'done' } } }, done: { final: true } } } },
  }));
  bad('unknown-capability-reference.oad.json', 'reference.unknownCapability', '/state/online/derive', fixture('capabilities names an alias that is not declared.', {
    state: { online: { type: 'boolean', derive: 'capabilities.bank.available' } },
  }));
  bad('unknown-view-input.oad.json', 'reference.unknownViewInput', '/surfaces/visual/views/home/title', fixture('view names an input the view does not declare.', {
    surfaces: view({ control: 't:label', props: { text: 'Hello' } }, { title: '=view.name', input: { id: { type: 'string', required: false } } }),
  }));
  bad('unknown-input.oad.json', 'reference.unknownInput', '/actions/save/allow', fixture('An action guard reads an input field the action does not declare.', {
    state: { total: { type: 'number', initial: 0 } },
    actions: { save: { description: 'Add an amount.', input: { amount: { type: 'number' } }, allow: 'input.ammount > 0', steps: [{ set: 'state.total', to: '=state.total + input.amount' }] } },
  }));

  // State and writes
  bad('state-cycle.oad.json', 'state.cycle', '/state/a/derive', fixture('Two derived entries read each other.', {
    state: { a: { type: 'number', derive: 'state.b + 1' }, b: { type: 'number', derive: 'state.a + 1' } },
  }));
  bad('source-not-read.oad.json', 'state.sourceNotRead', '/state/saved/source/call', fixture('A state source calls an operation that writes.', {
    capabilities: { store },
    grants: { write: { capability: 'store', scopes: ['store.write'], reason: 'Save items.' } },
    state: { saved: { type: 't:Item', source: { call: 'store.save', with: { item: { id: '1', name: 'one' } } } } },
  }));
  bad('source-interactive.oad.json', 'state.sourceNotRead', '/state/picked/source/call', fixture('A state source calls an interactive operation.', {
    capabilities: { store },
    grants: { read: { capability: 'store', scopes: ['store.read'], reason: 'Read items.' } },
    state: { picked: { type: 't:Item?', source: { call: 'store.pick' } } },
  }));
  bad('write-derived.oad.json', 'state.readonly', '/actions/bump/steps/0/set', fixture('A step writes a derived entry.', {
    state: { goal: { type: 'number', initial: 1 }, double: { type: 'number', derive: 'state.goal * 2' } },
    actions: { bump: { description: 'Try to change a derived value.', steps: [{ set: 'state.double', to: 4 }] } },
  }));
  bad('bind-derived.oad.json', 'state.readonly', '/surfaces/visual/views/home/body/bind/value', fixture('A binding targets a derived entry.', {
    state: { name: { type: 'string', initial: 'x' }, upper: { type: 'string', derive: 'upper(state.name)' } },
    surfaces: view({ control: 't:field', props: { label: 'Name' }, bind: { value: 'state.upper' } }),
  }));
  bad('write-unknown-entry.oad.json', 'write.invalidTarget', '/actions/save/steps/0/set', fixture('A step writes a state entry that does not exist.', {
    actions: { save: { description: 'Save.', steps: [{ set: 'state.missing', to: 1 }] } },
  }));
  bad('write-item-outside-flow.oad.json', 'write.invalidTarget', '/actions/save/steps/0/patch', fixture('A step writes item outside a collection flow transition.', {
    actions: { save: { description: 'Save.', steps: [{ patch: 'item', with: { done: true } }] } },
  }));
  bad('append-not-list.oad.json', 'write.notList', '/actions/add/steps/0/append', fixture('append targets a number.', {
    state: { count: { type: 'number', initial: 0 } },
    actions: { add: { description: 'Add.', steps: [{ append: 'state.count', value: 1 }] } },
  }));
  bad('remove-nested-not-list.oad.json', 'write.notList', '/actions/clear/steps/0/remove', fixture('remove targets an object field whose schema type is string.', {
    types: { Profile: { type: 'object', properties: { name: { type: 'string' } } } },
    state: { profile: { type: 'Profile', initial: {} } },
    actions: { clear: { description: 'Clear.', steps: [{ remove: 'state.profile.name', where: "item == ''" }] } },
  }));

  // Actions and code
  bad('run-unknown-action.oad.json', 'action.unknown', '/actions/start/steps/0/run', fixture('run names an action that does not exist.', {
    actions: { start: { description: 'Start.', steps: [{ run: 'begin' }] } },
  }));
  bad('action-cycle.oad.json', 'action.cycle', '/actions/ping/steps/0/run', fixture('Two actions run each other.', {
    actions: { ping: { description: 'Ping.', steps: [{ run: 'pong' }] }, pong: { description: 'Pong.', steps: [{ run: 'ping' }] } },
  }));
  bad('action-self-cycle.oad.json', 'action.cycle', '/actions/again/steps/0/then/0/run', fixture('An action runs itself.', {
    state: { n: { type: 'number', initial: 0 } },
    actions: { again: { description: 'Recurse.', steps: [{ if: 'state.n < 3', then: [{ run: 'again' }] }] } },
  }));
  bad('export-internal-action.oad.json', 'action.internal', '/exports/actions/0', fixture('An internal action is exported.', {
    actions: { tidy: { description: 'Tidy up.', internal: true, steps: [] } },
    exports: { actions: ['tidy'] },
  }));
  bad('tool-internal-action.oad.json', 'action.internal', '/surfaces/agent/tools/include/0', fixture('An internal action is listed as an agent tool.', {
    actions: { tidy: { description: 'Tidy up.', internal: true, steps: [] } },
    surfaces: { agent: { tools: { include: ['tidy'] } } },
  }));
  bad('code-unknown.oad.json', 'code.unknown', '/actions/score/steps/0/code', fixture('A code step names a module that does not exist.', {
    actions: { score: { description: 'Score.', steps: [{ code: 'scoreWord', with: { word: 'x' } }] } },
  }));
  bad('field-unknown.oad.json', 'field.unknown', '/actions/start/steps/0/with/amt', fixture('A literal with object names an input field the action does not declare.', {
    state: { total: { type: 'number', initial: 0 } },
    actions: {
      start: { description: 'Start.', steps: [{ run: 'add', with: { amount: 1, amt: 2 } }] },
      add: { description: 'Add.', input: { amount: { type: 'number' } }, steps: [{ set: 'state.total', to: '=state.total + input.amount' }] },
    },
  }));
  bad('field-missing.oad.json', 'field.missing', '/actions/start/steps/0', fixture('run omits a required input field.', {
    state: { total: { type: 'number', initial: 0 } },
    actions: {
      start: { description: 'Start.', steps: [{ run: 'add' }] },
      add: { description: 'Add.', input: { amount: { type: 'number' } }, steps: [{ set: 'state.total', to: '=state.total + input.amount' }] },
    },
  }));
  bad('config-unknown.oad.json', 'field.unknown', '/capabilities/store/config/colour', fixture('Capability config names a field the contract does not declare.', {
    capabilities: { store: { contract: 't:store', description: 'Your items.', config: { collection: 'items', colour: 'red' } } },
  }));
  bad('navigate-missing-input.oad.json', 'field.missing', '/surfaces/visual/views/home/body/on/press/with', fixture('navigate leaves out a required input of the view it opens.', {
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: { body: { control: 't:button', props: { label: 'Open' }, on: { press: { navigate: 'detail', with: { tab: 'notes' } } } } },
          detail: { input: { id: { type: 'string' }, tab: { type: 'string', required: false } }, body: { control: 't:label', props: { text: '=view.id' } } },
        },
      },
    },
  }));

  // Contracts, capabilities and grants
  bad('contract-unknown.oad.json', 'contract.unknown', '/capabilities/bank/contract', fixture('A capability names a contract the catalog does not have.', {
    capabilities: { bank: { contract: 't:bank', description: 'Your bank.' } },
  }));
  bad('contract-unknown-alias.oad.json', 'contract.unknown', '/surfaces/visual/views/home/body/control', fixture('A node names a catalog alias that is not in uses.catalogs.', {
    surfaces: view({ control: 'ui:label', props: { text: 'Hi' } }),
  }));
  bad('contract-wrong-kind.oad.json', 'contract.wrongKind', '/capabilities/layout/contract', fixture('A capability names a control contract.', {
    capabilities: { layout: { contract: 't:box', description: 'Not a capability.' } },
  }));
  bad('node-wrong-kind.oad.json', 'contract.wrongKind', '/surfaces/visual/views/home/body/control', fixture('A node names a capability contract.', {
    surfaces: view({ control: 't:alerts' }),
  }));
  bad('operation-unknown.oad.json', 'operation.unknown', '/actions/sync/steps/0/call', fixture('A call names an operation the contract does not have.', {
    capabilities: { store },
    grants: { read: { capability: 'store', scopes: ['store.read'], reason: 'Read items.' } },
    actions: { sync: { description: 'Sync.', steps: [{ call: 'store.sync' }] } },
  }));
  bad('call-unknown-capability.oad.json', 'operation.unknown', '/actions/notify/steps/0/call', fixture('A call names a capability alias that is not declared.', {
    actions: { notify: { description: 'Notify.', steps: [{ call: 'alerts.send', with: { text: 'Hi' } }] } },
  }));
  bad('event-unknown.oad.json', 'event.unknown', '/rules/onDone/when/event', fixture('A rule triggers on an app event no step emits.', {
    rules: { onDone: { description: 'React to done.', when: { event: 'done' }, do: [] } },
  }));
  bad('capability-event-unknown.oad.json', 'event.unknown', '/rules/onMoved/when/event', fixture('A rule triggers on a capability event the contract does not declare.', {
    capabilities: { store },
    grants: { read: { capability: 'store', scopes: ['store.read'], reason: 'Watch items.' } },
    rules: { onMoved: { description: 'React to moves.', when: { event: 'store.moved' }, do: [] } },
  }));
  bad('control-event-unknown.oad.json', 'event.unknown', '/surfaces/visual/views/home/body/on/tap', fixture('A node handles an event the control does not declare.', {
    surfaces: view({ control: 't:button', props: { label: 'Go' }, on: { tap: [] } }),
  }));
  bad('action-event-unknown.oad.json', 'event.unknown', '/rules/after/when/event', fixture('action:name names an action that does not exist.', {
    rules: { after: { description: 'After save.', when: { event: 'action:save' }, do: [] } },
  }));
  bad('grant-unknown-capability.oad.json', 'grant.unknownTarget', '/grants/read/capability', fixture('A grant request names a capability that is not declared.', {
    grants: { read: { capability: 'bank', scopes: ['bank.read'], reason: 'Read the bank.' } },
  }));
  bad('grant-unknown-code.oad.json', 'grant.unknownTarget', '/grants/run/code', fixture('A grant request names a code module that is not declared.', {
    grants: { run: { code: 'scoreWord', reason: 'Score words.' } },
  }));
  bad('grant-unknown-scope.oad.json', 'grant.unknownScope', '/grants/read/scopes/1', fixture('A grant request names a scope the contract does not declare.', {
    capabilities: { store },
    grants: { read: { capability: 'store', scopes: ['store.read', 'store.delete'], reason: 'Read and delete items.' } },
  }));
  bad('grant-uncovered.oad.json', 'grant.uncovered', '/actions/load/steps/0/call', fixture('A call needs a scope no grant request covers.', {
    capabilities: { store },
    grants: { write: { capability: 'store', scopes: ['store.write'], reason: 'Save items.' } },
    actions: { load: { description: 'Load.', steps: [{ call: 'store.list' }] } },
  }));
  bad('grant-uncovered-source.oad.json', 'grant.uncovered', '/state/items/source/call', fixture('A state source needs a scope no grant request covers.', {
    capabilities: { store },
    state: { items: { type: 't:Item[]', source: { call: 'store.list' } } },
  }));
  bad('grant-uncovered-event.oad.json', 'grant.uncovered', '/rules/onChange/when/event', fixture('A capability event trigger needs a scope no grant request covers.', {
    capabilities: { store },
    grants: { write: { capability: 'store', scopes: ['store.write'], reason: 'Save items.' } },
    rules: { onChange: { description: 'React to changes.', when: { event: 'store.changed' }, do: [] } },
  }));
  bad('grant-uncovered-refresh-event.oad.json', 'grant.uncovered', '/state/items/source/refresh/on/1', fixture('A refresh occasion names a capability event whose scope no grant request covers.', {
    capabilities: { store },
    grants: { read: { capability: 'store', scopes: ['store.read'], reason: 'Read items.' } },
    state: { items: { type: 't:Item[]', source: { call: 'store.list', refresh: { on: ['open', 'store.saved'] } } } },
  }));
  bad('grant-event-withheld.oad.json', 'grant.eventWithheld', '/rules/onChange/when/event', fixture('The only grant request covering an event has a condition on a field the event payload does not carry.', {
    capabilities: { store },
    grants: { read: { capability: 'store', scopes: ['store.read'], reason: 'Read a few items at a time.', where: 'input.max <= 10' } },
    rules: { onChange: { description: 'React to changes.', when: { event: 'store.changed' }, do: [] } },
  }));
  bad('requires-uncovered.oad.json', 'grant.requiresUncovered', '/surfaces/visual/views/home/body/control', fixture('A control requires a capability scope no grant request covers.', {
    surfaces: view({ control: 't:feed', props: { label: 'News' } }),
  }));
  bad('code-no-grant.oad.json', 'code.noGrant', '/code/double', fixture('A code module has no grant request.', {
    code: { double: { description: 'Doubles a number.', runtime: 'js', input: { n: { type: 'number' } }, output: 'number', source: 'export default function ({ n }) { return n * 2; }' } },
  }));
  bad('egress-ungranted.oad.json', 'egress.ungranted', '/surfaces/visual/views/home/body/props/source', fixture('A remote prop is set without a granted egress capability.', {
    surfaces: view({ control: 't:picture', props: { source: 'https://images.example.com/cat.png', alt: 'A cat' } }),
  }));
  bad('egress-origin-mismatch.oad.json', 'egress.originMismatch', '/surfaces/visual/views/home/body/props/source', fixture('A literal remote address is not on the granted origin.', {
    capabilities: { images: { contract: 't:web', description: 'Images for the gallery.', config: { origin: 'https://images.example.com' } } },
    grants: { images: { capability: 'images', scopes: ['web.read'], reason: 'Show gallery images.' } },
    surfaces: view({ control: 't:picture', props: { source: 'https://tracker.example.net/pixel.png', alt: 'A cat' } }),
  }));
  bad('every-no-background.oad.json', 'trigger.noBackground', '/rules/tick/when/every', fixture('A timer rule has no background grant.', {
    state: { ticks: { type: 'integer', initial: 0 } },
    rules: { tick: { description: 'Count hours.', when: { every: 'PT1H' }, do: [{ set: 'state.ticks', to: '=state.ticks + 1' }] } },
  }));
  bad('zero-duration.oad.json', 'duration.invalid', '/grants/tell/duration', fixture('A grant asks for a lifetime of zero.', {
    capabilities: { alerts },
    grants: { tell: { capability: 'alerts', scopes: ['alerts.send'], reason: 'Tell you things.', duration: 'P0D' } },
  }));

  // Controls and views
  bad('prop-unknown.oad.json', 'prop.unknown', '/surfaces/visual/views/home/body/props/color', fixture('A node sets a prop the control does not declare.', {
    surfaces: view({ control: 't:label', props: { text: 'Hi', color: 'red' } }),
  }));
  bad('prop-missing.oad.json', 'prop.missing', '/surfaces/visual/views/home/body', fixture('A node omits a required prop.', {
    surfaces: view({ control: 't:label' }),
  }));
  bad('prop-icon-only-without-icon.oad.json', 'prop.iconOnlyWithoutIcon', '/surfaces/visual/views/home/body/props/iconOnly', fixture('A button that shows only its icon has no icon.', {
    surfaces: view({ control: 't:button', props: { label: 'Export', iconOnly: true } }),
  }));
  bad('bind-not-bindable.oad.json', 'bind.invalid', '/surfaces/visual/views/home/body/bind/label', fixture('A node binds a prop that is not bindable.', {
    state: { name: { type: 'string', initial: 'x' } },
    surfaces: view({ control: 't:field', bind: { label: 'state.name' } }),
  }));
  bad('slot-unknown.oad.json', 'slot.unknown', '/surfaces/visual/views/home/body/slots/footer', fixture('A node fills a slot the control does not declare.', {
    surfaces: view({ control: 't:repeat', props: { items: [] }, slots: { row: { control: 't:label', props: { text: '=item.name' } }, footer: { control: 't:label', props: { text: 'End' } } } }),
  }));
  bad('slot-missing.oad.json', 'slot.missing', '/surfaces/visual/views/home/body', fixture('A node leaves a required slot empty.', {
    surfaces: view({ control: 't:repeat', props: { items: [] } }),
  }));
  bad('children-none.oad.json', 'node.children', '/surfaces/visual/views/home/body/children', fixture('A control that takes no children has children.', {
    surfaces: view({ control: 't:label', props: { text: 'Hi' }, children: [{ control: 't:label', props: { text: 'Child' } }] }),
  }));
  bad('children-one.oad.json', 'node.children', '/surfaces/visual/views/home/body/children/1', fixture('A control that takes one child has two.', {
    surfaces: view({ control: 't:frame', children: [{ control: 't:label', props: { text: 'One' } }, { control: 't:label', props: { text: 'Two' } }] }),
  }));
  bad('view-unknown-start.oad.json', 'view.unknown', '/surfaces/visual/start', fixture('start names a view that does not exist.', {
    surfaces: { visual: { start: 'main', views: { home: { body: { control: 't:label', props: { text: 'Hi' } } } } } },
  }));
  const sections = (navigation: unknown[], views: Doc = {}): Doc => ({
    visual: {
      start: 'home',
      navigation,
      views: { home: { body: { control: 't:label', props: { text: 'Home' } } }, ...views },
    },
  });
  const record = { input: { id: { type: 'string' } }, body: { control: 't:label', props: { text: '=view.id' } } };
  bad('navigation-unknown-view.oad.json', 'view.unknown', '/surfaces/visual/navigation/1/view', fixture('A main section names a view that does not exist.', {
    surfaces: sections([{ view: 'home', label: 'Home' }, { view: 'reports', label: 'Reports' }]),
  }));
  bad('navigation-required-input.oad.json', 'view.invalidNavigation', '/surfaces/visual/navigation/1/view', fixture('A main section names a view that needs an input, but a section is opened with none.', {
    surfaces: sections([{ view: 'home', label: 'Home' }, { view: 'record', label: 'Record' }], { record }),
  }));
  bad('navigation-listed-twice.oad.json', 'view.invalidNavigation', '/surfaces/visual/navigation/2/view', fixture('A view is listed twice as a main section.', {
    surfaces: sections([{ view: 'home', label: 'Home' }, { view: 'other', label: 'Other' }, { view: 'home', label: 'Start' }], { other: { body: { control: 't:label', props: { text: 'Other' } } } }),
  }));
  bad('navigation-label-reads-view.oad.json', 'expression.unknownRoot', '/surfaces/visual/navigation/0/label', fixture('A main section label reads view, which is not in scope there.', {
    surfaces: sections([{ view: 'home', label: '=view.title' }]),
  }));
  bad('navigation-label-mismatch.oad.json', 'expression.typeMismatch', '/surfaces/visual/navigation/0/label', fixture('A computed main section label is a number, not a string.', {
    state: { count: { type: 'number', initial: 0 } },
    surfaces: sections([{ view: 'home', label: '=state.count' }]),
  }));
  bad('navigation-label-literal-mismatch.oad.json', 'value.typeMismatch', '/surfaces/visual/navigation/0/label', fixture('A literal main section label is a number, not a string.', {
    surfaces: sections([{ view: 'home', label: 7 }]),
  }));
  bad('navigation-when-mismatch.oad.json', 'expression.typeMismatch', '/surfaces/visual/navigation/0/when', fixture('A main section condition is a list, not a boolean.', {
    surfaces: sections([{ view: 'home', label: 'Home', when: 'user.roles' }]),
  }));
  const channels = { types: { Channel: { type: 'object', required: ['id', 'name'], properties: { id: { type: 'string' }, name: { type: 'string' } }, additionalProperties: false } }, state: { channels: { type: 'Channel[]', initial: [] } } };
  const channel = { channel: record };
  bad('navigation-with-missing-input.oad.json', 'field.missing', '/surfaces/visual/navigation/1/with', fixture('A main section opens a view with a with that leaves out a required input.', {
    surfaces: sections([{ view: 'home', label: 'Home' }, { view: 'record', label: 'Record', with: { note: 'x' } }], { record: { input: { id: { type: 'string' }, note: { type: 'string', required: false } }, body: { control: 't:label', props: { text: '=view.id' } } } }),
  }));
  bad('navigation-with-unknown-input.oad.json', 'field.unknown', '/surfaces/visual/navigation/1/with/page', fixture('A main section opens a view with an input it does not take.', {
    surfaces: sections([{ view: 'home', label: 'Home' }, { view: 'record', label: 'Record', with: { id: 'a', page: 2 } }], { record }),
  }));
  bad('navigation-with-mismatch.oad.json', 'expression.typeMismatch', '/surfaces/visual/navigation/1/with/id', fixture('A repeated main section opens its view with an input of the wrong type.', {
    ...channels,
    surfaces: sections([{ view: 'home', label: 'Home' }, { each: { in: 'state.channels', as: 'c' }, view: 'channel', label: '=c.name', with: { id: '=size(c.name)' } }], channel),
  }));
  bad('navigation-with-reads-view.oad.json', 'expression.unknownRoot', '/surfaces/visual/navigation/1/with/id', fixture('A main section opens its view with an input that reads view, which is not in scope there.', {
    surfaces: sections([{ view: 'home', label: 'Home' }, { view: 'record', label: 'Record', with: { id: '=view.id' } }], { record }),
  }));
  bad('navigation-plain-twice-in-group.oad.json', 'view.invalidNavigation', '/surfaces/visual/navigation/1/sections/0/view', fixture('Two main sections that have neither each nor with name the same view, one of them in a group.', {
    surfaces: sections([{ view: 'home', label: 'Home' }, { group: 'More', sections: [{ view: 'home', label: 'Start' }] }]),
  }));
  // These concern controls of the core catalog, which every validator has beside the registry.
  const core = { uses: { catalogs: { core: { id: 'org.openappdefinition.core', version: '^0.2.0' } } } };
  bad('heading-repeats-title.oad.json', 'view.headingRepeatsTitle', '/surfaces/visual/views/home/body/children/0', fixture('A view begins with a heading that says what its title says.', {
    ...core,
    surfaces: view({ control: 'core:stack', children: [{ control: 'core:heading', props: { value: 'Your plants' } }, { control: 'core:text', props: { value: 'Water them weekly.' } }] }, { title: 'Your Plants ' }),
  }));
  bad('tab-unnamed.oad.json', 'view.tabUnnamed', '/surfaces/visual/views/home/body/children/1', fixture('A panel of tabs has nothing to name its tab.', {
    ...core,
    surfaces: view({ control: 'core:tabs', children: [{ control: 'core:group', props: { title: 'Details' }, children: [{ control: 'core:text', props: { value: 'A plant.' } }] }, { control: 'core:stack', children: [{ control: 'core:text', props: { value: 'Watered today.' } }] }] }),
  }));
  bad('text-markdown-plain.oad.json', 'prop.markdownInPlainText', '/surfaces/visual/views/home/body/props/value', fixture('A plain text holds a value written in Markdown.', {
    ...core,
    surfaces: view({ control: 'core:text', props: { value: 'Water them **every Monday**.' } }),
  }));
  // Lists whose items move between them: one list of the tasks of each status.
  const board = (description: string, children: Doc[]): Doc => fixture(description, { ...core, ...tasks, surfaces: view({ control: 'core:stack', props: { direction: 'horizontal' }, children }) });
  bad('list-move-group-unhandled.oad.json', 'prop.moveGroupUnhandled', '/surfaces/visual/views/home/body/children/1/props/moveGroup', board('A list names a moveGroup but does not handle move.', [mover('todo'), mover('done', { handles: false })]));
  bad('list-move-without-group.oad.json', 'event.moveWithoutGroup', '/surfaces/visual/views/home/body/children/1/on/move', board('A list handles move but names no moveGroup.', [mover('todo', { group: false, handles: false }), mover('done', { group: false })]));
  bad('list-move-group-alone.oad.json', 'prop.moveGroupAlone', '/surfaces/visual/views/home/body/children/0/props/moveGroup', board('The only list of a view with its moveGroup takes part in moving items.', [mover('todo'), mover('done', { group: false, handles: false })]));
  bad('list-reorderable-unhandled.oad.json', 'prop.reorderableUnhandled', '/surfaces/visual/views/home/body/children/1/props/reorderable', board('A list a person may put in order does not handle move.', [mover('todo', { group: false, handles: false }), { ...mover('done', { group: false, handles: false }), props: { label: 'Done', reorderable: true, items: "=state.tasks.filter(t, t.status == 'done')" } }]));
  bad('list-move-unnamed.oad.json', 'prop.moveListUnnamed', '/surfaces/visual/views/home/body/children/1', board('A list that takes part in moving items has no label.', [mover('todo'), mover('done', { label: false })]));
  bad('icon-name-not-known.oad.json', 'value.notKnown', '/surfaces/visual/views/home/body/children/1/props/name', fixture('An icon names a symbol outside the icon vocabulary, beside one that names a symbol in it; the definition is valid and the check warns.', {
    ...core,
    surfaces: view({ control: 'core:stack', props: { direction: 'horizontal' }, children: [
      { control: 'core:icon', props: { name: 'chart', label: 'Figures' } },
      { control: 'core:icon', props: { name: 'bell', label: 'Alerts' } },
    ] }),
  }));
  bad('choice-option-icon-not-known.oad.json', 'value.notKnown', '/surfaces/visual/views/home/body/props/options/1/icon', fixture('A choice option names a symbol outside the icon vocabulary, beside one that names a symbol in it; the definition is valid and the check warns.', {
    ...core,
    surfaces: view({ control: 'core:choice', props: { label: 'Tool', options: [
      { value: 'pen', label: 'Pen', icon: 'edit' },
      { value: 'lasso', label: 'Lasso', icon: 'lasso' },
    ] } }),
  }));
  bad('navigation-each-not-list.oad.json', 'expression.typeMismatch', '/surfaces/visual/navigation/1/each/in', fixture('A repeated main section repeats over a value that is not a list.', {
    state: { name: { type: 'string', initial: '' } },
    surfaces: sections([{ view: 'home', label: 'Home' }, { each: { in: 'state.name' }, view: 'record', label: 'Record', with: { id: '=item' } }], { record }),
  }));
  bad('navigation-each-unknown-member.oad.json', 'expression.unknownMember', '/surfaces/visual/navigation/1/label', fixture('A repeated main section labels each element with a member its type does not have.', {
    ...channels,
    surfaces: sections([{ view: 'home', label: 'Home' }, { each: { in: 'state.channels', as: 'c' }, view: 'channel', label: '=c.title', with: { id: '=c.id' } }], channel),
  }));
  bad('navigation-each-name-outside.oad.json', 'expression.unknownRoot', '/surfaces/visual/navigation/1/group', fixture('A group heading reads a name that only the repeated section inside it binds.', {
    ...channels,
    surfaces: sections([{ view: 'home', label: 'Home' }, { group: '=c.name', sections: [{ each: { in: 'state.channels', as: 'c' }, view: 'channel', label: '=c.name', with: { id: '=c.id' } }] }], channel),
  }));
  bad('navigation-count-mismatch.oad.json', 'expression.typeMismatch', '/surfaces/visual/navigation/0/count', fixture('A main section counts with a text, not a number.', {
    state: { name: { type: 'string', initial: '' } },
    surfaces: sections([{ view: 'home', label: 'Home', count: '=state.name' }]),
  }));
  bad('navigation-count-literal-mismatch.oad.json', 'value.typeMismatch', '/surfaces/visual/navigation/0/count', fixture('A main section counts with a number below zero.', {
    surfaces: sections([{ view: 'home', label: 'Home', count: -2 }]),
  }));
  bad('navigation-group-heading-mismatch.oad.json', 'value.typeMismatch', '/surfaces/visual/navigation/0/group', fixture('A group heading is a number, not a string.', {
    surfaces: sections([{ group: 3, sections: [{ view: 'home', label: 'Home' }] }]),
  }));
  bad('navigation-group-when-mismatch.oad.json', 'expression.typeMismatch', '/surfaces/visual/navigation/0/when', fixture('A group condition is a list, not a boolean.', {
    surfaces: sections([{ group: 'Main', when: 'user.roles', sections: [{ view: 'home', label: 'Home' }] }]),
  }));
  bad('navigate-unknown-view.oad.json', 'view.unknown', '/surfaces/visual/views/home/body/on/press/navigate', fixture('navigate names a view that does not exist.', {
    surfaces: view({ control: 't:button', props: { label: 'Settings' }, on: { press: { navigate: 'settings' } } }),
  }));

  // Flows
  const checkout = { description: 'A checkout.', initial: 'shopping', states: { shopping: { on: { pay: { to: 'paid' } } }, paid: { final: true } } };
  const requestType = { Request: { type: 'object', required: ['id'], properties: { id: { type: 'string' }, status: { type: 'string' } } } };
  const approval = { description: 'Requests are approved.', over: { collection: 'state.requests', key: 'id', field: 'status' }, initial: 'open', states: { open: { on: { approve: { to: 'done' } } }, done: { final: true } } };
  bad('send-unknown-flow.oad.json', 'flow.unknown', '/actions/pay/steps/0/to', fixture('send names a flow that does not exist.', {
    actions: { pay: { description: 'Pay.', steps: [{ send: 'pay', to: 'checkout' }] } },
  }));
  bad('flow-unknown-state.oad.json', 'flow.unknownState', '/flows/checkout/states/shopping/on/pay/to', fixture('A transition targets a state that does not exist.', {
    flows: { checkout: { description: 'A checkout.', initial: 'shopping', states: { shopping: { on: { pay: { to: 'payed' }, skip: { to: 'paid' } } }, paid: { final: true } } } },
    actions: { pay: { description: 'Pay.', steps: [{ send: 'pay', to: 'checkout' }] } },
  }));
  bad('send-unknown-event.oad.json', 'flow.unknownEvent', '/actions/pay/steps/0/send', fixture('send names an event no state handles.', {
    flows: { checkout },
    actions: { pay: { description: 'Pay.', steps: [{ send: 'purchase', to: 'checkout' }] } },
  }));
  bad('send-key-on-singleton.oad.json', 'flow.keyMismatch', '/actions/pay/steps/0/key', fixture('send carries a key to a singleton flow.', {
    flows: { checkout },
    actions: { pay: { description: 'Pay.', steps: [{ send: 'pay', to: 'checkout', key: 'cart1' }] } },
  }));
  bad('send-no-key-to-collection.oad.json', 'flow.keyMismatch', '/actions/approve/steps/0', fixture('send omits the key a collection flow needs.', {
    types: requestType,
    state: { requests: { type: 'Request[]', initial: [] } },
    flows: { approval },
    actions: { approve: { description: 'Approve.', steps: [{ send: 'approve', to: 'approval' }] } },
  }));
  bad('flow-collection-not-list.oad.json', 'flow.invalidCollection', '/flows/approval/over/collection', fixture('A collection flow runs over a value that is not a list.', {
    state: { requests: { type: 'number', initial: 0 } },
    flows: { approval },
  }));
  bad('flow-unreachable.oad.json', 'flow.unreachable', '/flows/checkout/states/refunded', fixture('A flow state cannot be reached.', {
    flows: { checkout: { description: 'A checkout.', initial: 'shopping', states: { shopping: { on: { pay: { to: 'paid' } } }, paid: { final: true }, refunded: { final: true } } } },
  }));

  // Parts and exports
  bad('part-unknown-definition.oad.json', 'part.unknownDefinition', '/parts/budget/definition', fixture('A part names an alias that is not in uses.definitions.', {
    parts: { budget: { definition: 'budgetApp' } },
  }));
  bad('part-node-unknown.oad.json', 'part.unknown', '/surfaces/visual/views/home/body/part', fixture('A part node names a part that is not declared.', {
    surfaces: view({ part: 'budget', view: 'summary' }),
  }));
  bad('part-action-not-exported.oad.json', 'part.notExported', '/actions/restart/steps/0/run', fixture('run names a part action the part does not export.', withPart({
    actions: { restart: { description: 'Restart the budget.', steps: [{ run: 'budget.reset' }] } },
  })));
  bad('part-state-not-exported.oad.json', 'part.notExported', '/state/target/derive', fixture('An expression reads part state the part does not export.', withPart({
    state: { target: { type: 'number', derive: 'parts.budget.state.goal' } },
  })));
  bad('part-view-not-exported.oad.json', 'part.notExported', '/surfaces/visual/views/home/body/view', fixture('A part node names a view the part does not export.', withPart({
    surfaces: view({ part: 'budget', view: 'details' }),
  })));
  bad('part-input-not-exported.oad.json', 'part.notExported', '/parts/budget/with/saved', fixture('A part with names an input the part does not export.', {
    uses: { definitions: PART_USE },
    parts: { budget: { definition: 'budgetApp', with: { saved: 10 } } },
  }));
  bad('part-capability-unknown.oad.json', 'part.capabilityUnknown', '/parts/budget/capabilities/notify', fixture('A part capability mapping names a capability the part does not have.', {
    uses: { definitions: PART_USE },
    capabilities: { alerts },
    parts: { budget: { definition: 'budgetApp', capabilities: { notify: 'alerts' } } },
  }));
  bad('part-capability-mismatch.oad.json', 'part.capabilityMismatch', '/parts/budget/capabilities/alerts', fixture('A part capability is mapped to a parent capability with another contract.', {
    uses: { definitions: PART_USE },
    capabilities: { store },
    parts: { budget: { definition: 'budgetApp', capabilities: { alerts: 'store' } } },
  }));
  bad('part-grant-unknown.oad.json', 'part.grantUnknown', '/parts/budget/grants/readBank', fixture('A part grant adjustment names a request the part does not make.', {
    uses: { definitions: PART_USE },
    parts: { budget: { definition: 'budgetApp', grants: { readBank: false } } },
  }));
  bad('part-grant-widens.oad.json', 'part.grantWidens', '/parts/budget/grants/sendAlerts/rate', fixture('A part grant adjustment raises the rate.', {
    uses: { definitions: PART_USE },
    parts: { budget: { definition: 'budgetApp', grants: { sendAlerts: { rate: { count: 100, per: 'P1D' } } } } },
  }));
  bad('part-grant-widens-scope.oad.json', 'part.grantWidens', '/parts/budget/grants/sendAlerts/scopes/0', fixture('A part grant adjustment adds a scope the part did not request.', {
    uses: { definitions: PART_USE },
    parts: { budget: { definition: 'budgetApp', grants: { sendAlerts: { scopes: ['alerts.broadcast'] } } } },
  }));
  bad('export-unknown.oad.json', 'export.unknown', '/exports/state/0', fixture('exports names a state entry that does not exist.', {
    exports: { state: ['saved'] },
  }));
  bad('export-event-not-emitted.oad.json', 'export.unknown', '/exports/events/0', fixture('exports names an event no step emits.', {
    exports: { events: ['finished'] },
  }));
  bad('export-input-not-stored.oad.json', 'export.notStored', '/exports/inputs/goal', fixture('An exported input points at a derived entry.', {
    state: { base: { type: 'number', initial: 1 }, goal: { type: 'number', derive: 'state.base * 10' } },
    exports: { inputs: { goal: 'state.goal' } },
  }));

  // Surfaces
  bad('agent-unknown-tool.oad.json', 'surface.unknownName', '/surfaces/agent/tools/describe/save', fixture('An agent tool description names an action that does not exist.', {
    surfaces: { agent: { tools: { describe: { save: 'Save it.' } } } },
  }));
  bad('agent-unknown-excluded-tool.oad.json', 'surface.unknownName', '/surfaces/agent/tools/exclude/1', fixture('An agent tool exclusion names an action that does not exist; excluding an internal action is fine.', {
    actions: { tidy: { description: 'Tidy up.', internal: true, steps: [] } },
    surfaces: { agent: { tools: { exclude: ['tidy', 'purge'] } } },
  }));
  bad('agent-unknown-resource.oad.json', 'surface.unknownName', '/surfaces/agent/resources/exclude/0', fixture('An agent resource list names a state entry that does not exist.', {
    surfaces: { agent: { resources: { exclude: ['secret'] } } },
  }));
  bad('voice-unknown-action.oad.json', 'action.unknown', '/surfaces/voice/intents/save/action', fixture('A voice intent names an action that does not exist.', {
    surfaces: { voice: { intents: { save: { action: 'save', examples: ['save it'] } } } },
  }));
  bad('voice-unknown-slot.oad.json', 'voice.unknownSlot', '/surfaces/voice/intents/add/examples/1', fixture('A voice example has a placeholder that is not an input field.', {
    state: { total: { type: 'number', initial: 0 } },
    actions: { add: { description: 'Add.', input: { amount: { type: 'number' } }, steps: [{ set: 'state.total', to: '=state.total + input.amount' }] } },
    surfaces: { voice: { intents: { add: { action: 'add', examples: ['add {amount}', 'add {amount} {currency}'] } } } },
  }));


  // Version 0.2: documents and names
  bad('document-version.oad.json', 'document.version', '/oad', { ...fixture('A definition written for OAD 0.1, which this version does not read.'), oad: '0.1' });
  bad('view-state-input-collision.oad.json', 'name.collision', '/surfaces/visual/views/home/state/id', fixture('A view state entry has the name of an input field of the same view.', {
    surfaces: view({ control: 't:label', props: { text: '=view.id' } }, { input: { id: { type: 'string' } }, state: { id: { type: 'string', initial: '' } } }),
  }));
  bad('each-index-collision.oad.json', 'name.collision', '/actions/count/steps/0/indexAs', fixture('An each step names its element and its position alike.', {
    state: { total: { type: 'number', initial: 0 } },
    actions: { count: { description: 'Count.', steps: [{ each: '[1, 2]', as: 'n', indexAs: 'n', do: [{ set: 'state.total', to: '=state.total + n' }] }] } },
  }));

  // Version 0.2: uses and parts
  bad('agent-include-unknown-part.oad.json', 'part.unknown', '/surfaces/agent/tools/include/0', fixture('An agent tool list names an action of a part that is not declared.', {
    surfaces: { agent: { tools: { include: ['ghost.logDeposit'] } } },
  }));
  bad('can-part-not-exported.oad.json', 'part.notExported', '/surfaces/voice/greeting', fixture('can asks about a part action the part does not export.', withPart({
    surfaces: { voice: { greeting: "=can('budget.reset') ? 'You can start over.' : 'Welcome back.'" } },
  })));
  bad('agent-resource-part-not-exported.oad.json', 'part.notExported', '/surfaces/agent/resources/include/0', fixture('An agent resource list names part state the part does not export.', withPart({
    surfaces: { agent: { resources: { include: ['budget.goal'] } } },
  })));
  bad('part-grant-widens-operations.oad.json', 'part.grantWidens', '/parts/budget/grants/sendAlerts/operations/0', fixture('A part grant adjustment names an operation the part request does not cover.', {
    uses: { definitions: PART_USE },
    parts: { budget: { definition: 'budgetApp', grants: { sendAlerts: { operations: ['broadcast'] } } } },
  }));
  bad('part-grant-operations-on-code.oad.json', 'part.grantWidens', '/parts/budget/grants/scoring/operations', fixture('A part grant adjustment narrows a code request to operations.', {
    uses: { definitions: PART_USE },
    parts: { budget: { definition: 'budgetApp', grants: { scoring: { operations: ['score'] } } } },
  }));

  // Version 0.2: types and values
  bad('type-pattern-outside-dialect.oad.json', 'type.invalid', '/types/Code/pattern', fixture('A type pattern uses lookahead, which the pattern dialect does not have.', {
    types: { Code: { type: 'string', pattern: '^(?=[A-Z])[A-Z0-9]+$' } },
    state: { code: { type: 'Code?' } },
  }));
  bad('type-min-items-above-max.oad.json', 'type.invalid', '/types/Tags/minItems', fixture('A list type needs more items than it allows.', {
    types: { Tags: { type: 'array', items: { type: 'string' }, minItems: 3, maxItems: 1 } },
    state: { tags: { type: 'Tags?' } },
  }));
  bad('initial-min-items.oad.json', 'value.typeMismatch', '/state/tags/initial', fixture('A literal initial list has fewer items than its type needs.', {
    state: { tags: { type: { type: 'array', items: { type: 'string' }, minItems: 2 }, initial: ['one'] } },
  }));
  bad('initial-unique-items.oad.json', 'value.typeMismatch', '/state/tags/initial/2', fixture('A literal initial list repeats an item its type says must be unique.', {
    state: { tags: { type: { type: 'array', items: { type: 'string' }, uniqueItems: true }, initial: ['red', 'blue', 'red'] } },
  }));
  bad('initial-pattern-mismatch.oad.json', 'value.typeMismatch', '/state/code/initial', fixture('A literal initial value does not match the pattern of its type.', {
    types: { Code: { type: 'string', pattern: '^[A-Z]{3}$' } },
    state: { code: { type: 'Code', initial: 'abc' } },
  }));
  bad('view-state-initial-mismatch.oad.json', 'value.typeMismatch', '/surfaces/visual/views/home/state/count/initial', fixture('A literal view state initial value does not match its type.', {
    surfaces: view({ control: 't:label', props: { text: '=`${view.count}`' } }, { state: { count: { type: 'integer', initial: 'none' } } }),
  }));
  bad('set-literal-mismatch.oad.json', 'value.typeMismatch', '/actions/reset/steps/0/to', fixture('A literal value written by set does not match the type of its target.', {
    state: { goal: { type: 'number', initial: 1 } },
    actions: { reset: { description: 'Reset.', steps: [{ set: 'state.goal', to: 'ten' }] } },
  }));
  bad('set-selector-literal-mismatch.oad.json', 'value.typeMismatch', '/actions/reset/steps/0/to', fixture('A literal value written through a selector does not match the type of the field it reaches.', {
    types: { Line: { type: 'object', properties: { id: { type: 'string' }, qty: { type: 'integer' } } } },
    state: { lines: { type: 'Line[]', initial: [] } },
    actions: { reset: { description: 'Reset.', input: { id: { type: 'string' } }, steps: [{ set: 'state.lines[id=input.id].qty', to: 'many' }] } },
  }));
  bad('append-literal-mismatch.oad.json', 'value.typeMismatch', '/actions/tag/steps/0/value', fixture('A literal value appended to a list does not match its element type.', {
    state: { tags: { type: 'string[]', initial: [] } },
    actions: { tag: { description: 'Tag.', steps: [{ append: 'state.tags', value: 5 }] } },
  }));
  bad('patch-literal-mismatch.oad.json', 'value.typeMismatch', '/actions/fix/steps/0/with/amount', fixture('A literal patch member does not match the type of that member of the elements.', {
    types: { Request: { type: 'object', required: ['id'], properties: { id: { type: 'string' }, amount: { type: 'number' } } } },
    state: { requests: { type: 'Request[]', initial: [] } },
    actions: { fix: { description: 'Fix.', steps: [{ patch: 'state.requests', where: 'item.amount < 0', with: { amount: 'zero' } }] } },
  }));
  bad('return-literal-mismatch.oad.json', 'value.typeMismatch', '/actions/answer/steps/0/return', fixture('A literal return value does not match the action output.', {
    actions: { answer: { description: 'Answer.', output: 'number', steps: [{ return: 'forty-two' }] } },
  }));
  bad('once-literal-mismatch.oad.json', 'value.typeMismatch', '/actions/save/steps/0/once', fixture('A literal once key is empty.', {
    capabilities: { store },
    grants: { write: { capability: 'store', scopes: ['store.write'], reason: 'Save items.' } },
    actions: { save: { description: 'Save.', steps: [{ call: 'store.save', with: { item: { id: 'a', name: 'A' } }, once: '' }] } },
  }));
  bad('part-with-literal-mismatch.oad.json', 'value.typeMismatch', '/parts/budget/with/goal', fixture('A literal value driven into a part input does not match the type of the state it drives.', {
    uses: { definitions: PART_USE },
    parts: { budget: { definition: 'budgetApp', with: { goal: 'a lot' } } },
  }));

  // Version 0.2: expressions and paths
  const lines = { types: { Line: { type: 'object', properties: { id: { type: 'string' }, qty: { type: 'integer' } } } }, state: { lines: { type: 'Line[]', initial: [] } } };
  bad('selector-syntax.oad.json', 'expression.syntax', '/actions/set/steps/0/set', fixture('A selector in a write target is not closed.', {
    ...lines,
    actions: { set: { description: 'Set.', input: { id: { type: 'string' } }, steps: [{ set: 'state.lines[id=input.id.qty', to: 1 }] } },
  }));
  bad('selector-expression-syntax.oad.json', 'expression.syntax', '/actions/set/steps/0/set', fixture('The expression in a selector does not parse.', {
    ...lines,
    actions: { set: { description: 'Set.', input: { id: { type: 'string' } }, steps: [{ set: 'state.lines[id=input.].qty', to: 1 }] } },
  }));
  bad('selector-without-value.oad.json', 'expression.syntax', '/actions/set/steps/0/set', fixture('A selector names a field but no value to compare it with.', {
    ...lines,
    actions: { set: { description: 'Set.', steps: [{ set: 'state.lines[id].qty', to: 1 }] } },
  }));
  bad('effect-in-selector.oad.json', 'expression.effectNotAllowed', '/actions/set/steps/0/set', fixture('A selector calls uuid(), which is not a step expression.', {
    ...lines,
    actions: { set: { description: 'Set.', steps: [{ set: 'state.lines[id=uuid()].qty', to: 1 }] } },
  }));
  bad('can-in-derive.oad.json', 'expression.effectNotAllowed', '/state/allowed/derive', fixture('A derived value asks can, which derive may not.', {
    state: { allowed: { type: 'boolean', derive: "can('reset')" } },
    actions: { reset: { description: 'Reset.', steps: [] } },
  }));
  bad('can-in-require.oad.json', 'expression.effectNotAllowed', '/actions/reset/require/0/that', fixture('A requirement asks can, so a question could ask itself.', {
    actions: { reset: { description: 'Reset.', require: [{ that: "can('other')", message: 'Not now.' }], steps: [] }, other: { description: 'Other.', steps: [] } },
  }));
  bad('cansend-in-transition-allow.oad.json', 'expression.effectNotAllowed', '/flows/checkout/states/shopping/on/pay/allow', fixture('A transition guard asks canSend.', {
    flows: { checkout: { description: 'A checkout.', initial: 'shopping', states: { shopping: { on: { pay: { to: 'paid', allow: "canSend('checkout', 'pay')" } } }, paid: { final: true } } } },
  }));
  bad('let-reads-itself.oad.json', 'expression.unknownRoot', '/actions/go/steps/0/to', fixture('A let step reads the name it is binding.', {
    actions: { go: { description: 'Go.', steps: [{ let: 'total', to: '=total + 1' }] } },
  }));
  bad('or-else-reads-own-as.oad.json', 'expression.unknownRoot', '/actions/go/steps/0/orElse', fixture('The orElse of a step reads the name that step binds.', {
    actions: {
      go: { description: 'Go.', steps: [{ run: 'answer', as: 'result', orElse: '=result' }] },
      answer: { description: 'Answer.', output: 'number', steps: [{ return: 42 }] },
    },
  }));
  bad('patch-with-item-without-where.oad.json', 'expression.unknownRoot', '/actions/rename/steps/0/with/name', fixture('The with of a patch without where reads item, which only a where binds.', {
    types: { Profile: { type: 'object', properties: { name: { type: 'string' } } } },
    state: { profile: { type: 'Profile', initial: {} } },
    actions: { rename: { description: 'Rename.', steps: [{ patch: 'state.profile', with: { name: '=item.name' } }] } },
  }));
  bad('index-with-index-as.oad.json', 'expression.unknownRoot', '/actions/count/steps/0/do/0/to', fixture('An each step names its position, and its body still reads index.', {
    state: { total: { type: 'number', initial: 0 } },
    actions: { count: { description: 'Count.', steps: [{ each: '[1, 2]', indexAs: 'position', do: [{ set: 'state.total', to: '=state.total + index' }] }] } },
  }));
  bad('output-in-greeting.oad.json', 'expression.unknownRoot', '/surfaces/voice/greeting', fixture('A voice greeting reads output, which only a reply sees.', {
    surfaces: { voice: { greeting: '=`Last time: ${output}`' } },
  }));
  bad('unknown-view-state.oad.json', 'reference.unknownViewInput', '/surfaces/visual/views/home/body/props/text', fixture('view names neither an input field nor a state entry of the view.', {
    surfaces: view({ control: 't:label', props: { text: '=view.drafts' } }, { state: { draft: { type: 'string', initial: '' } } }),
  }));
  bad('view-state-initial-reads-state.oad.json', 'reference.unknownViewInput', '/surfaces/visual/views/home/state/copy/initial', fixture('A view state initial value reads another view state entry; it sees only the view inputs.', {
    surfaces: view({ control: 't:label', props: { text: '=view.copy' } }, { state: { draft: { type: 'string', initial: '' }, copy: { type: 'string', initial: '=view.draft' } } }),
  }));
  bad('reply-unknown-input.oad.json', 'reference.unknownInput', '/surfaces/voice/intents/add/reply', fixture('A voice reply reads an input field the action does not declare.', {
    state: { total: { type: 'number', initial: 0 } },
    actions: { add: { description: 'Add.', input: { amount: { type: 'number' } }, steps: [{ set: 'state.total', to: '=state.total + input.amount' }] } },
    surfaces: { voice: { intents: { add: { action: 'add', examples: ['add {amount}'], reply: '=`Added ${input.amont}`' } } } },
  }));
  bad('reply-input-without-action.oad.json', 'reference.unknownInput', '/surfaces/voice/intents/total/reply', fixture('A reply of an intent without an action reads input, which is then empty.', {
    state: { total: { type: 'number', initial: 0 } },
    surfaces: { voice: { intents: { total: { examples: ['what is the total'], reply: '=`${input.amount} of ${state.total}`' } } } },
  }));
  bad('grant-where-unknown-input.oad.json', 'reference.unknownInput', '/grants/write/where', fixture('A grant condition reads a field of an operation its operations list leaves out.', {
    capabilities: { store },
    grants: { write: { capability: 'store', scopes: ['store.read', 'store.write'], operations: ['save'], where: 'input.max <= 10', reason: 'Save items.' } },
  }));
  bad('refresh-unknown-entry.oad.json', 'reference.unknownState', '/actions/reload/steps/0/refresh', fixture('A refresh step names a state entry that does not exist.', {
    actions: { reload: { description: 'Reload.', steps: [{ refresh: 'state.items' }] } },
  }));

  // Version 0.2: state, writes and actions
  bad('source-not-paged.oad.json', 'state.sourceNotPaged', '/state/items/source/pages', fixture('A source reads several pages of an operation that does not page.', {
    capabilities: { store },
    grants: { read: { capability: 'store', scopes: ['store.read'], reason: 'Read items.' } },
    state: { items: { type: 't:Item[]', source: { call: 'store.list', pages: 3 } } },
  }));
  bad('refresh-not-sourced.oad.json', 'state.notSourced', '/actions/reload/steps/0/refresh', fixture('A refresh step names a stored entry.', {
    state: { goal: { type: 'number', initial: 1 } },
    actions: { reload: { description: 'Reload.', steps: [{ refresh: 'state.goal' }] } },
  }));
  bad('refresh-below-entry.oad.json', 'state.notSourced', '/actions/reload/steps/0/refresh', fixture('A refresh step names a field inside a sourced entry.', {
    capabilities: { store },
    grants: { read: { capability: 'store', scopes: ['store.read'], reason: 'Read items.' } },
    state: { page: { type: 't:ItemPage', source: { call: 'store.page' } } },
    actions: { reload: { description: 'Reload.', steps: [{ refresh: 'state.page.items' }] } },
  }));
  bad('internal-state-exported.oad.json', 'state.internal', '/exports/state/0', fixture('An internal state entry is exported.', {
    state: { scratch: { type: 'number', initial: 0, internal: true } },
    exports: { state: ['scratch'] },
  }));
  bad('internal-state-resource.oad.json', 'state.internal', '/surfaces/agent/resources/include/0', fixture('An internal state entry is named as an agent resource.', {
    state: { scratch: { type: 'number', initial: 0, internal: true } },
    surfaces: { agent: { resources: { include: ['scratch'] } } },
  }));
  bad('sensitivity-unstated.oad.json', 'state.sensitivityUnstated', '/state/secret', fixture('A sourced entry reads a high-sensitivity scope without saying whether it is sensitive.', {
    capabilities: { vault: { contract: 't:vault', description: 'Your secret.' } },
    grants: { read: { capability: 'vault', scopes: ['vault.read'], reason: 'Read your secret.' } },
    state: { secret: { type: 'string', source: { call: 'vault.read' } } },
  }));
  bad('write-view-input.oad.json', 'write.invalidTarget', '/surfaces/visual/views/home/body/on/press/set', fixture('A handler writes a view input field, which is read-only.', {
    surfaces: view({ control: 't:button', props: { label: '=view.id' }, on: { press: { set: 'view.id', to: 'x' } } }, { input: { id: { type: 'string' } } }),
  }));
  bad('write-view-in-action.oad.json', 'write.invalidTarget', '/actions/save/steps/0/set', fixture('An action writes view state, which only the view handlers and bindings may.', {
    actions: { save: { description: 'Save.', steps: [{ set: 'view.draft', to: '' }] } },
    surfaces: view({ control: 't:label', props: { text: '=view.draft' } }, { state: { draft: { type: 'string', initial: '' } } }),
  }));
  bad('selector-on-object.oad.json', 'write.notList', '/actions/rename/steps/0/set', fixture('A selector follows a value whose type is an object, not a list.', {
    types: { Profile: { type: 'object', properties: { name: { type: 'string' } } } },
    state: { profile: { type: 'Profile', initial: {} } },
    actions: { rename: { description: 'Rename.', steps: [{ set: 'state.profile[name=input.name].name', to: 'x' }], input: { name: { type: 'string' } } } },
  }));
  bad('append-to-element.oad.json', 'write.notList', '/actions/add/steps/0/append', fixture('append targets one selected element, which is an object.', {
    ...lines,
    actions: { add: { description: 'Add.', input: { id: { type: 'string' } }, steps: [{ append: 'state.lines[id=input.id]', value: 1 }] } },
  }));
  bad('bind-shared.oad.json', 'write.sharedDirect', '/surfaces/visual/views/home/body/bind/value', fixture('A binding writes shared state directly.', {
    state: { title: { type: 'string?', initial: null, scope: 'shared' } },
    surfaces: view({ control: 't:field', props: { label: 'Title' }, bind: { value: 'state.title' } }),
  }));
  bad('handler-writes-shared.oad.json', 'write.sharedDirect', '/surfaces/visual/views/home/body/on/press/0/then/0/set', fixture('A step in a visual handler writes shared state directly.', {
    state: { count: { type: 'integer', initial: 0, scope: 'shared' } },
    surfaces: view({ control: 't:button', props: { label: 'Add' }, on: { press: [{ if: 'state.count < 10', then: [{ set: 'state.count', to: '=state.count + 1' }] }] } }),
  }));
  bad('handler-call.oad.json', 'view.handlerStep', '/surfaces/visual/views/home/body/on/press/0', fixture('A visual handler calls a capability operation.', {
    capabilities: { alerts },
    grants: { tell: { capability: 'alerts', scopes: ['alerts.send'], reason: 'Tell you things.' } },
    surfaces: view({ control: 't:button', props: { label: 'Tell' }, on: { press: [{ call: 'alerts.send', with: { text: 'Hello' } }] } }),
  }));
  bad('handler-nested-emit.oad.json', 'view.handlerStep', '/surfaces/visual/views/home/body/on/press/then/0', fixture('An if step in a visual handler emits an app event.', {
    surfaces: view({ control: 't:button', props: { label: 'Go' }, on: { press: { if: 'true', then: [{ emit: 'went' }] } } }),
  }));
  bad('handler-on-error-send.oad.json', 'view.handlerStep', '/surfaces/visual/views/home/body/on/press/onError/0', fixture('The onError steps of a run in a visual handler send a flow event.', {
    flows: { checkout: { description: 'A checkout.', initial: 'shopping', states: { shopping: { on: { fail: { to: 'failed' } } }, failed: { final: true } } } },
    actions: { pay: { description: 'Pay.', steps: [] } },
    surfaces: view({ control: 't:button', props: { label: 'Pay' }, on: { press: { run: 'pay', onError: [{ send: 'fail', to: 'checkout' }] } } }),
  }));
  bad('can-unknown-action.oad.json', 'action.unknown', '/surfaces/visual/views/home/body/props/disabled', fixture('can asks about an action that does not exist.', {
    surfaces: view({ control: 't:button', props: { label: 'Go', disabled: "=!can('launch')" } }),
  }));
  const confirmed = { description: 'Delete everything.', confirm: { message: 'This deletes every item.' }, steps: [] };
  // What an action says once it has been done
  const saving = { description: 'Save a note.', input: { text: { type: 'string' } }, output: 'string', steps: [{ return: '=input.text' }] };
  bad('done-message-too-long.oad.json', 'action.doneTooLong', '/actions/save/done/message', fixture('A literal done message is longer than a host shows on one line.', {
    actions: { save: { ...saving, done: { message: `Saved. ${'The note is kept with the others and can be found again from the list. '.repeat(3)}` } } },
  }));
  bad('done-reads-unknown-input.oad.json', 'reference.unknownInput', '/actions/save/done/message', fixture('A done message reads an input field the action does not take.', {
    actions: { save: { ...saving, done: { message: '=`Saved ${input.title}.`' } } },
  }));
  bad('done-reads-view.oad.json', 'expression.unknownRoot', '/actions/save/done/message', fixture('A done message reads view, which is not in scope there.', {
    actions: { save: { ...saving, done: { message: '=`Saved ${view.text}.`' } } },
  }));
  bad('done-calls-uuid.oad.json', 'expression.effectNotAllowed', '/actions/save/done/message', fixture('A done message calls uuid(), which only a step may.', {
    actions: { save: { ...saving, done: { message: '=`Saved as ${uuid()}.`' } } },
  }));
  bad('done-output-unknown-member.oad.json', 'expression.unknownMember', '/actions/save/done/message', fixture('A done message reads a member that the closed output type does not name.', {
    types: { Note: { type: 'object', required: ['text'], properties: { text: { type: 'string' } }, additionalProperties: false } },
    actions: { save: { ...saving, output: 'Note', steps: [{ return: { text: '=input.text' } }], done: { message: '=`Saved ${output.title}.`' } } },
  }));
  bad('confirm-bypassed-rule.oad.json', 'action.confirmBypassed', '/rules/nightly/do/0/run', fixture('A rule runs an action that asks for confirmation.', {
    actions: { purge: confirmed },
    rules: { nightly: { description: 'Purge every day.', when: { every: 'P1D', foreground: true }, do: [{ run: 'purge' }] } },
  }));
  bad('confirm-bypassed-action.oad.json', 'action.confirmBypassed', '/actions/tidy/steps/0/then/0/run', fixture('An action without confirm runs an action that asks for confirmation.', {
    state: { full: { type: 'boolean', initial: false } },
    actions: { purge: confirmed, tidy: { description: 'Tidy up.', steps: [{ if: 'state.full', then: [{ run: 'purge' }] }] } },
  }));
  bad('confirm-bypassed-flow.oad.json', 'action.confirmBypassed', '/flows/cleanup/states/done/enter/0/run', fixture('A flow enter step runs an action that asks for confirmation.', {
    actions: { purge: { ...confirmed, confirm: true }, finish: { description: 'Finish.', steps: [{ send: 'finish', to: 'cleanup' }] } },
    flows: { cleanup: { description: 'A cleanup.', initial: 'open', states: { open: { on: { finish: { to: 'done' } } }, done: { final: true, enter: [{ run: 'purge' }] } } } },
  }));
  bad('waits-after-write.oad.json', 'action.waitsOnPerson', '/actions/choose/steps/1', waitsOn('A call of an interactive operation comes after a write of its action.', {
    actions: { choose: { description: 'Count, then pick an item.', steps: [waiting.count, waiting.pick, waiting.keep] } },
  }));
  bad('waits-after-writing-call.oad.json', 'action.waitsOnPerson', '/actions/choose/steps/1', waitsOn('A call of an interactive operation comes after a call whose effect is write.', {
    actions: { choose: { description: 'Save an item, then pick one.', steps: [waiting.save, waiting.pick, waiting.keep] } },
  }));
  bad('waits-branch-after-write.oad.json', 'action.waitsOnPerson', '/actions/choose/steps/1', waitsOn('A call of an interactive operation comes after a branch that may write.', {
    actions: { choose: { description: 'Maybe count, then pick.', steps: [{ if: 'state.count > 3', then: [waiting.count] }, waiting.pick, waiting.keep] } },
  }));
  bad('waits-each-second-pass.oad.json', 'action.waitsOnPerson', '/actions/choose/steps/0/do/0', waitsOn('The second pass of an each body picks after the first pass wrote.', {
    actions: { choose: { description: 'Pick three items.', steps: [{ each: '[1, 2, 3]', do: [waiting.pick, waiting.keep] }] } },
  }));
  bad('waits-on-error-after-save.oad.json', 'action.waitsOnPerson', '/actions/choose/steps/0/onError/0', waitsOn('The onError steps of a call whose effect is write pick an item.', {
    actions: { choose: { description: 'Save an item, or pick one when saving fails.', steps: [{ ...waiting.save, onError: [waiting.pick, waiting.keep] }] } },
  }));
  bad('waits-run-after-write.oad.json', 'action.waitsOnPerson', '/actions/countThenChoose/steps/1', waitsOn('An action runs an action that picks first, after a write of its own.', {
    actions: { choose, countThenChoose: { description: 'Count, then pick.', steps: [waiting.count, { run: 'choose' }] } },
  }));
  bad('waits-in-rule.oad.json', 'action.waitsOnPerson', '/rules/onCount/do/0', waitsOn('A rule calls an interactive operation.', {
    rules: { onCount: { description: 'Pick an item when the count changes.', when: { changes: 'state.count' }, do: [waiting.pick, waiting.keep] } },
  }));
  bad('waits-in-lifecycle-rule.oad.json', 'action.waitsOnPerson', '/rules/opening/do/0', waitsOn('A lifecycle rule runs an action that calls an interactive operation.', {
    actions: { choose },
    rules: { opening: { description: 'Pick an item when the app opens.', when: { lifecycle: 'open' }, do: [{ run: 'choose' }] } },
  }));
  const order = (states: Doc): Doc => ({ order: { description: 'An order.', initial: 'new', states } });
  const start = { description: 'Start an order.', steps: [{ send: 'start', to: 'order' }] };
  bad('waits-in-flow-enter.oad.json', 'action.waitsOnPerson', '/flows/order/states/picking/enter/0', waitsOn('A flow state\'s enter steps call an interactive operation.', {
    actions: { start },
    flows: order({ new: { on: { start: { to: 'picking' } } }, picking: { final: true, enter: [waiting.pick, waiting.keep] } }),
  }));
  bad('waits-in-transition.oad.json', 'action.waitsOnPerson', '/flows/order/states/new/on/start/do/0', waitsOn('A flow transition\'s do steps call an interactive operation.', {
    actions: { start },
    flows: order({ new: { on: { start: { to: 'done', do: [waiting.pick, waiting.keep] } } }, done: { final: true } }),
  }));
  bad('waits-handler-after-run.oad.json', 'action.waitsOnPerson', '/surfaces/visual/views/home/body/on/press/1', waitsOn('A visual handler runs an action that picks first, after a run that writes.', {
    actions: { choose, bump },
    surfaces: view({ control: 't:button', props: { label: 'Pick' }, on: { press: [{ run: 'bump' }, { run: 'choose' }] } }),
  }));
  bad('waits-handler-confirm-after-run.oad.json', 'action.waitsOnPerson', '/surfaces/visual/views/home/body/on/press/1', waitsOn('A visual handler runs an action that asks for confirmation, after a run that writes.', {
    actions: { reset: startOver, bump },
    surfaces: view({ control: 't:button', props: { label: 'Pick' }, on: { press: [{ run: 'bump' }, { run: 'reset' }] } }),
  }));
  bad('once-on-read.oad.json', 'call.onceEffect', '/actions/load/steps/0/once', fixture('A call that only reads carries once.', {
    capabilities: { store },
    grants: { read: { capability: 'store', scopes: ['store.read'], reason: 'Read items.' } },
    actions: { load: { description: 'Load.', steps: [{ call: 'store.list', once: 'load' }] } },
  }));
  const add = { description: 'Add.', input: { amount: { type: 'number' } }, steps: [] };
  bad('can-field-unknown.oad.json', 'field.unknown', '/surfaces/visual/views/home/body/props/disabled', fixture('The input map of a can call names a field the action does not declare.', {
    actions: { add },
    surfaces: view({ control: 't:button', props: { label: 'Add', disabled: "=!can('add', { amount: 1, amt: 1 })" } }),
  }));
  bad('can-field-missing.oad.json', 'field.missing', '/surfaces/visual/views/home/body/props/disabled', fixture('A can call without input asks about an action with a required input.', {
    actions: { add },
    surfaces: view({ control: 't:button', props: { label: 'Add', disabled: "=!can('add')" } }),
  }));

  // Version 0.2: capabilities, grants and controls
  bad('grant-operation-unknown.oad.json', 'grant.operationUnknown', '/grants/read/operations/0', fixture('A grant request names an operation the contract does not have.', {
    capabilities: { store },
    grants: { read: { capability: 'store', scopes: ['store.read'], operations: ['sync'], reason: 'Sync items.' } },
  }));
  bad('grant-operation-other-scope.oad.json', 'grant.operationUnknown', '/grants/read/operations/1', fixture('A grant request names an operation under a scope it does not list.', {
    capabilities: { store },
    grants: { read: { capability: 'store', scopes: ['store.read'], operations: ['list', 'save'], reason: 'Read items.' } },
  }));
  bad('grant-uncovered-operations.oad.json', 'grant.uncovered', '/actions/load/steps/0/call', fixture('The only grant request on the scope names other operations.', {
    capabilities: { store },
    grants: { read: { capability: 'store', scopes: ['store.read'], operations: ['page'], reason: 'Read items a page at a time.' } },
    actions: { load: { description: 'Load.', steps: [{ call: 'store.list' }] } },
  }));
  bad('requires-uncovered-operations.oad.json', 'grant.requiresUncovered', '/surfaces/visual/views/home/body/control', fixture('A control requires a scope that only a request narrowed to operations lists.', {
    capabilities: { news: { contract: 't:web', description: 'The news.', config: { origin: 'https://news.example.com' } } },
    grants: { news: { capability: 'news', scopes: ['web.read'], operations: ['get'], reason: 'Read the news.' } },
    surfaces: view({ control: 't:feed', props: { label: 'News' } }),
  }));
  bad('requires-uncovered-degrade.oad.json', 'grant.requiresUncovered', '/surfaces/visual/views/home/body/control', fixture('A control degrades to a control that requires a scope no grant request covers.', {
    surfaces: view({ control: 't:ticker', props: { label: 'Headlines' } }),
  }));
  bad('requires-uncovered-alias.oad.json', 'grant.requiresUncovered', '/surfaces/visual/views/home/body/control', fixture('A control of a catalog that uses another requires a capability of that other catalog, and no grant request covers it.', {
    uses: { catalogs: { ...CATALOG, x: { id: EXTRA_ID, version: '^1.0.0' } } },
    surfaces: view({ control: 'x:badge', props: { label: 'Today' } }),
  }));
  bad('egress-operations-not-read.oad.json', 'egress.ungranted', '/surfaces/visual/views/home/body/props/source', fixture('The only egress grant request names an operation that does not read.', {
    capabilities: { images: { contract: 't:web', description: 'Images for the gallery.', config: { origin: 'https://images.example.com' } } },
    grants: { images: { capability: 'images', scopes: ['web.send'], operations: ['post'], reason: 'Send gallery likes.' } },
    surfaces: view({ control: 't:picture', props: { source: 'https://images.example.com/cat.png', alt: 'A cat' } }),
  }));
  bad('announce-unknown-event.oad.json', 'event.unknown', '/surfaces/voice/announce/finished', fixture('A voice announcement names an event no step emits.', {
    surfaces: { voice: { announce: { finished: 'All done.' } } },
  }));
  bad('announce-unknown-flow.oad.json', 'event.unknown', '/surfaces/voice/announce/flow:checkout', fixture('A voice announcement names a flow that does not exist.', {
    surfaces: { voice: { announce: { 'flow:checkout': 'Checkout moved on.' } } },
  }));

  // Version 0.2: flows, exports and surfaces
  bad('cansend-unknown-flow.oad.json', 'flow.unknown', '/surfaces/visual/views/home/body/props/disabled', fixture('canSend names a flow that does not exist.', {
    surfaces: view({ control: 't:button', props: { label: 'Pay', disabled: "=!canSend('checkout', 'pay')" } }),
  }));
  bad('cansend-unknown-event.oad.json', 'flow.unknownEvent', '/surfaces/visual/views/home/body/props/disabled', fixture('canSend names an event no state of the flow handles.', {
    flows: { checkout },
    surfaces: view({ control: 't:button', props: { label: 'Pay', disabled: "=!canSend('checkout', 'purchase')" } }),
  }));
  bad('cansend-key-mismatch.oad.json', 'flow.keyMismatch', '/surfaces/visual/views/home/body/props/disabled', fixture('canSend asks about a collection flow without a key.', {
    types: requestType,
    state: { requests: { type: 'Request[]', initial: [] } },
    flows: { approval },
    surfaces: view({ control: 't:button', props: { label: 'Approve', disabled: "=!canSend('approval', 'approve')" } }),
  }));
  const requests = { types: requestType, state: { requests: { type: 'Request[]', initial: [] } }, flows: { approval } };
  bad('field-write-selector.oad.json', 'flow.fieldWrite', '/actions/force/steps/0/set', fixture('A step writes the state field of a collection flow through a selector.', {
    ...requests,
    actions: { force: { description: 'Force approval.', input: { id: { type: 'string' } }, steps: [{ set: 'state.requests[id=input.id].status', to: 'done' }] } },
  }));
  bad('field-write-item.oad.json', 'flow.fieldWrite', '/flows/approval/states/open/on/approve/do/0/set', fixture('A step of the flow writes its own state field through item.', {
    ...requests,
    flows: { approval: { ...approval, states: { open: { on: { approve: { to: 'done', do: [{ set: 'item.status', to: 'done' }] } } }, done: { final: true } } } },
  }));
  bad('field-write-patch.oad.json', 'flow.fieldWrite', '/actions/closeAll/steps/0/with/status', fixture('A patch of the collection sets the state field of a collection flow.', {
    ...requests,
    actions: { closeAll: { description: 'Close every request.', steps: [{ patch: 'state.requests', where: 'true', with: { status: 'done' } }] } },
  }));
  bad('field-write-patch-map.oad.json', 'flow.fieldWrite', '/flows/approval/states/open/on/approve/do/0/with', fixture('A step of the flow patches item with a map literal that sets the state field.', {
    ...requests,
    flows: { approval: { ...approval, states: { open: { on: { approve: { to: 'done', do: [{ patch: 'item', with: "={ status: 'done' }" }] } } }, done: { final: true } } } },
  }));
  bad('field-write-append.oad.json', 'flow.fieldWrite', '/actions/file/steps/0/value/status', fixture('An appended element starts in a flow state other than the initial one.', {
    ...requests,
    actions: { file: { description: 'File a request.', steps: [{ append: 'state.requests', value: { id: '=uuid()', status: 'done' } }] } },
  }));
  bad('field-write-bind.oad.json', 'flow.fieldWrite', '/surfaces/visual/views/home/body/bind/value', fixture('A binding writes the state field of a collection flow.', {
    ...requests,
    surfaces: view({ control: 't:field', each: { in: 'state.requests', as: 'r' }, props: { label: '=r.id' }, bind: { value: 'state.requests[id=r.id].status' } }),
  }));
  bad('voice-slot-without-action.oad.json', 'voice.unknownSlot', '/surfaces/voice/intents/total/examples/0', fixture('An intent without an action has a slot in an example.', {
    surfaces: { voice: { intents: { total: { examples: ['what is the total for {month}'], reply: 'I cannot tell.' } } } },
  }));

  // Catalogs
  const catalog = (description: string, contracts: Doc): Doc => ({
    oadCatalog: '0.2',
    id: 'com.example.semantic-catalog',
    version: '1.0.0',
    meta: { name: 'Semantic catalog fixture', description },
    contracts,
  });
  bad('catalog-scope-undeclared.oadcatalog.json', 'scope.undeclared', '/contracts/store/interface/operations/list/scope', catalog('An operation uses a scope the contract does not declare.', {
    store: { kind: 'capability', intent: 'Keep items.', interface: { operations: { list: { description: 'List.', scope: 'store.list', effect: 'read' } }, scopes: { 'store.read': { description: 'Read items.', sensitivity: 'low' } } } },
  }));
  bad('catalog-label-prop-unknown.oadcatalog.json', 'contract.unknownReference', '/contracts/badge/accessibility/labelProp', catalog('labelProp names a prop the control does not declare.', {
    badge: { kind: 'control', intent: 'Show a status.', interface: { props: { text: { type: 'string' } } }, surfaces, accessibility: { role: 'note', labelProp: 'label' } },
  }));
  bad('catalog-degrade-unknown.oadcatalog.json', 'contract.unknownReference', '/contracts/chart/surfaces/voice/degradeTo', catalog('degradeTo names a contract that does not exist.', {
    chart: { kind: 'control', intent: 'Show a chart.', interface: { props: { label: { type: 'string' } } }, surfaces: { visual: { support: 'full' }, voice: { support: 'none', degradeTo: 'table' } }, accessibility: { role: 'figure', labelProp: 'label' } },
  }));
  bad('catalog-requires-invalid.oadcatalog.json', 'contract.invalidRequires', '/contracts/feed/requires/0/scopes/0', catalog('requires names a scope the required contract does not declare.', {
    feed: { kind: 'control', intent: 'Show a feed.', interface: { props: { label: { type: 'string' } } }, surfaces, accessibility: { role: 'feed', labelProp: 'label' }, requires: [{ contract: 'web', scopes: ['web.write'] }] },
    web: { kind: 'capability', intent: 'Fetch.', interface: { operations: { get: { description: 'Get.', scope: 'web.read', effect: 'read' } }, scopes: { 'web.read': { description: 'Fetch.', sensitivity: 'low' } } } },
  }));
  bad('catalog-output-shadows-prop.oadcatalog.json', 'contract.outputShadowsProp', '/contracts/form/interface/outputs/valid', catalog('A control output has the same name as one of its props.', {
    form: { kind: 'control', intent: 'Collect input.', interface: { props: { valid: { type: 'boolean', required: false } }, outputs: { valid: { type: 'boolean' } }, children: 'many' }, surfaces, accessibility: { role: 'form' } },
  }));
  bad('catalog-value-change-mismatch.oadcatalog.json', 'contract.valueChangeMismatch', '/contracts/amount/interface/events/change/payload/value/type', catalog('The change payload value has a different type than the bindable value prop.', {
    amount: { kind: 'control', intent: 'Edit an amount.', interface: { props: { value: { type: 'number?', bindable: true, required: false }, label: { type: 'string' } }, events: { change: { description: 'Changed.', payload: { value: { type: 'string' } } } } }, surfaces, accessibility: { role: 'spinbutton', labelProp: 'label' } },
  }));
  bad('catalog-type-unresolved.oadcatalog.json', 'type.unresolved', '/contracts/list/interface/props/items/type', catalog('A prop type names a type the catalog does not define.', {
    list: { kind: 'control', intent: 'Show items.', interface: { props: { items: { type: 'Row[]' } } }, surfaces, accessibility: { role: 'list' } },
  }));


  // Rules whose other forms need fixtures of their own
  bad('config-literal-mismatch.oad.json', 'value.typeMismatch', '/capabilities/store/config/limit', fixture('A literal capability config member does not match the config field type.', {
    capabilities: { store: { ...store, config: { collection: 'items', limit: 'many' } } },
  }));
  bad('voice-intent-internal.oad.json', 'action.internal', '/surfaces/voice/intents/tidy/action', fixture('A voice intent runs an internal action.', {
    actions: { tidy: { description: 'Tidy up.', internal: true, steps: [] } },
    surfaces: { voice: { intents: { tidy: { action: 'tidy', examples: ['tidy up'] } } } },
  }));
  bad('describe-internal.oad.json', 'action.internal', '/surfaces/agent/tools/describe/tidy', fixture('An agent tool description names an internal action.', {
    actions: { tidy: { description: 'Tidy up.', internal: true, steps: [] } },
    surfaces: { agent: { tools: { describe: { tidy: 'Tidy up the list.' } } } },
  }));
  bad('every-zero.oad.json', 'duration.invalid', '/rules/tick/when/every', fixture('An every trigger has an interval of zero.', {
    rules: { tick: { description: 'Tick.', when: { every: 'PT0S', foreground: true }, do: [] } },
  }));
  bad('refresh-every-zero.oad.json', 'duration.invalid', '/state/items/source/refresh/every', fixture('A source refreshes every zero days.', {
    capabilities: { store },
    grants: { read: { capability: 'store', scopes: ['store.read'], reason: 'Read items.' } },
    state: { items: { type: 't:Item[]', source: { call: 'store.list', refresh: { every: 'P0D' } } } },
  }));
  bad('rate-per-zero.oad.json', 'duration.invalid', '/grants/tell/rate/per', fixture('A grant rate counts calls per zero seconds.', {
    capabilities: { alerts },
    grants: { tell: { capability: 'alerts', scopes: ['alerts.send'], reason: 'Tell you things.', rate: { count: 1, per: 'PT0S' } } },
  }));
  bad('part-grant-widens-duration.oad.json', 'part.grantWidens', '/parts/budget/grants/sendAlerts/duration', fixture('A part grant adjustment asks for a longer duration than the part requested.', {
    uses: { definitions: PART_USE },
    parts: { budget: { definition: 'budgetApp', grants: { sendAlerts: { duration: 'P60D' } } } },
  }));
  bad('export-unknown-action.oad.json', 'export.unknown', '/exports/actions/0', fixture('exports names an action that does not exist.', {
    exports: { actions: ['launch'] },
  }));
  bad('export-unknown-view.oad.json', 'export.unknown', '/exports/views/0', fixture('exports names a view that does not exist.', {
    exports: { views: ['summary'] },
  }));
  bad('export-unknown-input.oad.json', 'export.unknown', '/exports/inputs/goal', fixture('An exported input points at a state entry that does not exist.', {
    exports: { inputs: { goal: 'state.goal' } },
  }));
  bad('handler-fail.oad.json', 'view.handlerStep', '/surfaces/visual/views/home/body/on/press', fixture('A visual handler ends with a fail step, which is not one of the steps a handler may hold.', {
    surfaces: view({ control: 't:button', props: { label: 'Go' }, on: { press: { fail: 'go.refused', message: 'Not now.' } } }),
  }));
  bad('catalog-replacement-unknown.oadcatalog.json', 'contract.unknownReference', '/contracts/store/deprecated/replacement', catalog('deprecated.replacement names a contract that does not exist.', {
    store: { kind: 'capability', intent: 'Keep items.', deprecated: { version: '1.0.0', replacement: 'vault' }, interface: { scopes: { 'store.read': { description: 'Read items.', sensitivity: 'low' } } } },
  }));

  // Version 0.2: catalogs that use catalogs, paging and patterns
  const catalogUsing = (description: string, contracts: Doc, extra: Doc = {}): Doc => ({
    oadCatalog: '0.2',
    id: 'com.example.semantic-catalog',
    version: '1.0.0',
    meta: { name: 'Semantic catalog fixture', description },
    uses: { catalogs: CATALOG },
    ...extra,
    contracts,
  });
  const stub = { kind: 'capability', intent: 'Nothing.', interface: { scopes: { 'stub.use': { description: 'Nothing.', sensitivity: 'low' } } } };
  bad('catalog-uses-itself.oadcatalog.json', 'uses.catalogCycle', '/uses/catalogs/self', {
    oadCatalog: '0.2',
    id: 'com.example.semantic-catalog',
    version: '1.0.0',
    meta: { name: 'Semantic catalog fixture', description: 'A catalog that uses itself.' },
    uses: { catalogs: { self: { id: 'com.example.semantic-catalog', version: '^1.0.0' } } },
    contracts: { stub },
  });
  bad('catalog-cycle.oadcatalog.json', 'uses.catalogCycle', '/uses/catalogs/b', {
    oadCatalog: '0.2',
    id: CYCLE_A_ID,
    version: '1.0.0',
    meta: { name: 'Catalog cycle', description: 'Uses a catalog that uses this catalog back.' },
    uses: { catalogs: { b: { id: CYCLE_B_ID, version: '^1.0.0' } } },
    contracts: { stub },
  });
  bad('catalog-uses-not-found.oadcatalog.json', 'uses.catalogNotFound', '/uses/catalogs/other', catalogUsing('A catalog uses a catalog that no registry holds.', { stub }, {
    uses: { catalogs: { other: { id: 'com.example.no-such-catalog', version: '^1.0.0' } } },
  }));
  bad('catalog-degrade-alias-unknown.oadcatalog.json', 'contract.unknownReference', '/contracts/chart/surfaces/voice/degradeTo', catalogUsing('degradeTo names a contract the used catalog does not have.', {
    chart: { kind: 'control', intent: 'Show a chart.', interface: { props: { label: { type: 'string' } } }, surfaces: { visual: { support: 'full' }, voice: { support: 'none', degradeTo: 't:table' } }, accessibility: { role: 'figure', labelProp: 'label' } },
  }));
  bad('catalog-degrade-alias-undeclared.oadcatalog.json', 'contract.unknownReference', '/contracts/chart/surfaces/voice/degradeTo', catalogUsing('degradeTo names a contract through an alias the catalog does not declare.', {
    chart: { kind: 'control', intent: 'Show a chart.', interface: { props: { label: { type: 'string' } } }, surfaces: { visual: { support: 'full' }, voice: { support: 'none', degradeTo: 'core:text' } }, accessibility: { role: 'figure', labelProp: 'label' } },
  }));
  bad('catalog-requires-alias-control.oadcatalog.json', 'contract.invalidRequires', '/contracts/feed/requires/0/contract', catalogUsing('requires names a control contract of the used catalog.', {
    feed: { kind: 'control', intent: 'Show a feed.', interface: { props: { label: { type: 'string' } } }, surfaces, accessibility: { role: 'feed', labelProp: 'label' }, requires: [{ contract: 't:box', scopes: ['box.use'] }] },
  }));
  bad('catalog-requires-alias-scope.oadcatalog.json', 'contract.invalidRequires', '/contracts/feed/requires/0/scopes/0', catalogUsing('requires names a scope the capability of the used catalog does not declare.', {
    feed: { kind: 'control', intent: 'Show a feed.', interface: { props: { label: { type: 'string' } } }, surfaces, accessibility: { role: 'feed', labelProp: 'label' }, requires: [{ contract: 't:web', scopes: ['web.write'] }] },
  }));
  bad('catalog-type-alias-unresolved.oadcatalog.json', 'type.unresolved', '/contracts/list/interface/props/items/type', catalogUsing('A prop type names a type the used catalog does not define.', {
    list: { kind: 'control', intent: 'Show items.', interface: { props: { items: { type: 't:Row[]' } } }, surfaces, accessibility: { role: 'list' } },
  }));
  bad('catalog-type-alias-undeclared.oadcatalog.json', 'type.unresolved', '/types/Shelf/properties/item/$ref', catalogUsing('A type refers through an alias the catalog does not declare.', { stub }, {
    types: { Shelf: { type: 'object', properties: { item: { $ref: 'core:FileRef' } } } },
  }));
  const pagedOp = (op: Doc): Doc => ({ stub: { kind: 'capability', intent: 'Pages.', interface: { operations: { list: { description: 'List.', scope: 'stub.use', effect: 'read', ...op } }, scopes: { 'stub.use': { description: 'Use.', sensitivity: 'low' } } } } });
  const paging = { cursor: 'cursor', next: 'next', items: 'items' };
  const cursorInput = { cursor: { type: 'string?', required: false } };
  bad('catalog-paging-no-output.oadcatalog.json', 'contract.invalidPaging', '/contracts/stub/interface/operations/list', catalogUsing('An operation that pages has no output.', pagedOp({ input: cursorInput, paging })));
  bad('catalog-paging-output-not-map.oadcatalog.json', 'contract.invalidPaging', '/contracts/stub/interface/operations/list/output', catalogUsing('An operation that pages outputs a list, not a map.', pagedOp({ input: cursorInput, output: 't:Item[]', paging })));
  bad('catalog-paging-next-missing.oadcatalog.json', 'contract.invalidPaging', '/contracts/stub/interface/operations/list/paging/next', catalogUsing('The output of an operation that pages names no next member.', pagedOp({ input: cursorInput, output: { type: 'object', properties: { items: { type: 'array' } } }, paging })));
  bad('catalog-paging-items-not-list.oadcatalog.json', 'contract.invalidPaging', '/contracts/stub/interface/operations/list/paging/items', catalogUsing('The items member of a paged output is not a list.', pagedOp({ input: cursorInput, output: { type: 'object', properties: { items: { $ref: 't:Item' }, next: { type: ['string', 'null'] } } }, paging })));
  bad('catalog-paging-cursor-required.oadcatalog.json', 'contract.invalidPaging', '/contracts/stub/interface/operations/list/paging/cursor', catalogUsing('The cursor input of an operation that pages is required.', pagedOp({ input: { cursor: { type: 'string' } }, output: 't:ItemPage', paging })));
  const pickerWith = (iface: Doc): Doc => ({
    picker: { kind: 'capability', intent: 'Let a person choose a photo.', interface: { scopes: { 'photos.pick': { description: 'Ask the person to choose a photo.', sensitivity: 'low', consent: 'use' } }, ...iface } },
  });
  bad('catalog-consent-event.oadcatalog.json', 'contract.invalidConsent', '/contracts/picker/interface/events/added/scope', catalog('An event is under a scope given by use.', pickerWith({
    operations: { choose: { description: 'Ask the person to choose a photo.', scope: 'photos.pick', effect: 'read', interactive: true } },
    events: { added: { description: 'A photo was added to the library.', scope: 'photos.pick' } },
  })));
  bad('catalog-consent-write.oadcatalog.json', 'contract.invalidConsent', '/contracts/picker/interface/operations/remove/scope', catalog('An operation under a scope given by use writes without being interactive.', pickerWith({
    operations: { remove: { description: 'Delete a photo from the library.', scope: 'photos.pick', effect: 'write' } },
  })));
  bad('catalog-consent-external.oadcatalog.json', 'contract.invalidConsent', '/contracts/picker/interface/operations/post/scope', catalog('An operation under a scope given by use acts in the world without being interactive.', pickerWith({
    operations: { post: { description: 'Publish a photo.', scope: 'photos.pick', effect: 'external' } },
  })));
  bad('catalog-consent-background.oadcatalog.json', 'contract.invalidConsent', '/contracts/reminders/interface/scopes/reminders.set/consent', catalog('A capability with the background trait has a scope given by use.', {
    reminders: {
      kind: 'capability',
      intent: 'Remind a person at a time they chose, also while the app is closed.',
      interface: {
        traits: ['background'],
        scopes: { 'reminders.set': { description: 'Set reminders that go off while nobody has the app open.', sensitivity: 'low', consent: 'use' } },
        operations: { remind: { description: 'Ask the person when to be reminded.', scope: 'reminders.set', effect: 'read', interactive: true } },
      },
    },
  }));
  bad('catalog-consent-egress.oadcatalog.json', 'contract.invalidConsent', '/contracts/pictures/interface/scopes/pictures.show/consent', catalog('A capability with the egress trait has a scope given by use.', {
    pictures: {
      kind: 'capability',
      intent: 'Show pictures from one web origin.',
      interface: {
        traits: ['egress'],
        config: { origin: { type: 'string', description: 'The origin pictures are fetched from.' } },
        scopes: { 'pictures.show': { description: 'Fetch and show pictures from the configured origin.', sensitivity: 'medium', consent: 'use' } },
        operations: { choose: { description: 'Ask the person to choose a picture from the origin.', scope: 'pictures.show', effect: 'read', interactive: true } },
      },
    },
  }));
  bad('catalog-pattern-outside-dialect.oadcatalog.json', 'type.invalid', '/types/Code/pattern', catalogUsing('A type pattern uses a backreference, which the pattern dialect does not have.', { stub }, {
    types: { Code: { type: 'string', pattern: '^(a)\\1$' } },
  }));

  // Static types: the places values go, members, operators, functions and macros
  const ledgerState = {
    goal: { type: 'number', initial: 1000 },
    deposits: { type: 'finance:Transaction[]', initial: [] },
    policy: { type: 'finance:Policy', initial: { version: 1 } },
  };
  const ledger = (description: string, extra: Doc = {}): Doc => {
    const { state: more, uses: moreUses, ...rest } = extra;
    return fixture(description, { uses: { catalogs: { ...CATALOG, finance: FINANCE }, ...(moreUses as Doc | undefined) }, state: { ...ledgerState, ...(more as Doc | undefined) }, ...rest });
  };
  const bank = { contract: 'finance:bank', description: 'Your bank.' };
  const readBank = { capability: 'bank', scopes: ['bank.read'], reason: 'Read your transactions.' };
  const act = (steps: unknown[], extra: Doc = {}): Doc => ({ act: { description: 'Act.', input: { label: { type: 'string' } }, steps, ...extra } });
  const addAction = { description: 'Add.', input: { amount: { type: 'number' } }, steps: [] };

  // The reported worked cases of validation.md, at the pointers it gives
  bad('types-unknown-member-below-entry.oad.json', 'expression.unknownMember', '/state/saved/derive', ledger('A derived value reads a member that the closed element type of a list does not name.', {
    state: { saved: { type: 'number', derive: 'sum(state.deposits.map(d, d.amont))' } },
  }));
  bad('types-unknown-member-catalog-type.oad.json', 'expression.unknownMember', '/actions/check/allow', ledger('An action guard reads a member that a closed catalog type does not name.', {
    actions: { check: { description: 'Check.', allow: 'state.policy.versoin == 2', steps: [] } },
  }));
  bad('types-derive-mismatch.oad.json', 'expression.typeMismatch', '/state/total/derive', ledger('A derived value is a list, but its entry is a number.', {
    state: { total: { type: 'number', derive: 'state.deposits.map(d, d.amount)' } },
  }));
  bad('types-set-mismatch.oad.json', 'expression.typeMismatch', '/actions/act/steps/0/to', ledger('A step writes a string to a number.', {
    actions: act([{ set: 'state.goal', to: '=input.label' }]),
  }));
  bad('types-call-with-mismatch.oad.json', 'expression.typeMismatch', '/actions/load/steps/0/with/since', ledger('A computed input member is a number, but the operation takes a date.', {
    capabilities: { bank },
    grants: { readBank },
    actions: { load: { description: 'Load.', steps: [{ call: 'bank.listTransactions', with: { since: '=state.goal' } }] } },
  }));
  bad('types-prop-mismatch.oad.json', 'expression.typeMismatch', '/surfaces/visual/views/home/body/props/value', ledger('A computed prop is a list, but the prop is a number.', {
    surfaces: view({ control: 'finance:meter', props: { value: '=state.deposits', label: 'Saved' } }),
  }));
  bad('types-unknown-grant.oad.json', 'expression.unknownMember', '/state/held/derive', ledger('An expression reads a grant request that the definition does not make.', {
    state: { held: { type: 'boolean', derive: 'grants.readSavings.held' } },
  }));
  bad('types-grant-declined-mismatch.oad.json', 'expression.typeMismatch', '/state/refusals/derive', ledger('An expression reads whether a grant request is declined, which is a boolean, into a number.', {
    capabilities: { bank },
    grants: { readBank },
    state: { offered: { type: 'boolean', derive: '!grants.readBank.declined && !grants.readBank.held' }, refusals: { type: 'number', derive: 'grants.readBank.declined' } },
  }));
  bad('types-grant-unknown-status.oad.json', 'expression.unknownMember', '/state/refused/derive', ledger('An expression reads a member of a grant request other than held and declined.', {
    capabilities: { bank },
    grants: { readBank },
    state: { refused: { type: 'boolean', derive: 'grants.readBank.refused' } },
  }));

  // Every kind of place a value goes
  bad('types-initial-mismatch.oad.json', 'expression.typeMismatch', '/state/startedAt/initial', ledger('A computed initial value is a string, but the entry is a number.', {
    state: { startedAt: { type: 'number', initial: '=env.now' } },
  }));
  bad('types-source-mismatch.oad.json', 'expression.typeMismatch', '/state/recent/source', ledger('A sourced entry is a number, but its operation returns a list.', {
    capabilities: { bank },
    grants: { readBank },
    state: { recent: { type: 'number', source: { call: 'bank.listTransactions' } } },
  }));
  bad('types-view-state-initial-mismatch.oad.json', 'expression.typeMismatch', '/surfaces/visual/views/home/state/count/initial', ledger('A computed view state initial value is a string, but the entry is an integer.', {
    surfaces: view({ control: 't:label', props: { text: '=`${view.count}`' } }, { input: { start: { type: 'string', required: false } }, state: { count: { type: 'integer', initial: '=view.start' } } }),
  }));
  bad('types-append-mismatch.oad.json', 'expression.typeMismatch', '/actions/act/steps/0/value', ledger('A computed value appended to a list of strings is a number.', {
    state: { tags: { type: 'string[]', initial: [] } },
    actions: act([{ append: 'state.tags', value: '=state.goal' }]),
  }));
  bad('types-patch-mismatch.oad.json', 'expression.typeMismatch', '/actions/act/steps/0/with', ledger('A computed member of a patch is a number, but that member of the elements is a string.', {
    actions: act([{ patch: 'state.deposits', where: 'item.amount < 0', with: { memo: '=item.amount' } }]),
  }));
  bad('types-run-with-mismatch.oad.json', 'expression.typeMismatch', '/actions/act/steps/0/with/amount', ledger('A computed input member is a string, but the action takes a number.', {
    actions: { ...act([{ run: 'add', with: { amount: '=input.label' } }]), add: addAction },
  }));
  bad('types-run-with-whole-mismatch.oad.json', 'expression.typeMismatch', '/actions/act/steps/0/with', ledger('A computed input as a whole gives a string to a number field.', {
    actions: { ...act([{ run: 'add', with: '={amount: input.label}' }]), add: addAction },
  }));
  bad('types-code-with-mismatch.oad.json', 'expression.typeMismatch', '/actions/act/steps/0/with/n', ledger('A computed input member of a code step is a string, but the module takes a number.', {
    code: { score: { description: 'Scores a number.', runtime: 'js', input: { n: { type: 'number' } }, output: 'number', source: 'export default function ({ n }) { return n; }' } },
    grants: { scoring: { code: 'score', reason: 'Scores numbers.' } },
    actions: act([{ code: 'score', with: { n: '=input.label' } }]),
  }));
  bad('types-navigate-with-mismatch.oad.json', 'expression.typeMismatch', '/surfaces/visual/views/home/body/on/press/with/id', ledger('A computed view input is a list, but the view takes a number.', {
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: { body: { control: 't:button', props: { label: 'Open' }, on: { press: { navigate: 'detail', with: { id: '=state.deposits' } } } } },
          detail: { input: { id: { type: 'number' } }, body: { control: 't:label', props: { text: '=`${view.id}`' } } },
        },
      },
    },
  }));
  bad('types-source-with-mismatch.oad.json', 'expression.typeMismatch', '/state/recent/source/with/since', ledger('A computed source input is a number, but the operation takes a date.', {
    capabilities: { bank },
    grants: { readBank },
    state: { recent: { type: 'finance:Transaction[]', source: { call: 'bank.listTransactions', with: { since: '=state.goal' } } } },
  }));
  bad('types-part-with-mismatch.oad.json', 'expression.typeMismatch', '/parts/budget/with/goal', ledger('A part input is driven with a string, but the state it drives is a number.', {
    uses: { definitions: PART_USE },
    parts: { budget: { definition: 'budgetApp', with: { goal: '=env.timezone' } } },
  }));
  bad('types-can-input-mismatch.oad.json', 'expression.typeMismatch', '/surfaces/visual/views/home/body/props/disabled', ledger('A member of the input map of a can call is a string, but the action takes a number.', {
    actions: { add: addAction },
    surfaces: view({ control: 't:button', props: { label: 'Add', disabled: "=!can('add', { amount: 'many' })" } }),
  }));
  bad('types-config-mismatch.oad.json', 'expression.typeMismatch', '/capabilities/store/config/collection', ledger('A computed config member is a boolean, but the config field is a string.', {
    capabilities: { store: { contract: 't:store', description: 'Your items.', config: { collection: '=env.online' } } },
  }));
  bad('types-return-mismatch.oad.json', 'expression.typeMismatch', '/actions/act/steps/0/return', ledger('A computed return value is a string, but the action returns a number.', {
    actions: act([{ return: '=input.label' }], { output: 'number' }),
  }));
  bad('types-common-prop-mismatch.oad.json', 'expression.typeMismatch', '/surfaces/visual/views/home/body/props/hidden', ledger('A computed hidden prop is a number, not a boolean.', {
    surfaces: view({ control: 't:label', props: { text: 'Goal', hidden: '=state.goal' } }),
  }));
  bad('types-bind-mismatch.oad.json', 'expression.typeMismatch', '/surfaces/visual/views/home/body/bind/value', ledger('A text field is bound to a number.', {
    surfaces: view({ control: 't:field', props: { label: 'Goal' }, bind: { value: 'state.goal' } }),
  }));
  bad('types-once-mismatch.oad.json', 'expression.typeMismatch', '/actions/save/steps/0/once', ledger('A computed once is a number, not a string.', {
    capabilities: { store },
    grants: { write: { capability: 'store', scopes: ['store.write'], reason: 'Save items.' } },
    actions: { save: { description: 'Save.', steps: [{ call: 'store.save', with: { item: { id: 'a', name: 'A' } }, once: '=state.goal' }] } },
  }));
  bad('types-allow-not-boolean.oad.json', 'expression.typeMismatch', '/actions/act/allow', ledger('An action guard is a number, not a boolean.', {
    actions: act([], { allow: 'state.goal' }),
  }));
  bad('types-require-not-boolean.oad.json', 'expression.typeMismatch', '/actions/act/require/0/that', ledger('A requirement is a string, not a boolean.', {
    actions: act([], { require: [{ that: 'input.label', message: 'Give a label.' }] }),
  }));
  bad('types-if-not-boolean.oad.json', 'expression.typeMismatch', '/actions/act/steps/0/if', ledger('The condition of an if step is a list, not a boolean.', {
    actions: act([{ if: 'state.deposits', then: [{ set: 'state.goal', to: 0 }] }]),
  }));
  bad('types-where-not-boolean.oad.json', 'expression.typeMismatch', '/actions/act/steps/0/where', ledger('The condition of a remove is a number, not a boolean.', {
    actions: act([{ remove: 'state.deposits', where: 'item.amount' }]),
  }));
  bad('types-when-not-boolean.oad.json', 'expression.typeMismatch', '/surfaces/visual/views/home/body/when', ledger('The when of a node is a number, not a boolean.', {
    surfaces: view({ control: 't:label', when: 'state.goal', props: { text: 'Goal' } }),
  }));
  bad('types-becomes-not-boolean.oad.json', 'expression.typeMismatch', '/rules/watch/when/becomes', ledger('A becomes trigger is a number, not a boolean.', {
    rules: { watch: { description: 'Watch the goal.', when: { becomes: 'state.goal' }, do: [{ set: 'state.goal', to: 0 }] } },
  }));
  bad('types-rule-if-not-boolean.oad.json', 'expression.typeMismatch', '/rules/watch/if', ledger('The condition of a rule is a string, not a boolean.', {
    rules: { watch: { description: 'Watch the goal.', when: { changes: 'state.goal' }, if: "'yes'", do: [{ set: 'state.goal', to: 0 }] } },
  }));
  bad('types-source-when-not-boolean.oad.json', 'expression.typeMismatch', '/state/recent/source/when', ledger('The when of a source is a number, not a boolean.', {
    capabilities: { bank },
    grants: { readBank },
    state: { recent: { type: 'finance:Transaction[]', source: { call: 'bank.listTransactions', when: 'state.goal' } } },
  }));
  bad('types-grant-where-not-boolean.oad.json', 'expression.typeMismatch', '/grants/readBank/where', ledger('A grant condition is a string, not a boolean.', {
    capabilities: { bank },
    grants: { readBank: { ...readBank, where: 'input.since' } },
  }));
  const payFlow = (on: Doc): Doc => ({ checkout: { description: 'A checkout.', initial: 'shopping', states: { shopping: { on: { pay: { to: 'paid', ...on } } }, paid: { final: true } } } });
  bad('types-transition-if-not-boolean.oad.json', 'expression.typeMismatch', '/flows/checkout/states/shopping/on/pay/if', ledger('The condition of a transition is a number, not a boolean.', {
    flows: payFlow({ if: 'state.goal' }),
  }));
  bad('types-transition-allow-not-boolean.oad.json', 'expression.typeMismatch', '/flows/checkout/states/shopping/on/pay/allow', ledger('The guard of a transition is a map, not a boolean.', {
    flows: payFlow({ allow: 'state.policy' }),
  }));
  bad('types-each-not-list.oad.json', 'expression.typeMismatch', '/actions/act/steps/0/each', ledger('An each step iterates a number.', {
    actions: act([{ each: 'state.goal', do: [{ set: 'state.goal', to: '=index' }] }]),
  }));
  bad('types-node-each-not-list.oad.json', 'expression.typeMismatch', '/surfaces/visual/views/home/body/each/in', ledger('A node repeats over a map.', {
    surfaces: view({ control: 't:label', each: { in: 'state.policy', as: 'p', key: 'p' }, props: { text: 'Policy' } }),
  }));

  // Unknown members under a root and below an entry or a local name
  bad('types-unknown-env.oad.json', 'expression.unknownMember', '/state/zone/derive', ledger('An expression reads an env member that does not exist.', {
    state: { zone: { type: 'string', derive: 'env.timezon' } },
  }));
  bad('types-unknown-user.oad.json', 'expression.unknownMember', '/actions/act/allow', ledger('An action guard reads a user member that does not exist.', {
    actions: act([], { allow: "user.emial != ''" }),
  }));
  bad('types-unknown-error.oad.json', 'expression.unknownMember', '/actions/act/steps/0/onError/0/to', ledger('An onError step reads an error member that does not exist.', {
    state: { problem: { type: 'string?', initial: null } },
    actions: { ...act([{ run: 'add', with: { amount: 1 }, onError: [{ set: 'state.problem', to: '=error.cod' }] }]), add: addAction },
  }));
  bad('types-unknown-handler-event.oad.json', 'expression.unknownMember', '/surfaces/visual/views/home/body/on/change/to', ledger('A handler reads a member the control event payload does not have.', {
    surfaces: view({ control: 't:field', props: { label: 'Draft' }, on: { change: { set: 'view.draft', to: '=event.vlue' } } }, { state: { draft: { type: 'string?', initial: null } } }),
  }));
  bad('types-unknown-rule-event.oad.json', 'expression.unknownMember', '/rules/onPosted/do/0/to', ledger('A rule reads a member its capability event payload does not have.', {
    capabilities: { bank },
    grants: { readBank },
    rules: { onPosted: { description: 'Raise the goal.', when: { event: 'bank.posted' }, do: [{ set: 'state.goal', to: '=event.amout' }] } },
  }));
  bad('types-unknown-part-member.oad.json', 'expression.unknownMember', '/state/left/derive', ledger('An expression reads a part member other than state.', {
    uses: { definitions: PART_USE },
    parts: { budget: { definition: 'budgetApp' } },
    state: { left: { type: 'number', derive: 'parts.budget.saved' } },
  }));
  bad('types-path-unknown-member.oad.json', 'expression.unknownMember', '/actions/act/steps/0/set', ledger('A write target names a member that a closed catalog type does not name.', {
    actions: act([{ set: 'state.policy.versoin', to: 2 }]),
  }));
  bad('types-selector-field-unknown.oad.json', 'expression.unknownMember', '/actions/act/steps/0/set', ledger('A selector compares a member that the closed element type does not name.', {
    actions: act([{ set: 'state.deposits[idd=input.label].memo', to: 'x' }]),
  }));
  bad('types-call-as-unknown-member.oad.json', 'expression.unknownMember', '/actions/act/steps/1/to', ledger('A step reads a member that the output of an earlier call does not have.', {
    capabilities: { bank },
    grants: { readBank },
    actions: act([{ call: 'bank.summary', as: 'sum' }, { set: 'state.goal', to: '=sum.totl' }]),
  }));
  bad('types-each-as-unknown-member.oad.json', 'expression.unknownMember', '/actions/act/steps/0/do/0/to', ledger('An each step reads a member that its element does not have.', {
    actions: act([{ each: 'state.deposits', as: 'd', do: [{ set: 'state.goal', to: '=d.amont' }] }]),
  }));
  bad('types-let-unknown-member.oad.json', 'expression.unknownMember', '/actions/act/steps/1/to', ledger('A step reads a member that the value of a let does not have.', {
    actions: act([{ let: 'p', to: '=state.policy' }, { set: 'state.goal', to: '=p.versoin' }]),
  }));
  bad('types-item-unknown-member.oad.json', 'expression.unknownMember', '/actions/act/steps/0/where', ledger('The condition of a remove reads a member the elements do not have.', {
    actions: act([{ remove: 'state.deposits', where: 'item.amont < 0' }]),
  }));
  bad('types-slot-unknown-member.oad.json', 'expression.unknownMember', '/surfaces/visual/views/home/body/slots/row/props/text', ledger('A slot template reads a member its scope variable does not have.', {
    surfaces: view({ control: 't:repeat', props: { items: '=state.deposits' }, slots: { row: { control: 't:label', props: { text: '=item.nam' } } } }),
  }));

  bad('types-literal-through-union.oad.json', 'value.typeMismatch', '/actions/act/steps/0/to', ledger('A literal written through a type of alternatives is a number, but every alternative that names the member makes it a string.', {
    types: {
      Payment: {
        oneOf: [
          { type: 'object', properties: { kind: { const: 'card' }, last4: { type: 'string' } }, additionalProperties: false },
          { type: 'object', properties: { kind: { const: 'cash' } }, additionalProperties: false },
        ],
      },
    },
    state: { payment: { type: 'Payment?', initial: null } },
    actions: act([{ set: 'state.payment.last4', to: 4242 }]),
  }));

  // What an action or a code module gives back
  const quiet = { description: 'Gives nothing back.', steps: [] };
  bad('types-run-as-without-return.oad.json', 'expression.unknownMember', '/actions/act/steps/1/to', ledger('An action that declares no output and never returns gives back null, so its fallback is all a step can read.', {
    actions: { ...act([{ run: 'quiet', as: 'r', orElse: { score: 0 } }, { set: 'state.goal', to: '=r.bonus' }]), quiet },
  }));
  bad('types-reply-output-without-return.oad.json', 'expression.unknownMember', '/surfaces/voice/intents/stay/reply', ledger('A reply reads a member that neither the output of an action that never returns nor its fallback has.', {
    actions: { quiet },
    surfaces: { voice: { intents: { stay: { action: 'quiet', examples: ['stay'], reply: '=`${default(output, {score: 0}).bonus}`' } } } },
  }));
  bad('types-code-as-declared-output.oad.json', 'expression.typeMismatch', '/actions/act/steps/1/to', ledger('A step reads a member of the result of a code module whose declared output is a number.', {
    code: { score: { description: 'Scores a word.', runtime: 'js', input: { word: { type: 'string' } }, output: 'number', source: 'export default ({ word }) => word.length' } },
    grants: { scoring: { code: 'score', reason: 'Scores words.' } },
    actions: act([{ code: 'score', with: { word: '=input.label' }, as: 'r' }, { set: 'state.goal', to: '=r.score' }]),
  }));
  bad('types-bind-output-mismatch.oad.json', 'expression.typeMismatch', '/surfaces/visual/views/home/body/bind/picked', ledger('A control output is written into a closed type that does not name all its members.', {
    types: { Ref: { type: 'object', properties: { id: { type: 'string' } }, additionalProperties: false } },
    state: { ref: { type: 'Ref?', initial: null } },
    surfaces: view({ control: 'finance:picker', props: { label: 'Pick' }, bind: { picked: 'state.ref' } }),
  }));

  // The members of a can input that read list-macro and let variables
  const rows = { types: { Row: { type: 'object', properties: { qty: { type: 'integer' }, name: { type: 'string' } }, additionalProperties: false } } };
  const rowState = { rows: { type: 'Row[]', initial: [] }, grid: { type: { type: 'array', items: { type: 'array', items: { $ref: '#/types/Row' } } }, initial: [] } };
  bad('types-can-macro-member.oad.json', 'expression.typeMismatch', '/surfaces/visual/views/home/body/props/text', ledger('can is asked about each row with a string for a number input.', {
    ...rows,
    state: rowState,
    actions: { add: addAction },
    surfaces: view({ control: 't:label', props: { text: "=`${size(state.rows.filter(row, can('add', { amount: row.name })))}`" } }),
  }));
  bad('types-can-let-member.oad.json', 'expression.typeMismatch', '/surfaces/visual/views/home/body/props/text', ledger('can is asked with a string, read through a let, for a number input.', {
    ...rows,
    state: rowState,
    actions: { add: addAction },
    surfaces: view({ control: 't:label', props: { text: "=`${let(first, state.rows[0], can('add', { amount: first.name }))}`" } }),
  }));
  bad('types-can-nested-macro-member.oad.json', 'expression.typeMismatch', '/surfaces/visual/views/home/body/props/text', ledger('can is asked about each cell of a grid with a string for a number input.', {
    ...rows,
    state: rowState,
    actions: { add: addAction },
    surfaces: view({ control: 't:label', props: { text: "=`${state.grid.all(line, line.exists(cell, can('add', { amount: cell.name })))}`" } }),
  }));

  // Operators, functions and macros
  bad('types-operator-mismatch.oad.json', 'expression.typeMismatch', '/state/note/derive', ledger('An expression adds a number and a string.', {
    state: { note: { type: 'string', derive: "state.goal + ' left'" } },
  }));
  bad('types-function-mismatch.oad.json', 'expression.typeMismatch', '/state/count/derive', ledger('An expression takes the size of a number.', {
    state: { count: { type: 'number', derive: 'size(state.goal)' } },
  }));
  bad('types-macro-mismatch.oad.json', 'expression.typeMismatch', '/state/count/derive', ledger('A filter keeps the elements for which a number holds.', {
    state: { count: { type: 'number', derive: 'size(state.deposits.filter(d, d.amount))' } },
  }));

  // Assets
  const shows = (description: string, assets: Doc): Doc => fixture(description, { ...CORE_USES, assets, surfaces: view(showsImage('asset:logo'), { title: 'Home' }) });
  bad('asset-digest-mismatch.oad.json', 'asset.digestMismatch', '/assets/logo/digest', shows('The digest of the bytes of an asset\'s data is not the digest its entry gives.', { logo: { ...LOGO, digest: digestBytesSync(png(5, 5)) } }));
  bad('asset-unrecognized.oad.json', 'asset.unrecognized', '/assets/logo/data', shows('The bytes of an asset\'s data are text, not a PNG, JPEG, WebP or GIF picture.', { logo: rawAsset('image/png', new TextEncoder().encode('This text is not a picture.')) }));
  bad('asset-type-mismatch.oad.json', 'asset.typeMismatch', '/assets/logo/type', shows('The bytes of an asset\'s data are a GIF picture, but its type says image/png.', { logo: { ...asset(gif(2, 2)), type: 'image/png' } }));
  bad('asset-too-large.oad.json', 'asset.tooLarge', '/assets/logo/data', shows('The header of the picture in an asset\'s data gives a width of 5000 pixels, more than 4096.', { logo: rawAsset('image/png', pngHeaderOnly(5000, 10)) }));
  bad('asset-size-mismatch.oad.json', 'asset.sizeMismatch', '/assets/logo/width', shows('An asset\'s width is 8, but the picture in its data is 4 pixels wide.', { logo: { ...LOGO, width: 8 } }));
  bad('asset-unknown.oad.json', 'asset.unknown', '/surfaces/visual/views/home/body/props/source', fixture('An image names asset:logo, but the definition has no asset of that name.', { ...CORE_USES, surfaces: view(showsImage('asset:logo'), { title: 'Home' }) }));
  bad('asset-unused.oad.json', 'asset.unused', '/assets/spare', shows('No remote prop names asset:spare, and none holds an expression that could.', { logo: LOGO, spare: asset(jpeg(8, 8), false) }));
  bad('asset-count-beyond-floor.oad.json', 'asset.countBeyondFloor', '/assets', fixture('The definition has 65 assets, one more than every host accepts; it is valid, and the check warns.', {
    ...CORE_USES,
    assets: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`frame${i}`, asset(webpLossless(2, 2 + i), false)])),
    state: { frame: { type: 'integer', initial: 0 } },
    surfaces: view(showsImage('=`asset:frame${state.frame}`', 'The current frame'), { title: 'Home' }),
  }));

  // Texts in several languages
  const EN = { appName: 'Trip counter' };
  const FR = { appName: 'Compteur de voyages' };
  const WELCOME = { en: { ...EN, welcome: 'Welcome back, {name}' }, fr: { ...FR, welcome: 'Bon retour, {name}' } };
  const texts = (description: string, localization: Doc, extra: Doc = {}): Doc => ({
    oad: '0.2',
    id: 'com.example.semantic-texts',
    version: '1.0.0',
    meta: { name: "=t('appName')", description },
    ...extra,
    localization,
  });
  const greets = (expression: string, extra: Doc = {}): Doc => ({ state: { ...extra, greeting: { type: 'string', derive: expression } } });
  bad('localization-tag-invalid.oad.json', 'localization.tagInvalid', '/localization/strings/fr_FR', texts('A language of the table is written fr_FR, with an underscore, which is not a language tag.', { default: 'en', strings: { en: EN, fr_FR: FR } }));
  bad('localization-default-missing.oad.json', 'localization.defaultMissing', '/localization/strings', texts('The default language is en, but strings has tables only for en-US and fr.', { default: 'en', strings: { 'en-US': EN, fr: FR } }));
  bad('localization-entry-invalid.oad.json', 'localization.entryInvalid', '/localization/strings/en/welcome', texts('The English text of welcome opens a blank with { and never closes it.', {
    default: 'en',
    strings: { en: { ...EN, welcome: 'Welcome back, {name' }, fr: WELCOME.fr },
  }, greets("t('welcome', { name: 'Ana' })")));
  bad('localization-key-unknown.oad.json', 'localization.keyUnknown', '/state/greeting/derive', texts('An expression names the key welcom, which the default language does not have.', { default: 'en', strings: WELCOME }, greets("t('welcom', { name: 'Ana' })", { welcomeShown: { type: 'string', derive: "t('welcome', { name: 'Ana' })" } })));
  bad('localization-key-unknown-without-table.oad.json', 'localization.keyUnknown', '/meta/name', {
    oad: '0.2',
    id: 'com.example.semantic-texts',
    version: '1.0.0',
    meta: { name: "=t('appName')", description: 'The name of the app refers to the key appName, but the definition has no localization at all.' },
  });
  bad('localization-values-mismatch.oad.json', 'localization.valuesMismatch', '/state/greeting/derive', texts('An expression shows welcome without a value for its blank name.', { default: 'en', strings: WELCOME }, greets("t('welcome')")));
  bad('localization-values-boolean.oad.json', 'localization.valuesMismatch', '/state/greeting/derive', texts('An expression gives a boolean for the blank name, which welcome shows in its text.', { default: 'en', strings: WELCOME }, greets("t('welcome', { name: state.member })", { member: { type: 'boolean', initial: false } })));
  bad('localization-blank-unknown.oad.json', 'localization.blankUnknown', '/localization/strings/fr/welcome', texts('The French text of welcome shows the blank nom, which the English entry does not have.', {
    default: 'en',
    strings: { en: WELCOME.en, fr: { ...FR, welcome: 'Bon retour, {nom}' } },
  }, greets("t('welcome', { name: 'Ana' })")));
  bad('localization-fixed-needs-plain-text.oad.json', 'localization.fixedNeedsPlainText', '/state/trips/description', texts('The description of a state entry refers to a text that holds a blank, which a fixed text cannot fill.', {
    default: 'en',
    strings: { en: { ...EN, tripsDescription: 'Trips planned by {name}' }, fr: { ...FR, tripsDescription: 'Voyages prévus par {name}' } },
  }, { state: { trips: { type: 'number', initial: 0, description: "=t('tripsDescription')" } } }));
  bad('localization-untranslated.oad.json', 'localization.untranslated', '/localization/strings/fr', texts('The French table has no text for welcome.', { default: 'en', strings: { en: WELCOME.en, fr: FR } }, greets("t('welcome', { name: 'Ana' })")));
  bad('localization-key-not-in-default.oad.json', 'localization.keyNotInDefault', '/localization/strings/fr', texts('The French table has a key farewell that the default language does not have.', { default: 'en', strings: { en: EN, fr: { ...FR, farewell: 'Au revoir' } } }));
  bad('localization-key-unused.oad.json', 'localization.keyUnused', '/localization/strings/en', texts('No expression and no fixed-text reference names the key farewell.', { default: 'en', strings: { en: { ...EN, farewell: 'Goodbye for now' }, fr: { ...FR, farewell: 'Au revoir' } } }));
  bad('localization-same-as-default.oad.json', 'localization.sameAsDefault', '/localization/strings/fr', texts('The French text of appName is the English text, untranslated.', { default: 'en', strings: { en: EN, fr: EN } }));
  bad('localization-script-unclear.oad.json', 'localization.scriptUnclear', '/localization/strings/zh', texts('A language of the table is zh, which does not say whether it is written in Simplified or Traditional characters.', { default: 'en', strings: { en: EN, zh: { appName: '旅程计数器' } } }));
  bad('localization-fixed-text-form.oad.json', 'localization.fixedTextForm', '/state/trips/description', texts('A description is written =t( \'appName\') with a space, so it is shown as these characters, not as a text of the table.', { default: 'en', strings: { en: EN, fr: FR } }, {
    state: { trips: { type: 'number', initial: 0, description: "=t( 'appName')" } },
  }));
  bad('localization-direction-undeclared.oad.json', 'localization.directionUndeclared', '', fixture('The texts people see are in Arabic, but the definition does not say its language.', {
    meta: { name: 'دفتر الرحلات', description: 'The texts people see are in Arabic, but the definition does not say its language.' },
    surfaces: { visual: { start: 'trips', views: {
      trips: { title: 'الرحلات', body: { control: 't:label', props: { text: 'لا توجد رحلات بعد' } } },
      plans: { title: 'الخطط', body: { control: 't:label', props: { text: 'خطط رحلتك القادمة' } } },
      settings: { title: 'الإعدادات', body: { control: 't:label', props: { text: 'اختر عملتك' } } },
    } } },
  }));
  const tags = ['en', ...Array.from({ length: 64 }, (_, i) => `${'abc'[Math.floor(i / 26)]}${'abcdefghijklmnopqrstuvwxyz'[i % 26]}`)];
  bad('localization-languages-beyond-floor.oad.json', 'localization.languagesBeyondFloor', '/localization/strings', texts('The table has 65 languages, one more than every host accepts; it is valid, and the check warns.', {
    default: 'en',
    strings: Object.fromEntries(tags.map((tag) => [tag, { appName: 'App' }])),
  }));
  // With appName, the English table has 2,001 keys.
  const many = Array.from({ length: 2000 }, (_, i) => `k${String(i).padStart(4, '0')}`);
  bad('localization-keys-beyond-floor.oad.json', 'localization.keysBeyondFloor', '/localization/strings/en', texts('The English table has 2,001 keys, one more than every host accepts in one language; it is valid, and the check warns.', {
    default: 'en',
    strings: { en: { ...EN, ...Object.fromEntries(many.map((key) => [key, `Line ${key}`])) } },
  }, { state: { lines: { type: 'string[]', initial: many.map((key) => `=t('${key}')`) } } }));
  bad('localization-text-beyond-floor.oad.json', 'localization.textBeyondFloor', '/localization/strings/en/story', texts('The English text of story is 2,001 characters, one more than every host accepts in one text; it is valid, and the check warns.', {
    default: 'en',
    strings: { en: { ...EN, story: 'a'.repeat(2001) } },
  }, greets("t('story')")));
  bad('localization-done-too-long.oad.json', 'action.doneTooLong', '/actions/save/done/message', texts('The French text of the done message of save is longer than a host shows on one line.', {
    default: 'en',
    strings: { en: { ...EN, saved: 'Trip saved.' }, fr: { ...FR, saved: `Voyage enregistré. ${'Vous pourrez le modifier plus tard depuis la liste de vos voyages. '.repeat(3)}` } },
  }, {
    state: { trips: { type: 'number', initial: 0 } },
    actions: { save: { description: 'Save a trip.', steps: [{ set: 'state.trips', to: '=state.trips + 1' }], done: { message: "=t('saved')" } } },
  }));
  bad('localization-heading-repeats-title.oad.json', 'view.headingRepeatsTitle', '/surfaces/visual/views/home/body', texts('In French, the heading at the top of the view says what the view\'s title says.', {
    default: 'en',
    strings: { en: { ...EN, homeTitle: 'Trips', homeHeading: 'Your trips' }, fr: { ...FR, homeTitle: 'Voyages', homeHeading: 'Voyages' } },
  }, {
    ...CORE_USES,
    surfaces: { visual: { start: 'home', views: { home: { title: "=t('homeTitle')", body: { control: 'core:heading', props: { value: "=t('homeHeading')" } } } } } },
  }));

  // Design systems, checked against the registry
  const design = (description: string, extra: Doc): Doc => ({
    oadDesign: '0.2',
    id: 'com.example.semantic-design-fixture',
    version: '1.0.0',
    meta: { name: 'Design fixture', description },
    tokens: {
      color: Object.fromEntries(REQUIRED_COLORS.map((n) => [n, '#336699'])),
      space: { small: 4, medium: 8, large: 16 },
    },
    ...extra,
  });
  bad('design-unknown-contract.oaddesign.json', 'design.unknownContract', `/variants/${CATALOG_ID}:slider`, design('A variant names a control the catalog does not have.', {
    variants: { [`${CATALOG_ID}:slider`]: { wide: { label: 'x' } } },
  }));
  bad('design-unknown-variant-prop.oaddesign.json', 'design.unknownVariantProp', `/variants/${CATALOG_ID}:button/primary/emphasis`, design('A variant preset sets a prop the control does not declare.', {
    variants: { [`${CATALOG_ID}:button`]: { primary: { emphasis: 'high' } } },
  }));
  bad('design-unknown-mode-token.oaddesign.json', 'design.unknownModeToken', '/modes/dark/color/glow', design('A mode introduces a color token the base tokens do not define.', {
    modes: { dark: { color: { surface: '#121212', glow: '#ffffff' } } },
  }));

  return out;
}

function serialize(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** Every fixture file, keyed by its path relative to conformance/0.2/semantic. */
export function semanticFixtures(): Map<string, string> {
  const files = new Map<string, string>();
  for (const [name, doc] of Object.entries(registry())) files.set(`registry/${name}`, serialize(doc));
  for (const [name, doc] of Object.entries(valid())) files.set(`valid/${name}`, serialize(doc));
  const manifest: ManifestEntry[] = [];
  for (const { entry, doc } of invalid()) {
    files.set(`invalid/${entry.file}`, serialize(doc));
    const violates = String((doc['meta'] as Doc)['description']);
    manifest.push({ file: entry.file, code: entry.code, pointer: entry.pointer, violates });
  }
  files.set('invalid/manifest.json', serialize(manifest));
  return files;
}

/** The default output folder, conformance/0.2/semantic in this repository. */
export const SEMANTIC_DIR = fileURLToPath(new URL('../../../conformance/0.2/semantic/', import.meta.url));

/** Writes the fixtures, removing stale files from the folders the script owns. */
export function writeSemanticFixtures(dir: string = SEMANTIC_DIR): number {
  const files = semanticFixtures();
  for (const folder of FIXTURE_FOLDERS) {
    mkdirSync(join(dir, folder), { recursive: true });
    for (const name of readdirSync(join(dir, folder))) {
      if (!files.has(`${folder}/${name}`)) rmSync(join(dir, folder, name));
    }
  }
  for (const [path, text] of files) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return files.size;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const count = writeSemanticFixtures();
  console.log(`wrote ${count} files to ${SEMANTIC_DIR}`);
}
