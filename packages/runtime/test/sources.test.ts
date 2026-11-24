/**
 * Sourced entries (core section 7.1): `when`, `pages`, `sources.<name>`,
 * reads in flight, `rate`, and which persons each occasion reads. Every
 * test runs with several people, and checks that one person's read never
 * reaches another's value or status except as the text allows.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, advance, alice, approver, bob, def, loadOk, makeHost, openSession, state } from './helpers.ts';
import type { App } from '../src/index.ts';

const KV = 'org.openappdefinition.test:lookup';

function status(app: App, name: string): { status: string; error: { code: string; message: string } | null; updatedAt: string | null; partial: boolean } {
  return app.snapshot().sources[name] as never;
}

/** Calls of an operation made on behalf of a person. */
function callsFor(p: FakeProvider, op: string, person: string): number {
  return p.calls.filter((c) => c.op === op && c.person?.id === person).length;
}

test('when: read only while true, idle with the value kept otherwise, read when it becomes true, for each person', async () => {
  const kv = new FakeProvider('com.example.kv', KV, { get: (input, ctx) => `${String(input['key'])}:${ctx.person?.id}` });
  const { host } = makeHost({ providers: [kv] });
  const d = def({
    capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
    grants: { kv: { capability: 'kv', scopes: ['lookup.read'], reason: 'Read.' } },
    state: {
      team: { type: 'string', scope: 'shared', initial: 'red' },
      mine: { type: 'boolean', initial: false },
      got: { type: 'string', source: { call: 'kv.get', with: { key: '=state.team' }, when: 'state.mine' } },
      zero: { type: 'integer', initial: 0 },
      broken: { type: 'string', source: { call: 'kv.get', with: { key: 'x' }, when: 'state.zero / state.zero > 0' } },
    },
    actions: {
      setMine: { description: 'Mine.', input: { on: { type: 'boolean', description: 'On.' } }, steps: [{ set: 'state.mine', to: '=input.on' }] },
      setTeam: { description: 'Team.', input: { team: { type: 'string', description: 'Team.' } }, steps: [{ set: 'state.team', to: '=input.team' }] },
    },
  });
  const a = await loadOk(host, d, alice, 'w');
  await a.open('visual');
  const b = await openSession(host, a, bob);
  await b.open('visual');
  await a.settled();
  // Not true: nothing is read, the status is idle, the value null.
  assert.equal(kv.count('get'), 0);
  assert.deepEqual(status(a, 'got'), { status: 'idle', error: null, updatedAt: null, partial: false });
  assert.equal(state(a)['got'], null);
  // A failing when is a failed read with expression.error.
  assert.equal(status(a, 'broken').status, 'error');
  assert.equal(status(a, 'broken').error?.code, 'expression.error');

  // Alice's when becomes true: her value is read, and only hers.
  { const r = await a.invoke('setMine', { on: true }, { surface: null }); assert.ok(r.ok, JSON.stringify(r)); }
  await a.settled();
  assert.equal(callsFor(kv, 'get', 'alice'), 1);
  assert.equal(callsFor(kv, 'get', 'bob'), 0);
  assert.equal(state(a)['got'], 'red:alice');
  assert.equal(status(a, 'got').status, 'ready');
  assert.equal(state(b)['got'], null);
  assert.equal(status(b, 'got').status, 'idle');

  // A change of the shared input: Alice's with changed, so hers is read; Bob's when is not true, so his is not.
  assert.ok((await a.invoke('setTeam', { team: 'blue' }, { surface: null })).ok);
  await a.settled();
  assert.equal(callsFor(kv, 'get', 'alice'), 2);
  assert.equal(callsFor(kv, 'get', 'bob'), 0);
  assert.equal(state(a)['got'], 'blue:alice');

  // Bob's when becomes true: his value is read with the shared input.
  assert.ok((await b.invoke('setMine', { on: true }, { surface: null })).ok);
  await b.settled();
  assert.equal(callsFor(kv, 'get', 'bob'), 1);
  assert.equal(state(b)['got'], 'blue:bob');
  assert.equal(state(a)['got'], 'blue:alice');

  // Alice's when becomes false: idle, her value kept, nothing read; Bob's stays ready.
  assert.ok((await a.invoke('setMine', { on: false }, { surface: null })).ok);
  await a.settled();
  assert.equal(callsFor(kv, 'get', 'alice'), 2);
  assert.equal(status(a, 'got').status, 'idle');
  assert.notEqual(status(a, 'got').updatedAt, null);
  assert.equal(state(a)['got'], 'blue:alice');
  assert.equal(status(b, 'got').status, 'ready');

  // A change while Alice's when is false reads Bob's value only.
  assert.ok((await b.invoke('setTeam', { team: 'green' }, { surface: null })).ok);
  await a.settled();
  assert.equal(callsFor(kv, 'get', 'alice'), 2);
  assert.equal(callsFor(kv, 'get', 'bob'), 2);
  assert.equal(state(a)['got'], 'blue:alice');
  assert.equal(state(b)['got'], 'green:bob');
});

