/**
 * The audit log (core section 15): the kinds written and where, records
 * coalesced, cause chains from any record back to what started it, and who
 * reads what through `App.audit`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CORE, FakeProvider, advance, agentFor, alice, approveAll, bob, def, loadOk, makeHost, openSession, testRegistry, ticks } from './helpers.ts';
import { AuditLog, keptForLife } from '@openappdefinition/grants';
import { Host as RuntimeHost, ManualClock, SeededRandom } from '../src/index.ts';
import type { App, AuditPage, AuditRecord, Host } from '../src/index.ts';

const ctx = { surface: null } as const;

const ledger = {
  oad: '0.2',
  id: 'com.example.ledger',
  version: '1.0.0',
  meta: { name: 'Ledger', description: 'Keeps entries.' },
  uses: { catalogs: { core: CORE } },
  state: { entries: { type: 'integer', scope: 'shared', initial: 0 } },
  actions: { log: { description: 'L.', steps: [{ set: 'state.entries', to: '=state.entries + 1' }] } },
  exports: { actions: ['log'], state: ['entries'] },
};

function data(r: { data?: unknown }): Record<string, unknown> {
  return (r.data ?? {}) as Record<string, unknown>;
}

function chain(host: Host, id: string): string[] {
  return host.audit.why(id).map((e) => `${e.kind}:${String(data(e as AuditRecord)['action'] ?? data(e as AuditRecord)['rule'] ?? data(e as AuditRecord)['event'] ?? data(e as AuditRecord)['phase'] ?? '')}`);
}

test('causes: a write by an action a part runs for an action run by another leads back to the invocation that started it', async () => {
  const { host } = makeHost({ registry: testRegistry([ledger]) });
  const app = await loadOk(
    host,
    def({
      uses: { catalogs: { core: CORE }, definitions: { ledger: { id: 'com.example.ledger', version: '^1.0.0' } } },
      parts: { book: { definition: 'ledger' } },
      actions: {
        inner: { description: 'I.', internal: true, steps: [{ run: 'book.log' }] },
        outer: { description: 'O.', steps: [{ run: 'inner' }] },
      },
    }),
  );
  const r = await app.invoke('outer', {}, ctx);
  assert.ok(r.ok);
  const write = host.audit.query({ kind: 'state' }).find((x) => JSON.stringify(x.data).includes('entries'))!;
  const cause = host.audit.get(write.cause!) as AuditRecord;
  assert.equal(data(cause)['action'], 'log', 'the state record names the part action whose step wrote it');
  assert.deepEqual(data(cause)['part'], ['book']);
  assert.deepEqual(chain(host, write.id).slice(0, 3), ['action:outer', 'action:inner', 'action:log']);
});

test('causes: an after transition, a timed source read and a rule fired by a capability event lead back to what started them', async () => {
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { count: () => 3, put: () => true });
  const { host, clock } = makeHost({ providers: [kv] });
  const app = await loadOk(
    host,
    def({
      capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
      grants: { kv: { capability: 'kv', scopes: ['lookup.read', 'lookup.write'], reason: 'Store.' } },
      state: {
        n: { type: 'integer', source: { call: 'kv.count', refresh: { every: 'PT10M', on: [] } } },
        heard: { type: 'integer', initial: 0 },
      },
      actions: { start: { description: 'S.', steps: [{ send: 'go', to: 'wait' }] } },
      rules: { onChange: { description: 'C.', when: { event: 'kv.changed' }, do: [{ set: 'state.heard', to: '=state.heard + 1' }] } },
      flows: { wait: { description: 'W.', initial: 'idle', states: { idle: { on: { go: { to: 'waiting' } } }, waiting: { after: { PT2M: { to: 'done' } } }, done: { final: true } } } },
    }),
  );
  await app.open('visual');
  const started = await app.invoke('start', {}, ctx);
  await advance(clock, app, 2 * 60_000);
  const flows = host.audit.query({ kind: 'flow' });
  const after = flows.find((f) => data(f)['to'] === 'done')!;
  const entered = flows.find((f) => data(f)['to'] === 'waiting')!;
  assert.equal(after.cause, entered.id, 'the after transition names the transition that entered its state');
  assert.equal(host.audit.why(after.id)[0]!.id, host.audit.why(started.record)[0]!.id);
  // A timed source read names its timer.
  await advance(clock, app, 8 * 60_000);
  const read = host.audit.query({ kind: 'operation' }).filter((o) => data(o)['source'] === 'n').at(-1)!;
  assert.equal((host.audit.get(read.cause!) as AuditRecord).kind, 'timer');
  // A rule fired by a capability event names the delivered event, recorded as `event`.
  kv.emit('changed', { key: 'k' });
  await app.settled();
  const fired = host.audit.query({ kind: 'rule' }).find((x) => data(x)['rule'] === 'onChange' && data(x)['phase'] === 'fire')!;
  const delivered = host.audit.get(fired.cause!) as AuditRecord;
  assert.equal(delivered.kind, 'event');
});

test('every firings under one minute apart are one timer record per minute with a count; a rule record names it', async () => {
  const { host, clock } = makeHost();
  const app = await loadOk(host, def({ state: { n: { type: 'integer', initial: 0 } }, rules: { tick: { description: 'T.', when: { every: 'PT10S' }, do: [{ set: 'state.n', to: '=state.n + 1' }] } } }));
  await app.open('visual');
  for (let i = 0; i < 12; i++) await advance(clock, app, 10_000);
  const timers = host.audit.query({ kind: 'timer' }).filter((t) => data(t)['rule'] === 'tick');
  assert.equal(timers.length, 2);
  assert.deepEqual(timers.map((t) => t.count), [6, 6]);
  const fire = host.audit.query({ kind: 'rule' }).find((x) => data(x)['phase'] === 'fire')!;
  assert.equal(fire.cause, timers[0]!.id);
});

test('successive writes from one binding while the person types are one record', async () => {
  const { host } = makeHost();
  const app = await loadOk(
    host,
    def({
      state: { draft: { type: 'string', initial: '' } },
      surfaces: { visual: { start: 'main', views: { main: { title: 'Main', body: { control: 'core:textInput', props: { label: 'Draft' }, bind: { value: 'state.draft' } } } } } },
    }),
  );
  await app.open('visual');
  const pointer = '/surfaces/visual/views/main/body/bind/value';
  for (const text of ['h', 'he', 'hel', 'hell', 'hello']) assert.ok((await app.write(pointer, text, { surface: 'visual' })).ok);
  const recs = host.audit.query({ kind: 'state' });
  assert.equal(recs.length, 1);
  assert.equal(recs[0]!.count, 5);
});

test('App.audit: the owner reads every record, a member their own in full and the rest in outline, an agent its own; paged and bounded', async () => {
  const { host } = makeHost();
  const d = def({
    state: { n: { type: 'integer', scope: 'shared', initial: 0 } },
    actions: { bump: { description: 'B.', input: { by: { type: 'integer', description: 'B.' } }, steps: [{ set: 'state.n', to: '=state.n + input.by' }] } },
    surfaces: { agent: { tools: { include: ['bump'] } } },
  });
  const owner = await loadOk(host, d, alice, 'a');
  const member = await openSession(host, owner, bob);
  const agent = await openSession(host, owner, { id: 'helper', kind: 'agent', name: 'Helper', roles: [], onBehalfOf: bob }, { via: member, admit: { actions: ['bump'] } });
  const mine = await owner.invoke('bump', { by: 1 }, ctx);
  const bobs = await member.invoke('bump', { by: 2 }, ctx);
  const agents = await agent.invoke('bump', { by: 3 }, { surface: 'agent' });
  const view = (a: typeof owner, id: string) => a.audit({ limit: 500 }).records.find((r) => r.id === id);
  // The owner reads every record in full.
  assert.deepEqual(data(view(owner, bobs.record) as AuditRecord)['phase'], 'result');
  assert.ok(!('outline' in (view(owner, bobs.record) as object)));
  // A member: their own in full, the owner's in outline, with no input, output or message.
  assert.ok(!('outline' in (view(member, bobs.record) as object)));
  const outline = view(member, mine.record) as { outline?: true; data: Record<string, unknown> };
  assert.equal(outline.outline, true);
  assert.equal(outline.data['input'], undefined);
  // An agent: its own invocation in full; without full access (its access lists actions), not the owner's records, which it did not cause.
  assert.ok(!('outline' in (view(agent, agents.record) as object)));
  assert.equal(view(agent, mine.record), undefined);
  // Paged: two at a time, following `next`, until the last page; at most 500 a page.
  let page = owner.audit({ limit: 2 });
  let total = page.records.length;
  while (page.next !== null) {
    assert.ok(page.records.length <= 2);
    page = owner.audit({ limit: 2, after: page.next });
    total += page.records.length;
  }
  assert.equal(total, owner.audit({ limit: 10_000 }).records.length);
  assert.ok(owner.audit({ limit: 10_000 }).records.length <= 500);
  // The cause chain of a record, as the reader may see it.
  const why = member.audit({ why: bobs.record }).records;
  assert.ok(why.length >= 1);
  // A session that ended reads nothing.
  await member.dispose();
  assert.deepEqual(member.audit(), { records: [], next: null });
});

test('App.audit: a page holds at most 500 records, however many there are', async () => {
  const { host } = makeHost();
  const owner = await loadOk(host, def({ state: { n: { type: 'integer', initial: 0 } }, actions: { inc: { description: 'I.', steps: [{ set: 'state.n', to: '=state.n + 1' }] } } }), alice, 'a');
  for (let i = 0; i < 200; i++) assert.ok((await owner.invoke('inc', {}, ctx)).ok);
  assert.ok(host.audit.query({ app: owner.ref }).length > 500);
  const first = owner.audit({ limit: 10_000 });
  assert.equal(first.records.length, 500);
  assert.notEqual(first.next, null);
  const rest = owner.audit({ limit: 10_000, after: first.next! });
  assert.equal(first.records.length + rest.records.length, host.audit.query({ app: owner.ref }).length);
  assert.equal(rest.next, null);
});

test('App.audit: a page after a record the log no longer keeps starts after where reading stood; a cursor that cannot be read is refused', async () => {
  const clock = new ManualClock('2026-03-02T09:00:00Z');
  const random = new SeededRandom(99);
  const audit = new AuditLog({ now: () => clock.now(), newId: () => random.uuid(), maxRecords: 30 });
  const { host } = makeHost({ clock, audit });
  const owner = await loadOk(host, def({ state: { n: { type: 'integer', initial: 0 } }, actions: { inc: { description: 'I.', steps: [{ set: 'state.n', to: '=state.n + 1' }] } } }), alice, 'r');
  for (let i = 0; i < 10; i++) await owner.invoke('inc', {}, ctx);
  const p1 = owner.audit({ limit: 5 });
  const read = new Set(p1.records.map((r) => r.id));
  const last = p1.records.at(-1)!.id;
  for (let i = 0; i < 20; i++) await owner.invoke('inc', {}, ctx);
  assert.equal(host.audit.get(last), undefined, 'the last record read is gone');
  const now = owner.audit({ limit: 500 }).records;
  const p2 = owner.audit({ limit: 5, after: p1.next! });
  // Nothing read twice, nothing skipped: the records kept for life that page 1 held are not read again.
  assert.deepEqual(
    p2.records.map((r) => r.id),
    now.filter((r) => !read.has(r.id)).slice(0, 5).map((r) => r.id),
  );
  assert.ok(p2.records.every((r) => !read.has(r.id)));
  // Followed to the end, the pages hold every record kept now that page 1 did not.
  let page = p2;
  const after: string[] = p2.records.map((r) => r.id);
  while (page.next !== null) {
    page = owner.audit({ limit: 5, after: page.next });
    after.push(...page.records.map((r) => r.id));
  }
  assert.deepEqual(after, now.filter((r) => !read.has(r.id)).map((r) => r.id));
  for (const bad of ['not a cursor', '', 'x.y', '-1.abc', String(last)]) {
    const r = owner.audit({ after: bad });
    assert.deepEqual(r.records, []);
    assert.equal(r.error?.code, 'action.invalidInput', bad);
  }
});

test('App.audit: a page after a record the reader can no longer see starts after its place in the log', async () => {
  const { host } = makeHost();
  const d = def({ state: { n: { type: 'integer', initial: 0 } }, actions: { inc: { description: 'I.', steps: [{ set: 'state.n', to: '=state.n + 1' }] } }, surfaces: { agent: {} } });
  const owner = await loadOk(host, d, alice, 'r');
  const member = await openSession(host, owner, bob);
  const helper = await openSession(host, owner, agentFor(alice, 'aide'), { via: owner });
  const bobs = await member.invoke('inc', {}, ctx);
  assert.ok((await member.invoke('inc', {}, ctx)).ok);
  // The owner's agent holds a delegation of all of the owner's access, so full access: it reads every record, in outline.
  const upTo = helper.audit({ limit: 500 }).records.findIndex((r) => r.id === bobs.record);
  assert.ok(upTo >= 0);
  const p1 = helper.audit({ limit: upTo + 1 });
  const lastRead = p1.records.at(-1)!.id;
  assert.equal(lastRead, bobs.record);
  // Its delegation is taken back and given again for one action only: no longer full access.
  assert.ok(owner.undelegate(agentFor(alice, 'aide')).ok);
  assert.ok(owner.delegate(agentFor(alice, 'aide'), { actions: ['inc'] }).ok);
  const again = await loadOk(host, d, agentFor(alice, 'aide'), 'r');
  assert.ok((await again.invoke('inc', {}, { surface: 'agent' })).ok);
  const sees = again.audit({ limit: 500 }).records.map((r) => r.id);
  assert.ok(!sees.includes(lastRead), 'the record that ended page 1 is not one it sees now');
  const p2 = again.audit({ limit: 500, after: p1.next! });
  const order = host.audit.query({ app: owner.ref }).map((r) => r.id);
  const cut = order.indexOf(lastRead);
  assert.deepEqual(p2.records.map((r) => r.id), sees.filter((id) => order.indexOf(id) > cut));
  assert.ok(p2.records.length > 0);
});

type Reading = { audit: App['audit'] };

/** Every page of the log in one order, from `after` (or the start), `limit` a page: the records in the order read, and how many pages. */
function walk(s: Reading, order: 'oldest' | 'newest', limit: number, after?: string): { records: AuditPage['records']; pages: number } {
  const records: AuditPage['records'] = [];
  let pages = 0;
  let cursor = after;
  for (;;) {
    const page = s.audit({ limit, order, ...(cursor === undefined ? {} : { after: cursor }) });
    assert.equal(page.error, undefined);
    assert.ok(page.records.length <= limit);
    records.push(...page.records);
    pages++;
    if (page.next === null) return { records, pages };
    assert.ok(pages < 1000);
    cursor = page.next;
  }
}

