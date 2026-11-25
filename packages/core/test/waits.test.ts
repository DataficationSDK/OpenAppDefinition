/**
 * `action.waitsOnPerson`: a step that waits on a person (a call of an
 * interactive operation, a visual handler's run of an action with
 * `confirm`) comes before every step of its work that changes anything, and
 * is never in a rule's or a flow's steps or an action they run.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { check } from '../src/index.ts';
import type { Diagnostic } from '../src/index.ts';
import { loadRegistryFromDirectory } from '../src/node.ts';

const registry = await loadRegistryFromDirectory(new URL('../../../conformance/0.2/semantic/registry', import.meta.url).pathname);

/** A part whose exported action asks the person to pick an item first, and one that only reads. */
registry.add({
  oad: '0.2',
  id: 'com.example.picker-part',
  version: '1.0.0',
  meta: { name: 'Picker', description: 'Picks an item.' },
  uses: { catalogs: { t: { id: 'com.example.semantic-test', version: '^1.0.0' } } },
  capabilities: { store: { contract: 't:store', description: 'Items.', config: { collection: 'items' } } },
  grants: { read: { capability: 'store', scopes: ['store.read'], reason: 'Pick items.' } },
  state: { last: { type: 'any', initial: null } },
  actions: {
    choose: { description: 'Choose.', steps: [{ call: 'store.pick', as: 'p' }, { set: 'state.last', to: '=p' }] },
    look: { description: 'Look.', steps: [{ call: 'store.list', as: 'all' }, { return: '=all' }] },
  },
  exports: { actions: ['choose', 'look'] },
} as never);

const PICK = { call: 'store.pick', as: 'p' };
const SAVE = { call: 'store.save', with: { item: { id: 'a', name: 'A' } } };
const WRITE = { set: 'state.n', to: '=state.n + 1' };

/** A definition with the store capability, its grants, a few entries, and the given sections. */
function app(body: Record<string, unknown>): unknown {
  const { state, ...rest } = body;
  const doc = {
    oad: '0.2',
    id: 'com.example.waits',
    version: '1.0.0',
    meta: { name: 'Waits', description: 'Where a person is asked.' },
    uses: { catalogs: { t: { id: 'com.example.semantic-test', version: '^1.0.0' } } },
    capabilities: { store: { contract: 't:store', description: 'Items.', config: { collection: 'items' } } },
    grants: {
      read: { capability: 'store', scopes: ['store.read'], reason: 'Show items.' },
      write: { capability: 'store', scopes: ['store.write'], reason: 'Keep items.' },
    },
    state: { n: { type: 'integer', initial: 0 }, list: { type: 'any[]', initial: [] }, mine: { type: 'integer', initial: 0, scope: 'user' }, ...(state as object) },
    ...rest,
  };
  // A document holds no shared references: the steps above are copied wherever they are used.
  return JSON.parse(JSON.stringify(doc));
}

/** The same with a visual surface whose button runs `press`. */
function withButton(body: Record<string, unknown>, press: unknown): unknown {
  return app({ ...body, surfaces: { visual: { start: 'home', views: { home: { state: { x: { type: 'integer', initial: 0 } }, body: { control: 't:button', props: { label: 'Go' }, on: { press } } } } } } });
}

function diagnostics(doc: unknown): Diagnostic[] {
  return check(doc, registry).diagnostics;
}

function waits(doc: unknown): Diagnostic[] {
  return diagnostics(doc).filter((d) => d.code === 'action.waitsOnPerson');
}

/** Passes every check. */
function clean(doc: unknown, label: string): void {
  const errors = diagnostics(doc).filter((d) => d.severity === 'error');
  assert.deepEqual(errors, [], label);
}

/** Exactly one diagnostic in all, `action.waitsOnPerson` at `pointer`. */
function only(doc: unknown, pointer: string, label: string): Diagnostic {
  const all = diagnostics(doc);
  assert.deepEqual(all.map((d) => [d.code, d.pointer]), [['action.waitsOnPerson', pointer]], label);
  return all[0]!;
}

