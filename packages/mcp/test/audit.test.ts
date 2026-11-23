/**
 * Which audit records an agent reads (core section 15), and how much of
 * each, with two agents acting on one instance. The runtime decides both
 * (`App.audit`); the adapter passes on no more than it did before, bounds
 * what one read returns, and pages through the runtime's log with its
 * cursor.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { outline } from '@openappdefinition/grants';
import type { AuditPrincipal, AuditRecord } from '@openappdefinition/grants';
import type { Host } from '@openappdefinition/runtime';
import { narrowRecord } from '../src/audit.ts';
import { SECRET_MEMO, SECRET_PIN, agentFor, agentSession, alice, connect, delegate, loadOk, makeHost, readText, savings } from './helpers.ts';

type Shown = AuditRecord & { outline?: true };

async function setup() {
  const { host, notifications } = makeHost();
  const app = await loadOk(host, savings());
  const asAlice = { surface: null } as const;
  assert.ok((await app.invoke('setPin', { value: SECRET_PIN }, asAlice)).ok);
  assert.ok((await app.invoke('setMemo', { text: SECRET_MEMO }, asAlice)).ok);
  // Alice allows the optional notify request, so the rule and notifyMemo really send the memo.
  await app.ask();
  const narrow = agentFor(alice, 'agent-narrow');
  const full = agentFor(alice, 'agent-full');
  const a = await connect({ host, app: await agentSession(host, app, narrow, { actions: ['deposit', 'total', 'checkPin', 'notifyMemo'], resources: ['saved'] }) });
  const b = await connect({ host, app: await agentSession(host, app, full) });
  const base = `oad://com.example.savings/${app.ref.instance}`;
  const audit = async (s: typeof a): Promise<{ records: Shown[]; omitted: number }> => JSON.parse(await readText(s.client, `${base}/audit`));
  return { host, app, a, b, base, audit, asAlice, notifications };
}

/** Who acted in a record, as the log holds it: an outline does not say. */
function actorOf(host: Host, id: string): AuditPrincipal | undefined {
  const e = host.audit.get(id);
  return e === undefined || 'evicted' in e ? undefined : e.principal;
}

/** Whether a principal is this agent of alice's. */
function isAgent(p: AuditPrincipal | undefined, id: string): boolean {
  return p?.id === id && p.kind === 'agent' && p.onBehalfOf?.id === 'alice';
}

const OUTLINE_KEYS = new Set(['id', 'outline', 'at', 'app', 'kind', 'cause', 'outcome', 'error', 'data']);

/** An outline carries only the listed members, an error code without message, and names in data. */
function assertOutline(r: Shown): void {
  assert.equal(r.outline, true);
  for (const k of Object.keys(r)) assert.ok(OUTLINE_KEYS.has(k), `an outline carries ${k}`);
  if (r.error !== undefined) assert.deepEqual(Object.keys(r.error), ['code']);
  const data = r.data as Record<string, unknown>;
  for (const k of ['input', 'output', 'key', 'url', 'grant', 'now', 'definition', 'version', 'origin', 'contract', 'descendants', 'depth', 'changes']) {
    assert.ok(!Object.hasOwn(data, k), `an outline of ${r.kind} carries ${k}`);
  }
}