const counter = def({ state: { n: { type: 'integer', initial: 0 } }, actions: { inc: { description: 'I.', steps: [{ set: 'state.n', to: '=state.n + 1' }] } }, surfaces: { agent: {} } });

/** An owner, a member and the owner's agent (full access, so it reads every record in outline), each having run `inc` a few times. */
async function threeReaders(host: Host): Promise<{ owner: App; member: App; agent: App }> {
  const owner = await loadOk(host, counter, alice, 'r');
  const member = await openSession(host, owner, bob);
  const agent = await openSession(host, owner, agentFor(alice, 'aide'), { via: owner });
  for (let i = 0; i < 3; i++) {
    assert.ok((await owner.invoke('inc', {}, ctx)).ok);
    assert.ok((await member.invoke('inc', {}, ctx)).ok);
    assert.ok((await agent.invoke('inc', {}, { surface: 'agent' })).ok);
  }
  return { owner, member, agent };
}

test('App.audit: newest first gives the same records as oldest first, reversed, record for record, for the owner, a member and an agent', async () => {
  const { host } = makeHost();
  const readers = await threeReaders(host);
  for (const [who, s] of Object.entries(readers)) {
    const oldest = walk(s, 'oldest', 4);
    const newest = walk(s, 'newest', 4);
    assert.ok(newest.pages >= 3, who);
    assert.equal(newest.pages, oldest.pages, who);
    assert.deepEqual(newest.records, [...oldest.records].reverse(), who);
    assert.deepEqual(newest.records, [...s.audit({ limit: 500 }).records].reverse(), who);
    // The first page holds the newest records, newest first.
    assert.deepEqual(s.audit({ order: 'newest', limit: 2 }).records, [...s.audit({ limit: 500 }).records].slice(-2).reverse(), who);
  }
  // Each reads what it read before: the member and the agent read records in outline in both orders alike.
  assert.ok(walk(readers.member, 'newest', 4).records.some((r) => 'outline' in r));
  assert.ok(walk(readers.agent, 'newest', 4).records.every((r) => 'outline' in r || (r as AuditRecord).principal?.id === 'aide'));
  // The default order is oldest first.
  assert.deepEqual(readers.owner.audit({ limit: 3 }), readers.owner.audit({ limit: 3, order: 'oldest' }));
});

