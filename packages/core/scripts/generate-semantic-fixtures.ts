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
          props: { label: { type: 'string', description: 'What the button does.' } },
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
          operations: { get: { description: 'Fetch a path.', input: { path: { type: 'string' } }, output: 'any', scope: 'web.read', effect: 'read' } },
          scopes: { 'web.read': { description: 'Fetch from this origin.', sensitivity: 'medium' } },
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
    'broken-part.oad.json': definition('com.example.semantic-broken', 'An included definition that is not itself conforming: it reads a state entry that does not exist.', {
      state: { total: { type: 'number', derive: 'state.missing + 1' } },
    }),
    'cycle-a.oad.json': definition('com.example.semantic-cycle-a', 'Includes cycle-b, which includes this definition again.', includes('com.example.semantic-cycle-b')),
    'cycle-b.oad.json': definition('com.example.semantic-cycle-b', 'Includes cycle-a, which includes this definition again.', includes('com.example.semantic-cycle-a')),
  };
  for (let i = 1; i <= 9; i++) {
    files[`deep-${i}.oad.json`] = definition(`com.example.semantic-deep-${i}`, `Level ${i} of a chain of nine included definitions.`, i < 9 ? includes(`com.example.semantic-deep-${i + 1}`) : {});
  }
  return files;
}

// Valid definitions: no diagnostic at all, not even a warning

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
  };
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
  bad('config-missing.oad.json', 'field.missing', '/capabilities/store', fixture('Capability config omits a required config field.', {
    capabilities: { store: { contract: 't:store', description: 'Your items.' } },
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
