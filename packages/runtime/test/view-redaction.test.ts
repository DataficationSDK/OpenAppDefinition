/**
 * Redaction through the values the runtime does not follow from write to
 * write: view state, a handler's `event` and the names a presenter passes
 * in. Each counts as computed from what the definition gives the control or
 * writes to the entry, including the sensitive exported state of a part.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CORE, TEST, alice, approveAll, bob, def, loadOk, openSession, testRegistry } from './helpers.ts';
import { Host, ManualClock, MemoryStorage, SeededRandom } from '../src/index.ts';
import type { App } from '../src/index.ts';

const PIN = 'PIN-4242';
const BODY = '/surfaces/visual/views/home/body/children';

function vault(scope: 'instance' | 'user') {
  return {
    oad: '0.2',
    id: 'com.example.vault',
    version: '1.0.0',
    meta: { name: 'Vault', description: 'V.' },
    uses: { catalogs: { core: CORE, t: TEST } },
    state: { pin: { type: 'string', initial: PIN, sensitive: true, description: 'P.', ...(scope === 'user' ? { scope: 'user' } : {}) } },
    exports: { state: ['pin'] },
  };
}

const viaPart = def({
  uses: { catalogs: { core: CORE, t: TEST }, definitions: { v: { id: 'com.example.vault', version: '^1.0.0' } } },
  parts: { vault: { definition: 'v' } },
  state: { notes: { type: 'string[]', initial: [] } },
  actions: { note: { description: 'N.', input: { v: { type: 'string', description: 'v' } }, steps: [{ append: 'state.notes', value: '=input.v' }] } },
  surfaces: {
    visual: {
      start: 'home',
      views: {
        home: {
          state: { copy: { type: 'string', initial: '' } },
          body: {
            control: 'core:stack',
            children: [
              { control: 'core:button', props: { label: 'A' }, on: { press: [{ set: 'view.copy', to: '=parts.vault.state.pin' }, { run: 'note', with: { v: '=view.copy' } }] } },
              { control: 'core:textInput', props: { label: 'B', value: '=parts.vault.state.pin' }, on: { change: [{ run: 'note', with: { v: "=default(event.value, '')" } }] } },
            ],
          },
        },
      },
    },
  },
});

function noteInputs(host: Host): unknown[] {
  return host.audit.query({ kind: 'action' }).filter((r) => (r.data as { action?: string }).action === 'note' && (r.data as { phase?: string }).phase === 'invoke').map((r) => (r.data as { input: unknown }).input);
}

async function runBoth(a: App): Promise<void> {
  const init = a.initialViewState('home');
  const ctx = { surface: 'visual' as const, view: {}, viewState: init.ok ? init.state : {} };
  const rA = await a.dispatch(`${BODY}/0/on/press`, ctx);
  const rB = await a.dispatch(`${BODY}/1/on/change`, { ...ctx, event: { value: PIN } });
  assert.equal(rA.ok, true);
  assert.equal(rB.ok, true);
}

for (const scope of ['instance', 'user'] as const) {
  test(`a part's sensitive export (${scope}) carried by view state or an event is redacted, for the owner and for a member`, async () => {
    const clock = new ManualClock('2026-03-02T09:00:00Z');
    const host = new Host({ registry: testRegistry([vault(scope)]), approver: approveAll, random: new SeededRandom(7), clock, storage: new MemoryStorage() });
    const owner = await loadOk(host, viaPart, alice, 'x');
    await owner.open('visual');
    await runBoth(owner);
    const member = await openSession(host, owner, bob);
    await member.open('visual');
    await runBoth(member);
    assert.deepEqual(noteInputs(host), [{ v: '[redacted]' }, { v: '[redacted]' }, { v: '[redacted]' }, { v: '[redacted]' }]);
    assert.equal(JSON.stringify(host.audit.query({})).includes(PIN), false);
    // The owner reads every record in full, the member's among them: still redacted.
    const read = owner.audit({ kind: 'action', limit: 500 }).records.filter((r) => 'data' in r && (r.data as { phase?: string }).phase === 'invoke');
    assert.equal(read.length, 4);
    assert.equal(JSON.stringify(read).includes(PIN), false);
    assert.equal(JSON.stringify(member.audit({ limit: 500 })).includes(PIN), false);
  });
}

const H = '/surfaces/visual/views/home/body/children';

/** One view whose controls are each given clean or sensitive values; `note` records what it is passed. */
function controls() {
  return def({
    state: {
      pin: { type: 'string', initial: PIN, sensitive: true },
      secrets: { type: 'string[]', initial: ['S-1', 'S-2'], sensitive: true },
      plain: { type: 'string[]', initial: ['P-1', 'P-2'] },
      notes: { type: 'string[]', initial: [] },
    },
    actions: { note: { description: 'N.', input: { v: { type: 'any', description: 'v' } }, steps: [{ append: 'state.notes', value: "=string(input.v)" }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            state: { copy: { type: 'string', initial: '' }, draft: { type: 'string', initial: '' }, relay: { type: 'string', initial: '' } },
            body: {
              control: 'core:stack',
              children: [
                // 0: given nothing sensitive: what the person typed is recorded in full.
                { control: 'core:textInput', props: { label: 'Note' }, on: { change: [{ run: 'note', with: { v: "=default(event.value, '')" } }] } },
                // 1: the same control bound to the sensitive entry.
                { control: 'core:textInput', props: { label: 'Pin' }, bind: { value: 'state.pin' }, on: { change: [{ run: 'note', with: { v: "=default(event.value, '')" } }] } },
                // 2: a form whose field shows the pin: its submit carries the field's label.
                { control: 'core:form', props: {}, on: { submit: [{ run: 'note', with: { v: '=event' } }] }, children: [{ control: 'core:textInput', props: { label: 'Pin' }, bind: { value: 'state.pin' } }] },
                // 3: a form whose field holds only the draft.
                { control: 'core:form', props: {}, on: { submit: [{ run: 'note', with: { v: '=event' } }] }, children: [{ control: 'core:textInput', props: { label: 'Draft' }, bind: { value: 'view.draft' } }] },
                // 4 and 5: a repeat over a sensitive list and over a clean one.
                { control: 'core:button', each: { in: 'state.secrets', as: 's' }, props: { label: '=s' }, on: { press: [{ run: 'note', with: { v: '=s' } }] } },
                { control: 'core:button', each: { in: 'state.plain' }, props: { label: '=item' }, on: { press: [{ run: 'note', with: { v: '=item' } }] } },
                // 6 and 7: view state written from the pin by one handler and read by another; 8 relays it into another entry.
                { control: 'core:button', props: { label: 'Copy' }, on: { press: [{ set: 'view.copy', to: '=state.pin' }] } },
                { control: 'core:button', props: { label: 'Send' }, on: { press: [{ run: 'note', with: { v: '=view.copy' } }] } },
                { control: 'core:button', props: { label: 'Relay' }, on: { press: [{ set: 'view.relay', to: '=view.copy' }] } },
                { control: 'core:button', props: { label: 'Send relay' }, on: { press: [{ run: 'note', with: { v: '=view.relay' } }] } },
                { control: 'core:button', props: { label: 'Send draft' }, on: { press: [{ run: 'note', with: { v: '=view.draft' } }] } },
                // 11: a list control's item template is given what the list was given.
                { control: 'core:list', props: { items: '=state.secrets' }, slots: { item: { control: 'core:button', props: { label: '=item' }, on: { press: [{ run: 'note', with: { v: '=item' } }] } } } },
              ],
            },
          },
        },
      },
    },
  });
}

