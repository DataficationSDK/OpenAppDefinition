import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AUDIT_KINDS, AuditError, AuditLog, GrantError, GrantStore, OUTLINE_FIELDS, keptForLife } from '../src/index.ts';
import type { AuditInput, AuditReader, AuditView, Principal } from '../src/index.ts';
import { APP, OTHER_APP, READ_SAVINGS, START, agent, alice, bob, carol, ctx, declare, declared, harness, installed, op, person, plus } from './helpers.ts';

const ACTIONS = ['setGoal', 'logDeposit', 'approve'];
/** Who holds full access in these scenes, as the caller decides it: the owner and an agent delegated all of the owner's access. */
const FULL = new Set(['alice', 'botFull']);

function clocked(start = START, maxRecords = 10_000) {
  let t = start;
  let n = 0;
  const log = new AuditLog({ now: () => t, newId: () => `r${++n}`, maxRecords });
  return { log, set: (v: string) => (t = v), advance: (d: string) => (t = plus(t, d)) };
}

function rec(extra: Partial<AuditInput> = {}): AuditInput {
  return { app: APP, kind: 'action', outcome: 'ok', data: {}, ...extra };
}

function ids(views: readonly AuditView[]): string[] {
  return views.map((v) => v.id);
}

describe('audit record kinds', () => {
  it('are exactly the kinds of core section 15', () => {
    assert.deepEqual([...AUDIT_KINDS], [
      'action', 'operation', 'event', 'egress', 'code', 'rule', 'flow', 'handler', 'timer', 'state', 'lifecycle', 'update', 'access',
      'grant.issue', 'grant.delegate', 'grant.deny', 'grant.revoke',
    ]);
    assert.deepEqual(Object.keys(OUTLINE_FIELDS).sort(), [...AUDIT_KINDS].sort(), 'the outline table names every kind');
    const { log } = clocked();
    for (const kind of ['event', 'handler', 'timer', 'update'] as const) assert.equal(log.append(rec({ kind })).kind, kind);
    assert.throws(() => log.append(rec({ kind: 'keystroke' as never })), AuditError);
  });
});