test('App.audit: a cursor is read only in the order that gave it; any other order is refused', async () => {
  const { host } = makeHost();
  const { owner } = await threeReaders(host);
  const oldest = owner.audit({ limit: 2 });
  const newest = owner.audit({ limit: 2, order: 'newest' });
  assert.ok(oldest.next !== null && newest.next !== null);
  const unreadable = owner.audit({ after: 'not a cursor' });
  assert.equal(unreadable.error?.code, 'action.invalidInput');
  // Handed back with the other order: the same answer as a cursor the log never gave.
  assert.deepEqual(owner.audit({ after: oldest.next!, order: 'newest' }), unreadable);
  assert.deepEqual(owner.audit({ after: newest.next!, order: 'oldest' }), unreadable);
  assert.deepEqual(owner.audit({ after: newest.next! }), unreadable);
  // In its own order, each reads on.
  assert.equal(owner.audit({ after: oldest.next!, limit: 2 }).error, undefined);
  assert.equal(owner.audit({ after: newest.next!, limit: 2, order: 'newest' }).error, undefined);
  for (const order of ['sideways', '', null, 1]) {
    const r = owner.audit({ order: order as never });
    assert.deepEqual(r.records, []);
    assert.equal(r.next, null);
    assert.equal(r.error?.code, 'action.invalidInput', String(order));
  }
});

