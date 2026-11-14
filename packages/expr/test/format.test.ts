import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ExprEvalError, evaluate, isKnownZone } from '../src/index.ts';

function env(fields: Record<string, unknown>): Record<string, unknown> {
  return { env: { locale: 'en-US', timezone: 'UTC', currency: null, now: '2021-06-17T12:00:00Z', today: '2021-06-17', ...fields } };
}

function evalError(fn: () => unknown): ExprEvalError {
  try {
    fn();
  } catch (e) {
    if (e instanceof ExprEvalError) return e;
    throw e;
  }
  throw new Error('expected ExprEvalError');
}

describe('formatting in other locales', () => {
  it('uses the locale for separators while keeping the rounded number', () => {
    const de = evaluate('formatNumber(1234.5678)', env({ locale: 'de-DE' })) as string;
    assert.match(de, /^1\.?234,568$/);
    const fr = evaluate("formatNumber(0.285, {style: 'percent'})", env({ locale: 'fr-FR' })) as string;
    assert.match(fr, /^29\s?%$/u);
  });

  it('uses the nearest locale the host has', () => {
    assert.match(evaluate('formatNumber(1234.5, {digits: 1})', env({ locale: 'fr-CA' })) as string, /^1\s234,5$/u);
  });

  it('falls back to a default for a malformed or overlong locale tag', () => {
    assert.match(evaluate('formatNumber(1234.5)', env({ locale: 'not a tag!' })) as string, /^1,234\.5$/);
    assert.match(evaluate('formatNumber(1234.5)', env({ locale: 'x'.repeat(100_000) })) as string, /^1,234\.5$/);
    assert.match(evaluate('formatNumber(1234.5)', env({ locale: '' })) as string, /^1,234\.5$/);
  });

  it('uses the Gregorian calendar whatever the locale prefers', () => {
    const th = evaluate("formatDate('2021-06-17', 'long')", env({ locale: 'th-TH' })) as string;
    assert.ok(th.includes('2021'), th);
  });

  it('chooses plural categories from the locale data', () => {
    const forms = "{zero: 'zero', one: 'one', two: 'two', few: 'few', many: 'many', other: 'other'}";
    assert.equal(evaluate(`plural(2, ${forms})`, env({ locale: 'ar' })), 'two');
    assert.equal(evaluate(`plural(0, ${forms})`, env({ locale: 'ar' })), 'zero');
    assert.equal(evaluate(`plural(3, ${forms})`, env({ locale: 'ru' })), 'few');
    assert.equal(evaluate(`plural(5, ${forms})`, env({ locale: 'ru' })), 'many');
    assert.equal(evaluate(`plural(1.5, ${forms})`, env({ locale: 'fr' })), 'one');
    assert.equal(evaluate(`plural(1000000, ${forms})`, env({ locale: 'fr' })), 'many');
  });

  it('decides the plural category on the shortest decimal form', () => {
    // 1.0001 is shown as such, so it is not the integer 1 in English.
    assert.equal(evaluate("plural(1.0001, {one: 'one', other: 'other'})", env({})), 'other');
    assert.equal(evaluate("plural(1.00000000001, {one: 'one', other: 'other'})", env({})), 'other');
  });
});

describe('formatting stays bounded', () => {
  it('formats the largest and smallest numbers without exponent notation', () => {
    const big = evaluate('formatNumber(1.7976931348623157e308)', env({})) as string;
    assert.ok(!/e/i.test(big));
    assert.ok(big.length < 500);
    assert.equal(evaluate('formatNumber(5e-324, {digits: 6})', env({})), '0.000000');
    assert.ok(!/e/i.test(evaluate("formatNumber(1.7976931348623157e308, {style: 'percent'})", env({})) as string));
  });

  it('is metered like any function inside a macro', () => {
    const err = evalError(() => evaluate("range(100000).map(i, formatNumber(i, {style: 'currency', currency: 'EUR'}))", env({})));
    assert.equal(err.subcode, 'budget');
  });
});

describe('time zones', () => {
  it('knows zone names exactly as written', () => {
    assert.ok(isKnownZone('Europe/Paris'));
    assert.ok(isKnownZone('UTC'));
    assert.ok(isKnownZone('America/Argentina/Buenos_Aires'));
    assert.ok(!isKnownZone('europe/paris'));
    assert.ok(!isKnownZone('Europe/Pariss'));
    // Link names the host maps to another zone cannot have their case checked, so a wrongly cased one is refused.
    for (const z of ['us/eastern', 'us/pacific', 'etc/utc', 'Etc/utc', 'gmt', 'est5edt', 'europe/kiev', 'america/buenos_aires', 'cet', 'zulu', 'etc/gmt+5', 'asia/kolkata', 'utc']) {
      assert.ok(!isKnownZone(z), z);
    }
    // Current names spelled exactly as the database spells them are known.
    for (const z of ['Etc/UTC', 'Etc/GMT', 'GMT', 'Asia/Kolkata', 'Europe/Kyiv', 'America/Argentina/Buenos_Aires', 'Etc/GMT+5', 'Etc/GMT-14', 'Europe/Kiev']) {
      assert.ok(isKnownZone(z), z);
    }
    assert.ok(!isKnownZone('Etc/GMT+13'));
    assert.ok(!isKnownZone('Etc/GMT-15'));
    assert.ok(!isKnownZone('+01:00'));
    assert.ok(!isKnownZone(''));
    assert.ok(!isKnownZone('x'.repeat(10_000)));
  });

  it('converts across the change of offset in the southern hemisphere', () => {
    // Sydney moves from +11 to +10 at 03:00 local on 2021-04-04, so 02:30 occurs twice.
    assert.equal(evaluate("atTime('2021-04-04', '02:30', 'Australia/Sydney')", {}), '2021-04-03T15:30:00Z');
    // And from +10 to +11 at 02:00 local on 2021-10-03, so 02:30 does not occur.
    assert.equal(evaluate("atTime('2021-10-03', '02:30', 'Australia/Sydney')", {}), '2021-10-02T16:30:00Z');
  });

  it('formats a datetime in the local time of env.timezone', () => {
    const s = evaluate("formatDate('2021-03-28T01:30:00Z', 'time')", env({ timezone: 'Europe/Paris' })) as string;
    assert.match(s, /^0?3:30\s?AM$/u);
  });
});
