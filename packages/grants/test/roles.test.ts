import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GrantError, personOf } from '../src/index.ts';
import type { Principal } from '../src/index.ts';
import { APP, OTHER_APP, agent, alice, bob, carol, harness, installed, person } from './helpers.ts';

const DECLARED = ['finance', 'director', 'auditor'];

function throwsReason(fn: () => unknown, reason: string): void {
  assert.throws(fn, (e: unknown) => e instanceof GrantError && e.reason === reason, `expected ${reason}`);
}

function appFor(p: Principal | null): Principal {
  return { id: APP.id, kind: 'app', roles: [], onBehalfOf: p };
}

describe('roles', () => {
  it('the owner holds every declared role by default, or what policy gives', () => {
    const h = installed();
    assert.deepEqual(h.store.roles(APP, alice, DECLARED), DECLARED);
    assert.deepEqual(h.store.roles(APP, alice, []), []);
    assert.equal(h.store.effectiveAccess(APP, alice).roles, '*');
    const h2 = harness();
    h2.store.install(APP, alice, { roles: ['finance'] });
    assert.deepEqual(h2.store.roles(APP, alice, DECLARED), ['finance']);
  });

  it('a member holds the roles the owner gives, and none by default', () => {
    const h = installed();
    h.store.grantAccess(APP, bob, { actions: '*', resources: '*' }, alice);
    assert.deepEqual(h.store.roles(APP, bob, DECLARED), []);
    h.store.grantAccess(APP, carol, { actions: ['approve'], resources: [], roles: ['finance', 'director'] }, alice);
    assert.deepEqual(h.store.roles(APP, carol, DECLARED), ['finance', 'director']);
    // A role the definition does not declare is not reported.
    h.store.grantAccess(APP, person('dave'), { actions: [], resources: [], roles: ['undeclared'] }, alice);
    assert.deepEqual(h.store.roles(APP, person('dave'), DECLARED), []);
  });

  it('an owner limited by policy cannot give a role it does not hold', () => {
    const h = harness();
    h.store.install(APP, alice, { roles: ['finance'] });
    throwsReason(() => h.store.grantAccess(APP, bob, { actions: [], resources: [], roles: ['director'] }, alice), 'forbidden');
    throwsReason(() => h.store.grantAccess(APP, bob, { actions: [], resources: [], roles: '*' }, alice), 'forbidden');
  });

  it('a delegation to an agent carries only the roles it names, and none by default', () => {
    const h = installed();
    const member = h.store.grantAccess(APP, carol, { actions: '*', resources: '*', roles: ['finance', 'director'] }, alice);
    const plain = agent('plain', carol);
    h.store.delegate(member.id, plain, { actions: ['approve'] }, carol);
    assert.deepEqual(h.store.roles(APP, plain, DECLARED), []);
    const fin = agent('fin', carol);
    h.store.delegate(member.id, fin, { actions: ['approve'], roles: ['finance'] }, carol);
    assert.deepEqual(h.store.roles(APP, fin, DECLARED), ['finance']);
    const owners = agent('owners', alice);
    h.store.delegate('g1', owners, { roles: '*' }, alice);
    assert.deepEqual(h.store.roles(APP, owners, DECLARED), DECLARED);
  });

  it('onBehalfOf lends no role, and the app principal holds none', () => {
    const h = installed();
    h.store.grantAccess(APP, carol, { actions: '*', resources: '*', roles: ['finance'] }, alice);
    assert.deepEqual(h.store.roles(APP, agent('bot', carol), DECLARED), []);
    assert.deepEqual(h.store.roles(APP, agent('bot', alice), DECLARED), []);
    assert.deepEqual(h.store.roles(APP, appFor(alice), DECLARED), []);
    assert.deepEqual(h.store.roles(APP, appFor(carol), DECLARED), []);
    assert.deepEqual(h.store.roles(APP, { id: APP.instance, kind: 'app', roles: ['finance'], onBehalfOf: null }, DECLARED), []);
  });

  it('a role ends with the access that carries it', () => {
    const h = installed();
    const g = h.store.grantAccess(APP, carol, { actions: [], resources: [], roles: ['finance'] }, alice);
    const bot = agent('bot', carol);
    h.store.delegate(g.id, bot, { roles: ['finance'] }, carol);
    h.store.revoke(g.id, alice);
    assert.deepEqual(h.store.roles(APP, carol, DECLARED), []);
    assert.deepEqual(h.store.roles(APP, bot, DECLARED), []);
    assert.deepEqual(h.store.roles(OTHER_APP, alice, DECLARED), []);
  });

  it('is empty for anything malformed, without throwing', () => {
    const h = installed();
    assert.deepEqual(h.store.roles(APP, alice, ['Finance'] as never), []);
    assert.deepEqual(h.store.roles(APP, alice, 'finance' as never), []);
    assert.deepEqual(h.store.roles(APP, alice, ['finance', 'finance']), []);
    assert.deepEqual(h.store.roles(null as never, alice, DECLARED), []);
    assert.deepEqual(h.store.roles(APP, null as never, DECLARED), []);
  });
});