test('a narrow agent reads its own invocations in full and outlines of what they caused', async () => {
  const { host, app, a, b, audit, asAlice } = await setup();
  await a.call('deposit', { amount: 5 });
  await a.call('checkPin', { guess: 'nope' });
  await a.call('notifyMemo');
  await a.call('no-such-tool');
  await b.call('setGoal', { amount: 300 });
  await app.invoke('deposit', { amount: 7 }, asAlice);
  await app.settled();

  const mine = await audit(a);
  assert.ok(mine.records.length > 0);
  for (const r of mine.records) {
    // Every visible record is the agent's own, or caused (through a chain) by one that is.
    let cur: AuditRecord | undefined = host.audit.get(r.id) as AuditRecord;
    let rooted = false;
    for (let i = 0; i < 100 && cur !== undefined; i++) {
      if (isAgent(cur.principal, 'agent-narrow')) {
        rooted = true;
        break;
      }
      cur = cur.cause === undefined ? undefined : (host.audit.get(cur.cause) as AuditRecord | undefined);
    }
    assert.ok(rooted, `record ${r.kind} is not the agent's`);
    if (r.outline === true) assertOutline(r);
    else {
      assert.equal(r.kind, 'action');
      assert.ok(isAgent(r.principal, 'agent-narrow'));
      assert.deepEqual(r, JSON.parse(JSON.stringify(host.audit.get(r.id))), 'an own invocation is returned as the log holds it');
    }
  }
  // Its own invocation and result are in full, with the input it gave and the output it got.
  const invoke = mine.records.find((r) => r.outline !== true && (r.data as { action?: string; phase?: string }).action === 'deposit' && (r.data as { phase?: string }).phase === 'invoke');
  assert.deepEqual((invoke!.data as { input: unknown }).input, { amount: 5 });
  const result = mine.records.find((r) => r.outline !== true && r.cause === invoke!.id);
  // Its output is returned as the log holds it, with whatever redaction the runtime applied there.
  assert.deepEqual((result!.data as { output: unknown }).output, ((host.audit.get(result!.id) as AuditRecord).data as { output: unknown }).output);
  // The commit it caused is an outline, without the values and without even the names of what changed.
  const state = mine.records.find((r) => r.kind === 'state' && r.cause === invoke!.id)!;
  assertOutline(state);
  // The rule its deposit triggered, and the capability call that rule made, are outlines.
  const rule = mine.records.find((r) => r.kind === 'rule' && (r.data as { phase?: string }).phase === 'fire')!;
  assertOutline(rule);
  assert.equal((rule.data as { rule: string }).rule, 'tellDeposit');
  const ops = mine.records.filter((r) => r.kind === 'operation');
  assert.ok(ops.length >= 2, 'the rule and notifyMemo both called notify');
  for (const op of ops) {
    assertOutline(op);
    assert.deepEqual([(op.data as { capability: string }).capability, (op.data as { operation: string }).operation], ['notify', 'send']);
  }
  // The load of its own session, which the runtime gives in full, is passed on in outline: the event and nothing more.
  const load = mine.records.find((r) => r.kind === 'lifecycle' && isAgent(actorOf(host, r.id), 'agent-narrow') && (r.data as { event?: string }).event === 'load')!;
  assertOutline(load);
  assert.deepEqual(load.data, { event: 'load' });
  // Its refused call is there in full, with the same message it was given.
  const refused = mine.records.find((r) => r.error?.message === 'this action is not available' && (r.data as { action?: string }).action === 'no-such-tool');
  assert.ok(refused !== undefined);
  assert.deepEqual(refused.data, { action: 'no-such-tool', part: [] });
  // Nothing of the other agent's or of alice's.
  assert.ok(!mine.records.some((r) => isAgent(actorOf(host, r.id), 'agent-full') || actorOf(host, r.id)?.id === 'alice'));
  const text = JSON.stringify(mine);
  assert.ok(!text.includes(SECRET_MEMO), 'the note sent by notify never reaches the narrow agent');
  assert.ok(!text.includes('7319'));
  await a.close();
  await b.close();
});

