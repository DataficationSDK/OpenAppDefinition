/**
 * An instance that works with nobody present (core section 6.4.4): it keeps
 * running when its last session ends while it holds a grant on a capability
 * with the `background` trait, a host starts it with no session after a
 * restart (`Host.resume`), it stops when that grant is revoked or runs out,
 * the host bounds how many run so, and work with no session asks nobody.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeProvider, advance, alice, approveAll, approver, bob, def, loadOk, makeHost, openSession, state, testRegistry } from './helpers.ts';
import { Host, SeededRandom } from '../src/index.ts';
import type { ApprovalRequest, Decision } from '../src/index.ts';

const MINUTE = 60_000;

function providers() {
  const ticker = new FakeProvider('com.example.ticker', 'org.openappdefinition.test:ticker', { ping: () => 'pong' });
  const vault = new FakeProvider('com.example.vault', 'org.openappdefinition.test:vault', { choose: () => 'picked', stash: () => true, peek: () => 'x' });
  return { ticker, vault };
}

function unattendedDef(opts: { background?: boolean; version?: string } = {}) {
  const d = def({
    capabilities: { ticker: { contract: 't:ticker', description: 'Runs.' }, vault: { contract: 't:vault', description: 'Vault.' } },
    grants: {
      ...(opts.background === false ? {} : { bg: { capability: 'ticker', scopes: ['ticker.run'], reason: 'Run in the background.' } }),
      pick: { capability: 'vault', scopes: ['vault.choose'], reason: 'Pick.' },
      keep: { capability: 'vault', scopes: ['vault.write'], reason: 'Keep.', required: false },
    },
    state: {
      ticks: { type: 'integer', scope: 'shared', initial: 0 },
      fg: { type: 'integer', scope: 'shared', initial: 0 },
      log: { type: 'string[]', scope: 'shared', initial: [] },
    },
    actions: { touch: { description: 'T.', steps: [{ set: 'state.fg', to: '=state.fg' }] } },
    rules: {
      tick: {
        description: 'T.',
        when: { every: 'PT1M' },
        do: [
          { set: 'state.ticks', to: '=state.ticks + 1' },
          { call: 'vault.stash', with: { value: 'v' }, as: 's', orElse: '=error.code' },
          { set: 'state.log', to: '=[user.kind, user.onBehalfOf.id, string(s)]' },
        ],
      },
      front: { description: 'F.', when: { every: 'PT1M', foreground: true }, do: [{ set: 'state.fg', to: '=state.fg + 1' }] },
    },
  });
  if (opts.version !== undefined) (d as { version: string }).version = opts.version;
  return d;
}

/** An approver that grants every request at load except the optional `keep`, and counts what it is asked. */
function counting(decisions: Record<string, Decision> = {}) {
  const asked: ApprovalRequest[][] = [];
  return { asked, approver: approver(decisions, asked) };
}

test('an instance holding a background grant keeps running when its last session ends, and asks nobody anything', async () => {
  const { ticker, vault } = providers();
  const a = counting();
  const { host, clock } = makeHost({ providers: [ticker, vault], approver: a.approver, askOptional: 'later' });
  const app = await loadOk(host, unattendedDef(), alice, 'w');
  await app.open('visual');
  const asked = a.asked.length;
  await app.dispose();
  assert.equal(ticker.disposed, 0, 'its providers stay bound');
  // Minute by minute, as time passes: a schedule that falls due again while its firing still waits fires once for both.
  for (let m = 0; m < 3; m++) await advance(clock, app, MINUTE);
  const b = await loadOk(host, unattendedDef(), alice, 'w');
  const s = state(b);
  assert.equal(s['ticks'], 3, 'the every rule ran three times with nobody present');
  assert.equal(s['fg'], 0, 'a rule marked foreground did not');
  // On behalf of the owner; the request not yet answered fails without asking. (A rule never calls an interactive operation: `action.waitsOnPerson`.)
  assert.deepEqual(s['log'], ['app', 'alice', 'grant.denied']);
  assert.equal(a.asked.length, asked, 'nobody was asked anything');
  assert.equal(vault.count('choose'), 0);
  assert.equal(vault.count('stash'), 0);
});

test('an instance with no background grant stops with its last session', async () => {
  const { ticker, vault } = providers();
  const { host, clock } = makeHost({ providers: [ticker, vault] });
  const app = await loadOk(host, unattendedDef({ background: false }), alice, 'w');
  await app.open('visual');
  await app.dispose();
  assert.equal(vault.disposed, 1, 'its providers are released');
  await advance(clock, app, 3 * MINUTE);
  const b = await loadOk(host, unattendedDef({ background: false }), alice, 'w');
  assert.equal(state(b)['ticks'], 0);
});

