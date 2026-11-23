import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FakeProvider, advance, agentFor, alice, bob, def, here, loadOk, makeHost, readJson, state } from './helpers.ts';
import type { App, Principal } from '../src/index.ts';

const visual = { surface: 'visual' } as const;
const HOME = '/surfaces/visual/views/home/body';
const GO = `${HOME}/children/0/on/press`;
const DRAFT = `${HOME}/children/1/bind/value`;
const EACH = `${HOME}/children/2/on/press`;
const SLOT = `${HOME}/children/3/slots/item/on/press`;

const app0 = def({
  capabilities: { bank: { contract: 't:bank', description: 'Bank.' } },
  grants: { read: { capability: 'bank', scopes: ['transactions.read'], reason: 'Read.' } },
  state: {
    draft: { type: 'number?', scope: 'session' },
    goal: { type: 'number', initial: 10 },
    double: { type: 'number', derive: 'state.goal * 2' },
    hits: { type: 'integer', initial: 0 },
    items: { type: 'string[]', initial: ['a', 'b'] },
    picked: { type: 'any', initial: null },
    secret: { type: 'string', initial: 'TOPSECRET', sensitive: true },
  },
  actions: {
    setGoal: { description: 'S.', input: { amount: { type: 'number', description: 'a' } }, steps: [{ set: 'state.goal', to: '=input.amount' }] },
    hit: { description: 'H.', internal: true, steps: [{ set: 'state.hits', to: '=state.hits + 1' }] },
    peek: { description: 'P.', internal: true, steps: [{ call: 'bank.listTransactions', with: { accountKind: 'savings' } }] },
  },
  rules: { r: { description: 'R.', when: { changes: 'state.goal' }, do: [{ set: 'state.secret', to: 'x' }] } },
  surfaces: {
    agent: { tools: { include: ['setGoal'] }, resources: { include: ['goal'] } },
    visual: {
      start: 'home',
      views: {
        home: {
          input: { id: { type: 'string', description: 'i', required: false }, amount: { type: 'any', description: 'a', required: false } },
          body: {
            control: 'core:stack',
            children: [
              { control: 'core:button', props: { label: 'Go' }, on: { press: [{ run: 'hit' }, { run: 'setGoal', with: { amount: '=view.amount' } }, { navigate: 'other', with: { id: '=view.id' } }] } },
              { control: 'core:numberInput', props: { label: 'Draft' }, bind: { value: 'state.draft' } },
              { control: 'core:button', each: { in: 'state.items', as: 'it' }, props: { label: '=it' }, on: { press: { set: 'state.picked', to: '=[it, index]' } } },
              { control: 'core:list', props: { items: '=state.items' }, slots: { item: { control: 'core:button', props: { label: '=item' }, on: { press: { set: 'state.picked', to: '=[item, index, "slot"]' } } } } },
            ],
          },
        },
        other: { input: { id: { type: 'string', description: 'i', required: false } }, body: { control: 'core:text', props: { value: 'x' } } },
      },
    },
  },
});

async function load(): Promise<{ app: App; host: ReturnType<typeof makeHost>['host'] }> {
  const bank = new FakeProvider('com.example.bank', 'org.openappdefinition.test:bank', { listTransactions: () => [] });
  const { host } = makeHost({ providers: [bank] });
  return { app: await loadOk(host, app0, alice, 'home'), host };
}

const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? 'ok' : r.error!.code);

test('evaluate and test read the current snapshot with view, locals and event, and never throw', async () => {
  const { app } = await load();
  assert.equal(app.evaluate('=`Goal ${state.goal} for ${view.id} ${m.name}`', { view: { id: 'v1' }, locals: { m: { name: 'n' } } }), 'Goal 10 for v1 n');
  assert.deepEqual(app.evaluate({ a: '=state.double', b: '==literal' }), { a: 20, b: '=literal' });
  assert.equal(app.evaluate('=state.goal / 0'), null);
  assert.equal(app.evaluate('=random()'), null, 'effects are not available outside steps');
  assert.equal(app.test('state.goal > 5'), true);
  assert.equal(app.test('state.goal'), false);
  assert.equal(app.test('nope('), false);
  // A read is always made for the session's principal.
  assert.equal(app.test('user.id == "alice"'), true);
});