describe('adversarial: roles', () => {
  it('cannot be widened through access, delegation or restore', () => {
    const h = installed();
    const member = h.store.grantAccess(APP, carol, { actions: '*', resources: '*', roles: ['finance'] }, alice);
    const bot = agent('bot', carol);
    throwsReason(() => h.store.delegate(member.id, bot, { roles: ['director'] }, carol), 'widen');
    throwsReason(() => h.store.delegate(member.id, bot, { roles: ['finance', 'director'] }, carol), 'widen');
    throwsReason(() => h.store.delegate(member.id, bot, { roles: '*' }, carol), 'widen');
    const sub = h.store.delegate(member.id, bot, { roles: ['finance'] }, carol);
    throwsReason(() => h.store.delegate(sub.id, agent('sub', bot), { roles: ['director'] }, bot), 'widen');
    // A member cannot give a person access, and so cannot hand out a role that way.
    throwsReason(() => h.store.delegate(member.id, bob, { roles: ['finance'] }, carol), 'forbidden');
    throwsReason(() => h.store.grantAccess(APP, bob, { actions: [], resources: [], roles: ['finance'] }, carol), 'forbidden');
    const snap = JSON.parse(JSON.stringify(h.store.snapshot()));
    snap.grants.find((g: { id: string }) => g.id === sub.id).roles = ['finance', 'director'];
    throwsReason(() => harness().store.restore(snap), 'tampered');
  });

  it('a principal cannot claim roles: the roles it presents are ignored', () => {
    const h = installed();
    h.store.grantAccess(APP, carol, { actions: [], resources: [] }, alice);
    assert.deepEqual(h.store.roles(APP, { ...carol, roles: ['finance', 'director'] }, DECLARED), []);
  });

  it('a delegation from an agent to an agent passes through the person, and the chain must match', () => {
    const h = installed();
    const member = h.store.grantAccess(APP, carol, { actions: '*', resources: '*', roles: ['finance'] }, alice);
    const bot = agent('bot', carol);
    h.store.delegate(member.id, bot, { roles: ['finance'] }, carol);
    // The same agent claiming to act for another person holds nothing.
    assert.deepEqual(h.store.roles(APP, agent('bot', bob), DECLARED), []);
    assert.deepEqual(h.store.roles(APP, agent('bot'), DECLARED), ['finance'], 'acting for nobody, it holds the roles delegated to it');
    assert.deepEqual(h.store.roles(APP, agent('bot', alice), DECLARED), [], 'claiming the owner above the person who gave it, nothing');
  });
});

describe('personOf', () => {
  it('is the principal itself for a person', () => {
    assert.deepEqual(personOf({ ...alice, name: 'Alice' }), { id: 'alice', name: 'Alice' });
    assert.deepEqual(personOf(alice), { id: 'alice', name: 'alice' }, 'the id stands in for a missing name');
  });

  it('is the person at the end of the onBehalfOf chain for an agent or app', () => {
    const named = { ...bob, name: 'Bob' };
    assert.deepEqual(personOf(agent('bot', named)), { id: 'bob', name: 'Bob' });
    assert.deepEqual(personOf(agent('outer', agent('inner', named))), { id: 'bob', name: 'Bob' });
    assert.deepEqual(personOf(appFor(agent('bot', named))), { id: 'bob', name: 'Bob' });
    assert.deepEqual(personOf(appFor(named)), { id: 'bob', name: 'Bob' });
  });

  it('is null when the chain reaches no person', () => {
    assert.equal(personOf(agent('bot')), null);
    assert.equal(personOf(appFor(null)), null);
    assert.equal(personOf(appFor(agent('bot'))), null);
  });

  it('accepts a person member that agrees and refuses one that does not', () => {
    assert.deepEqual(personOf({ ...agent('bot', bob), person: { id: 'bob', name: 'Bob' } }), { id: 'bob', name: 'bob' });
    assert.equal(personOf({ ...agent('bot'), person: null }), null);
    throwsReason(() => personOf({ ...agent('bot', bob), person: { id: 'alice', name: 'Alice' } }), 'invalid');
    throwsReason(() => personOf({ ...agent('bot', bob), person: null }), 'invalid');
    throwsReason(() => personOf({ ...agent('bot'), person: { id: 'bob', name: 'Bob' } }), 'invalid');
    throwsReason(() => personOf({ ...alice, person: { id: 'bob', name: 'Bob' } }), 'invalid');
  });

  it('refuses malformed principals', () => {
    const loop = agent('loop');
    (loop as { onBehalfOf: unknown }).onBehalfOf = loop;
    let deep: Principal = alice;
    for (let i = 0; i < 20; i++) deep = agent(`a${i}`, deep);
    for (const bad of [
      null,
      'alice',
      { id: 'alice' },
      { id: '', kind: 'person' },
      { id: 'alice', kind: 'robot' },
      loop,
      deep,
      { ...alice, onBehalfOf: bob },
      agent('bot', { ...bob, onBehalfOf: carol }),
      Object.defineProperty({ kind: 'person' }, 'id', { get: () => 'alice', enumerable: true }),
      Object.defineProperty({ id: 'bot', kind: 'agent' }, 'onBehalfOf', { get: () => alice, enumerable: true }),
    ]) {
      throwsReason(() => personOf(bad), 'invalid');
    }
  });
});