test('when becoming true reads also when on leaves out change, and a change of an input it does not use reads nothing', async () => {
  const kv = new FakeProvider('com.example.kv', KV, { get: () => 'v' });
  const { host } = makeHost({ providers: [kv] });
  const a = await loadOk(
    host,
    def({
      capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
      grants: { kv: { capability: 'kv', scopes: ['lookup.read'], reason: 'Read.' } },
      state: {
        on: { type: 'boolean', initial: false },
        other: { type: 'integer', initial: 0 },
        got: { type: 'string', source: { call: 'kv.get', with: { key: 'k' }, when: 'state.on || state.other < 0', refresh: { on: ['open'] } } },
      },
      actions: {
        set: { description: 'Set.', input: { on: { type: 'boolean', description: 'On.' }, other: { type: 'integer', description: 'Other.' } }, steps: [{ set: 'state.on', to: '=input.on' }, { set: 'state.other', to: '=input.other' }] },
      },
    }),
  );
  await a.open('visual');
  await a.settled();
  assert.equal(kv.count('get'), 0);
  await a.invoke('set', { on: true, other: 0 }, { surface: null });
  await a.settled();
  assert.equal(kv.count('get'), 1);
  // Still true: a change of what when reads does not read again (on leaves out change).
  await a.invoke('set', { on: true, other: 5 }, { surface: null });
  await a.settled();
  assert.equal(kv.count('get'), 1);
  await a.invoke('set', { on: false, other: 5 }, { surface: null });
  await a.settled();
  assert.equal(status(a, 'got').status, 'idle');
  await a.invoke('set', { on: false, other: -1 }, { surface: null });
  await a.settled();
  assert.equal(kv.count('get'), 2);
});

/** Pages of numbers: 3 per page, `total` numbers in all, the cursor being the next start. */
function pager(total: number, fail?: (start: number) => boolean): FakeProvider {
  return new FakeProvider('com.example.kv', KV, {
    page: (input) => {
      const start = input['cursor'] === undefined ? 0 : Number(input['cursor']);
      if (fail?.(start) === true) throw new Error('page unavailable');
      const items = [start, start + 1, start + 2].filter((n) => n < total);
      const next = start + 3 < total ? String(start + 3) : null;
      return { items, next, total };
    },
  });
}

function pagedDef(pages: number, rate?: { count: number; per: string }): unknown {
  return def({
    capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
    grants: { kv: { capability: 'kv', scopes: ['lookup.read'], reason: 'Read.', ...(rate === undefined ? {} : { rate }) } },
    state: {
      list: { type: 't:Page', source: { call: 'kv.page', with: { key: 'k' }, pages } },
    },
    actions: { again: { description: 'Again.', steps: [{ refresh: 'state.list' }] } },
  });
}