test('dispatch runs a handler of the definition by pointer: internal actions, navigation after commit, no output', async () => {
  const { app, host } = await load();
  const nav: unknown[] = [] as unknown[];
  const r = await app.dispatch(GO, { ...visual, view: { id: 'h', amount: 7 }, navigate: (t, i) => void nav.push([t, i]) });
  assert.deepEqual(r, { ok: true, record: r.record, viewState: {}, navigations: [{ target: 'other', input: { id: 'h' } }] });
  assert.deepEqual(nav, [['other', { id: 'h' }]]);
  assert.equal(state(app)['hits'], 1);
  assert.equal(state(app)['goal'], 7);
  const bad = await app.dispatch(GO, { ...visual, view: { amount: 'x' }, navigate: (t) => void nav.push([t]) });
  assert.equal(code(bad), 'action.invalidInput');
  assert.equal(nav.length, 1, 'no navigation when the handler fails');
  assert.equal(state(app)['hits'], 1, 'and nothing it wrote remains');
  // A visual handler's invocation is a `handler` record (core section 15).
  const records = host.audit.query({ kind: 'handler' }).filter((x) => (x.data as Record<string, unknown>)['handler'] === GO);
  assert.ok(records.length >= 4);
  assert.ok(records.every((x) => !('output' in (x.data as object))));
});

test('handlers inside each and inside a slot take item, index and as names from locals', async () => {
  const { app } = await load();
  assert.equal(code(await app.dispatch(EACH, { ...visual, locals: { it: 'b', index: 1 } })), 'ok');
  assert.deepEqual(state(app)['picked'], ['b', 1]);
  assert.equal(code(await app.dispatch(SLOT, { ...visual, locals: { item: 'a', index: 0 } })), 'ok');
  assert.deepEqual(state(app)['picked'], ['a', 0, 'slot']);
});

test('dispatch refuses steps, and pointers that do not name a handler of this definition', async () => {
  const { app, host } = await load();
  const before = state(app);
  const refused = [
    [{ return: '=state.secret' }],
    { set: 'state.secret', to: 'x' },
    '/actions/setGoal/steps',
    '/actions/peek/steps',
    '/rules/r/do',
    `${HOME}/children/0/props`,
    `${HOME}/children/0/on`,
    '/surfaces/visual/views/nope/body/on/press',
    `${HOME}/children/0/on~1press`,
    '/surfaces~1visual/views/home/body/children/0/on/press',
    `${HOME}/children/1/bind/value`,
    `${HOME}/children/0/on/press/0`,
    '',
    '/',
  ];
  for (const p of refused) {
    const r = await app.dispatch(p as never, visual);
    assert.equal(code(r), 'action.forbidden', JSON.stringify(p));
    assert.ok(!JSON.stringify(r).includes('TOPSECRET'));
  }
  assert.equal(state(app), before, 'nothing changed');
  assert.ok(!JSON.stringify(host.audit.snapshot()).includes('TOPSECRET'));
});

test('only a person on the visual surface may dispatch or write, whatever access an agent holds', async () => {
  const { app, host } = await load();
  const agent = agentFor(alice);
  assert.ok(app.delegate(agent, { actions: ['setGoal'], resources: ['goal'] }).ok);
  const full = agentFor(alice, 'agent-full');
  assert.ok(app.delegate(full, {}).ok);
  const ag = await loadOk(host, app0, agent, 'home');
  const agFull = await loadOk(host, app0, full, 'home');
  for (const s of [ag, agFull]) {
    for (const surface of ['agent', 'visual'] as const) {
      assert.equal(code(await s.write(DRAFT, 4242, { surface })), 'action.forbidden');
      assert.equal(code(await s.dispatch(GO, { surface, view: { amount: 1 } })), 'action.forbidden');
    }
  }
  // The app principal never has a session of its own.
  const appPrincipal: Principal = { id: app.ref.id, kind: 'app', roles: [], onBehalfOf: alice };
  assert.equal((await host.load(app0, { principal: appPrincipal, instance: 'home' })).ok, false);
  assert.equal(code(await app.dispatch(GO, { surface: 'agent', view: { amount: 1 } })), 'action.forbidden');
  assert.equal(code(await app.dispatch(GO, { surface: null, view: { amount: 1 } })), 'action.forbidden');
  // A member whose access no longer holds.
  host.admit(app.ref, bob);
  const b = await loadOk(host, app0, bob, 'home');
  host.dismiss(app.ref, bob);
  assert.equal(code(await b.dispatch(GO, { surface: 'visual', view: { amount: 1 } })), 'grant.denied', 'a person with no access');
  assert.equal(code(await b.write(DRAFT, 1, { surface: 'visual' })), 'grant.denied');
  assert.equal(state(app)['goal'], 10);
  assert.equal(state(app)['draft'], null);
  // Agents still act through invoke and read, within what was delegated.
  assert.equal(code(await ag.invoke('setGoal', { amount: 4242 }, { surface: 'agent' })), 'ok');
  assert.equal(agFull.read('secret').ok, false);
});