describe('who reads the audit log', () => {
  /** alice owns APP; bob is a member; botA acts for alice; botFull holds every action. */
  function scene() {
    const h = installed();
    h.store.grantAccess(APP, bob, { actions: ['setGoal'], resources: [] }, alice);
    const botA = agent('botA', alice);
    h.store.delegate('g1', botA, { actions: ['logDeposit'], resources: [] }, alice);
    const botFull = agent('botFull', alice);
    h.store.delegate('g1', botFull, { actions: '*' }, alice);
    const appFor = (p: Principal) => ({ id: APP.id, kind: 'app' as const, onBehalfOf: p });
    const L = h.log;
    const aliceAct = L.append(rec({ principal: alice, surface: 'visual', data: { action: 'setGoal', part: [], input: { amount: 500 } } }));
    const aliceRule = L.append(rec({ kind: 'rule', principal: appFor(alice), cause: aliceAct.id, data: { rule: 'celebrate', part: [], phase: 'fire', trigger: { becomes: 'state.saved > 400' } } }));
    const bobAct = L.append(rec({ principal: bob, surface: 'voice', data: { action: 'setGoal', part: [], input: { amount: 7 } } }));
    const bobOp = L.append(rec({ kind: 'operation', principal: appFor(bob), cause: bobAct.id, data: { capability: 'bank', operation: 'listTransactions', part: [], input: { account: 'secret-account' }, output: { balance: 1234 } }, outcome: 'error', error: { code: 'capability.failed', message: 'the bank said: account secret-account locked' } }));
    const botAct = L.append(rec({ principal: botA, surface: 'agent', data: { action: 'logDeposit', part: [], input: { amount: 3 } } }));
    const botCode = L.append(rec({ kind: 'code', principal: botA, cause: botAct.id, data: { module: 'scoreWord', part: [], input: { word: 'hidden' }, output: 9 } }));
    const timer = L.append(rec({ kind: 'timer', principal: appFor(alice), data: { rule: 'tick', part: [], every: 'PT10S' } }));
    const egress = L.append(rec({ kind: 'egress', principal: bob, data: { url: 'https://tiles.example.com/?q=secret', origin: 'https://tiles.example.com', part: [] } }));
    const other = L.append(rec({ app: OTHER_APP, principal: alice, data: { action: 'setGoal' } }));
    return { h, botA, botFull, aliceAct, aliceRule, bobAct, bobOp, botAct, botCode, timer, egress, other, records: [aliceAct, aliceRule, bobAct, bobOp, botAct, botCode, timer, egress] };
  }

  const reader = (h: ReturnType<typeof scene>['h'], p: Principal): AuditReader => h.store.auditReader(APP, p, FULL.has(p.id)) as AuditReader;
  const grantRecords = (h: ReturnType<typeof scene>['h']) => h.log.query({ app: APP }).filter((r) => r.kind.startsWith('grant.') || r.kind === 'update').map((r) => r.id);

  it('the store says who a reader is: owner, member or agent, and whether it holds full access', () => {
    const { h, botA, botFull } = scene();
    assert.deepEqual(h.store.auditReader(APP, alice, true), { app: APP, id: 'alice', kind: 'person', standing: 'owner', fullAccess: true });
    assert.deepEqual(h.store.auditReader(APP, bob, false), { app: APP, id: 'bob', kind: 'person', standing: 'member', fullAccess: false });
    assert.deepEqual(h.store.auditReader(APP, botA, false), { app: APP, id: 'botA', kind: 'agent', standing: 'agent', fullAccess: false });
    assert.deepEqual(h.store.auditReader(APP, botFull, true), { app: APP, id: 'botFull', kind: 'agent', standing: 'agent', fullAccess: true });
    assert.equal(h.store.auditReader(APP, carol, false), null, 'no access, no log');
    assert.equal(h.store.auditReader(APP, agent('botA', bob), false), null, 'the chain must match');
    assert.equal(h.store.auditReader(APP, { id: APP.instance, kind: 'app', roles: [], onBehalfOf: null }, false), null);
    assert.equal(h.store.auditReader(OTHER_APP, alice, true), null);
    assert.equal(h.store.auditReader(APP, alice, ACTIONS as never), null);
  });

  it('the owner reads every record of the instance in full, and nothing of another', () => {
    const s = scene();
    const views = s.h.log.readFor(APP, reader(s.h, alice));
    assert.deepEqual(ids(views), [...grantRecords(s.h), ...ids(s.records)].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))));
    assert.ok(views.every((v) => !('outline' in v)));
    assert.ok(!ids(views).includes(s.other.id));
  });

  it('a member reads their own invocations and what they caused in full, and the rest in outline', () => {
    const s = scene();
    const views = new Map(s.h.log.readFor(APP, reader(s.h, bob)).map((v) => [v.id, v]));
    for (const r of [s.bobAct, s.bobOp, s.egress]) assert.deepEqual(views.get(r.id), r, 'in full');
    for (const r of [s.aliceAct, s.aliceRule, s.botAct, s.botCode, s.timer]) assert.equal((views.get(r.id) as { outline?: true }).outline, true, `${r.id} in outline`);
    assert.equal(views.size, s.records.length + grantRecords(s.h).length);
  });

  it('an agent reads its own invocations in full, what they caused in outline, and nothing else without full access', () => {
    const s = scene();
    const views = s.h.log.readFor(APP, reader(s.h, s.botA));
    assert.deepEqual(ids(views), [s.botAct.id, s.botCode.id]);
    assert.deepEqual(views[0], s.botAct);
    // The code run carries the agent as principal, but its invocation caused it: the agent supplied none of its input.
    assert.equal((views[1] as { outline?: true }).outline, true);
    assert.ok(!JSON.stringify(views[1]).includes('hidden'));
    const caused = s.h.log.append(rec({ kind: 'rule', principal: { id: APP.id, kind: 'app', onBehalfOf: s.botA }, cause: s.botAct.id, data: { rule: 'r', input: 'x' } }));
    const again = s.h.log.readFor(APP, reader(s.h, s.botA));
    assert.equal((again.find((v) => v.id === caused.id) as { outline?: true }).outline, true);
  });

  it('an agent with full access reads every other record in outline', () => {
    const s = scene();
    const views = s.h.log.readFor(APP, reader(s.h, s.botFull));
    assert.equal(views.length, s.records.length + grantRecords(s.h).length);
    assert.ok(views.every((v) => (v as { outline?: true }).outline === true || (v as { principal?: { id: string } }).principal?.id === 'botFull'));
  });

  it('a reader built as not full never reads as a full one, whatever its grants list', () => {
    const s = scene();
    const botList = agent('botList', alice);
    s.h.store.delegate('g1', botList, { actions: ACTIONS }, alice);
    for (const p of [s.botFull, botList]) {
      const notFull = s.h.store.auditReader(APP, p, false) as AuditReader;
      assert.equal(notFull.fullAccess, false);
      assert.deepEqual(s.h.log.readFor(APP, notFull), [], `${p.id} has no records of its own and sees no others`);
      for (const r of s.records) assert.deepEqual(s.h.log.whyFor(APP, r.id, notFull), []);
    }
    const full = s.h.store.auditReader(APP, botList, true) as AuditReader;
    assert.equal(s.h.log.readFor(APP, full).length, s.records.length + grantRecords(s.h).length, 'the caller\'s answer alone decides');
  });

  it('an outline says what happened, when and to what, without inputs, outputs, messages or who acted', () => {
    const s = scene();
    const views = new Map(s.h.log.readFor(APP, reader(s.h, bob)).map((v) => [v.id, v]));
    const op = views.get(s.bobOp.id);
    assert.ok(op);
    const act = views.get(s.aliceAct.id) as unknown as Record<string, unknown>;
    assert.deepEqual(act, { id: s.aliceAct.id, outline: true, at: START, app: APP, kind: 'action', data: { action: 'setGoal', part: [] }, outcome: 'ok' });
    const rule = views.get(s.aliceRule.id) as unknown as Record<string, unknown>;
    assert.deepEqual(rule, { id: s.aliceRule.id, outline: true, at: START, app: APP, kind: 'rule', cause: s.aliceAct.id, data: { rule: 'celebrate', part: [], phase: 'fire' }, outcome: 'ok' });
    const asOwnerSees = s.h.log.readFor(APP, reader(s.h, s.botFull));
    const failed = asOwnerSees.find((v) => v.id === s.bobOp.id) as unknown as Record<string, unknown>;
    assert.deepEqual(failed, { id: s.bobOp.id, outline: true, at: START, app: APP, kind: 'operation', cause: s.bobAct.id, data: { capability: 'bank', operation: 'listTransactions', part: [] }, outcome: 'error', error: { code: 'capability.failed' } });
    const egress = asOwnerSees.find((v) => v.id === s.egress.id) as unknown as Record<string, unknown>;
    assert.deepEqual(egress.data, { origin: 'https://tiles.example.com', part: [] });
    for (const v of asOwnerSees.filter((x) => (x as { outline?: true }).outline)) {
      const text = JSON.stringify(v);
      for (const secret of ['secret', '1234', 'hidden', 'amount', 'principal', 'surface', 'message']) assert.ok(!text.includes(secret), `${secret} in ${text}`);
    }
  });

  it('an outline of events dropped, a write discarded and a read cut short says so, and carries nothing new besides', () => {
    const { log } = clocked();
    const appFor = (p: Principal) => ({ id: APP.id, kind: 'app' as const, onBehalfOf: p });
    // As the runtime writes them, with members an outline must never carry beside them.
    const dropped = log.append(rec({ kind: 'event', principal: appFor(alice), outcome: 'error', error: { code: 'action.failed', message: 'more bank.changed events arrived while 1000 were waiting' }, data: { capability: 'bank', event: 'changed', part: [], dropped: true, payload: { account: 'secret-account' } } }));
    const discarded = log.append(rec({ kind: 'state', principal: alice, outcome: 'error', error: { code: 'state.conflict', message: 'storage holds secret-value' }, data: { discarded: true, offline: true, value: 'secret-value' } }));
    const cutShort = log.append(rec({ kind: 'rule', principal: alice, outcome: 'error', error: { code: 'rule.cascade', message: 'state.rates would have been read more than 16 levels below' }, data: { source: 'rates', part: [], depth: 17, phase: 'skipped', input: 'secret-input' } }));
    const views = new Map(log.readFor(APP, { app: APP, id: 'bob', kind: 'person', standing: 'member', fullAccess: false }).map((v) => [v.id, v as unknown as Record<string, unknown>]));
    assert.deepEqual(views.get(dropped.id), { id: dropped.id, outline: true, at: START, app: APP, kind: 'event', data: { capability: 'bank', event: 'changed', part: [], dropped: true }, outcome: 'error', error: { code: 'action.failed' } });
    assert.deepEqual(views.get(discarded.id), { id: discarded.id, outline: true, at: START, app: APP, kind: 'state', data: { discarded: true, offline: true }, outcome: 'error', error: { code: 'state.conflict' } });
    assert.deepEqual(views.get(cutShort.id), { id: cutShort.id, outline: true, at: START, app: APP, kind: 'rule', data: { source: 'rates', part: [], phase: 'skipped', depth: 17 }, outcome: 'error', error: { code: 'rule.cascade' } });
    for (const v of views.values()) assert.ok(!JSON.stringify(v).includes('secret'), JSON.stringify(v));
    // Only a boolean or a short name passes under these names.
    const odd = log.append(rec({ kind: 'state', principal: alice, data: { discarded: { why: 'secret' }, offline: ['x'.repeat(300)] } }));
    const oddView = log.readFor(APP, { app: APP, id: 'bob', kind: 'person', standing: 'member', fullAccess: false }).find((v) => v.id === odd.id) as unknown as { data: unknown };
    assert.deepEqual(oddView.data, {});
  });

  it('an outline keeps only short plain values even under a listed name', () => {
    const { log } = clocked();
    log.append(rec({ data: { action: { nested: 'secret' }, part: ['a', { x: 1 }], phase: 'x'.repeat(300) } }));
    const views = log.readFor(APP, { app: APP, id: 'x', kind: 'agent', standing: 'agent', fullAccess: true });
    assert.deepEqual((views[0] as { data: unknown }).data, {});
  });

  it('an outline of an update keeps how many parts changed and the path of each, not what each part resolved to', () => {
    const { log } = clocked();
    const D = (n: number): string => `sha256:${String(n).repeat(64)}`;
    const parts = [
      { part: ['card'], fromId: 'com.example.card', fromVersion: '1.0.0', fromDigest: D(1), toId: 'com.example.card', toVersion: '1.0.0', toDigest: D(2) },
      { part: ['mid', 'badge'], toId: 'com.example.badge', toVersion: '2.0.0', toDigest: D(3) },
    ];
    const data = { check: 'definition', fromVersion: '1.0.0', fromDigest: D(4), toVersion: '1.0.0', toDigest: D(4), parts, partsChanged: 40 };
    const update = log.append(rec({ kind: 'update', principal: alice, data }));
    const member = { app: APP, id: 'bob', kind: 'person', standing: 'member', fullAccess: false } as const;
    assert.deepEqual(log.readFor(APP, member).find((v) => v.id === update.id), {
      id: update.id, outline: true, at: START, app: APP, kind: 'update', outcome: 'ok',
      data: { check: 'definition', fromVersion: '1.0.0', fromDigest: D(4), toVersion: '1.0.0', toDigest: D(4), parts: [{ part: ['card'] }, { part: ['mid', 'badge'] }], partsChanged: 40 },
    });
    // The owner reads the record whole.
    assert.deepEqual((log.readFor(APP, { ...member, id: 'alice', standing: 'owner', fullAccess: true }).find((v) => v.id === update.id) as { data: unknown }).data, data);
    // A list an outline cannot keep whole is left out, and the count stays.
    const kept = (extra: Record<string, unknown>): Record<string, unknown> => {
      const r = log.append(rec({ kind: 'update', principal: alice, data: { check: 'definition', partsChanged: 1, ...extra } }));
      return (log.readFor(APP, member).find((v) => v.id === r.id) as { data: Record<string, unknown> }).data;
    };
    assert.deepEqual(kept({ parts: [{ part: ['card'], note: 'secret' }] }), { check: 'definition', parts: [{ part: ['card'] }], partsChanged: 1 });
    assert.deepEqual(kept({ parts: [{ part: ['card'] }, { part: [{ x: 'secret' }] }] }), { check: 'definition', partsChanged: 1 });
    assert.deepEqual(kept({ parts: [{ part: ['card'] }, 'secret'] }), { check: 'definition', partsChanged: 1 });
    assert.deepEqual(kept({ parts: [{ fromId: 'secret' }] }), { check: 'definition', partsChanged: 1 });
    assert.deepEqual(kept({ parts: Array.from({ length: 33 }, () => ({ part: ['card'] })) }), { check: 'definition', partsChanged: 1 });
    assert.deepEqual(kept({ parts: { part: ['card'] } }), { check: 'definition', partsChanged: 1 });
    assert.deepEqual(kept({ parts: [], partsChanged: 'secret'.repeat(50) }), { check: 'definition', parts: [] });
  });

  it('a principal filter matches only records given in full, so an outline never says who acted', () => {
    const s = scene();
    const asBob = s.h.log.readFor(APP, reader(s.h, bob), { principal: 'alice' });
    assert.deepEqual(asBob, []);
    const asOwner = s.h.log.readFor(APP, reader(s.h, alice), { principal: 'bob' });
    assert.deepEqual(ids(asOwner), [s.bobAct.id, s.bobOp.id, s.egress.id]);
    const kinds = s.h.log.readFor(APP, reader(s.h, bob), { kind: 'operation' });
    assert.deepEqual(ids(kinds), [s.bobOp.id]);
  });

  it('whyFor walks the cause chain as the reader may see it', () => {
    const s = scene();
    assert.deepEqual(s.h.log.whyFor(APP, s.aliceRule.id, reader(s.h, bob)).map((v) => [v.id, (v as { outline?: true }).outline === true]), [[s.aliceAct.id, true], [s.aliceRule.id, true]]);
    assert.deepEqual(ids(s.h.log.whyFor(APP, s.bobOp.id, reader(s.h, bob)) as AuditView[]), [s.bobAct.id, s.bobOp.id]);
    assert.deepEqual(s.h.log.whyFor(APP, s.aliceRule.id, reader(s.h, s.botA)), []);
    assert.deepEqual(s.h.log.whyFor(APP, s.other.id, reader(s.h, alice)), [], 'another instance');
  });

  it('refuses a malformed reader', () => {
    const { log } = clocked();
    log.append(rec());
    for (const bad of [
      null,
      { app: APP, id: 'x', kind: 'person', standing: 'agent', fullAccess: false },
      { app: APP, id: 'x', kind: 'agent', standing: 'owner', fullAccess: true },
      { app: APP, id: 'x', kind: 'app', standing: 'member', fullAccess: false },
      { app: APP, id: 'x', kind: 'person', standing: 'admin', fullAccess: false },
      { app: APP, id: 'x', kind: 'person', standing: 'owner' },
      { app: APP, id: 'x', kind: 'person', standing: 'owner', fullAccess: true, extra: 1 },
      { id: 'x', kind: 'person', standing: 'owner', fullAccess: true },
      { app: null, id: 'x', kind: 'person', standing: 'owner', fullAccess: true },
    ]) {
      assert.throws(() => log.readFor(APP, bad as never), AuditError);
    }
    assert.throws(() => log.readFor(null as never, { app: APP, id: 'x', kind: 'person', standing: 'owner', fullAccess: true }), AuditError);
  });
});

