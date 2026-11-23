/** Two people on one instance, each with a presenter session of their own, and a session whose access ends. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alice, bob, code, find, flush, loadOk, loopback, makeHost, viewDef } from './helpers.ts';
import { connectSession, createSession, renderText, serveSession } from '../src/index.ts';
import type { LocalSession, ResolvedSurface } from '../src/index.ts';
import type { App, Principal } from '@openappdefinition/runtime';

const boardBody = {
    control: 'core:stack',
    children: [
      { control: 'core:text', id: 'shared', props: { value: '=`shared:${state.board}`' } },
      { control: 'core:text', id: 'mine', props: { value: '=`user:${default(state.mine, "-")} device:${default(state.here, "-")} session:${default(state.now, "-")} view:${default(view.draft, "-")}`' } },
      { control: 'core:textInput', id: 'mineInput', props: { label: 'Mine' }, bind: { value: 'state.mine' } },
      { control: 'core:textInput', id: 'hereInput', props: { label: 'Here' }, bind: { value: 'state.here' } },
      { control: 'core:textInput', id: 'nowInput', props: { label: 'Now' }, bind: { value: 'state.now' } },
      { control: 'core:textInput', id: 'draftInput', props: { label: 'Draft' }, bind: { value: 'view.draft' } },
      { control: 'core:textInput', id: 'local', props: { label: 'Local' } },
      { control: 'core:button', id: 'post', props: { label: 'Post' }, on: { press: { run: 'post', with: { text: '=default(view.draft, "")' } } } },
    ],
};

const board = viewDef(
  boardBody,
  {
    state: {
      board: { type: 'string', scope: 'shared', initial: 'empty' },
      mine: { type: 'string?', scope: 'user' },
      here: { type: 'string?', scope: 'device' },
      now: { type: 'string?', scope: 'session' },
    },
    actions: { post: { description: 'Post to the board.', input: { text: { type: 'string', description: 'What to post.' } }, steps: [{ set: 'state.board', to: '=input.text' }] } },
  },
  { home: { title: 'Board', state: { draft: { type: 'string?', description: 'What is being written.' } }, body: boardBody } },
);

async function twoPeople(): Promise<{ a: LocalSession; b: LocalSession; host: ReturnType<typeof makeHost>['host']; ref: import('@openappdefinition/runtime').AppRef }> {
  const { host } = makeHost();
  const aliceApp = await loadOk(host, board, alice, 'team');
  host.admit(aliceApp.ref, bob);
  const bobApp = await loadOk(host, board, bob, 'team');
  await aliceApp.open('visual');
  await bobApp.open('visual');
  const a = createSession(aliceApp);
  const b = createSession(bobApp);
  await a.settled();
  await b.settled();
  return { a, b, host, ref: aliceApp.ref };
}

const text = (s: LocalSession, id: string): unknown => find(s.current(), id).props['value'];

test('two people on one instance: each sees the other\'s writes to shared state, and never their user, device, session or view state', async () => {
  const { a, b } = await twoPeople();
  for (const [id, value] of [['mineInput', 'A-user'], ['hereInput', 'A-device'], ['nowInput', 'A-session'], ['draftInput', 'A-draft'], ['local', 'A-local']] as const) {
    assert.equal(code(await a.input(find(a.current(), id).key, 'value', value)), 'ok', id);
  }
  assert.equal(code(await a.event(find(a.current(), 'post').key, 'press', {})), 'ok');
  await a.settled();
  await b.settled();
  assert.equal(text(a, 'shared'), 'shared:A-draft');
  assert.equal(text(b, 'shared'), 'shared:A-draft', 'the shared write reaches the other person as a state change');
  assert.equal(text(a, 'mine'), 'user:A-user device:A-device session:A-session view:A-draft');
  assert.equal(text(b, 'mine'), 'user:- device:- session:- view:-');
  assert.equal(text(b, 'local'), undefined);
  const seen = JSON.stringify(b.current());
  for (const secret of ['A-user', 'A-device', 'A-session', 'A-local']) assert.ok(!seen.includes(secret), `${secret} never reaches the other person's surface`);
  // And the other way round.
  assert.equal(code(await b.input(find(b.current(), 'draftInput').key, 'value', 'B-draft')), 'ok');
  assert.equal(code(await b.event(find(b.current(), 'post').key, 'press', {})), 'ok');
  await a.settled();
  assert.equal(text(a, 'shared'), 'shared:B-draft');
  assert.equal(text(a, 'mine'), 'user:A-user device:A-device session:A-session view:A-draft', 'the other person\'s view state never reaches this one');
});

test('a session whose access ends ends the presenter session: its listeners are told once, and every request is refused', async () => {
  const { a, b, host, ref } = await twoPeople();
  const told: ResolvedSurface[] = [];
  b.subscribe((s) => told.push(s));
  const key = find(b.current(), 'post').key;
  host.dismiss(ref, bob);
  assert.equal(code(await b.event(key, 'press', {})), 'action.failed');
  assert.equal(told.length, 1);
  assert.equal(told[0]!.ended, true);
  assert.deepEqual(told[0]!.end, { reason: 'dismissed' });
  assert.deepEqual(told[0]!.views, []);
  assert.equal(b.current().ended, true);
  for (const r of [await b.input(key, 'value', 'x'), await b.back(), await b.chooseSection('home'), await b.answer('q1', true), await b.setShown(2), await b.setMode('dark')]) assert.equal(code(r), 'action.failed');
  assert.equal(told.length, 1, 'told only once');
  assert.equal(b.subscribe(() => {})(), undefined);
  // The other person's session goes on.
  assert.equal(code(await a.event(find(a.current(), 'post').key, 'press', {})), 'ok');
});

/** Opens a presenter session for `who` on the board, and records every surface it publishes. */
async function seat(host: ReturnType<typeof makeHost>['host'], who: Principal, options: Parameters<typeof createSession>[1] = {}): Promise<{ app: App; session: LocalSession; told: ResolvedSurface[] }> {
  const app = await loadOk(host, board, who, 'team');
  await app.open('visual');
  const session = createSession(app, options);
  await session.settled();
  const told: ResolvedSurface[] = [];
  session.subscribe((s) => told.push(s));
  return { app, session, told };
}

