import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { describeDate, describeGrant, describePeriod } from '../src/index.ts';
import type { IssuedGrant } from '../src/index.ts';
import { APP, CONTRACT, HTTP, READ_SAVINGS, SCORING, agent, alice, codeCtx, ctx, installed } from './helpers.ts';

const SCOPES = { 'transactions.read': 'Read your transactions.', 'balances.read': 'See your balances' };

describe('describe', () => {
  it('produces the canonical example sentence', () => {
    const h = installed('2026-12-01T00:00:00Z');
    const g = h.store.issue({ ...READ_SAVINGS, scopes: ['transactions.read'] }, {}, ctx());
    assert.equal(h.store.describe(g as IssuedGrant, { scopeDescriptions: SCOPES }), 'May read your transactions through bank, up to 24 times a day, until 1 March 2027');
    assert.equal(h.store.describe((g as IssuedGrant).id, { scopeDescriptions: SCOPES }), 'May read your transactions through bank, up to 24 times a day, until 1 March 2027');
  });

  it('lists several scopes and mentions conditions, parts and origins', () => {
    const h = installed('2026-12-01T00:00:00Z');
    const g = h.store.issue({ ...READ_SAVINGS, where: 'input.a == 1', rate: { count: 1, per: 'P1W' }, duration: undefined }, {}, ctx({ part: ['budget'] }));
    assert.equal(
      describeGrant(g as IssuedGrant, { scopeDescriptions: SCOPES }),
      'May read your transactions and see your balances through bank for its included part budget, only when its conditions are met, at most once a week, with no end date',
    );
    const web = h.store.issue({ capability: 'tiles', scopes: ['http.read'], reason: 'x' }, {}, ctx({ request: 'tiles', contract: HTTP, origin: 'https://tiles.example.com' }));
    assert.equal(describeGrant(web as IssuedGrant), 'May use http.read through tiles at https://tiles.example.com, with no end date');
  });

  it('describes code, access and authority grants', () => {
    const h = installed('2026-12-01T00:00:00Z');
    const code = h.store.issue(SCORING, {}, codeCtx());
    assert.equal(describeGrant(code as IssuedGrant), 'May run its code module scoreWord, with no end date');
    assert.equal(h.store.describe('g1', { appName: 'Trip Savings' }), 'May use every action and read everything in Trip Savings, with every role, with no end date');
    const bot = h.store.delegate('g1', agent('bot'), { actions: ['setGoal', 'logDeposit'], resources: [], expiresAt: '2026-12-02T15:30:00Z' }, alice);
    assert.equal(describeGrant(bot), 'May use setGoal and logDeposit in this app, until 2 December 2026 at 15:30 UTC');
    const none = h.store.delegate('g1', agent('idle'), { actions: [], resources: [] }, alice);
    assert.equal(describeGrant(none), 'May not use or read anything in this app, with no end date');
    const auth = h.store.grantAuthority(agent('bot'), { contract: CONTRACT, scopes: ['transactions.read'] }, alice);
    assert.equal(describeGrant(auth, { scopeDescriptions: SCOPES }), `May approve requests to read your transactions using ${CONTRACT}, with no end date`);
  });

  it('mentions operations, the person of a personal grant and roles', () => {
    const h = installed();
    h.store.grantAccess(APP, { id: 'bob', kind: 'person' }, { actions: '*', resources: '*' }, alice);
    const g = h.store.issue({ ...READ_SAVINGS, rate: undefined, duration: undefined, operations: ['listTransactions'] }, {}, ctx({ request: 'mine' }));
    assert.equal(describeGrant(g, { scopeDescriptions: SCOPES, personName: 'you' }), 'May read your transactions and see your balances through bank, limited to listTransactions, for you, with no end date');
    assert.equal(describeGrant(g), 'May use transactions.read and use balances.read through bank, limited to listTransactions, for one person, with no end date');
    const member = h.store.grantAccess(APP, { id: 'carol', kind: 'person' }, { actions: ['approve'], resources: [], roles: ['finance'] }, alice);
    assert.equal(describeGrant(member), 'May use approve in this app, with the role finance, with no end date');
  });

  it('keeps acronyms and ignores inherited description keys', () => {
    const g = { id: 'x', kind: 'capability', capability: 'api', scopes: ['constructor', 'api.call'], where: [], holder: { id: 'i', kind: 'app' }, issuer: { id: 'p', kind: 'person' }, issuedAt: '2026-01-01T00:00:00Z' } as IssuedGrant;
    assert.equal(describeGrant(g, { scopeDescriptions: { 'api.call': 'API calls on your behalf.' } }), 'May use constructor and API calls on your behalf through api, with no end date');
  });

  it('phrases periods and dates', () => {
    assert.equal(describePeriod('P1D'), 'a day');
    assert.equal(describePeriod('PT1H'), 'an hour');
    assert.equal(describePeriod('PT1M'), 'a minute');
    assert.equal(describePeriod('P1M'), 'a month');
    assert.equal(describePeriod('P3D'), 'every 3 days');
    assert.equal(describePeriod('P1DT12H'), 'every 1 day and 12 hours');
    assert.equal(describeDate('2027-03-01T00:00:00Z'), '1 March 2027');
    assert.equal(describeDate('2027-03-01T08:05:09Z'), '1 March 2027 at 08:05:09 UTC');
  });
});