test('what a control reports is labelled by what the control was given, not by the whole definition', async () => {
  const { makeHost } = await import('./helpers.ts');
  const { host } = makeHost();
  const a = await loadOk(host, controls(), alice, 'c');
  await a.open('visual');
  const ctx = { surface: 'visual' as const, view: {}, viewState: { copy: '', draft: 'my draft', relay: '' } };
  const last = (): unknown => noteInputs(host).at(-1);
  const run = async (pointer: string, extra: Record<string, unknown> = {}): Promise<unknown> => {
    const r = await a.dispatch(`${H}/${pointer}`, { ...ctx, ...extra });
    assert.equal(r.ok, true, pointer);
    return last();
  };
  assert.deepEqual(await run('0/on/change', { event: { value: 'buy milk' } }), { v: 'buy milk' });
  assert.deepEqual(await run('1/on/change', { event: { value: 'buy milk' } }), { v: '[redacted]' });
  assert.deepEqual(await run('2/on/submit', { event: {} }), { v: '[redacted]' });
  assert.deepEqual(await run('3/on/submit', { event: {} }), { v: {} });
  assert.deepEqual(await run('4/on/press', { locals: { s: 'S-1', index: 0 } }), { v: '[redacted]' });
  assert.deepEqual(await run('5/on/press', { locals: { item: 'P-1', index: 0 } }), { v: 'P-1' });
  const copied = await a.dispatch(`${H}/6/on/press`, ctx);
  assert.ok(copied.ok);
  const withCopy = { viewState: copied.ok ? copied.viewState : {} };
  assert.deepEqual(await run('7/on/press', withCopy), { v: '[redacted]' });
  const relayed = await a.dispatch(`${H}/8/on/press`, { ...ctx, ...withCopy });
  assert.ok(relayed.ok);
  assert.deepEqual(await run('9/on/press', { viewState: relayed.ok ? relayed.viewState : {} }), { v: '[redacted]' });
  assert.deepEqual(await run('10/on/press'), { v: 'my draft' });
  assert.deepEqual(await run('11/slots/item/on/press', { locals: { item: 'S-2', index: 1 } }), { v: '[redacted]' });
  for (const secret of [PIN, 'S-1', 'S-2']) assert.equal(JSON.stringify(host.audit.query({})).includes(secret), false, secret);
});