test('Host.resume starts an installed instance with no session after a restart, and refuses what it must', async () => {
  const p1 = providers();
  // The first host keeps nothing running with nobody present, as a host that is about to stop.
  const first = makeHost({ providers: [p1.ticker, p1.vault], maxUnattended: 0 });
  const app = await loadOk(first.host, unattendedDef(), alice, 'w');
  await loadOk(first.host, unattendedDef({ background: false }), alice, 'plain');
  await app.dispose();
  // The host restarts: a new runtime over the same storage, grant store and audit log.
  const p2 = providers();
  const a = counting();
  const host = new Host({ registry: testRegistry(), providers: [p2.ticker, p2.vault], approver: a.approver, random: new SeededRandom(9), clock: first.clock, storage: first.storage, grants: first.host.grants, audit: first.host.audit, maxUnattended: 1 });
  const refused = async (d: unknown, name: string, code: string) => {
    const r = await host.resume(d, name);
    assert.equal(r.ok, false, name);
    assert.equal(!r.ok && r.error.code, code, name);
    assert.deepEqual(Object.keys(r), ['ok', 'error'], 'nothing in the result can act on the instance');
  };
  await refused(unattendedDef(), 'unknown', 'resolution.failed');
  await refused(unattendedDef({ version: '2.0.0' }), 'w', 'resolution.failed');
  await refused(unattendedDef({ background: false }), 'plain', 'grant.denied');
  assert.equal(p2.vault.disposed, p2.vault.connects.length, 'a refused instance is not left running');
  const r = await host.resume(unattendedDef(), 'w');
  assert.deepEqual(r, { ok: true });
  assert.equal(a.asked.length, 0, 'nobody is asked anything');
  await advance(first.clock, app, 2 * MINUTE);
  await host.resume(unattendedDef(), 'w');
  // The cap counts instances running with no session.
  const other = await loadOk(first.host, unattendedDef(), alice, 'other');
  await other.dispose();
  await refused(unattendedDef(), 'other', 'resolution.failed');
  const b = await loadOk(host, unattendedDef(), alice, 'w');
  assert.equal(state(b)['ticks'], 2, 'its timers ran from the resume');
});

test('an instance running with nobody present stops when its background grant runs out or is revoked', async () => {
  const { ticker, vault } = providers();
  const { host, clock } = makeHost({ providers: [ticker, vault], approver: approver({ bg: { duration: 'PT5M' } }) });
  const app = await loadOk(host, unattendedDef(), alice, 'w');
  await app.dispose();
  for (let i = 0; i < 10; i++) await advance(clock, app, MINUTE);
  assert.equal(ticker.disposed, 1, 'it stopped at the moment the grant ran out');
  const b = await loadOk(host, unattendedDef(), alice, 'w');
  assert.equal(state(b)['ticks'], 4, 'ticks before the end of the grant only');

  const p = providers();
  const h2 = makeHost({ providers: [p.ticker, p.vault] });
  const c = await loadOk(h2.host, unattendedDef(), alice, 'w');
  const member = await openSession(h2.host, c, bob);
  await c.dispose();
  assert.equal(p.ticker.disposed, 0);
  assert.ok(c.ended);
  // The owner revokes the background grant in another session; when that one ends too, the instance stops.
  const owner = await loadOk(h2.host, unattendedDef(), alice, 'w');
  assert.ok(owner.revoke('bg').ok);
  await member.dispose();
  await owner.dispose();
  assert.equal(p.ticker.disposed, 1);
});

test('the host runs at most maxUnattended instances with no session; one more stops with its last session', async () => {
  const { ticker, vault } = providers();
  const { host, clock } = makeHost({ providers: [ticker, vault], maxUnattended: 1 });
  const one = await loadOk(host, unattendedDef(), alice, 'one');
  const two = await loadOk(host, unattendedDef(), alice, 'two');
  await one.dispose();
  await two.dispose();
  await advance(clock, one, 2 * MINUTE);
  assert.equal(state(await loadOk(host, unattendedDef(), alice, 'one'))['ticks'], 2);
  // Two did not run meanwhile: its one tick is the schedule that fell due while it was stopped, fired once as it starts again.
  assert.equal(state(await loadOk(host, unattendedDef(), alice, 'two'))['ticks'], 1);
});

test('an instance started by Host.resume stops when its background grant runs out, and gives its place back', async () => {
  const p1 = providers();
  const first = makeHost({ providers: [p1.ticker, p1.vault], approver: approver({ bg: { duration: 'PT5M' } }), maxUnattended: 0 });
  const app = await loadOk(first.host, unattendedDef(), alice, 'w');
  await app.dispose();
  const p2 = providers();
  const host = new Host({ registry: testRegistry(), providers: [p2.ticker, p2.vault], approver: approver({ bg: { duration: 'PT5M' } }), random: new SeededRandom(9), clock: first.clock, storage: first.storage, grants: first.host.grants, audit: first.host.audit, maxUnattended: 1 });
  assert.deepEqual(await host.resume(unattendedDef(), 'w'), { ok: true });
  for (let i = 0; i < 10; i++) await advance(first.clock, app, MINUTE);
  assert.equal(p2.ticker.disposed, p2.ticker.connects.length, 'it stopped at the moment its grant ran out');
  // Another instance, given its background grant now, takes the freed place.
  const other = await loadOk(first.host, unattendedDef(), alice, 'other');
  await other.dispose();
  assert.deepEqual(await host.resume(unattendedDef(), 'other'), { ok: true });
});

test('resumes at the same moment never run more instances with nobody present than maxUnattended allows', async () => {
  const p1 = providers();
  const first = makeHost({ providers: [p1.ticker, p1.vault], maxUnattended: 0 });
  for (const name of ['a', 'b', 'c', 'd']) await (await loadOk(first.host, unattendedDef(), alice, name)).dispose();
  await (await loadOk(first.host, unattendedDef({ background: false }), alice, 'plain')).dispose();
  const p2 = providers();
  const host = new Host({ registry: testRegistry(), providers: [p2.ticker, p2.vault], approver: approveAll, random: new SeededRandom(9), clock: first.clock, storage: first.storage, grants: first.host.grants, audit: first.host.audit, maxUnattended: 2 });
  // A resume that is refused after it took its place gives the place back.
  const plain = await host.resume(unattendedDef({ background: false }), 'plain');
  assert.equal(!plain.ok && plain.error.code, 'grant.denied');
  const all = await Promise.all(['a', 'b', 'c', 'd'].map((n) => host.resume(unattendedDef(), n)));
  assert.equal(all.filter((r) => r.ok).length, 2);
  for (const r of all.filter((x) => !x.ok)) assert.equal(!r.ok && r.error.code, 'resolution.failed');
  assert.equal(p2.ticker.connects.length - p2.ticker.disposed, 2, 'two run');
});