describe('what a reader reads in full of the work an invocation causes', () => {
  const appFor = (p: Principal) => ({ id: APP.id, kind: 'app' as const, onBehalfOf: p });
  const isOutline = (v: AuditView | undefined): boolean => (v as { outline?: true } | undefined)?.outline === true;

  /**
   * An agent invokes `outer`, which runs `levels` nested inner actions, each
   * calling an operation, all recorded with the agent as principal and with
   * values the agent never supplied.
   */
  function agentRun(levels: number) {
    const h = installed();
    const bot = agent('bot', alice);
    h.store.delegate('g1', bot, { actions: ['outer'] }, alice);
    const L = h.log;
    const invoke = L.append(rec({ principal: bot, surface: 'agent', data: { action: 'outer', part: [], phase: 'invoke', input: { note: 'from-the-agent' } } }));
    const caused: AuditView[] = [];
    let cause = invoke.id;
    for (let i = 0; i < levels; i++) {
      const inner = L.append(rec({ principal: bot, cause, data: { action: `inner${i}`, part: [], phase: 'invoke', input: { pin: `unsupplied-pin-${i}` } } }));
      const call = L.append(rec({ kind: 'operation', principal: bot, cause: inner.id, data: { capability: 'bank', operation: 'getBalance', part: [], input: { account: `unsupplied-account-${i}` }, output: { balance: `unsupplied-balance-${i}` } } }));
      const done = L.append(rec({ principal: bot, cause: inner.id, data: { action: `inner${i}`, part: [], phase: 'result', output: { pin: `unsupplied-output-${i}` } } }));
      caused.push(inner, call, done);
      cause = inner.id;
    }
    // A result of another kind caused directly by the invocation is not the invocation's own result.
    caused.push(L.append(rec({ kind: 'operation', principal: bot, cause: invoke.id, data: { capability: 'bank', operation: 'getBalance', part: [], phase: 'result', output: { balance: 'unsupplied-direct' } } })));
    const result = L.append(rec({ principal: bot, surface: 'agent', cause: invoke.id, data: { action: 'outer', part: [], phase: 'result', output: { done: 'to-the-agent' } } }));
    return { h, bot, invoke, caused, result };
  }

  for (const levels of [1, 2]) {
    it(`an agent reads its invocation and its result in full, and what it caused in outline (${levels} level${levels === 1 ? '' : 's'})`, () => {
      const s = agentRun(levels);
      for (const fullAccess of [false, true]) {
        const reader = s.h.store.auditReader(APP, s.bot, fullAccess) as AuditReader;
        const views = new Map(s.h.log.readFor(APP, reader).map((v) => [v.id, v]));
        assert.deepEqual(views.get(s.invoke.id), s.invoke);
        assert.deepEqual(views.get(s.result.id), s.result);
        for (const r of s.caused) assert.ok(isOutline(views.get(r.id)), `${r.id} in outline`);
        const text = JSON.stringify([...views.values()]);
        assert.ok(!text.includes('unsupplied'), text);
        const deepest = s.caused[s.caused.length - 3] as AuditView;
        const chain = s.h.log.whyFor(APP, deepest.id, reader);
        assert.deepEqual(chain[0], s.invoke);
        assert.ok(chain.slice(1).every((v) => isOutline(v as AuditView)));
      }
      const owner = s.h.log.readFor(APP, s.h.store.auditReader(APP, alice, true) as AuditReader);
      assert.ok(owner.every((v) => !isOutline(v)), 'the owner reads everything in full');
    });
  }

  it('a member reads in full only what their invocation caused for themselves', () => {
    const h = installed();
    for (const p of [bob, carol]) h.store.grantAccess(APP, p, { actions: ['change'], resources: [] }, alice);
    const bobBot = agent('bobBot', bob);
    const L = h.log;
    const change = L.append(rec({ principal: bob, surface: 'visual', data: { action: 'change', part: [], phase: 'invoke', input: { amount: 5 } } }));
    const forBob = L.append(rec({ kind: 'operation', principal: appFor(bob), cause: change.id, data: { capability: 'bank', operation: 'getBalance', part: [], input: { account: 'bob-account' } } }));
    const forBobsAgent = L.append(rec({ kind: 'rule', principal: appFor(bobBot), cause: change.id, data: { rule: 'remind', part: [], phase: 'fire', input: { note: 'bob-note' } } }));
    const readForCarol = L.append(rec({ kind: 'operation', principal: carol, cause: change.id, data: { capability: 'bank', operation: 'getBalance', part: [], input: { account: 'carol-account' }, output: { balance: 'carol-balance' } } }));
    const ruleForCarol = L.append(rec({ kind: 'rule', principal: appFor(carol), cause: change.id, data: { rule: 'notify', part: [], phase: 'fire', input: { note: 'carol-note' } } }));
    const deeper = L.append(rec({ kind: 'state', principal: appFor(carol), cause: ruleForCarol.id, data: { entry: 'inbox', part: [], value: 'carol-inbox' } }));
    const unnamed = L.append(rec({ kind: 'timer', cause: change.id, data: { rule: 'tick', part: [], input: 'nobody-in-particular' } }));
    const read = (p: Principal, full: boolean) => new Map(L.readFor(APP, h.store.auditReader(APP, p, full) as AuditReader).map((v) => [v.id, v]));

    const asBob = read(bob, false);
    for (const r of [change, forBob, forBobsAgent]) assert.deepEqual(asBob.get(r.id), r, `${r.id} in full`);
    for (const r of [readForCarol, ruleForCarol, deeper, unnamed]) assert.ok(isOutline(asBob.get(r.id)), `${r.id} in outline`);
    assert.ok(!JSON.stringify([...asBob.values()]).includes('carol-'));

    const asCarol = read(carol, false);
    // A record with Carol as its principal is her own; one made by the app for her, caused by Bob's invocation, is not of hers.
    assert.deepEqual(asCarol.get(readForCarol.id), readForCarol);
    for (const r of [change, forBob, forBobsAgent, ruleForCarol, deeper, unnamed]) assert.ok(isOutline(asCarol.get(r.id)), `${r.id} in outline`);

    const asOwner = read(alice, true);
    for (const r of [change, forBob, forBobsAgent, readForCarol, ruleForCarol, deeper, unnamed]) assert.deepEqual(asOwner.get(r.id), r);
  });

  it('an agent reads in full the records of its own grant acts made in its session, and nothing else they share a cause with', () => {
    const h = installed();
    h.store.grantAccess(APP, bob, { actions: '*', resources: '*' }, alice);
    const bot = agent('bot', bob);
    const other = agent('otherBot', bob);
    const bobAccess = h.store.list({ kind: 'access', holder: 'bob', valid: true })[0]?.id as string;
    const botAccess = h.store.delegate(bobAccess, bot, { actions: ['a', 'b'], resources: [] }, bob);
    h.store.delegate(bobAccess, other, { actions: ['a'], resources: [] }, bob);
    const L = h.log;
    const last = () => L.query({}).at(-1) as AuditView;
    // The session starts; every act the agent does through it names that start as its cause.
    const start = L.append(rec({ kind: 'lifecycle', principal: bot, surface: null, data: { event: 'load', definition: 'd', version: '1' } }));
    const sub = agent('sub', bot);
    const delegation = h.store.delegate(botAccess.id, sub, { actions: ['a'], resources: [] }, bot, { cause: start.id });
    const delegated = last();
    assert.throws(() => h.store.delegate(botAccess.id, sub, { actions: ['zzz'], resources: [] }, bot, { cause: start.id }));
    const refused = last();
    assert.equal(refused.kind, 'grant.deny');
    h.store.revoke(delegation.id, bot, { cause: start.id });
    const withdrawn = last();
    assert.equal(withdrawn.kind, 'grant.revoke');
    h.store.decline(READ_SAVINGS, { ...ctx({ issuer: bot, cause: start.id }), answered: false });
    const declined = last();
    assert.equal(declined.kind, 'grant.deny');
    const acts = [delegated, refused, withdrawn, declined];
    const inner = L.append(rec({ principal: bot, cause: start.id, data: { action: 'b', part: [], phase: 'invoke', input: { pin: 'unsupplied-pin' } } }));
    const rule = L.append(rec({ kind: 'rule', principal: appFor(bob), cause: start.id, data: { rule: 'r', part: [], phase: 'fire', input: { note: 'unsupplied-note' } } }));
    // A record of a grant kind that the store would never write in this shape is not taken for one of its acts.
    const forged = L.append(rec({ kind: 'grant.delegate', principal: bot, cause: start.id, data: { check: 'delegate', holder: { id: 'sub', kind: 'agent' }, grant: {}, parent: 'g1', input: { pin: 'unsupplied-forged' } } }));

    for (const fullAccess of [false, true]) {
      const asBot = new Map(L.readFor(APP, h.store.auditReader(APP, bot, fullAccess) as AuditReader).map((v) => [v.id, v]));
      assert.deepEqual(asBot.get(start.id), start);
      for (const r of acts) assert.deepEqual(asBot.get(r.id), r, `${r.kind} ${JSON.stringify(r.data)} in full`);
      for (const r of [inner, rule, forged]) assert.ok(isOutline(asBot.get(r.id)), `${r.id} in outline`);
      assert.ok(!JSON.stringify([...asBot.values()]).includes('unsupplied'));

      const asOther = new Map(L.readFor(APP, h.store.auditReader(APP, other, fullAccess) as AuditReader).map((v) => [v.id, v]));
      for (const r of [start, ...acts]) {
        const v = asOther.get(r.id);
        assert.ok(fullAccess ? isOutline(v) : v === undefined, `${r.id} is not read in full by another agent`);
      }
    }
  });
});