test('App.audit: newest first, with records evicted between two reads, reads on to the oldest the log still keeps, nothing twice and nothing skipped', async () => {
  for (const evict of ['an older record', 'the record the cursor names'] as const) {
    for (const who of ['owner', 'member', 'agent'] as const) {
      const clock = new ManualClock('2026-03-02T09:00:00Z');
      const random = new SeededRandom(7);
      const audit = new AuditLog({ now: () => clock.now(), newId: () => random.uuid(), maxRecords: 30 });
      const { host } = makeHost({ clock, audit });
      const readers = await threeReaders(host);
      const s = readers[who];
      const before = s.audit({ limit: 500 }).records;
      const first = s.audit({ limit: 3, order: 'newest' });
      assert.notEqual(first.next, null);
      const cursorId = first.records.at(-1)!.id;
      const read = new Set(first.records.map((r) => r.id));
      // The oldest ordinary record this reader reads before the page's own, or the page's last record, is let go of.
      const gone = evict === 'the record the cursor names' ? cursorId : before.find((r) => !keptForLife(host.audit.get(r.id) as AuditRecord))!.id;
      for (let i = 0; i < 100 && host.audit.get(gone) !== undefined; i++) assert.ok((await readers.owner.invoke('inc', {}, ctx)).ok);
      assert.equal(host.audit.get(gone), undefined, `${who}: ${evict} is gone`);
      if (evict === 'an older record') assert.ok(host.audit.get(cursorId) !== undefined, `${who}: the cursor's record is still kept`);
      const existed = new Set(before.map((r) => r.id));
      const now = s.audit({ limit: 500 }).records;
      const rest = walk(s, 'newest', 3, first.next!);
      // The rest are, record for record, what oldest first reads now of the records older than where reading stood, reversed.
      assert.deepEqual(rest.records, now.filter((r) => existed.has(r.id) && !read.has(r.id)).reverse(), `${who}: ${evict}`);
      assert.ok(rest.records.length > 0, `${who}: ${evict}`);
      assert.ok(rest.records.every((r) => !read.has(r.id)));
      if (evict === 'the record the cursor names') assert.ok(rest.records.every((r) => keptForLife(host.audit.get(r.id) as AuditRecord)), 'only records kept for life are older than a record let go of');
    }
  }
});