test('the end of a session is published the moment the runtime says so, with its reason, once, and reaches a remote painter', async () => {
  const { host } = makeHost();
  const { app, session, told } = await seat(host, alice);
  const wire = loopback();
  serveSession(session, wire.server);
  const client = connectSession(wire.client);
  await flush();
  assert.equal(client.current().end, null);
  await app.dispose();
  // No request and no resolve: the runtime told the presenter.
  assert.equal(told.length, 1);
  assert.equal(told[0]!.ended, true);
  assert.deepEqual(told[0]!.end, { reason: 'disposed' });
  assert.deepEqual(session.current().questions, []);
  assert.match(renderText(session.current()), /^session ended \(disposed\)$/m);
  assert.equal(code(await session.back()), 'action.failed');
  assert.equal(told.length, 1, 'told once');
  await flush();
  assert.equal(client.current().ended, true);
  assert.deepEqual(client.current().end, { reason: 'disposed' });
});

test('access that runs out, and an update of the app, end the session with their reasons', async () => {
  const { host, clock } = makeHost();
  const owner = await seat(host, alice);
  host.admit(owner.app.ref, bob, { expiresAt: '2026-03-02T10:00:00Z' });
  const guest = await seat(host, bob);
  clock.advance(59 * 60 * 1000);
  assert.equal(guest.told.length, 0);
  clock.advance(60 * 1000);
  assert.deepEqual(guest.told.map((s) => s.end), [{ reason: 'access' }], 'told at the moment the access ran out');
  assert.equal(owner.session.current().end, null);
  const updated = { ...board, version: '1.0.1' };
  assert.ok((await host.load(updated, { principal: alice, instance: 'team' })).ok);
  assert.deepEqual(owner.told.map((s) => s.end), [{ reason: 'updated' }]);
  assert.match(renderText(owner.session.current()), /^session ended \(updated\)$/m);
});