test('pages: the pages are followed while next is set, their items joined into the last output; partial when pages remained', async () => {
  const kv = pager(8);
  const { host } = makeHost({ providers: [kv] });
  const a = await loadOk(host, pagedDef(5));
  await a.open('visual');
  await a.settled();
  assert.equal(kv.count('page'), 3);
  assert.deepEqual(kv.calls.map((c) => c.input['cursor'] ?? null), [null, '3', '6']);
  assert.deepEqual(state(a)['list'], { items: [0, 1, 2, 3, 4, 5, 6, 7], next: null, total: 8 });
  assert.equal(status(a, 'list').partial, false);

  const kv2 = pager(20);
  const { host: h2 } = makeHost({ providers: [kv2] });
  const b = await loadOk(h2, pagedDef(2));
  await b.open('visual');
  await b.settled();
  assert.equal(kv2.count('page'), 2);
  assert.deepEqual(state(b)['list'], { items: [0, 1, 2, 3, 4, 5], next: '6', total: 20 });
  assert.deepEqual(status(b, 'list'), { status: 'ready', error: null, updatedAt: status(b, 'list').updatedAt, partial: true });
  // Every page is a call recorded in the audit log.
  const ops = h2.audit.query({ kind: 'operation' }).filter((r) => (r.data as { source?: string }).source === 'list');
  assert.equal(ops.length, 2);
});

test('pages: a later page that fails fails the read, and the previous value, its time and partial are kept', async () => {
  let failing = false;
  const kv = pager(8, (start) => failing && start === 3);
  const { host } = makeHost({ providers: [kv] });
  const a = await loadOk(host, pagedDef(5));
  await a.open('visual');
  await a.settled();
  const before = status(a, 'list');
  assert.equal(before.status, 'ready');
  failing = true;
  assert.ok((await a.invoke('again', {}, { surface: null })).ok);
  await a.settled();
  assert.equal(kv.count('page'), 5);
  const after = status(a, 'list');
  assert.equal(after.status, 'error');
  assert.equal(after.error?.code, 'capability.failed');
  assert.equal(after.updatedAt, before.updatedAt);
  assert.equal(after.partial, false);
  assert.deepEqual((state(a)['list'] as { items: number[] }).items, [0, 1, 2, 3, 4, 5, 6, 7]);
});