test('a full-access agent sees every record of the instance, and only its own invocations in full', async () => {
  const { host, app, a, b, audit, asAlice, notifications } = await setup();
  await a.call('deposit', { amount: 5 });
  await b.call('setGoal', { amount: 300 });
  await b.call('notifyMemo');
  await app.invoke('deposit', { amount: 7 }, asAlice);
  await app.settled();
  assert.ok(notifications.some((n) => String(n.body).includes(SECRET_MEMO)), 'the memo really was sent in capability calls');
  const seen = await audit(b);
  const all = host.audit.query({ app: app.ref });
  assert.deepEqual(seen.records.map((r) => r.id), all.slice(-200).map((r) => r.id));
  for (const r of seen.records) {
    if (r.outline === true) {
      assertOutline(r);
      // Never more than the runtime's own outline of the record.
      const runtime = outline(host.audit.get(r.id) as AuditRecord) as unknown as Record<string, unknown>;
      for (const [k, v] of Object.entries(r.data as Record<string, unknown>)) assert.deepEqual(v, (runtime['data'] as Record<string, unknown>)[k]);
    } else {
      assert.ok(isAgent(r.principal, 'agent-full') && r.kind === 'action');
    }
  }
  // Others' records are visible as outlines: alice's setMemo shows the action, not her input, and not who acted.
  const setMemo = seen.records.find((r) => actorOf(host, r.id)?.id === 'alice' && (r.data as { action?: string }).action === 'setMemo')!;
  assertOutline(setMemo);
  assert.ok(seen.records.some((r) => isAgent(actorOf(host, r.id), 'agent-narrow')));
  assert.ok(seen.records.some((r) => r.kind === 'grant.delegate'));
  // Not even its own notifyMemo call shows the note: the capability input was computed by the app.
  const text = JSON.stringify(seen);
  assert.ok(!text.includes(SECRET_MEMO), 'no capability input or other principal\'s input reaches the full-access agent');
  assert.ok(!text.includes('7319'));
  await a.close();
  await b.close();
});

test('of what the runtime gives, the adapter passes on only listed names, and drops fields it does not know', () => {
  const base = { id: 'r1', at: '2026-03-02T09:00:00Z', app: { id: 'a', instance: 'i' }, outcome: 'error' as const, error: { code: 'x.failed', message: 'secret message' } };
  const shown = (r: Record<string, unknown>): Record<string, unknown> => narrowRecord(r) as Record<string, unknown>;
  // Outlines as the runtime gives them, with fields the adapter does not pass on.
  const op = shown({ ...base, outline: true, kind: 'operation', data: { capability: 'notify', operation: 'send', part: [], phase: 'call', repeated: 3 }, error: { code: 'x.failed' }, count: 4, until: '2026-03-02T10:00:00Z' });
  assert.deepEqual(op, { id: 'r1', outline: true, at: base.at, app: base.app, kind: 'operation', outcome: 'error', error: { code: 'x.failed' }, data: { capability: 'notify', operation: 'send', part: [] } });
  assert.deepEqual(shown({ ...base, outline: true, kind: 'egress', data: { origin: 'https://example.com', part: [] } })['data'], { part: [] });
  assert.deepEqual(shown({ ...base, outline: true, kind: 'rule', data: { rule: 'r', part: [], phase: 'fire', depth: 2 } })['data'], { rule: 'r', part: [], phase: 'fire' });
  assert.deepEqual(shown({ ...base, outline: true, kind: 'grant.issue', data: { request: 'tellMe', personal: true, capability: 'notify' } })['data'], {});
  assert.deepEqual(shown({ ...base, outline: true, kind: 'lifecycle', data: { event: 'load', definition: 'd', version: '1.0.0' } })['data'], { event: 'load' });
  // A record in full that is not an action is passed on as the runtime's outline of it, cut the same way.
  const load = shown({ ...base, kind: 'lifecycle', principal: { id: 'agent-1', kind: 'agent' }, surface: 'agent', data: { event: 'load', definition: 'd', version: '1.0.0' } });
  assert.deepEqual(load, { id: 'r1', outline: true, at: base.at, app: base.app, kind: 'lifecycle', outcome: 'error', error: { code: 'x.failed' }, data: { event: 'load' } });
  // An action record in full is the agent's own invocation, passed on as the runtime gave it.
  const own = { ...base, kind: 'action', principal: { id: 'agent-1', kind: 'agent' }, data: { action: 'pay', part: [], phase: 'invoke', input: { to: 'bob' } } };
  assert.equal(narrowRecord(own), own);
  // A record the log let go of, a kind the adapter does not know, and anything malformed are left out.
  assert.equal(narrowRecord({ id: 'r2', evicted: true, at: base.at, app: base.app, kind: 'action', outcome: 'ok' }), undefined);
  assert.equal(narrowRecord({ ...base, outline: true, kind: 'future', data: { secret: 1 } }), undefined);
  assert.equal(narrowRecord(null), undefined);
  assert.equal(narrowRecord(['x']), undefined);
});