/**
 * Repeats and slots nested in each other. A slot's template is given the
 * names its contract declares by the control that owns the slot; they hide
 * the same names of a repeat around it, and an inner repeat's or slot's
 * names hide them in turn. Each handler notes one value.
 */
function nested(scope: 'instance' | 'user') {
  const note = (v: string) => ({ control: 'core:button', props: { label: 'go' }, on: { press: [{ run: 'note', with: { v } }] } });
  const table = (items: string, cell: unknown, extra: Record<string, unknown> = {}) => ({ control: 'core:table', ...extra, props: { label: 'T', items, columns: [{ field: 'x', label: 'X', format: 'custom' }] }, slots: { cell } });
  return def({
    state: {
      secrets: { type: 'string[]', initial: ['S-1', 'S-2'], sensitive: true, ...(scope === 'user' ? { scope: 'user' } : {}) },
      plain: { type: 'string[]', initial: ['P-1', 'P-2'] },
      notes: { type: 'string[]', initial: [] },
    },
    actions: { note: { description: 'N.', input: { v: { type: 'any', description: 'v' } }, steps: [{ append: 'state.notes', value: '=string(input.v)' }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            body: {
              control: 'core:stack',
              children: [
                // 0, 1: a slot given a sensitive list, inside a repeat over a clean one with the same names.
                { control: 'core:list', each: { in: 'state.plain' }, props: { items: '=state.secrets' }, slots: { item: note('=item') } },
                { control: 'core:stack', each: { in: 'state.plain' }, children: [table('=state.secrets', note('=item'))] },
                // 2, 3: the other way round: a slot given a clean list inside a repeat over a sensitive one.
                { control: 'core:list', each: { in: 'state.secrets' }, props: { items: '=state.plain' }, slots: { item: note('=item') } },
                { control: 'core:stack', each: { in: 'state.secrets' }, children: [table('=state.plain', note('=item'))] },
                // 4, 5: a repeat whose `as` names a name the slot declares.
                table('=state.secrets', note('=value'), { each: { in: 'state.plain', as: 'value' } }),
                table('=state.plain', note('=value'), { each: { in: 'state.secrets', as: 'value' } }),
                // 6, 7: a name of the repeat around that the slot does not declare keeps its label.
                { control: 'core:list', each: { in: 'state.secrets', as: 's' }, props: { items: '=state.plain' }, slots: { item: note('=s') } },
                { control: 'core:list', each: { in: 'state.plain', as: 'p' }, props: { items: '=state.secrets' }, slots: { item: note('=p') } },
                // 8, 9: a repeat inside a slot's template hides the slot's names.
                { control: 'core:list', props: { items: '=state.plain' }, slots: { item: { control: 'core:stack', each: { in: 'state.secrets' }, children: [note('=item')] } } },
                { control: 'core:list', props: { items: '=state.secrets' }, slots: { item: { control: 'core:stack', each: { in: 'state.plain' }, children: [note('=item')] } } },
                // 10: a repeat inside a slot's template with names of its own: the slot's `item` is still the slot's.
                { control: 'core:list', props: { items: '=state.secrets' }, slots: { item: { control: 'core:stack', each: { in: 'state.plain', as: 'p' }, children: [note('=item')] } } },
                // 11, 12: a slot inside a slot.
                { control: 'core:list', props: { items: '=state.plain' }, slots: { item: { control: 'core:list', props: { items: '=state.secrets' }, slots: { item: note('=item') } } } },
                { control: 'core:list', props: { items: '=state.secrets' }, slots: { item: { control: 'core:list', props: { items: '=state.plain' }, slots: { item: note('=item') } } } },
                // 13, 14: a list macro whose variable is named like the slot's: inside it, the name is the macro's.
                { control: 'core:list', props: { items: '=state.secrets' }, slots: { item: note('=state.plain.map(item, item)') } },
                { control: 'core:list', each: { in: 'state.plain' }, props: { items: '=state.secrets' }, slots: { item: note('=[item].map(x, x)') } },
              ],
            },
          },
        },
      },
    },
  });
}