test('full access: the owner\'s agent, an agent given all of a default member access and an agent the host admitted with the default hold it; a list never does', async () => {
  const { host, storage } = makeHost();
  const d = def({ state: { n: { type: 'integer', initial: 0 } }, actions: { inc: { description: 'I.', steps: [{ set: 'state.n', to: '=state.n + 1' }] } }, surfaces: { agent: {} } });
  const owner = await loadOk(host, d, alice, 'r');
  const member = await openSession(host, owner, bob);
  const bobs = await member.invoke('inc', {}, ctx);
  const ownersAgent = await openSession(host, owner, agentFor(alice, 'a-owner'), { via: owner });
  const bobsAgent = await openSession(host, owner, agentFor(bob, 'a-bob'), { via: member });
  const listed = await openSession(host, owner, agentFor(bob, 'a-listed'), { via: member, admit: { actions: ['inc'] } });
  const loner = { id: 'a-host', kind: 'agent' as const, name: 'Bot', roles: [], onBehalfOf: null };
  host.admit(owner.ref, loner, {});
  const hostAgent = await loadOk(host, d, loner, 'r');
  const lister = { id: 'a-list', kind: 'agent' as const, name: 'Lister', roles: [], onBehalfOf: null };
  host.admit(owner.ref, lister, { actions: ['inc'] });
  const hostListed = await loadOk(host, d, lister, 'r');
  // With full access an agent sees, in outline, a record of Bob's it did not cause; without, it does not see it.
  const sees = (a: typeof owner): boolean => a.audit({ limit: 500 }).records.some((r) => r.id === bobs.record);
  assert.equal(sees(ownersAgent), true);
  assert.equal(sees(bobsAgent), true);
  assert.equal(sees(hostAgent), true);
  assert.equal(sees(listed), false, 'a delegation that lists actions, though it lists every one');
  assert.equal(sees(hostListed), false, 'access the host gave as a list, though it names every action');
  // What tells the default access and a whole delegation apart is kept with the instance: it holds after a restart.
  await ticks();
  const again = new RuntimeHost({ registry: testRegistry(), approver: approveAll, clock: new ManualClock('2026-03-02T09:01:00Z'), random: new SeededRandom(8), storage, grants: host.grants, audit: host.audit });
  const bobsAgain = await loadOk(again, d, agentFor(bob, 'a-bob'), 'r');
  assert.equal(sees(bobsAgain), true);
  const listedAgain = await loadOk(again, d, agentFor(bob, 'a-listed'), 'r');
  assert.equal(sees(listedAgain), false);
});