test('rate: a read the rate does not allow is put off, not failed: one timer, no busy loop, and pages go on where they stopped', async () => {
  const kv = pager(8);
  const { host, clock } = makeHost({ providers: [kv] });
  // Two calls per hour: the first read takes two pages and is put off before the third.
  const a = await loadOk(host, pagedDef(5, { count: 2, per: 'PT1H' }));
  await a.open('visual');
  await a.settled();
  assert.equal(kv.count('page'), 2);
  assert.equal(status(a, 'list').status, 'loading');
  assert.equal(state(a)['list'], null);
  // Triggers during the wait add exactly one more read, and nothing is called before the rate allows.
  for (let i = 0; i < 5; i++) await a.invoke('again', {}, { surface: null });
  await advance(clock, a, 30 * 60_000);
  assert.equal(kv.count('page'), 2);
  assert.equal(status(a, 'list').status, 'loading');
  // Nothing about the wait is recorded as a failed call.
  assert.equal(host.audit.query({ kind: 'operation' }).filter((r) => r.error !== undefined).length, 0);
  // An hour after the first calls the read goes on from the third page, then the one more read starts and is put off again.
  await advance(clock, a, 30 * 60_000);
  assert.deepEqual(kv.calls.map((c) => c.input['cursor'] ?? null), [null, '3', '6', null]);
  assert.deepEqual((state(a)['list'] as { items: number[] }).items, [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(status(a, 'list').status, 'loading');
  await advance(clock, a, 60 * 60_000);
  assert.deepEqual(kv.calls.map((c) => c.input['cursor'] ?? null), [null, '3', '6', null, '3', '6']);
  assert.equal(status(a, 'list').status, 'ready');
  // Nothing more was asked for: no read follows.
  await advance(clock, a, 3 * 60 * 60_000);
  assert.equal(kv.count('page'), 6);
});

test('sources.<name> and the value: null until the first successful read whatever type says, kept while loading and after a failed or nonconforming read', async () => {
  let answer: unknown = 5;
  let release: (() => void) | undefined;
  const kv = new FakeProvider('com.example.kv', KV, {
    count: async () => {
      if (release === undefined) await new Promise<void>((r) => (release = r));
      return answer;
    },
    get: () => {
      throw new Error('down');
    },
  });
  const { host } = makeHost({ providers: [kv] });
  const a = await loadOk(
    host,
    def({
      capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
      grants: { kv: { capability: 'kv', scopes: ['lookup.read'], reason: 'Read.' } },
      state: {
        n: { type: { type: 'integer', minimum: 0, maximum: 10 }, source: { call: 'kv.count' } },
      },
      actions: { again: { description: 'Again.', steps: [{ refresh: 'state.n' }] } },
    }),
  );
  await a.open('visual');
  // The first read is waiting: loading, null although the type does not allow null.
  for (let i = 0; i < 20 && release === undefined; i++) await new Promise<void>((r) => setImmediate(r));
  assert.equal(status(a, 'n').status, 'loading');
  assert.equal(state(a)['n'], null);
  release!();
  await a.settled();
  assert.equal(state(a)['n'], 5);
  const ready = status(a, 'n');
  assert.deepEqual(Object.keys(ready).sort(), ['error', 'partial', 'status', 'updatedAt']);
  assert.equal(ready.status, 'ready');
  // An output wider than the type: a failed read with state.invalidValue, the value kept.
  answer = 99;
  await a.invoke('again', {}, { surface: null });
  await a.settled();
  assert.equal(state(a)['n'], 5);
  assert.equal(status(a, 'n').status, 'error');
  assert.equal(status(a, 'n').error?.code, 'state.invalidValue');
  assert.equal(status(a, 'n').updatedAt, ready.updatedAt);
  assert.deepEqual(Object.keys(status(a, 'n').error!).sort(), ['code', 'message']);
});

test('at most one read per entry and person in flight, and exactly one more after triggers that arrived during it; another person reads at once', async () => {
  const gates: (() => void)[] = [];
  let hold = false;
  const kv = new FakeProvider('com.example.kv', KV, {
    count: (_input, ctx) => {
      const value = ctx.person?.id === 'alice' ? 1 : 2;
      return hold ? new Promise((r) => gates.push(() => r(value))) : value;
    },
  });
  const { host } = makeHost({ providers: [kv] });
  const a = await loadOk(
    host,
    def({
      capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
      grants: { kv: { capability: 'kv', scopes: ['lookup.read'], reason: 'Read.' } },
      state: { n: { type: 'integer', source: { call: 'kv.count', refresh: { on: [] } } } },
      actions: { again: { description: 'Again.', steps: [{ refresh: 'state.n' }] } },
    }),
  );
  const b = await openSession(host, a, bob);
  hold = true;
  const wait = async (n: number): Promise<void> => {
    for (let i = 0; i < 50 && gates.length < n; i++) await new Promise<void>((r) => setImmediate(r));
  };
  await a.invoke('again', {}, { surface: null });
  await b.invoke('again', {}, { surface: null });
  await wait(2);
  // Alice's read and Bob's read are in flight together: one each.
  assert.equal(callsFor(kv, 'count', 'alice'), 1);
  assert.equal(callsFor(kv, 'count', 'bob'), 1);
  for (let i = 0; i < 4; i++) await a.invoke('again', {}, { surface: null });
  await wait(3);
  assert.equal(kv.count('count'), 2);
  gates.shift()!();
  await wait(3);
  // Alice's read ended: exactly one more starts for the four triggers that arrived during it.
  assert.equal(callsFor(kv, 'count', 'alice'), 2);
  while (gates.length > 0) {
    gates.shift()!();
    await wait(1);
  }
  await a.settled();
  assert.equal(callsFor(kv, 'count', 'alice'), 2);
  assert.equal(callsFor(kv, 'count', 'bob'), 1);
  assert.equal(state(a)['n'], 1);
  assert.equal(state(b)['n'], 2);
});

test('each occasion reads the persons it names and nobody else: open, a refresh step, refresh.every, a capability event', async () => {
  const kv = new FakeProvider('com.example.kv', KV, { count: (_i, ctx) => (ctx.person?.id === 'alice' ? 1 : 2) });
  const { host, clock } = makeHost({ providers: [kv] });
  const a = await loadOk(
    host,
    def({
      capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
      grants: { kv: { capability: 'kv', scopes: ['lookup.read'], reason: 'Read.' } },
      state: {
        n: { type: 'integer', source: { call: 'kv.count', refresh: { every: 'PT10M' } } },
        m: { type: 'integer', source: { call: 'kv.count', refresh: { on: ['kv.changed'] } } },
      },
      actions: { again: { description: 'Again.', steps: [{ refresh: 'state.n' }] } },
    }),
  );
  // open: the person whose session opens; `on` defaults to open and change also beside every.
  await a.open('visual');
  await a.settled();
  assert.equal(callsFor(kv, 'count', 'alice'), 1);
  const b = await openSession(host, a, bob);
  await b.settled();
  assert.equal(callsFor(kv, 'count', 'bob'), 0);
  await b.open('visual');
  await b.settled();
  assert.equal(callsFor(kv, 'count', 'bob'), 1);
  assert.equal(callsFor(kv, 'count', 'alice'), 1);
  // A refresh step: the acting person's value only.
  await b.invoke('again', {}, { surface: null });
  await b.settled();
  assert.equal(callsFor(kv, 'count', 'bob'), 2);
  assert.equal(callsFor(kv, 'count', 'alice'), 1);
  // refresh.every: each person with an active session, once per interval.
  await b.close('visual');
  await advance(clock, a, 10 * 60_000);
  assert.equal(callsFor(kv, 'count', 'alice'), 2);
  assert.equal(callsFor(kv, 'count', 'bob'), 2);
  // A capability event (not personal, naming nobody): each active session's person.
  kv.emit('changed', { key: 'k' });
  await a.settled();
  assert.equal(callsFor(kv, 'count', 'alice'), 3);
  assert.equal(callsFor(kv, 'count', 'bob'), 2);
  assert.equal(state(a)['m'], 1);
  assert.equal(state(b)['m'], null);
});

/** A store whose answer differs on every call, so that a `with` reading the value read always changes. */
function counting(): FakeProvider {
  let n = 0;
  return new FakeProvider('com.example.kv', KV, { get: () => `v${++n}` });
}

const loopDef = (state: Record<string, unknown>, rules: Record<string, unknown> = {}): unknown =>
  def({
    capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
    grants: { kv: { capability: 'kv', scopes: ['lookup.read'], reason: 'Read.' } },
    state,
    rules,
  });

function cascadeRecords(host: ReturnType<typeof makeHost>['host'], app: App): { id: string; data: unknown; cause?: string }[] {
  return host.audit.query({ app: app.ref }).filter((x) => x.error?.code === 'rule.cascade') as never;
}

test('a sourced entry whose with reads its own value stops after sixteen levels, keeps its value, and records rule.cascade once', async () => {
  const kv = counting();
  const { host, clock } = makeHost({ providers: [kv] });
  const t0 = clock.now();
  const a = await loadOk(host, loopDef({ a: { type: 'string?', source: { call: 'kv.get', with: { key: '=string(state.a)' } } } }), alice, 'w');
  await a.open('visual');
  await a.settled();
  assert.equal(clock.now(), t0, 'the clock did not move');
  assert.equal(kv.count('get'), 16, 'the open read and fifteen reads its results caused; the seventeenth level is not read');
  assert.equal(state(a)['a'], 'v16', 'the entry keeps the last value read');
  assert.equal(status(a, 'a').status, 'ready');
  const recs = cascadeRecords(host, a);
  assert.equal(recs.length, 1);
  assert.deepEqual(recs[0]!.data, { source: 'a', part: [], depth: 17, phase: 'skipped' });
  // Recorded against the work that started the cascade: the opening of the surface.
  const root = host.audit.why(recs[0]!.id)[0]!;
  assert.equal(root.kind, 'lifecycle');
});

test('two sourced entries that read each other stop after sixteen levels with one record for each chain', async () => {
  const kv = counting();
  const { host, clock } = makeHost({ providers: [kv] });
  const t0 = clock.now();
  const a = await loadOk(
    host,
    loopDef({
      a: { type: 'string?', source: { call: 'kv.get', with: { key: '=string(state.b)' } } },
      b: { type: 'string?', source: { call: 'kv.get', with: { key: '=string(state.a)' } } },
    }),
    alice,
    'w',
  );
  await a.open('visual');
  await a.settled();
  assert.equal(clock.now(), t0);
  // Opening reads both, and each read's result asks for the other one level deeper: two chains of sixteen.
  assert.equal(kv.count('get'), 32);
  assert.equal(status(a, 'a').status, 'ready');
  assert.equal(status(a, 'b').status, 'ready');
  const recs = cascadeRecords(host, a);
  assert.equal(recs.length, 2);
  for (const r of recs) assert.equal((r.data as { depth: number }).depth, 17);
});

test('a chain of reads through a rule that writes the with input counts the rule as a level too', async () => {
  const kv = counting();
  const { host, clock } = makeHost({ providers: [kv] });
  const t0 = clock.now();
  const a = await loadOk(
    host,
    loopDef(
      { k: { type: 'string', initial: '' }, a: { type: 'string?', source: { call: 'kv.get', with: { key: '=state.k' } } } },
      { copy: { description: 'Copy what was read into the key.', when: { changes: 'state.a' }, do: [{ set: 'state.k', to: '=string(state.a)' }] } },
    ),
    alice,
    'w',
  );
  await a.open('visual');
  await a.settled();
  assert.equal(clock.now(), t0);
  // Reads at levels 1, 3, ..., 15; the rule each result fires at 2, 4, ..., 16; the read at 17 is not made.
  assert.equal(kv.count('get'), 8);
  assert.equal(state(a)['a'], 'v8');
  assert.equal(state(a)['k'], 'v8', 'the rule at the sixteenth level ran');
  const recs = cascadeRecords(host, a);
  assert.equal(recs.length, 1);
  assert.deepEqual(recs[0]!.data, { source: 'a', part: [], depth: 17, phase: 'skipped' });
});

test('three sourced entries that feed each other once are all read', async () => {
  const kv = new FakeProvider('com.example.kv', KV, { get: (input) => `<${String(input['key'])}>` });
  const { host } = makeHost({ providers: [kv] });
  const a = await loadOk(
    host,
    loopDef({
      first: { type: 'string?', source: { call: 'kv.get', with: { key: 'root' } } },
      second: { type: 'string?', source: { call: 'kv.get', with: { key: '=string(state.first)' } } },
      third: { type: 'string?', source: { call: 'kv.get', with: { key: '=string(state.second)' } } },
    }),
    alice,
    'w',
  );
  await a.open('visual');
  await a.settled();
  assert.equal(state(a)['first'], '<root>');
  assert.equal(state(a)['second'], '<<root>>');
  assert.equal(state(a)['third'], '<<<root>>>');
  assert.equal(cascadeRecords(host, a).length, 0);
});

function putOffDef(): unknown {
  return def({
    capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
    grants: { kv: { capability: 'kv', scopes: ['lookup.read'], reason: 'Read.', rate: { count: 1, per: 'PT1H' } } },
    state: {
      on: { type: 'boolean', initial: true },
      k: { type: 'string', initial: 'one' },
      got: { type: 'string', source: { call: 'kv.get', with: { key: '=state.k' }, when: 'state.on' } },
    },
    actions: {
      setK: { description: 'K.', input: { k: { type: 'string', description: 'k' } }, steps: [{ set: 'state.k', to: '=input.k' }] },
      off: { description: 'Off.', steps: [{ set: 'state.on', to: false }] },
    },
  });
}

const MIN = 60_000;

test('a read the rate put off goes on at the moment the store says, and with the input as it is then', async () => {
  const kv = new FakeProvider('com.example.kv', KV, { get: (input, ctx) => `${String(input['key'])}:${ctx.person?.id}` });
  const { host, clock } = makeHost({ providers: [kv] });
  const a = await loadOk(host, putOffDef(), alice, 'w');
  await a.open('visual');
  await a.settled();
  assert.equal(kv.count('get'), 1);
  await advance(clock, a, 10 * MIN);
  assert.ok((await a.invoke('setK', { k: 'two' }, { surface: null })).ok);
  await a.settled();
  assert.equal(status(a, 'got').status, 'loading', 'put off');
  await advance(clock, a, 10 * MIN);
  assert.ok((await a.invoke('setK', { k: 'three' }, { surface: null })).ok);
  await a.settled();
  // The use counted at the open stops counting an hour after it, which the store says; not an hour after the read was put off.
  await advance(clock, a, 39 * MIN);
  assert.equal(kv.count('get'), 1);
  await advance(clock, a, MIN);
  assert.deepEqual(kv.calls.map((c) => c.input['key']), ['one', 'three'], 'the input changed while it waited: the read is of the new input');
  assert.equal(state(a)['got'], 'three:alice');
  await advance(clock, a, 3 * 60 * MIN);
  assert.equal(kv.count('get'), 2, 'and once');
});

test('a read the rate put off is dropped when its when is no longer true', async () => {
  const kv = new FakeProvider('com.example.kv', KV, { get: (input) => String(input['key']) });
  const { host, clock } = makeHost({ providers: [kv] });
  const a = await loadOk(host, putOffDef(), alice, 'w');
  await a.open('visual');
  await a.settled();
  assert.ok((await a.invoke('setK', { k: 'two' }, { surface: null })).ok);
  assert.ok((await a.invoke('off', {}, { surface: null })).ok);
  await a.settled();
  await advance(clock, a, 2 * 60 * MIN);
  assert.equal(kv.count('get'), 1, 'nothing was read for the input it waited with');
  assert.equal(status(a, 'got').status, 'idle');
  assert.equal(state(a)['got'], 'one', 'the value is kept');
});

test('a read the rate put off goes on only while its person is active or a background grant is held', async () => {
  const kv = new FakeProvider('com.example.kv', KV, { get: (input, ctx) => `${String(input['key'])}:${ctx.person?.id}` });
  const { host, clock } = makeHost({ providers: [kv] });
  const a = await loadOk(host, putOffDef(), alice, 'w');
  await a.open('visual');
  const b = await openSession(host, a, bob);
  await b.open('visual');
  await a.settled();
  assert.ok((await a.invoke('setK', { k: 'two' }, { surface: null })).ok);
  await a.settled();
  await a.dispose();
  // Bob keeps the instance running; Alice has no session and there is no background grant.
  for (let i = 0; i < 4; i++) await advance(clock, b, 61 * MIN);
  assert.equal(callsFor(kv, 'get', 'alice'), 1, 'nothing is read for Alice while she is away');
  // She comes back: the read goes on.
  const a2 = await loadOk(host, putOffDef(), alice, 'w');
  await a2.open('visual');
  await advance(clock, a2, 0);
  assert.equal(state(a2)['got'], 'two:alice');
});

test('a timed read refused under its grant, revoked or run out, fails as any failed read does: the status says why, the last value stays, and an allowed read recovers', async () => {
  let n = 0;
  const kv = new FakeProvider('com.example.kv', KV, { count: () => ++n });
  const { host, clock } = makeHost({ providers: [kv], approver: approver({ kv: { duration: 'PT2H' } }) });
  const d = def({
    capabilities: { kv: { contract: 't:lookup', description: 'Store.' } },
    grants: { kv: { capability: 'kv', scopes: ['lookup.read'], reason: 'Read.' } },
    state: { n: { type: 'integer', source: { call: 'kv.count', refresh: { every: 'PT1H', on: ['open'] } } } },
  });
  const a = await loadOk(host, d, alice, 'refused');
  await a.open('visual');
  await a.settled();
  assert.equal(state(a)['n'], 1);
  assert.equal(status(a, 'n').status, 'ready');
  // Revoked: the next timed read fails with grant.denied, and the value stays.
  assert.ok(a.revoke('kv').ok);
  await advance(clock, a, 60 * 60_000);
  assert.equal(status(a, 'n').status, 'error');
  assert.equal(status(a, 'n').error?.code, 'grant.denied');
  assert.ok((status(a, 'n').error?.message ?? '').length > 0);
  assert.equal(state(a)['n'], 1);
  // Allowed again, for two hours: the next timed read recovers.
  assert.ok(a.allow('kv', { duration: 'PT2H' }).ok);
  await advance(clock, a, 60 * 60_000);
  assert.equal(status(a, 'n').status, 'ready');
  assert.equal(state(a)['n'], 2);
  // Run out: the timed read after it fails, and the value stays.
  await advance(clock, a, 2 * 60 * 60_000);
  assert.equal(status(a, 'n').status, 'error');
  assert.ok((state(a)['n'] as number) >= 2, 'the last value read stays');
  assert.equal(status(a, 'n').error?.code, 'grant.expired');
});