describe('coalescing', () => {
  it('folds every firings under a minute apart into one timer record per minute with a count', () => {
    const c = clocked();
    const tick = rec({ kind: 'timer', principal: alice, data: { rule: 'tick', every: 'PT10S' } });
    const seen = new Set<string>();
    for (let i = 0; i < 18; i++) {
      seen.add(c.log.append(tick, { coalesce: { key: 'tick|session1', within: 'PT1M' } }).id);
      c.advance('PT10S');
    }
    assert.equal(seen.size, 3, 'three minutes, three records');
    const timers = c.log.query({ kind: 'timer' });
    assert.deepEqual(timers.map((t) => t.count), [6, 6, 6]);
    assert.deepEqual(timers.map((t) => [t.at, t.until]), [
      [START, plus(START, 'PT50S')],
      [plus(START, 'PT1M'), plus(START, 'PT1M50S')],
      [plus(START, 'PT2M'), plus(START, 'PT2M50S')],
    ]);
  });

  it('folds successive writes from one binding into one record holding the last value', () => {
    const c = clocked();
    let id = '';
    for (const value of ['h', 'he', 'hel', 'hello']) {
      id = c.log.append(rec({ kind: 'state', principal: alice, surface: 'visual', data: { bind: 'note', value } }), { coalesce: { key: 'bind:note', within: 'PT30S' } }).id;
      c.advance('PT1S');
    }
    const states = c.log.query({ kind: 'state' });
    assert.equal(states.length, 1);
    assert.equal(states[0]?.id, id);
    assert.deepEqual(states[0]?.data, { bind: 'note', value: 'hello' });
    assert.equal(states[0]?.count, 4);
  });

  it('starts a new record when anything but the data differs', () => {
    const c = clocked();
    const key = { coalesce: { key: 'k', within: 'PT1M' } };
    const a = c.log.append(rec({ kind: 'timer', principal: alice }), key);
    assert.notEqual(c.log.append(rec({ kind: 'timer', principal: bob }), key).id, a.id);
    const b = c.log.append(rec({ kind: 'timer', principal: bob }), key);
    assert.notEqual(c.log.append(rec({ kind: 'rule', principal: bob }), key).id, b.id);
    const d = c.log.append(rec({ kind: 'rule', principal: bob }), key);
    assert.notEqual(c.log.append(rec({ kind: 'rule', principal: bob, outcome: 'error', error: { code: 'x', message: 'y' } }), key).id, d.id);
    const e = c.log.append(rec({ kind: 'state', surface: 'visual' }), { coalesce: { key: 'other', within: 'PT1M' } });
    assert.notEqual(c.log.append(rec({ kind: 'state', surface: 'voice' }), { coalesce: { key: 'other', within: 'PT1M' } }).id, e.id);
    assert.notEqual(c.log.append(rec({ kind: 'state', surface: 'voice' })).id, e.id, 'without coalesce, always a new record');
  });

  it('keeps coalesced records through a snapshot, and refuses a malformed count', () => {
    const c = clocked();
    for (let i = 0; i < 3; i++) c.log.append(rec({ kind: 'timer' }), { coalesce: { key: 'k', within: 'PT1M' } });
    const snap = JSON.parse(JSON.stringify(c.log.snapshot()));
    const c2 = clocked();
    c2.log.restore(snap);
    assert.deepEqual(c2.log.snapshot(), snap);
    for (const edit of [(e: Record<string, unknown>) => (e.count = 0), (e: Record<string, unknown>) => (e.count = 1.5), (e: Record<string, unknown>) => (e.until = '2025-01-01T00:00:00Z'), (e: Record<string, unknown>) => delete e.count]) {
      const copy = JSON.parse(JSON.stringify(snap));
      edit(copy.entries[0]);
      assert.throws(() => clocked().log.restore(copy), AuditError);
    }
  });

  it('refuses malformed options', () => {
    const { log } = clocked();
    for (const bad of [{ coalesce: { key: '', within: 'PT1M' } }, { coalesce: { key: 'k', within: 'PT0S' } }, { coalesce: { key: 'k' } }, { coalesce: { key: 'x'.repeat(513), within: 'PT1M' } }, { other: 1 }, 'x']) {
      assert.throws(() => log.append(rec(), bad as never), AuditError);
    }
    assert.equal(log.size, 0);
  });
});