test('App.fullAccess says whether the session\'s principal holds full access now, and is false once the session ended', async () => {
  const { host } = makeHost();
  const d = def({ state: { n: { type: 'integer', initial: 0 } }, actions: { inc: { description: 'I.', steps: [{ set: 'state.n', to: '=state.n + 1' }] } }, surfaces: { agent: {} } });
  const owner = await loadOk(host, d, alice, 'r');
  const member = await openSession(host, owner, bob);
  const whole = await openSession(host, owner, agentFor(bob, 'a-whole'), { via: member });
  const listed = await openSession(host, owner, agentFor(bob, 'a-listed'), { via: member, admit: { actions: ['inc'] } });
  const carol = { id: 'carol', kind: 'person' as const, name: 'Carol', roles: [], onBehalfOf: null };
  const narrow = await openSession(host, owner, carol, { admit: { actions: ['inc'] } });
  assert.equal(owner.fullAccess, true, 'the owner');
  assert.equal(member.fullAccess, true, 'a member with the default access');
  assert.equal(narrow.fullAccess, false, 'a member given a list, though it names every action');
  assert.equal(whole.fullAccess, true, 'an agent given all of a default access');
  assert.equal(listed.fullAccess, false, 'an agent given a list');
  // Read at the moment: the member narrowed to a list takes the whole delegation down with them.
  host.admit(owner.ref, bob, { actions: ['inc'] });
  await ticks();
  assert.equal(member.ended, false);
  assert.equal(member.fullAccess, false);
  assert.equal(whole.fullAccess, false);
  await whole.dispose();
  assert.equal(whole.fullAccess, false, 'a session that ended');
  await owner.dispose();
  assert.equal(owner.fullAccess, false, 'the owner\'s session that ended');
});

function rolesApp(version: string, extra = false) {
  return {
    ...def({
      roles: { lead: { description: 'L.' } },
      state: { n: { type: 'integer', initial: 0 } },
      actions: {
        inc: { description: 'I.', steps: [{ set: 'state.n', to: '=state.n + 1' }] },
        ...(extra ? { dec: { description: 'D.', steps: [{ set: 'state.n', to: '=state.n - 1' }] } } : {}),
      },
      surfaces: { agent: {} },
    }),
    version,
  };
}

test('a delegation of all of a member\'s access stays whole when that access is given again: full access while the access is the default, never while it is a list', async () => {
  const { host } = makeHost();
  const owner = await loadOk(host, rolesApp('1.0.0'), alice, 'r');
  const member = await openSession(host, owner, bob);
  await openSession(host, owner, agentFor(bob, 'a-bob'), { via: member });
  await openSession(host, owner, agentFor(bob, 'a-listed'), { via: member, admit: { actions: ['inc'] } });
  const alices = await owner.invoke('inc', {}, ctx);
  const sees = async (id: string): Promise<boolean> => {
    await ticks();
    const a = await loadOk(host, rolesApp('1.0.0'), agentFor(bob, id), 'r');
    const seen = a.audit({ limit: 500 }).records.some((r) => r.id === alices.record);
    await a.dispose();
    return seen;
  };
  assert.equal(await sees('a-bob'), true);
  // Only Bob's roles change: still the default access, and his agent still holds all of it.
  host.admit(owner.ref, bob, { roles: ['lead'] });
  assert.equal(await sees('a-bob'), true);
  assert.equal(await sees('a-listed'), false);
  // Narrowed to a list, Bob holds no full access, and neither does the agent he gave all of his access to.
  host.admit(owner.ref, bob, { actions: ['inc'] });
  assert.equal(await sees('a-bob'), false);
  // Given the default again: the delegation is still of all of his access, so full again; the listed one is not.
  host.admit(owner.ref, bob, {});
  assert.equal(await sees('a-bob'), true);
  assert.equal(await sees('a-listed'), false);
});

