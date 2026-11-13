import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GrantError, attenuateRequest, durationNoLonger, rateNoLooser } from '../src/index.ts';
import type { GrantRequest } from '../src/index.ts';
import { READ_SAVINGS, SCORING, plus } from './helpers.ts';
import { evaluate } from '@openappdefinition/expr';

function throwsReason(fn: () => unknown, reason: string): void {
  assert.throws(fn, (e: unknown) => e instanceof GrantError && e.reason === reason && e.code === 'grant.denied');
}

describe('attenuateRequest', () => {
  it('returns a copy when there is no attenuation', () => {
    const out = attenuateRequest(READ_SAVINGS, undefined);
    assert.deepEqual(out, READ_SAVINGS);
    assert.notEqual(out, READ_SAVINGS);
  });

  it('declines with false', () => {
    assert.equal(attenuateRequest(READ_SAVINGS, false), null);
  });

  it('narrows scopes, rate and duration', () => {
    const out = attenuateRequest(READ_SAVINGS, { scopes: ['balances.read'], rate: { count: 4, per: 'P1D' }, duration: 'P30D' });
    assert.deepEqual(out?.scopes, ['balances.read']);
    assert.deepEqual(out?.rate, { count: 4, per: 'P1D' });
    assert.equal(out?.duration, 'P30D');
  });

  it('combines where by logical and', () => {
    const req: GrantRequest = { ...READ_SAVINGS, where: "input.kind == 'savings'" };
    const out = attenuateRequest(req, { where: 'input.amount < 100' });
    assert.equal(out?.where, "(input.kind == 'savings') && (input.amount < 100)");
    const only = attenuateRequest(READ_SAVINGS, { where: 'input.amount < 100' });
    assert.equal(only?.where, 'input.amount < 100');
  });

  it('keeps an attenuation inside its parentheses', () => {
    const req: GrantRequest = { ...READ_SAVINGS, where: 'false' };
    throwsReason(() => attenuateRequest(req, { where: 'true) || (true' }), 'invalid');
    throwsReason(() => attenuateRequest({ ...READ_SAVINGS, where: 'false) || (true' }, { where: 'true' }), 'invalid');
  });

  it('refuses to widen scopes, rate or duration', () => {
    throwsReason(() => attenuateRequest(READ_SAVINGS, { scopes: ['transactions.write'] }), 'widen');
    throwsReason(() => attenuateRequest(READ_SAVINGS, { scopes: ['transactions.read', 'transactions.readAll'] }), 'widen');
    throwsReason(() => attenuateRequest(READ_SAVINGS, { rate: { count: 25, per: 'P1D' } }), 'widen');
    throwsReason(() => attenuateRequest(READ_SAVINGS, { rate: { count: 24, per: 'PT23H' } }), 'widen');
    throwsReason(() => attenuateRequest(READ_SAVINGS, { duration: 'P91D' }), 'widen');
    throwsReason(() => attenuateRequest(READ_SAVINGS, { duration: 'P3M' }), 'widen');
  });

  it('refuses to swap what the request covers', () => {
    throwsReason(() => attenuateRequest(READ_SAVINGS, { capability: 'other' } as never), 'widen');
    throwsReason(() => attenuateRequest(READ_SAVINGS, { reason: 'x' } as never), 'widen');
  });

  it('allows an equal rate and an equal duration', () => {
    assert.ok(attenuateRequest(READ_SAVINGS, { rate: { count: 24, per: 'PT24H' }, duration: 'P90D' }));
    assert.ok(attenuateRequest(READ_SAVINGS, { rate: { count: 1, per: 'P2D' } }));
  });

  it('accepts a rate or duration where the request had none', () => {
    const out = attenuateRequest(SCORING, { rate: { count: 5, per: 'PT1M' }, duration: 'P1D' });
    assert.deepEqual(out, { ...SCORING, rate: { count: 5, per: 'PT1M' }, duration: 'P1D' });
  });

  it('refuses scopes or where on a code request', () => {
    throwsReason(() => attenuateRequest(SCORING, { scopes: ['x'] }), 'invalid');
    throwsReason(() => attenuateRequest(SCORING, { where: 'true' }), 'invalid');
  });

  it('validates the request itself', () => {
    throwsReason(() => attenuateRequest({ reason: 'x' }, undefined), 'invalid');
    throwsReason(() => attenuateRequest({ ...READ_SAVINGS, code: 'x' }, undefined), 'invalid');
    throwsReason(() => attenuateRequest({ ...READ_SAVINGS, scopes: [] }, undefined), 'invalid');
    throwsReason(() => attenuateRequest({ ...READ_SAVINGS, scopes: ['a', 'a'] }, undefined), 'invalid');
    throwsReason(() => attenuateRequest({ ...READ_SAVINGS, reason: '' }, undefined), 'invalid');
    throwsReason(() => attenuateRequest({ ...READ_SAVINGS, rate: { count: 0, per: 'P1D' } }, undefined), 'invalid');
    throwsReason(() => attenuateRequest({ ...READ_SAVINGS, rate: { count: 1, per: 'P0D' } }, undefined), 'invalid');
    throwsReason(() => attenuateRequest({ ...READ_SAVINGS, duration: '-P1D' }, undefined), 'invalid');
    throwsReason(() => attenuateRequest({ ...READ_SAVINGS, where: '=true' }, undefined), 'invalid');
    throwsReason(() => attenuateRequest({ ...READ_SAVINGS, where: 'state.x' }, undefined), 'invalid');
    throwsReason(() => attenuateRequest({ ...READ_SAVINGS, where: 'random() < 0.5' }, undefined), 'invalid');
    throwsReason(() => attenuateRequest({ ...READ_SAVINGS, extra: 1 } as never, undefined), 'invalid');
    throwsReason(() => attenuateRequest({ ...SCORING, scopes: ['x'] }, undefined), 'invalid');
  });

  it('refuses a combined condition beyond the expression limits', () => {
    let where = 'true';
    for (let i = 0; i < 45; i++) where = `(${where})`;
    const req: GrantRequest = { ...READ_SAVINGS, where };
    assert.ok(attenuateRequest(req, undefined));
    let deep = 'true';
    for (let i = 0; i < 98; i++) deep = `(${deep})`;
    throwsReason(() => attenuateRequest({ ...READ_SAVINGS, where: deep }, { where: deep }), 'invalid');
  });
});