test('write: a binding writes the path the definition names, checked like a set step, and records the pointer', async () => {
  const { app, host } = await load();
  assert.equal(code(await app.write(DRAFT, 42, visual)), 'ok');
  assert.equal(state(app)['draft'], 42);
  assert.equal(code(await app.write(DRAFT, 'x', visual)), 'state.invalidValue');
  assert.equal(code(await app.write('state.draft', 1, visual)), 'action.forbidden', 'a path is not a binding');
  assert.equal(code(await app.write(GO, 1, visual)), 'action.forbidden');
  const recs = host.audit.query({ kind: 'state' }).filter((r) => (r.data as Record<string, unknown>)['bind'] === DRAFT);
  assert.ok(recs.length >= 2);
});

test('part pointers: a part handler or binding is used on the part app, never on the parent, and driven inputs stay readonly', async () => {
  const bank = new FakeProvider('com.example.bank', 'org.openappdefinition.test:bank', { listTransactions: () => [] });
  const { host } = makeHost({ providers: [bank] });
  const app = await loadOk(host, readJson(join(here, 'fixtures/trip-planner.oad.json')));
  const part = app.parts['budget']!;
  const partLog = '/surfaces/visual/views/summary/body/children/1/on/press';
  const partGoal = '/surfaces/visual/views/summary/body/children/0/bind/value';
  const parentPrice = '/surfaces/visual/views/home/body/children/1/on/press';
  assert.equal(code(await app.dispatch(partLog, visual)), 'action.forbidden');
  assert.equal(code(await part.dispatch(parentPrice, visual)), 'action.forbidden');
  assert.equal(code(await part.dispatch(partLog, visual)), 'ok');
  assert.equal((app.snapshot().parts['budget'] as { state: Record<string, unknown> }).state['logged'], 10);
  assert.equal(code(await app.dispatch(parentPrice, visual)), 'ok');
  assert.equal(state(part)['goal'], 500);
  assert.equal(code(await part.write(partGoal, 1, visual)), 'state.readonly', 'the parent drives this input');
  assert.equal(code(await app.write(partGoal, 1, visual)), 'action.forbidden');
});

test('egress decisions carry their audit record', async () => {
  const { app, host } = await load();
  const r = app.egress('https://example.com/a.png');
  assert.equal(r.allowed, false);
  assert.equal(host.audit.get(r.record)?.kind, 'egress');
});

test('env.now refreshes at least once a minute for derived values while active', async () => {
  const { host, clock } = makeHost();
  const app = await loadOk(
    host,
    def({
      state: { deadline: { type: 'datetime', initial: '2026-03-02T09:03:00Z' }, late: { type: 'boolean', derive: 'env.now > state.deadline' }, alerts: { type: 'integer', initial: 0 } },
      rules: { overdue: { description: 'O.', when: { becomes: 'env.now > state.deadline' }, do: [{ set: 'state.alerts', to: '=state.alerts + 1' }] } },
    }),
  );
  await app.open('visual');
  assert.equal(state(app)['late'], false);
  await advance(clock, app, 4 * 60_000);
  assert.equal(state(app)['late'], true);
  assert.equal(state(app)['alerts'], 1);
  assert.equal(app.snapshot().env['now'], '2026-03-02T09:04:00Z');
});