test('a wait on a person before any change is allowed: first, in a row, after reads, in branches and loops, and when the path that changed ended', () => {
  clean(app({ actions: { a: { description: 'A.', steps: [PICK, { set: 'state.list', to: ['=p'] }] } } }), 'first, then the write');
  clean(app({ actions: { a: { description: 'A.', steps: [PICK, { call: 'store.pick', as: 'q' }, WRITE] } } }), 'two in a row');
  clean(app({ actions: { a: { description: 'A.', steps: [{ call: 'store.list', as: 'all' }, { let: 'k', to: '=len(all)' }, { refresh: 'state.items' }, PICK, WRITE] }, }, state: { items: { type: 'any', source: { call: 'store.list' } } } }), 'after a read call, a let and a refresh');
  clean(app({ actions: { a: { description: 'A.', steps: [{ if: 'state.n > 0', then: [PICK], else: [{ each: 'state.list', do: [{ call: 'store.pick' }] }] }, WRITE] } } }), 'in branches and loops, before the change');
  clean(app({ actions: { a: { description: 'A.', steps: [{ if: 'state.n > 9', then: [WRITE, { return: 1 }] }, PICK, WRITE] } } }), 'the path that wrote ended with return');
  clean(app({ actions: { a: { description: 'A.', steps: [{ call: 'store.pick', onError: [{ set: 'state.n', to: 0 }] }] } } }), 'onError writes after the wait');
  clean(app({ actions: { a: { description: 'A.', confirm: true, steps: [PICK, WRITE] } } }), 'an action that asks for confirmation, then picks');
  clean(app({ actions: { look: { description: 'L.', steps: [{ call: 'store.list', as: 'all' }, { return: '=all' }] }, a: { description: 'A.', steps: [{ run: 'look', as: 'all' }, PICK, WRITE] } } }), 'after running an action that only reads');
});

test('a wait on a person after a change of its work is reported at the step that waits, naming the step that changes', () => {
  const d = only(app({ actions: { a: { description: 'A.', steps: [WRITE, PICK] } } }), '/actions/a/steps/1', 'after a write');
  assert.match(d.message, /the call of store\.pick waits on a person/);
  assert.match(d.message, /\/actions\/a\/steps\/0/);
  only(app({ actions: { a: { description: 'A.', steps: [SAVE, PICK] } } }), '/actions/a/steps/1', 'after a call whose effect is not read');
  only(app({ actions: { a: { description: 'A.', steps: [{ emit: 'done' }, PICK] } }, rules: { r: { description: 'R.', when: { event: 'done' }, do: [] } } }), '/actions/a/steps/1', 'after an emit');
  only(
    app({
      actions: { a: { description: 'A.', steps: [{ send: 'go', to: 'f' }, PICK] } },
      flows: { f: { description: 'F.', initial: 'one', states: { one: { on: { go: { to: 'two' } } }, two: { final: true } } } },
    }),
    '/actions/a/steps/1',
    'after a send',
  );
  only(app({ actions: { bump: { description: 'B.', steps: [WRITE] }, a: { description: 'A.', steps: [{ run: 'bump' }, PICK] } } }), '/actions/a/steps/1', 'after running an action that writes');
  only(app({ actions: { save: { description: 'S.', steps: [{ if: 'state.n > 0', then: [SAVE] }] }, a: { description: 'A.', steps: [{ run: 'save' }, PICK] } } }), '/actions/a/steps/1', 'after running an action that may call a writing operation on some path');
});

test('branches are judged on every path: one branch that changes, a later pass of a loop, and onError after a writing call', () => {
  only(app({ actions: { a: { description: 'A.', steps: [{ if: 'state.n > 0', then: [WRITE] }, PICK] } } }), '/actions/a/steps/1', 'one branch writes');
  only(app({ actions: { a: { description: 'A.', steps: [{ each: 'state.list', do: [{ call: 'store.pick', as: 'p' }, { append: 'state.list', value: '=p' }] }] } } }), '/actions/a/steps/0/do/0', 'the second pass of the body picks after the first appended');
  only(app({ actions: { a: { description: 'A.', steps: [{ call: 'store.save', with: { item: { id: 'a', name: 'A' } }, onError: [PICK] }] } } }), '/actions/a/steps/0/onError/0', 'onError of a call whose effect is not read');
  only(app({ actions: { a: { description: 'A.', steps: [{ if: 'state.n > 0', then: [WRITE], else: [{ if: 'state.n < 0', then: [PICK] }] }, PICK] } } }), '/actions/a/steps/1', 'only the step reached after the change');
});