test('a delegation of all of a member\'s default access follows an update of the app: it stays full access and reaches the new actions', async () => {
  const { host } = makeHost();
  const owner = await loadOk(host, rolesApp('1.0.0'), alice, 'r');
  const member = await openSession(host, owner, bob);
  await openSession(host, owner, agentFor(bob, 'a-bob'), { via: member });
  await openSession(host, owner, agentFor(bob, 'a-listed'), { via: member, admit: { actions: ['inc'] } });
  await ticks();
  const updated = await loadOk(host, rolesApp('1.1.0', true), alice, 'r');
  const alices = await updated.invoke('inc', {}, ctx);
  await ticks();
  const whole = await loadOk(host, rolesApp('1.1.0', true), agentFor(bob, 'a-bob'), 'r');
  assert.equal(whole.audit({ limit: 500 }).records.some((r) => r.id === alices.record), true);
  assert.equal((await whole.invoke('dec', {}, { surface: 'agent' })).ok, true);
  // A delegation given with a list keeps exactly that list.
  const listed = await loadOk(host, rolesApp('1.1.0', true), agentFor(bob, 'a-listed'), 'r');
  assert.equal(listed.audit({ limit: 500 }).records.some((r) => r.id === alices.record), false);
  assert.equal((await listed.invoke('dec', {}, { surface: 'agent' })).ok, false);
});

test('App.audit: an agent reads its own invocation in full and what it caused in outline', async () => {
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { put: () => true, get: () => null });
  const { host } = makeHost({ providers: [kv] });
  const d = def({
    capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
    grants: { kv: { capability: 'kv', scopes: ['lookup.write'], reason: 'Store.' } },
    state: { goal: { type: 'number', initial: 1 }, note: { type: 'string', initial: 'private-note' } },
    actions: {
      inner: { description: 'In.', internal: true, input: { n: { type: 'string', description: 'N.' } }, output: 'string', steps: [{ return: '=input.n' }] },
      outer: { description: 'Ou.', input: { tag: { type: 'string', description: 'T.' } }, steps: [{ run: 'inner', with: { n: '=state.note' } }, { call: 'kv.put', with: { key: 'k', value: '=state.note' } }] },
    },
    surfaces: { agent: { tools: { include: ['outer'] }, resources: { include: ['goal'] } } },
  });
  const owner = await loadOk(host, d, alice, 'r');
  const agent = await openSession(host, owner, agentFor(alice), { via: owner, admit: { actions: ['outer'], resources: ['goal'] } });
  const r = await agent.invoke('outer', { tag: 'mine' }, { surface: 'agent' });
  assert.ok(r.ok);
  const records = agent.audit({ limit: 500 }).records;
  const mine = records.filter((x) => 'data' in x && (x.data as Record<string, unknown>)['action'] === 'outer');
  assert.equal(mine.length, 2, 'its invocation and its result');
  for (const x of mine) assert.ok(!('outline' in x), 'its own invocation in full');
  assert.deepEqual(data(mine[0] as AuditRecord)['input'], { tag: 'mine' });
  const caused = records.filter((x) => 'data' in x && ((x.data as Record<string, unknown>)['action'] === 'inner' || x.kind === 'operation'));
  assert.equal(caused.length, 3, 'the nested invocation, its result and the operation');
  for (const x of caused) assert.equal((x as { outline?: true }).outline, true);
  assert.ok(!JSON.stringify(records).includes('private-note'), 'nothing the agent may not read is shown');
});