for (const scope of ['instance', 'user'] as const) {
  test(`a slot's own names carry what its control was given, whatever the names around it (${scope})`, async () => {
    const { makeHost } = await import('./helpers.ts');
    const { host } = makeHost();
    const owner = await loadOk(host, nested(scope), alice, 'n');
    const member = await openSession(host, owner, bob);
    for (const a of [owner, member]) {
      await a.open('visual');
      const ctx = { surface: 'visual' as const, view: {}, viewState: {} };
      const run = async (pointer: string, locals: Record<string, unknown>): Promise<unknown> => {
        const r = await a.dispatch(`${H}/${pointer}`, { ...ctx, locals });
        assert.equal(r.ok, true, pointer);
        return noteInputs(host).at(-1);
      };
      const R = { v: '[redacted]' };
      // The presenter passes the innermost names, as it would.
      assert.deepEqual(await run('0/slots/item/on/press', { item: 'S-2', index: 1 }), R);
      assert.deepEqual(await run('1/children/0/slots/cell/on/press', { item: 'S-1', index: 0, column: {}, value: 'S-1' }), R);
      assert.deepEqual(await run('2/slots/item/on/press', { item: 'P-2', index: 1 }), { v: 'P-2' });
      assert.deepEqual(await run('3/children/0/slots/cell/on/press', { item: 'P-1', index: 0, column: {}, value: 'P-1' }), { v: 'P-1' });
      assert.deepEqual(await run('4/slots/cell/on/press', { value: 'S-1', item: 'S-1', index: 0, column: {} }), R);
      assert.deepEqual(await run('5/slots/cell/on/press', { value: 'P-1', item: 'P-1', index: 0, column: {} }), { v: 'P-1' });
      assert.deepEqual(await run('6/slots/item/on/press', { s: 'S-1', item: 'P-1', index: 0 }), R);
      assert.deepEqual(await run('7/slots/item/on/press', { p: 'P-1', item: 'S-1', index: 0 }), { v: 'P-1' });
      assert.deepEqual(await run('8/slots/item/children/0/on/press', { item: 'S-1', index: 0 }), R);
      assert.deepEqual(await run('9/slots/item/children/0/on/press', { item: 'P-1', index: 0 }), { v: 'P-1' });
      assert.deepEqual(await run('10/slots/item/children/0/on/press', { item: 'S-1', p: 'P-1', index: 0 }), R);
      assert.deepEqual(await run('11/slots/item/slots/item/on/press', { item: 'S-1', index: 0 }), R);
      assert.deepEqual(await run('12/slots/item/slots/item/on/press', { item: 'P-1', index: 0 }), { v: 'P-1' });
      assert.deepEqual(await run('13/slots/item/on/press', { item: 'S-1', index: 0 }), { v: ['P-1', 'P-2'] });
      assert.deepEqual(await run('14/slots/item/on/press', { item: 'S-1', index: 0 }), R);
    }
    for (const secret of ['S-1', 'S-2']) assert.equal(JSON.stringify(host.audit.query({})).includes(secret), false, secret);
  });
}

/**
 * Lists whose items move between them: the item a `move` handler receives
 * comes from another list of the group, so it carries what that list was
 * given, even where the list it lands in was given nothing sensitive.
 */
