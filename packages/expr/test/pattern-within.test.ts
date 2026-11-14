/**
 * `testWithin` counts the work a match does and stops once it passes a
 * limit, so that a caller can bound the matching work of many strings.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compilePattern } from '../src/index.ts';

function ms(fn: () => void): number {
  const start = process.hrtime.bigint();
  fn();
  return Number(process.hrtime.bigint() - start) / 1e6;
}

// The worst cases of the pattern bounds tests, and an ordinary one.
const cases: [string, string][] = [
  ['(?:(a?){100}){99}z', 'a'.repeat(400)],
  ['(?:([a-z0-9_.-]?){100}){99}z', 'a'.repeat(400)],
  ['(?:(.?){100}){99}z', 'a'.repeat(400)],
  ['(?:(a|b|c|d|e|f|g|h|i|j)?){999}z', 'a'.repeat(400)],
  ['(.*){999}z', 'a'.repeat(2_500)],
  ['((a|aa)*){500}z', 'a'.repeat(2_500)],
  ['(a|b)*z', 'ab'.repeat(200_000)],
  [`${'('.repeat(330)}a${')*'.repeat(330)}z`, 'b'.repeat(400_000)],
  ['^[A-Za-z0-9 .,]{0,1000}$', 'abc 12, x.'.repeat(48)],
  ['^[A-Z]{3}-[0-9]{4}$', 'ABC-1234'],
];

describe('testWithin', () => {
  it('refuses a limit that is not a finite number of at least 0', () => {
    const p = compilePattern('a');
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1, '5' as unknown as number, undefined as unknown as number]) {
      assert.throws(() => p.testWithin('a', bad), TypeError);
    }
    assert.deepEqual(p.testWithin('', 0), { matched: null, work: 1 });
    assert.deepEqual(p.testWithin('', 1), { matched: false, work: 1 });
  });

  it('counts little work for an ordinary pattern on an ordinary string', () => {
    const value = 'abc 12, x.'.repeat(48);
    const r = compilePattern('^[A-Za-z0-9 .,]{0,1000}$').testWithin(value, 1e9);
    assert.equal(r.matched, true);
    assert.equal(r.work, 2408);
    assert.ok(r.work < 6 * value.length);
    const bad = compilePattern('^[A-Za-z0-9 .,]{0,1000}$').testWithin(`${value}!`, 1e9);
    assert.equal(bad.matched, false);
  });

  it('stops a heavy match early under a small limit', () => {
    const p = compilePattern('(?:(a?){100}){99}z');
    const input = 'a'.repeat(2_500);
    let r = { matched: null as boolean | null, work: 0 };
    const t = ms(() => {
      r = p.testWithin(input, 10_000);
    });
    assert.equal(r.matched, null);
    assert.ok(r.work > 10_000 && r.work <= 10_000 + 4 * p.states + 1, `work ${r.work}`);
    // A guard against a blow-up only: stopping takes well under a millisecond.
    assert.ok(t < 10_000, `${t} ms`);
    const full = p.testWithin(input, 1e12);
    assert.equal(full.matched, false);
    assert.ok(full.work > 1000 * r.work, `a full match counts ${full.work}`);
  });

  it('counts work in proportion to the time taken', () => {
    const rates: number[] = [];
    for (const [source, input] of cases) {
      const p = compilePattern(source);
      const work = p.testWithin(input, 1e12).work;
      assert.equal(p.testWithin(input, 1e12).work, work, 'the same work on every call');
      // Repeat long enough to average out a busy moment.
      let total = 0;
      let t = 0;
      while (t < 200) {
        t += ms(() => {
          total += p.testWithin(input, 1e12).work;
        });
      }
      rates.push(total / t);
    }
    // Units per millisecond: measured from about 100,000 (an eight-character
    // string) to 220,000 (heavy patterns), so a budget of 10 million units is
    // well under a second; the bounds below leave room for a loaded machine.
    for (const rate of rates) assert.ok(rate > 5_000, `${Math.round(rate)} units per ms`);
    const spread = Math.max(...rates) / Math.min(...rates);
    assert.ok(spread < 50, `rates from ${Math.round(Math.min(...rates))} to ${Math.round(Math.max(...rates))} units per ms`);
  });
});
