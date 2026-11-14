import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AppRef, EffectiveAccess, GrantStore, Principal } from '../src/index.ts';
import { APP, OTHER_APP, START, agent, alice, bob, harness, installed, person, plus } from './helpers.ts';

const NAMES = ['setGoal', 'logDeposit', 'x', 'y', 'goal', 'saved', 'remaining', 'other'];

/** What authorizeAction and authorizeResource allow, name by name, over a fixed universe of names. */
function probed(store: GrantStore, app: AppRef, principal: Principal): { actions: string[]; resources: string[] } {
  return {
    actions: NAMES.filter((n) => store.authorizeAction({ app, principal, action: n }).allowed),
    resources: NAMES.filter((n) => store.authorizeResource({ app, principal, resource: n }).allowed),
  };
}

function expand(e: EffectiveAccess): { actions: string[]; resources: string[] } {
  return {
    actions: e.actions === '*' ? [...NAMES] : NAMES.filter((n) => (e.actions as string[]).includes(n)),
    resources: e.resources === '*' ? [...NAMES] : NAMES.filter((n) => (e.resources as string[]).includes(n)),
  };
}

/** effectiveAccess agrees with the authorization calls, and asking writes nothing to the log. */
function agrees(store: GrantStore, log: { size: number }, app: AppRef, principal: Principal): EffectiveAccess {
  const before = log.size;
  const e = store.effectiveAccess(app, principal);
  assert.equal(log.size, before, 'effectiveAccess must not write to the audit log');
  assert.deepEqual(expand(e), probed(store, app, principal));
  // Roles are checked on their own; here only what the authorization calls can confirm.
  return { actions: e.actions, resources: e.resources } as EffectiveAccess;
}