test('the redaction the runtime applied stays: no sensitive value in either agent\'s records', async () => {
  const { a, b, audit } = await setup();
  await a.call('checkPin', { guess: 'nope' });
  await b.call('share');
  for (const s of [a, b]) {
    const text = JSON.stringify(await audit(s));
    assert.ok(!text.includes('7319'));
    assert.ok(!s.sent.some((m) => m.includes('7319')));
  }
  await a.close();
  await b.close();
});

test('the audit resource is bounded and keeps the newest records', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, savings());
  const session = await agentSession(host, app, agentFor(alice));
  const s = await connect({ host, app: session, limits: { maxAuditRecords: 5 } });
  for (let i = 0; i < 10; i++) await s.call('total');
  const base = `oad://com.example.savings/${app.ref.instance}`;
  const seen = JSON.parse(await readText(s.client, `${base}/audit`)) as { records: AuditRecord[]; omitted: number };
  assert.equal(seen.records.length, 5);
  const all = host.audit.query({ app: app.ref });
  assert.equal(seen.omitted, all.length - 5);
  assert.deepEqual(seen.records.map((r) => r.id), all.slice(-5).map((r) => r.id));
  const tiny = await connect({ host, app: session, limits: { maxResultBytes: 1500 } });
  const cut = JSON.parse(await readText(tiny.client, `${base}/audit`)) as { records: AuditRecord[]; omitted: number };
  assert.ok(JSON.stringify(cut).length <= 1500);
  assert.ok(cut.omitted > 0);
  await s.close();
  await tiny.close();
});

test('a log longer than one page of the runtime is read to its newest record with the runtime\'s cursor', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, savings());
  const session = await agentSession(host, app, agentFor(alice));
  // Each call leaves an invocation and a result: well over the 500 records of one page.
  for (let i = 0; i < 300; i++) assert.ok((await session.invoke('total', {}, { surface: 'agent' })).ok);
  const all = host.audit.query({ app: app.ref });
  assert.ok(all.length > 600);
  assert.equal(session.audit({ limit: 500 }).records.length, 500);
  assert.equal(typeof session.audit({ limit: 500 }).next, 'string');
  const base = `oad://com.example.savings/${app.ref.instance}`;
  const s = await connect({ host, app: session, limits: { maxAuditRecords: 10 } });
  const seen = JSON.parse(await readText(s.client, `${base}/audit`)) as { records: AuditRecord[]; omitted: number };
  assert.deepEqual(seen.records.map((r) => r.id), all.slice(-10).map((r) => r.id));
  assert.equal(seen.omitted, all.length - 10);
  await s.close();
});

test('losing full access narrows what the agent reads at once', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, savings());
  const agent = agentFor(alice);
  const g = delegate(app, agent);
  const s = await connect({ host, app: await agentSession(host, app, agent, { actions: ['total'], resources: [] }) });
  await app.invoke('deposit', { amount: 7 }, { surface: null });
  const base = `oad://com.example.savings/${app.ref.instance}`;
  const before = JSON.parse(await readText(s.client, `${base}/audit`)) as { records: AuditRecord[] };
  assert.ok(before.records.some((r) => actorOf(host, r.id)?.id === 'alice'));
  // The narrower delegation was given first, so the agent holds access throughout and its session goes on.
  host.grants.revoke(g.id, alice);
  s.agent.refresh();
  assert.equal(s.agent.ended, false);
  const after = JSON.parse(await readText(s.client, `${base}/audit`)) as { records: AuditRecord[] };
  assert.ok(after.records.length > 0);
  assert.ok(!after.records.some((r) => actorOf(host, r.id)?.id === 'alice'));
  await s.close();
});