describe('retention', () => {
  it('keeps the records of grants and updates for the life of the log while ordinary records are evicted', () => {
    const c = clocked(START, 10);
    const life: string[] = [];
    for (const kind of ['grant.issue', 'grant.delegate', 'grant.revoke', 'update', 'access'] as const) life.push(c.log.append(rec({ kind })).id);
    life.push(c.log.append(rec({ kind: 'grant.deny', data: { check: 'issue', request: 'x', decision: 'declined' } })).id);
    const refusedIssue = c.log.append(rec({ kind: 'grant.deny', data: { check: 'issue', request: 'x' }, outcome: 'error', error: { code: 'grant.denied', message: 'm' } }));
    const unanswered = c.log.append(rec({ kind: 'grant.deny', data: { check: 'issue', request: 'x', decision: 'declined', answered: false } }));
    for (let i = 0; i < 100; i++) c.log.append(rec({ kind: 'grant.deny', data: { check: 'operation' }, outcome: 'error', error: { code: 'grant.denied', message: 'm' } }));
    assert.equal(c.log.keptSize, 6);
    assert.equal(c.log.size, 16);
    for (const id of life) assert.ok(c.log.get(id), `${id} is kept`);
    assert.equal(c.log.get(refusedIssue.id), undefined);
    assert.equal(c.log.get(unanswered.id), undefined);
    assert.ok(keptForLife({ app: APP, kind: 'grant.deny', data: { decision: 'declined' } }));
    assert.ok(!keptForLife({ app: APP, kind: 'grant.deny', data: { decision: 'declined', answered: false } }));
    assert.ok(!keptForLife({ app: APP, kind: 'grant.deny', data: null }));
    assert.ok(!keptForLife({ app: APP, kind: 'operation', data: { decision: 'declined' } }));
    assert.ok(!keptForLife({ app: null, kind: 'grant.issue', data: {} }), 'a record of no instance is ordinary');
  });

  it('stays bounded when an agent provokes refusals in a loop', () => {
    const h = harness(START, { maxRecords: 50 });
    h.store.install(APP, alice);
    declare(h);
    h.store.issue({ ...READ_SAVINGS, rate: { count: 1, per: 'P1D' } }, {}, ctx());
    const bot = agent('bot', alice);
    for (let i = 0; i < 2000; i++) {
      h.store.authorizeOperation(op('transactions.read', { principal: bot }));
      h.store.authorizeAction({ app: APP, principal: bot, action: 'setGoal' });
      try {
        h.store.issue(READ_SAVINGS, {}, ctx({ issuer: bot }));
      } catch {
        // Refused, and recorded as an ordinary record.
      }
      try {
        h.store.decline(READ_SAVINGS, { ...ctx({ issuer: bot }), answered: false });
      } catch {
        // Recorded as an ordinary record.
      }
    }
    assert.ok(h.log.size <= 50 + h.log.keptSize, `size ${h.log.size}`);
    assert.ok(h.log.keptSize <= 3, `kept ${h.log.keptSize}`);
    assert.ok(h.log.tombstones <= 100);
  });

  it('a kept record can still name an evicted cause, which stays as a tombstone', () => {
    const c = clocked(START, 2);
    const load = c.log.append(rec({ kind: 'lifecycle', data: { event: 'load' } }));
    const issued = c.log.append(rec({ kind: 'grant.issue', cause: load.id }));
    for (let i = 0; i < 5; i++) c.log.append(rec());
    assert.equal((c.log.get(load.id) as { evicted?: true }).evicted, true);
    assert.deepEqual(c.log.why(issued.id).map((e) => e.id), [load.id, issued.id]);
    const snap = JSON.parse(JSON.stringify(c.log.snapshot()));
    const c2 = clocked(START, 2);
    c2.log.restore(snap);
    assert.deepEqual(c2.log.snapshot(), snap);
  });

  it('refuses an audit snapshot of an earlier version', () => {
    const { log } = clocked();
    assert.throws(() => log.restore({ format: 'oad-audit', version: 1, entries: [] }), (e: unknown) => e instanceof AuditError && /version 1/.test(e.message) && /reads version 2 only/.test(e.message));
  });
});