test('a stopped app ends the session with that reason; a session that could not listen for its end learns the reason at its next request', async () => {
  // The runtime stops an app's sessions when the instance stops; the listener the presenter registered is told so.
  const { app } = await seat(makeHost().host, alice);
  let listener: ((end: { reason: string }) => void) | undefined;
  const watched = new Proxy(app, {
    get(target, prop, receiver) {
      if (prop === 'onEnd') return (l: typeof listener) => ((listener = l), () => {});
      const v = Reflect.get(target, prop, receiver) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  const stopped = createSession(watched);
  await stopped.settled();
  listener!({ reason: 'stopped' });
  assert.deepEqual(stopped.current().end, { reason: 'stopped' });
  assert.equal(code(await stopped.setShown(2)), 'action.failed');
  // A runtime session that holds as many listeners as it may: the presenter cannot register for its end.
  const { host } = makeHost({ maxListeners: 2 });
  const { app: tight, session, told } = await seat(host, alice);
  await tight.dispose();
  assert.equal(told.length, 0, 'not told: nothing was listening');
  assert.equal(code(await session.back()), 'action.failed');
  assert.deepEqual(told.map((s) => s.end), [{ reason: 'disposed' }], 'the reason is the runtime\'s');
});

const bench = viewDef(
  {
    control: 'core:stack',
    children: [
      { control: 'core:table', id: 'tbl', props: { label: 'Rows', items: '=state.rows', pageSize: 5, columns: [{ field: 'name', label: 'Name', sortable: true }] } },
      { control: 'core:tabs', id: 'tabs', children: [{ control: 'core:group', props: { title: 'One' } }, { control: 'core:group', props: { title: 'Two' } }] },
      { control: 'core:form', id: 'f', props: { label: 'Form', submitLabel: 'Send' }, on: { submit: { set: 'state.sent', to: true } }, children: [{ control: 'core:textInput', id: 'req', props: { label: 'Required', required: true } }] },
      { control: 'core:button', id: 'fail', props: { label: 'Fail' }, on: { press: { run: 'refuse' } } },
      { control: 'core:button', id: 'wipe', props: { label: 'Wipe' }, on: { press: { run: 'wipe' } } },
      { control: 'core:image', id: 'pic', props: { source: '=state.picture', alt: 'Picture' } },
    ],
  },
  {
    state: {
      rows: { type: 'any[]', scope: 'shared', initial: Array.from({ length: 12 }, (_, i) => ({ id: `r${i}`, name: `Name ${String(i).padStart(2, '0')}` })) },
      sent: { type: 'boolean', initial: false },
      picture: { type: 'string', scope: 'shared', initial: 'https://img.example.com/a.png' },
      wiped: { type: 'boolean', scope: 'shared', initial: false },
    },
    actions: {
      refuse: { description: 'Always fails.', steps: [{ fail: 'custom.no', message: 'no' }] },
      wipe: { description: 'Wipe everything.', confirm: true, steps: [{ set: 'state.wiped', to: true }] },
    },
  },
);

interface Seat {
  name: string;
  session: LocalSession;
  egress: { count: number };
}

/** Three sessions on one instance: Alice on her laptop, Alice on her phone, and Bob. Each app counts the egress questions it is asked. */
async function threeSeats(): Promise<Seat[]> {
  const { host } = makeHost();
  const load = async (principal: Principal, device: string): Promise<App> => {
    const r = await host.load(bench, { principal, instance: 'bench', device });
    if (!r.ok) throw new Error(`${r.error.message} ${JSON.stringify(r.diagnostics)}`);
    await r.app.settled();
    return r.app;
  };
  const laptop = await load(alice, 'laptop');
  host.admit(laptop.ref, bob);
  const apps: [string, App][] = [['alice on her laptop', laptop], ['alice on her phone', await load(alice, 'phone')], ['bob', await load(bob, 'desk')]];
  const seats: Seat[] = [];
  for (const [name, app] of apps) {
    await app.open('visual');
    const egress = { count: 0 };
    const ask = app.egress.bind(app);
    (app as { egress: typeof app.egress }).egress = (address) => {
      egress.count++;
      return ask(address);
    };
    const session = createSession(app);
    await session.settled();
    seats.push({ name, session, egress });
  }
  return seats;
}

const untouched = (seat: Seat, actor: string): void => {
  const t = seat.session.current();
  const why = `${actor} acted; ${seat.name} is untouched`;
  const tbl = find(t, 'tbl');
  assert.equal(tbl.props['page'], 1, why);
  assert.equal(tbl.props['sort'] ?? null, null, why);
  assert.equal((find(t, 'tabs').display as { selected: number }).selected, 0, why);
  assert.equal((find(t, 'f').display as { attempted: boolean }).attempted, false, why);
  assert.equal(find(t, 'fail').error, null, why);
  assert.deepEqual(t.questions, [], why);
  assert.equal(seat.egress.count, 1, `${seat.name} decided its own egress once`);
};

test('two people, and one person on two devices: a question, a node error, a table\'s page and sort, a tab, form memory and egress decisions stay with the session that made them', async () => {
  for (const actor of [0, 2, 1]) {
    const seats = await threeSeats();
    const me = seats[actor]!;
    const s = me.session;
    const key = (id: string): string => find(s.current(), id).key;
    assert.equal(code(await s.event(key('tbl'), 'sort', { field: 'name', direction: 'desc' })), 'ok');
    assert.equal(code(await s.event(key('tbl'), 'page', { page: 2 })), 'ok');
    assert.equal(code(await s.event(key('tabs'), 'change', { value: 1 })), 'ok');
    assert.equal(code(await s.event(key('f'), 'submit', {})), 'action.invalidInput');
    assert.equal(code(await s.event(key('fail'), 'press', {})), 'custom.no');
    const wiping = s.event(key('wipe'), 'press', {});
    for (let i = 0; i < 50 && s.current().questions.length === 0; i++) await flush();
    // The actor's handler waits for the answer, so the instance is not idle: let what is scheduled run instead of settling.
    for (let i = 0; i < 5; i++) await flush();
    // What the actor did shows in the actor's own surface.
    const mine = s.current();
    assert.equal(find(mine, 'tbl').props['page'], 2);
    assert.deepEqual(find(mine, 'tbl').props['sort'], { field: 'name', direction: 'desc' });
    assert.equal((find(mine, 'tabs').display as { selected: number }).selected, 1);
    assert.equal((find(mine, 'f').display as { attempted: boolean }).attempted, true);
    assert.equal(find(mine, 'fail').error?.code, 'custom.no');
    assert.equal(mine.questions.length, 1);
    assert.equal(me.egress.count, 1, 'decisions are kept, not asked again on every update');
    // None of it reaches the other sessions, whoever they belong to.
    for (const other of seats) if (other !== me) untouched(other, me.name);
    assert.equal(code(await s.answer(mine.questions[0]!.id, false)), 'ok');
    assert.equal(code(await wiping), 'action.declined');
    for (const seat of seats) await seat.session.dispose();
  }
});
