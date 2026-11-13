/**
 * Which audit records an agent reads (core section 15), and how much of
 * each, with two agents acting on one instance.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AuditRecord } from '@openappdefinition/grants';
import { outline } from '../src/audit.ts';
import { SECRET_MEMO, SECRET_PIN, agentFor, alice, connect, delegate, loadOk, makeHost, readText, savings } from './helpers.ts';

type Shown = AuditRecord & { outline?: true };

async function setup() {
  const { host, notifications } = makeHost();
  const app = await loadOk(host, savings());
  const asAlice = { principal: alice, surface: null } as const;
  assert.ok((await app.invoke('setPin', { value: SECRET_PIN }, asAlice)).ok);
  assert.ok((await app.invoke('setMemo', { text: SECRET_MEMO }, asAlice)).ok);
  const narrow = agentFor(alice, 'agent-narrow');
  const full = agentFor(alice, 'agent-full');
  delegate(host, app, narrow, { actions: ['deposit', 'total', 'checkPin', 'notifyMemo'], resources: ['saved'] });
  delegate(host, app, full, { actions: '*', resources: '*' });
  const a = await connect({ host, app, principal: narrow });
  const b = await connect({ host, app, principal: full });
  const base = `oad://com.example.savings/${app.ref.instance}`;
  const audit = async (s: typeof a): Promise<{ records: Shown[]; omitted: number }> => JSON.parse(await readText(s.client, `${base}/audit`));
  return { host, app, a, b, base, audit, asAlice, notifications };
}

/** Whether a record is this principal's own: same id, kind and onBehalfOf chain. */
function ownedBy(r: { principal?: AuditRecord['principal'] }, id: string): boolean {
  return r.principal?.id === id && r.principal.kind === 'agent' && r.principal.onBehalfOf?.id === 'alice';
}

const OUTLINE_KEYS = new Set(['id', 'at', 'kind', 'principal', 'surface', 'cause', 'outcome', 'error', 'data', 'outline']);

/** An outline carries only the listed members, an error code without message, and names in data. */
function assertOutline(r: Shown): void {
  assert.equal(r.outline, true);
  for (const k of Object.keys(r)) assert.ok(OUTLINE_KEYS.has(k), `an outline carries ${k}`);
  if (r.error !== undefined) assert.deepEqual(Object.keys(r.error), ['code']);
  const data = r.data as Record<string, unknown>;
  for (const k of ['input', 'output', 'key', 'url', 'grant', 'now', 'definition', 'origin', 'contract', 'descendants']) assert.ok(!Object.hasOwn(data, k), `an outline of ${r.kind} carries ${k}`);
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
      if (ownedBy(cur, 'agent-narrow')) {
        rooted = true;
        break;
      }
      cur = cur.cause === undefined ? undefined : (host.audit.get(cur.cause) as AuditRecord | undefined);
    }
    assert.ok(rooted, `record ${r.kind} is not the agent's`);
    if (r.outline === true) assertOutline(r);
    else {
      assert.equal(r.kind, 'action');
      assert.ok(ownedBy(r, 'agent-narrow'));
      assert.deepEqual(r, JSON.parse(JSON.stringify(host.audit.get(r.id))), 'an own invocation is returned as the log holds it');
    }
  }
  // Its own invocation and result are in full, with the input it gave and the output it got.
  const invoke = mine.records.find((r) => r.outline !== true && (r.data as { action?: string; phase?: string }).action === 'deposit' && (r.data as { phase?: string }).phase === 'invoke');
  assert.deepEqual((invoke!.data as { input: unknown }).input, { amount: 5 });
  const result = mine.records.find((r) => r.outline !== true && r.cause === invoke!.id);
  // deposit reads the sensitive pin, so the log holds its output redacted, and the agent reads it that way.
  assert.equal((result!.data as { output: unknown }).output, '[redacted]');
  // The commit it caused is an outline naming what changed and which events were raised.
  const state = mine.records.find((r) => r.kind === 'state' && r.cause === invoke!.id)!;
  assertOutline(state);
  assert.ok(((state.data as { changes: Record<string, string[]> }).changes[''] ?? []).includes('state.saved'));
  assert.ok((state.data as { events: string[] }).events.includes('deposited'));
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
  // Its refused call is there in full, with the same message it was given.
  const refused = mine.records.find((r) => r.error?.message === 'There is no tool by that name that this agent may call.');
  assert.ok(refused !== undefined);
  assert.deepEqual(refused.data, { action: 'no-such-tool', part: [] });
  // Nothing of the other agent's or of alice's.
  assert.ok(!mine.records.some((r) => r.principal?.id === 'agent-full' || r.principal?.id === 'alice'));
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
      assert.deepEqual(r, outline(host.audit.get(r.id) as AuditRecord));
    } else {
      assert.ok(ownedBy(r, 'agent-full') && r.kind === 'action');
    }
  }
  // Others' records are visible as outlines: alice's setMemo shows the action, not her input.
  const setMemo = seen.records.find((r) => r.principal?.id === 'alice' && (r.data as { action?: string }).action === 'setMemo')!;
  assertOutline(setMemo);
  assert.ok(seen.records.some((r) => r.principal?.id === 'agent-narrow'));
  assert.ok(seen.records.some((r) => r.kind === 'grant.delegate'));
  // Not even its own notifyMemo call shows the note: the capability input was computed by the app.
  const text = JSON.stringify(seen);
  assert.ok(!text.includes(SECRET_MEMO), 'no capability input or other principal\'s input reaches the full-access agent');
  assert.ok(!text.includes('7319'));
  await a.close();
  await b.close();
});