describe('the store stays bounded', () => {
  it('refuses live grants and remembered declines beyond the per-instance limit', () => {
    let n = 0;
    let m = 0;
    const log = new AuditLog({ now: () => START, newId: () => `a${++m}` });
    const store = new GrantStore({ now: () => START, newId: () => `g${++n}`, audit: log, maxPerInstance: 5 });
    store.install(APP, alice);
    store.declareRequests(APP, declared(), { by: alice });
    const bot = agent('bot', alice);
    const access = store.list({ kind: 'access' })[0]!;
    for (let i = 0; i < 4; i++) store.delegate(access.id, bot, { actions: [] }, alice);
    assert.throws(() => store.delegate(access.id, bot, { actions: [] }, alice), (e: unknown) => e instanceof GrantError && e.reason === 'limit');
    assert.throws(() => store.issue(READ_SAVINGS, {}, ctx()), (e: unknown) => e instanceof GrantError && e.reason === 'limit');
    assert.throws(() => store.decline(READ_SAVINGS, { ...ctx(), answered: true }), (e: unknown) => e instanceof GrantError && e.reason === 'limit');
    // An unanswered decline is not remembered and needs no room.
    assert.equal(store.decline(READ_SAVINGS, { ...ctx(), answered: false }).remembered, false);
    // Another instance has its own room.
    store.install(OTHER_APP, alice);
    assert.equal(store.list({ app: OTHER_APP }).length, 1);
    // Revoked grants are purged and give their room back.
    store.revoke(store.list({ kind: 'access', holder: 'bot' })[0]!.id, alice);
    assert.equal(store.issue(READ_SAVINGS, {}, ctx()).kind, 'capability');
  });

  it('does not count dead grants: answering again after every update never runs out of room', () => {
    let n = 0;
    let m = 0;
    let now = START;
    const log = new AuditLog({ now: () => now, newId: () => `a${++m}` });
    const store = new GrantStore({ now: () => now, newId: () => `g${++n}`, audit: log, maxPerInstance: 50 });
    store.install(APP, alice);
    const people = Array.from({ length: 5 }, (_, i) => person(`m${i}`));
    for (const p of people) store.grantAccess(APP, p, { actions: '*', resources: '*' }, alice);
    for (let update = 0; update < 100; update++) {
      store.declareRequests(APP, declared(`v${update}`), { by: alice });
      for (const p of people) for (const request of ['mine', 'mineToo', 'gone']) store.issue(READ_SAVINGS, {}, ctx({ request, issuer: p }));
      // Some expire on their own between updates.
      if (update % 10 === 0) store.issue({ ...READ_SAVINGS, duration: 'PT1M' }, {}, ctx({ request: 'kept' }));
      now = plus(now, 'PT1H');
    }
    assert.ok(store.list().length <= 1 + 5 + 15 + 1, `held ${store.list().length}`);
  });

  it('one member or agent cannot use up the instance: after it is cut off, the owner still acts', () => {
    let n = 0;
    const store = new GrantStore({ now: () => START, newId: () => `g${++n}`, maxPerInstance: 300, maxDelegations: 20 });
    store.install(APP, alice);
    store.declareRequests(APP, declared(), { by: alice });
    const member = store.grantAccess(APP, bob, { actions: '*', resources: '*' }, alice);
    const bot = agent('bobBot', bob);
    let parent = store.delegate(member.id, bot, {}, bob);
    let holder: Principal = bot;
    let made = 1;
    let stoppedBy = '';
    for (let i = 0; i < 1000 && stoppedBy === ''; i++) {
      try {
        // Fan out from the agent's grant to fresh agents, and deepen the chain.
        const next = agent(`sub${i}`, holder);
        const g = store.delegate(parent.id, next, {}, holder);
        made++;
        if (i % 2 === 0) {
          parent = g;
          holder = next;
        }
      } catch (e) {
        stoppedBy = (e as GrantError).reason;
      }
    }
    assert.equal(stoppedBy, 'limit');
    assert.ok(made <= 20, `made ${made}`);
    store.issue(READ_SAVINGS, {}, ctx());
    store.grantAccess(APP, carol, { actions: '*', resources: '*' }, alice);
    store.decline(READ_SAVINGS, { ...ctx({ request: 'other' }), answered: true });
    // Another member has a budget of their own.
    const carolGrant = store.list({ kind: 'access', holder: 'carol' })[0]!;
    store.delegate(carolGrant.id, agent('carolBot', carol), {}, carol);
  });

  it('bounds the authority that derives from one person', () => {
    let n = 0;
    const store = new GrantStore({ now: () => START, newId: () => `g${++n}`, maxPerInstance: 3 });
    const a = store.grantAuthority(agent('a', alice), { contract: 'com.example.finance:accounts', scopes: ['x'] }, alice);
    store.delegate(a.id, agent('b', alice), {}, agent('a', alice));
    store.delegate(a.id, agent('c', alice), {}, agent('a', alice));
    assert.throws(() => store.delegate(a.id, agent('d', alice), {}, agent('a', alice)), (e: unknown) => e instanceof GrantError && e.reason === 'limit');
    assert.throws(() => store.grantAuthority(agent('e', alice), { contract: 'com.example.finance:accounts', scopes: ['x'] }, alice), (e: unknown) => e instanceof GrantError && e.reason === 'limit');
    store.grantAuthority(agent('e', bob), { contract: 'com.example.finance:accounts', scopes: ['x'] }, bob);
  });
});