test('App.audit: a member reads in full what their invocation caused for themselves, and in outline what it caused for another person', async () => {
  const kv = new FakeProvider('com.example.kv', 'org.openappdefinition.test:lookup', { get: (i) => `value of ${String(i['key'])}`, put: () => true });
  const { host } = makeHost({ providers: [kv] });
  const d = def({
    capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
    grants: { kv: { capability: 'kv', scopes: ['lookup.read'], reason: 'Store.' } },
    state: {
      team: { type: 'string', scope: 'shared', initial: 'a' },
      got: { type: 'string', source: { call: 'kv.get', with: { key: '=state.team' } } },
    },
    actions: { setTeam: { description: 'T.', input: { team: { type: 'string', description: 'T.' } }, steps: [{ set: 'state.team', to: '=input.team' }] } },
    surfaces: { visual: { start: 'home', views: { home: { body: { control: 'core:text', props: { value: '=state.got' } } } } } },
  });
  const owner = await loadOk(host, d, alice, 'r');
  await owner.open('visual');
  const member = await openSession(host, owner, bob);
  await member.open('visual');
  await ticks();
  const r = await member.invoke('setTeam', { team: 'b' }, ctx);
  assert.ok(r.ok);
  await ticks();
  // The reads the change caused, one for each person with a session, each traced back to Bob's invocation.
  const invoke = host.audit.why(r.record).at(0)!.id;
  const reads = host.audit.query({ kind: 'operation' }).filter((o) => host.audit.why(o.id).some((e) => e.id === invoke));
  const forWhom = (id: string): string | undefined => {
    for (let p = host.audit.get(id) && (host.audit.get(id) as AuditRecord).principal; p !== undefined; p = p.onBehalfOf) if (p.kind === 'person') return p.id;
    return undefined;
  };
  const bobsRead = reads.find((o) => forWhom(o.id) === 'bob');
  const alicesRead = reads.find((o) => forWhom(o.id) === 'alice');
  assert.ok(bobsRead !== undefined && alicesRead !== undefined, JSON.stringify(reads.map((o) => o.principal)));
  const page = member.audit({ limit: 500 }).records;
  const seen = (id: string) => page.find((x) => x.id === id) as { outline?: true; data?: Record<string, unknown> } | undefined;
  assert.ok(seen(bobsRead.id) !== undefined && seen(bobsRead.id)!.outline === undefined, 'his own read in full');
  assert.equal(seen(alicesRead.id)?.outline, true, "Alice's read in outline");
  assert.equal(seen(alicesRead.id)?.data?.['input'], undefined);
});

test('an every schedule under one minute: the firings, their results and their writes in a minute are one record each with a count; failures are never folded into successes', async () => {
  const { host, clock } = makeHost();
  const app = await loadOk(
    host,
    def({
      state: { n: { type: 'integer', initial: 0 }, broken: { type: 'boolean', initial: false } },
      actions: { setBroken: { description: 'B.', input: { on: { type: 'boolean', description: 'On.' } }, steps: [{ set: 'state.broken', to: '=input.on' }] } },
      rules: { tick: { description: 'T.', when: { every: 'PT1S' }, do: [{ if: 'state.broken', then: [{ fail: 'app.broken', message: 'broken' }] }, { set: 'state.n', to: '=state.n + 1' }] } },
    }),
  );
  await app.open('visual');
  const before = host.audit.query({ app: app.ref }).length;
  for (let i = 0; i < 5; i++) await advance(clock, app, 1000);
  assert.ok((await app.invoke('setBroken', { on: true }, ctx)).ok);
  for (let i = 0; i < 5; i++) await advance(clock, app, 1000);
  assert.ok((await app.invoke('setBroken', { on: false }, ctx)).ok);
  for (let i = 0; i < 5; i++) await advance(clock, app, 1000);
  const rules = host.audit.query({ kind: 'rule' }).filter((r) => data(r)['rule'] === 'tick');
  const fires = rules.filter((r) => data(r)['phase'] === 'fire');
  const results = rules.filter((r) => data(r)['phase'] === 'result');
  assert.deepEqual(fires.map((r) => r.count), [15]);
  assert.deepEqual(results.map((r) => [r.outcome, r.count]), [['ok', 5], ['error', 5], ['ok', 5]]);
  const timers = host.audit.query({ kind: 'timer' }).filter((t) => data(t)['rule'] === 'tick');
  assert.deepEqual(timers.map((t) => t.count), [15]);
  // The rule's writes: one record with a count, and the cause chain still leads from it to the timer.
  const writes = host.audit.query({ kind: 'state' }).filter((r) => r.cause === fires[0]!.id);
  assert.deepEqual(writes.map((r) => r.count), [10]);
  assert.deepEqual(host.audit.why(writes[0]!.id).map((e) => e.kind), ['timer', 'rule', 'state']);
  // Fifteen firings wrote a handful of records, besides the two invocations (two records and a write each).
  assert.ok(host.audit.query({ app: app.ref }).length - before <= 6 + 6, String(host.audit.query({ app: app.ref }).length - before));
  assert.deepEqual(app.read('n'), { ok: true, value: 10 });
});