describe('effectiveAccess', () => {
  it('gives the installer everything and others nothing', () => {
    const h = installed();
    assert.deepEqual(agrees(h.store, h.log, APP, alice), { actions: '*', resources: '*' });
    assert.deepEqual(agrees(h.store, h.log, OTHER_APP, alice), { actions: [], resources: [] });
    assert.deepEqual(agrees(h.store, h.log, APP, bob), { actions: [], resources: [] });
    assert.deepEqual(agrees(h.store, h.log, { id: 'com.example.other', instance: APP.instance }, alice), { actions: [], resources: [] });
  });

  it('limits a delegated agent to what was delegated, and does not borrow from the person it acts for', () => {
    const h = installed();
    const bot = agent('bot', alice);
    h.store.delegate('g1', bot, { actions: ['logDeposit'], resources: ['saved'] }, alice);
    assert.deepEqual(agrees(h.store, h.log, APP, bot), { actions: ['logDeposit'], resources: ['saved'] });
    // The same agent id acting for nobody, or presented as a person, holds nothing extra.
    assert.deepEqual(agrees(h.store, h.log, APP, person('bot')), { actions: [], resources: [] });
  });

  it('takes the union of several grants and the intersection along each chain', () => {
    const h = installed();
    const narrow = h.store.grantAccess(APP, bob, { actions: ['x', 'y'], resources: ['goal'] }, alice);
    const bot = agent('bot', bob);
    h.store.delegate(narrow.id, bot, { actions: ['x'], resources: [] }, bob);
    h.store.delegate(narrow.id, bot, { actions: ['y'], resources: ['goal'] }, bob);
    assert.deepEqual(agrees(h.store, h.log, APP, bot), { actions: ['x', 'y'], resources: ['goal'] });
  });

  it('follows expiry, including an ancestor expiring', () => {
    const h = installed();
    const bobs = h.store.grantAccess(APP, bob, { actions: '*', resources: '*', expiresAt: plus(START, 'P2D') }, alice);
    const bot = agent('bot', bob);
    h.store.delegate(bobs.id, bot, { actions: ['x'], resources: ['goal'], duration: 'P1D' }, bob);
    assert.deepEqual(agrees(h.store, h.log, APP, bot), { actions: ['x'], resources: ['goal'] });
    h.set(plus(START, 'P1D'));
    assert.deepEqual(agrees(h.store, h.log, APP, bot), { actions: [], resources: [] });
    assert.deepEqual(agrees(h.store, h.log, APP, bob), { actions: '*', resources: '*' });
    h.set(plus(START, 'P2D'));
    assert.deepEqual(agrees(h.store, h.log, APP, bob), { actions: [], resources: [] });
  });

  it('follows revocation of the grant and of an ancestor', () => {
    const h = installed();
    const bobs = h.store.grantAccess(APP, bob, { actions: ['x', 'y'], resources: ['goal'] }, alice);
    const bot = agent('bot', bob);
    const botGrant = h.store.delegate(bobs.id, bot, { actions: ['x'] }, bob);
    assert.deepEqual(agrees(h.store, h.log, APP, bot), { actions: ['x'], resources: ['goal'] });
    h.store.revoke(botGrant.id, bob);
    assert.deepEqual(agrees(h.store, h.log, APP, bot), { actions: [], resources: [] });
    const again = h.store.delegate(bobs.id, bot, { actions: ['y'] }, bob);
    assert.deepEqual(agrees(h.store, h.log, APP, bot), { actions: ['y'], resources: ['goal'] });
    h.store.revoke(bobs.id, alice);
    assert.equal(h.store.validity(again.id).valid, false);
    assert.deepEqual(agrees(h.store, h.log, APP, bot), { actions: [], resources: [] });
    assert.deepEqual(agrees(h.store, h.log, APP, bob), { actions: [], resources: [] });
  });

  it('gives an agent only the access of the person it uses it for', () => {
    const h = installed();
    h.store.grantAccess(APP, bob, { actions: '*', resources: '*' }, alice);
    h.store.delegate('g2', agent('bot', bob), { actions: ['x'] }, bob);
    assert.deepEqual(agrees(h.store, h.log, APP, agent('bot', bob)).actions, ['x']);
    assert.deepEqual(agrees(h.store, h.log, APP, agent('bot', alice)), { actions: [], resources: [] });
    assert.deepEqual(agrees(h.store, h.log, APP, agent('bot')), { actions: ['x'], resources: '*' }, 'acting for nobody, it has exactly what was delegated to it');
    assert.deepEqual(agrees(h.store, h.log, APP, agent('bot', { ...bob, id: 'carol' })), { actions: [], resources: [] });
    assert.deepEqual(h.store.effectiveAccess(APP, agent('bot', { ...bob, onBehalfOf: alice })), { actions: [], resources: [], roles: [] });
    assert.deepEqual(h.store.effectiveAccess(APP, agent('bot', { ...alice, onBehalfOf: bob })), { actions: [], resources: [], roles: [] });
  });

  it('is empty for grants of another instance', () => {
    const h = installed();
    h.store.install(OTHER_APP, alice);
    const bot = agent('bot', alice);
    h.store.delegate('g2', bot, { actions: ['x'], resources: ['goal'] }, alice);
    assert.deepEqual(agrees(h.store, h.log, APP, bot), { actions: [], resources: [] });
    assert.deepEqual(agrees(h.store, h.log, OTHER_APP, bot), { actions: ['x'], resources: ['goal'] });
  });

  it('refuses before a grant is issued and under a broken clock, without throwing', () => {
    const h = installed();
    h.set('2025-12-31T23:59:59Z');
    assert.deepEqual(agrees(h.store, h.log, APP, alice), { actions: [], resources: [] });
    for (const bad of ['yesterday', '', '2026-13-01T00:00:00Z']) {
      h.set(bad);
      assert.deepEqual(h.store.effectiveAccess(APP, alice), { actions: [], resources: [], roles: [] });
    }
  });

  it('yields empty lists for malformed arguments and chains', () => {
    const h = installed();
    h.store.delegate('g1', agent('bot'), {}, alice);
    const loop = agent('bot');
    (loop as { onBehalfOf: unknown }).onBehalfOf = loop;
    let deep = alice;
    for (let i = 0; i < 20; i++) deep = agent(`p${i}`, deep);
    const bad: unknown[][] = [
      [APP, loop],
      [APP, agent('bot', { id: 'alice' } as never)],
      [APP, agent('bot', deep)],
      [null, alice],
      [{ id: APP.id }, alice],
      [APP, null],
      [APP, { id: '', kind: 'person' }],
      [APP, { id: 'alice', kind: 'robot' }],
      [APP, Object.defineProperty({}, 'id', { get: () => { throw new Error('boom'); } })],
    ];
    for (const [app, principal] of bad) {
      assert.deepEqual(h.store.effectiveAccess(app as AppRef, principal as Principal), { actions: [], resources: [], roles: [] });
    }
  });

  it('does not consume rate windows, and still lists a grant whose window is full', () => {
    const h = harness();
    h.store.install(APP, alice);
    const bot = agent('bot', alice);
    h.store.delegate('g1', bot, { actions: ['x'], rate: { count: 1, per: 'P1D' } }, alice);
    for (let i = 0; i < 5; i++) assert.deepEqual(h.store.effectiveAccess(APP, bot).actions, ['x']);
    assert.equal(h.store.authorizeAction({ app: APP, principal: bot, action: 'x' }).allowed, true);
    assert.deepEqual(h.store.effectiveAccess(APP, bot).actions, ['x']);
    const r = h.store.authorizeAction({ app: APP, principal: bot, action: 'x' });
    assert.equal(r.allowed, false);
    if (!r.allowed) assert.equal(r.code, 'grant.rateLimited');
  });

  it('returns sorted copies that callers cannot use to change the store', () => {
    const h = installed();
    const bot = agent('bot', alice);
    h.store.delegate('g1', bot, { actions: ['y', 'x', 'setGoal'], resources: ['saved', 'goal'] }, alice);
    const e = h.store.effectiveAccess(APP, bot);
    assert.deepEqual(e, { actions: ['setGoal', 'x', 'y'], resources: ['goal', 'saved'], roles: [] });
    (e.actions as string[]).push('logDeposit');
    assert.deepEqual(h.store.effectiveAccess(APP, bot).actions, ['setGoal', 'x', 'y']);
  });
});