test('a run reaches the waits of the action it runs, also two levels down and in a part, and is reported where it is', () => {
  const picker = { description: 'P.', steps: [PICK, WRITE] };
  const d = only(app({ actions: { picker, a: { description: 'A.', steps: [WRITE, { run: 'picker' }] } } }), '/actions/a/steps/1', 'one level');
  assert.match(d.message, /running picker waits on a person \(it reaches the call of store\.pick at \/actions\/picker\/steps\/0\)/);
  only(app({ actions: { picker, mid: { description: 'M.', steps: [{ run: 'picker' }] }, a: { description: 'A.', steps: [WRITE, { run: 'mid' }] } } }), '/actions/a/steps/1', 'two levels');
  const parted = app({
    uses: { catalogs: { t: { id: 'com.example.semantic-test', version: '^1.0.0' } }, definitions: { pk: { id: 'com.example.picker-part', version: '^1.0.0' } } },
    parts: { picker: { definition: 'pk' } },
    actions: { a: { description: 'A.', steps: [WRITE, { run: 'picker.choose' }] }, b: { description: 'B.', steps: [{ run: 'picker.choose' }, WRITE] }, c: { description: 'C.', steps: [WRITE, { run: 'picker.look', as: 'x' }] } },
  });
  const p = only(parted, '/actions/a/steps/1', 'a part\'s exported action');
  assert.match(p.message, /of part picker/);
});

test('a rule, a lifecycle rule and a flow\'s steps never wait on a person, nor any action they run', () => {
  only(app({ rules: { r: { description: 'R.', when: { changes: 'state.n' }, do: [PICK] } } }), '/rules/r/do/0', 'a rule');
  const d = only(app({ rules: { r: { description: 'R.', when: { lifecycle: 'open' }, do: [{ if: 'true', then: [PICK] }] } } }), '/rules/r/do/0/then/0', 'a lifecycle rule');
  assert.match(d.message, /the rule r runs on its own, with nobody to ask/);
  only(app({ actions: { picker: { description: 'P.', steps: [PICK] } }, rules: { r: { description: 'R.', when: { changes: 'state.n' }, do: [{ run: 'picker' }] } } }), '/rules/r/do/0', 'an action a rule runs');
  const flow = (states: Record<string, unknown>) => app({ actions: { go: { description: 'G.', steps: [{ send: 'go', to: 'f' }] } }, flows: { f: { description: 'F.', initial: 'one', states } } });
  only(flow({ one: { on: { go: { to: 'two', do: [PICK] } } }, two: { final: true } }), '/flows/f/states/one/on/go/do/0', 'a transition\'s do');
  only(flow({ one: { on: { go: { to: 'two' } } }, two: { final: true, enter: [PICK] } }), '/flows/f/states/two/enter/0', 'a state\'s enter');
  only(flow({ one: { exit: [PICK], on: { go: { to: 'two' } } }, two: { final: true } }), '/flows/f/states/one/exit/0', 'a state\'s exit');
});

test('a visual handler is the person\'s work: view state writes are not changes, its runs are judged in order, and so is a run that asks for confirmation', () => {
  const picker = { description: 'P.', steps: [PICK, WRITE] };
  const reset = { description: 'R.', confirm: true, steps: [{ set: 'state.n', to: 0 }] };
  const bump = { description: 'B.', steps: [WRITE] };
  clean(withButton({ actions: { picker } }, [{ set: 'view.x', to: 1 }, { run: 'picker' }]), 'a view state write, then the run');
  clean(withButton({ actions: { reset, bump } }, [{ run: 'reset' }, { run: 'bump' }]), 'the confirmation first');
  clean(withButton({ actions: { picker } }, { run: 'picker', onError: [{ set: 'view.x', to: 2 }] }), 'one run as the handler');
  only(withButton({ actions: { picker, bump } }, [{ run: 'bump' }, { run: 'picker' }]), '/surfaces/visual/views/home/body/on/press/1', 'a run that picks, after a run that writes');
  const d = only(withButton({ actions: { reset, bump } }, [{ run: 'bump' }, { run: 'reset' }]), '/surfaces/visual/views/home/body/on/press/1', 'a run that asks for confirmation, after a run that writes');
  assert.match(d.message, /running reset waits on a person \(it asks for confirmation\)/);
  only(withButton({ actions: { picker } }, [{ set: 'state.mine', to: 1 }, { run: 'picker' }]), '/surfaces/visual/views/home/body/on/press/1', 'after a handler\'s write to stored state of its person');
});

test('what action.confirmBypassed reports is not reported again', () => {
  const doc = app({ actions: { reset: { description: 'R.', confirm: true, steps: [PICK] } }, rules: { r: { description: 'R.', when: { changes: 'state.n' }, do: [{ run: 'reset' }] } } });
  assert.deepEqual(diagnostics(doc).map((d) => [d.code, d.pointer]), [['action.confirmBypassed', '/rules/r/do/0/run']]);
  assert.deepEqual(waits(doc), []);
});