test('an outline keeps only listed names, and drops fields it does not know', () => {
  const base = { id: 'r1', at: '2026-03-02T09:00:00Z', app: { id: 'a', instance: 'i' }, outcome: 'error' as const, error: { code: 'x.failed', message: 'secret message' } };
  const op = outline({ ...base, kind: 'operation', data: { capability: 'notify', operation: 'send', part: [], input: { body: 'secret' }, output: 'secret', contract: 'c:d', scope: 's', grant: 'g1', future: 'secret' } });
  assert.deepEqual(op.data, { capability: 'notify', operation: 'send', part: [] });
  assert.deepEqual(op.error, { code: 'x.failed' });
  const flow = outline({ ...base, kind: 'flow', data: { flow: 'review', from: 'open', to: 'closed', event: 'close', key: 'secret-key', part: [] } });
  assert.deepEqual(flow.data, { flow: 'review', part: [], from: 'open', to: 'closed', event: 'close' });
  const state = outline({ ...base, kind: 'state', data: { changes: { '': ['state.saved'], budget: ['state.coins'] }, events: ['deposited'], values: { saved: 5 } } });
  assert.deepEqual(state.data, { changes: { '': ['state.saved'], budget: ['state.coins'] }, events: ['deposited'] });
  const lifecycle = outline({ ...base, kind: 'lifecycle', data: { event: 'env', now: '2026-03-02T09:00:00Z' } });
  assert.deepEqual(lifecycle.data, { event: 'env' });
  const egress = outline({ ...base, kind: 'egress', data: { url: 'https://example.com/?q=secret', origin: 'https://example.com', part: [] } });
  assert.deepEqual(egress.data, { part: [] });
  const issue = outline({ ...base, kind: 'grant.issue', data: { grant: { id: 'g', holder: { id: 'bob' } } } });
  assert.deepEqual(issue.data, {});
  // A field of the right name but the wrong shape is dropped too.
  const odd = outline({ ...base, kind: 'action', data: { action: { secret: true }, part: 'not-a-list', phase: 'x'.repeat(1000) } });
  assert.deepEqual(odd.data, {});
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
  const agent = agentFor(alice);
  delegate(host, app, agent, { actions: '*', resources: '*' });
  const s = await connect({ host, app, principal: agent, limits: { maxAuditRecords: 5 } });
  for (let i = 0; i < 10; i++) await s.call('total');
  const base = `oad://com.example.savings/${app.ref.instance}`;
  const seen = JSON.parse(await readText(s.client, `${base}/audit`)) as { records: AuditRecord[]; omitted: number };
  assert.equal(seen.records.length, 5);
  const all = host.audit.query({ app: app.ref });
  assert.equal(seen.omitted, all.length - 5);
  assert.deepEqual(seen.records.map((r) => r.id), all.slice(-5).map((r) => r.id));
  const tiny = await connect({ host, app, principal: agent, limits: { maxResultBytes: 1500 } });
  const cut = JSON.parse(await readText(tiny.client, `${base}/audit`)) as { records: AuditRecord[]; omitted: number };
  assert.ok(JSON.stringify(cut).length <= 1500);
  assert.ok(cut.omitted > 0);
  await s.close();
  await tiny.close();
});

test('losing full access narrows what the agent reads at once', async () => {
  const { host } = makeHost();
  const app = await loadOk(host, savings());
  const agent = agentFor(alice);
  const g = delegate(host, app, agent, { actions: '*', resources: '*' });
  const s = await connect({ host, app, principal: agent });
  await app.invoke('deposit', { amount: 7 }, { principal: alice, surface: null });
  const base = `oad://com.example.savings/${app.ref.instance}`;
  const before = JSON.parse(await readText(s.client, `${base}/audit`)) as { records: AuditRecord[] };
  assert.ok(before.records.some((r) => r.principal?.id === 'alice'));
  host.grants.revoke(g.id, alice);
  delegate(host, app, agent, { actions: ['total'], resources: [] });
  const after = JSON.parse(await readText(s.client, `${base}/audit`)) as { records: AuditRecord[] };
  assert.ok(!after.records.some((r) => r.principal?.id === 'alice'));
  await s.close();
});