describe('durationNoLonger', () => {
  it('compares fixed durations exactly', () => {
    assert.equal(durationNoLonger('P1D', 'PT24H'), true);
    assert.equal(durationNoLonger('PT24H', 'P1D'), true);
    assert.equal(durationNoLonger('PT24H0.001S', 'P1D'), false);
    assert.equal(durationNoLonger('P1W', 'P7D'), true);
  });

  it('never says a calendar duration is shorter when it may not be', () => {
    assert.equal(durationNoLonger('P30D', 'P1M'), false);
    assert.equal(durationNoLonger('P28D', 'P1M'), true);
    assert.equal(durationNoLonger('P1M', 'P31D'), true);
    assert.equal(durationNoLonger('P1M', 'P30D'), false);
    assert.equal(durationNoLonger('P12M', 'P1Y'), true);
    assert.equal(durationNoLonger('P1Y', 'P12M'), true);
    assert.equal(durationNoLonger('P1M', 'P1MT1S'), true);
    assert.equal(durationNoLonger('bad', 'P1D'), false);
  });

  it('agrees with calendar arithmetic from every start in a leap cycle', () => {
    // Whenever durationNoLonger(a, b) holds, start + a <= start + b for every start tried.
    const durations = ['P28D', 'P29D', 'P30D', 'P31D', 'P56D', 'P59D', 'P1M', 'P2M', 'P1MT1H', 'P1M1D', 'P27DT23H', 'P3M', 'P89D', 'P1Y', 'P365D', 'P366D'];
    const starts: string[] = [];
    for (let d = 0; d < 1461; d += 1) {
      starts.push(evaluate("addDuration('2023-01-01T12:00:00Z', p)", { p: `P${d}D` }) as string);
    }
    starts.push('2100-01-31T00:00:00Z', '2100-02-28T00:00:00Z');
    const ms = (s: string) => evaluate("durationBetween('1970-01-01T00:00:00Z', s)", { s }) as number;
    for (const a of durations) {
      for (const b of durations) {
        if (!durationNoLonger(a, b)) continue;
        for (const s of starts) assert.ok(ms(plus(s, a)) <= ms(plus(s, b)), `${a} <= ${b} from ${s}`);
      }
    }
  });
});

describe('rateNoLooser', () => {
  it('needs no higher count over no shorter window', () => {
    assert.equal(rateNoLooser({ count: 10, per: 'P1D' }, { count: 24, per: 'P1D' }), true);
    assert.equal(rateNoLooser({ count: 1, per: 'P1W' }, { count: 24, per: 'P1D' }), true);
    assert.equal(rateNoLooser({ count: 2, per: 'PT1H' }, { count: 24, per: 'P1D' }), false);
    assert.equal(rateNoLooser({ count: 25, per: 'P2D' }, { count: 24, per: 'P1D' }), false);
  });
});