function board() {
  const list = (items: string, moveGroup: string) => ({
    control: 'core:list',
    props: { label: 'L', moveGroup, items },
    on: { move: [{ run: 'note', with: { v: '=event.item' } }] },
    slots: { item: { control: 'core:text', props: { value: '=item' } } },
  });
  return def({
    state: {
      secrets: { type: 'string[]', initial: ['S-1', 'S-2'], sensitive: true },
      plain: { type: 'string[]', initial: ['P-1', 'P-2'] },
      notes: { type: 'string[]', initial: [] },
    },
    actions: { note: { description: 'N.', input: { v: { type: 'any', description: 'v' } }, steps: [{ append: 'state.notes', value: '=string(input.v)' }] } },
    surfaces: {
      visual: {
        start: 'home',
        views: {
          home: {
            body: {
              control: 'core:stack',
              children: [
                // 0, 1: a group whose first list holds sensitive items and whose second holds clean ones.
                list('=state.secrets', 'tasks'),
                list('=state.plain', 'tasks'),
                // 2, 3: a group of clean lists only, beside it.
                list('=state.plain', 'other'),
                list('=state.plain', 'other'),
                // 4: a list whose group is an expression may share either group.
                list('=state.plain', "=true ? 'mixed' : 'other'"),
              ],
            },
          },
        },
      },
    },
  });
}

test('an item moved from a list with labelled content keeps its label in a list whose own content has none', async () => {
  const { makeHost } = await import('./helpers.ts');
  const { host } = makeHost();
  const a = await loadOk(host, board(), alice, 'b');
  await a.open('visual');
  const ctx = { surface: 'visual' as const, view: {}, viewState: {} };
  const move = async (at: number, item: string): Promise<unknown> => {
    const r = await a.dispatch(`${H}/${at}/on/move`, { ...ctx, event: { item } });
    assert.equal(r.ok, true, String(at));
    return noteInputs(host).at(-1);
  };
  // The clean list of the group receives a sensitive item: the item keeps its label.
  assert.deepEqual(await move(1, 'S-1'), { v: '[redacted]' });
  assert.deepEqual(await move(0, 'S-2'), { v: '[redacted]' });
  // A group of clean lists, and a list of an expression group beside it, carry nothing sensitive.
  assert.deepEqual(await move(3, 'P-1'), { v: 'P-1' });
  assert.deepEqual(await move(2, 'P-2'), { v: 'P-2' });
  assert.deepEqual(await move(4, 'P-1'), { v: '[redacted]' });
  for (const secret of ['S-1', 'S-2']) assert.equal(JSON.stringify(host.audit.query({})).includes(secret), false, secret);
});

/**
 * A list a person puts in order with no move group: the item and the order
 * a `move` handler receives come from that list alone, so they carry what
 * that list was given, and a list beside it of clean items carries nothing.
 */
function ordered() {
  const list = (items: string) => ({
    control: 'core:list',
    props: { label: 'L', reorderable: true, items },
    on: { move: [{ run: 'note', with: { v: '=event.order' } }] },
    slots: { item: { control: 'core:text', props: { value: '=item' } } },
  });
  return def({
    state: {
      secrets: { type: 'string[]', initial: ['S-1', 'S-2'], sensitive: true },
      plain: { type: 'string[]', initial: ['P-1', 'P-2'] },
      notes: { type: 'string[]', initial: [] },
    },
    actions: { note: { description: 'N.', input: { v: { type: 'any', description: 'v' } }, steps: [{ append: 'state.notes', value: '=string(input.v)' }] } },
    surfaces: { visual: { start: 'home', views: { home: { body: { control: 'core:stack', children: [list('=state.secrets'), list('=state.plain')] } } } } },
  });
}

test('the order a reorderable list with no move group gives its handler carries what that list was given', async () => {
  const { makeHost } = await import('./helpers.ts');
  const { host } = makeHost();
  const a = await loadOk(host, ordered(), alice, 'o');
  await a.open('visual');
  const ctx = { surface: 'visual' as const, view: {}, viewState: {} };
  const move = async (at: number, order: string[]): Promise<unknown> => {
    const r = await a.dispatch(`${H}/${at}/on/move`, { ...ctx, event: { item: order[0]!, index: 0, order } });
    assert.equal(r.ok, true, String(at));
    return noteInputs(host).at(-1);
  };
  assert.deepEqual(await move(0, ['S-2', 'S-1']), { v: '[redacted]' });
  assert.deepEqual(await move(1, ['P-2', 'P-1']), { v: ['P-2', 'P-1'] });
  for (const secret of ['S-1', 'S-2']) assert.equal(JSON.stringify(host.audit.query({})).includes(secret), false, secret);
});
