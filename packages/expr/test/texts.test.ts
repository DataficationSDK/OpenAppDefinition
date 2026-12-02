import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ExprEvalError,
  entryBlanks,
  evaluate,
  fillText,
  firstStrong,
  isRightToLeftCharacter,
  isTextProblem,
  parse,
  parseText,
  references,
} from '../src/index.ts';
import type { QuestionContext, TextAnswer, TextEntry, Texts } from '../src/index.ts';

const FSI = '\u2068';
const PDI = '\u2069';
const EN = { locale: 'en-US', direction: 'ltr' } as const;

function evalError(fn: () => unknown): ExprEvalError {
  try {
    fn();
  } catch (e) {
    if (e instanceof ExprEvalError) return e;
    throw e;
  }
  throw new Error('expected ExprEvalError');
}

function provider(table: Record<string, TextAnswer>): Texts & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    entry(key: string) {
      asked.push(key);
      return Object.hasOwn(table, key) ? (table[key] as TextAnswer) : null;
    },
  };
}

describe('parseText', () => {
  it('gives the pieces and the blanks', () => {
    const r = parseText('Hi {name}, {{x}} {count} and {name}}}');
    assert.ok(!isTextProblem(r));
    assert.deepEqual(r.pieces, ['Hi ', { blank: 'name' }, ', {x} ', { blank: 'count' }, ' and ', { blank: 'name' }, '}']);
    assert.deepEqual([...r.blanks], ['name', 'count']);
  });

  it('reads the empty text and a text without blanks', () => {
    const empty = parseText('');
    assert.ok(!isTextProblem(empty));
    assert.deepEqual(empty.pieces, []);
    assert.equal(empty.blanks.size, 0);
    const plain = parseText('Trip planner');
    assert.ok(!isTextProblem(plain));
    assert.deepEqual(plain.pieces, ['Trip planner']);
  });

  it('reports a lone brace with its offset', () => {
    for (const [text, at] of [
      ['a { b', 2],
      ['a } b', 2],
      ['{', 0],
      ['{name', 0],
      ['{1x}', 0],
      ['{ name}', 0],
      ['{}', 0],
      ['{nämé}', 0],
      ['{name}}', 6],
    ] as const) {
      const r = parseText(text);
      assert.ok(isTextProblem(r), text);
      assert.equal(r.at, at, text);
    }
  });
});

describe('entryBlanks', () => {
  it('gives the blanks of a text', () => {
    assert.deepEqual(entryBlanks('Welcome back, {name}'), { blanks: ['name'], by: null });
  });

  it('gives the blanks of every form together, and by', () => {
    const entry = { by: 'count', forms: { one: 'one {thing}', other: '{count} {thing}s, {extra}' } };
    assert.deepEqual(entryBlanks(entry), { blanks: ['thing', 'count', 'extra'], by: 'count' });
  });

  it('accepts every valid kind of form key', () => {
    const forms = { zero: '', one: '', two: '', few: '', many: '', other: '', '=0': '', '=-1': '', '=1.5': '', '=12': '', open: '', true: '' };
    assert.deepEqual(entryBlanks({ by: 'n', forms }), { blanks: [], by: 'n' });
  });

  it('reports a malformed entry, naming the form', () => {
    const cases: [unknown, string | undefined][] = [
      [{ by: 'n', forms: { one: 'x' } }, undefined],
      [{ by: 'n', forms: { '': 'x', other: 'y' } }, ''],
      [{ by: 'n', forms: { '=': 'x', other: 'y' } }, '='],
      [{ by: 'n', forms: { '=1.0': 'x', other: 'y' } }, '=1.0'],
      [{ by: 'n', forms: { '=01': 'x', other: 'y' } }, '=01'],
      [{ by: 'n', forms: { '=+1': 'x', other: 'y' } }, '=+1'],
      [{ by: 'n', forms: { '=abc': 'x', other: 'y' } }, '=abc'],
      [{ by: 'n', forms: { '=-0': 'x', other: 'y' } }, '=-0'],
      [{ by: 'n', forms: { '=Infinity': 'x', other: 'y' } }, '=Infinity'],
      [{ by: 'n', forms: { other: 'a { b' } }, 'other'],
      [{ by: 'n', forms: { other: 1 } }, 'other'],
      [{ by: '1n', forms: { other: 'x' } }, undefined],
      [{ by: 'n', forms: { other: 'x' }, note: 'x' }, undefined],
      [{ by: 'n' }, undefined],
      [{ by: 'n', forms: ['x'] }, undefined],
      [12, undefined],
      [null, undefined],
      [['x'], undefined],
    ];
    for (const [entry, form] of cases) {
      const r = entryBlanks(entry);
      assert.ok(isTextProblem(r), JSON.stringify(entry));
      assert.equal(r.form, form, JSON.stringify(entry));
    }
  });
});

describe('fillText', () => {
  const nights: TextEntry = { by: 'count', forms: { one: '{count} night', other: '{count} nights' } };

  it('fills a text and chooses a form', () => {
    assert.equal(fillText('Welcome back, {name}', { name: 'Ana' }, EN), 'Welcome back, Ana');
    assert.equal(fillText(nights, { count: 1 }, EN), '1 night');
    assert.equal(fillText(nights, { count: 1250 }, EN), '1,250 nights');
  });

  it('writes a number in the locale it is given', () => {
    assert.equal(fillText(nights, { count: 1250.5 }, { locale: 'de-DE', direction: 'ltr' }), '1.250,5 nights');
  });

  it('takes the plural category exactly as plural() does', () => {
    const forms = { one: 'one', few: 'few', many: 'many', other: 'other' };
    for (const locale of ['pl-PL', 'ru', 'en-US', 'ar-EG', 'not a tag!', 'zz-ZZ']) {
      for (const n of [0, 1, 2, 5, 11, 22, 1.5, 101]) {
        const viaPlural = evaluate(`plural(${n}, {one: 'one', few: 'few', many: 'many', other: 'other'})`, { env: { locale } });
        assert.equal(fillText({ by: 'n', forms }, { n }, { locale, direction: 'ltr' }), viaPlural, `${locale} ${n}`);
      }
    }
  });

  it('never reads an inserted value again for blanks', () => {
    assert.equal(fillText('{a} {b}', { a: '{b}', b: '}}' }, EN), '{b} }}');
  });

  it('isolates by the direction of the text', () => {
    assert.equal(fillText('x {a}', { a: 'abc' }, EN), 'x abc');
    assert.equal(fillText('x {a}', { a: 'אב' }, EN), `x ${FSI}אב${PDI}`);
    assert.equal(fillText('x {a}', { a: 'abc' }, { locale: 'en-US', direction: 'rtl' }), `x ${FSI}abc${PDI}`);
    assert.equal(fillText('x {a}', { a: '' }, { locale: 'en-US', direction: 'rtl' }), 'x ');
    assert.equal(fillText('x {a}', { a: null }, { locale: 'en-US', direction: 'rtl' }), 'x ');
  });

  it('fails with missing, type and range', () => {
    assert.equal(evalError(() => fillText('{a}', {}, EN)).subcode, 'missing');
    assert.equal(evalError(() => fillText(nights, {}, EN)).subcode, 'missing');
    assert.equal(evalError(() => fillText('{a}', { a: true }, EN)).subcode, 'type');
    assert.equal(evalError(() => fillText('{a}', { a: [1] }, EN)).subcode, 'type');
    assert.equal(evalError(() => fillText('{a}', { a: Number.NaN }, EN)).subcode, 'type');
    assert.equal(evalError(() => fillText('{a}', { a: undefined }, EN)).subcode, 'missing');
    assert.equal(evalError(() => fillText(nights, { count: Number.POSITIVE_INFINITY }, EN)).subcode, 'type');
    assert.equal(evalError(() => fillText(nights, { count: {} }, EN)).subcode, 'type');
    assert.equal(evalError(() => fillText('a { b', {}, EN)).subcode, 'range');
    assert.equal(evalError(() => fillText({ by: 'n', forms: { '=1.0': 'x', other: 'y' } }, { n: 1 }, EN)).subcode, 'range');
  });

  it('reads only own members of the values and of the forms', () => {
    assert.equal(evalError(() => fillText('{toString}', {}, EN)).subcode, 'missing');
    assert.equal(fillText({ by: 's', forms: { constructor: 'c', other: 'o' } }, { s: 'constructor' }, EN), 'c');
    assert.equal(fillText({ by: 's', forms: { other: 'o' } }, { s: 'constructor' }, EN), 'o');
  });

  it('fails with budget for a result over the length limit', () => {
    const long = 'a'.repeat(600_000);
    assert.equal(evalError(() => fillText('{a}{a}', { a: long }, EN)).subcode, 'budget');
  });
});

describe('t', () => {
  const table: Record<string, TextAnswer> = {
    nights: { entry: { by: 'count', forms: { one: '{count} night', other: '{count} nights' } }, language: 'de', locale: 'de-DE', direction: 'ltr' },
  };

  it("writes a number in the provider's locale, not in env.locale", () => {
    const out = evaluate("t('nights', {count: 1250.5})", { env: { locale: 'en-US', language: 'en' } }, { texts: provider(table) });
    assert.equal(out, '1.250,5 nights');
  });

  it('asks the provider for the key once per call', () => {
    const p = provider(table);
    evaluate("[t('nights', {count: 1}), t('nights', {count: 2})]", {}, { texts: p });
    assert.deepEqual(p.asked, ['nights', 'nights']);
  });

  it("fails with effect when the provider's answer is not an entry with a locale and a direction", () => {
    for (const answer of [{}, 'text', { entry: 'x', locale: 'en-US' }, { entry: 'x', locale: 1, direction: 'ltr' }, { entry: 'x', locale: 'en-US', direction: 'auto' }]) {
      const texts = { entry: () => answer as unknown as TextAnswer };
      assert.equal(evalError(() => evaluate("t('k')", {}, { texts })).subcode, 'effect', JSON.stringify(answer));
    }
  });

  it('gives the position of the call to its errors', () => {
    const e = evalError(() => evaluate("1 + t('nights')", {}, { texts: provider(table) }));
    assert.equal(e.subcode, 'missing');
    assert.equal(e.pos, 4);
  });

  it('works inside a guard that can() evaluates', () => {
    const texts = provider({ label: { entry: 'Go', language: 'en', locale: 'en-US', direction: 'ltr' } });
    const questions = {
      can: (_r: unknown, ctx: QuestionContext) => ctx.test("t('label') == 'Go'", {}),
      canSend: () => false,
    };
    assert.equal(evaluate("can('x')", {}, { questions, texts }), true);
  });

  it('leaves a variable or member named t alone', () => {
    const scope = { state: { tasks: [{ done: true }, { done: false }] }, item: { t: 'tea' } };
    assert.equal(evaluate('state.tasks.count(t, t.done)', scope), 1);
    assert.deepEqual(evaluate('state.tasks.map(t, !t.done)', scope), [false, true]);
    assert.equal(evaluate('item.t', scope), 'tea');
    assert.deepEqual(references(parse('state.tasks.count(t, t.done)')), [['state', 'tasks']]);
  });
});

describe('isRightToLeftCharacter and firstStrong', () => {
  it('knows the right-to-left ranges at their edges', () => {
    const inside = [0x0590, 0x05d0, 0x0663, 0x08ff, 0xfb1d, 0xfdff, 0xfe70, 0xfefc, 0x10800, 0x10fff, 0x1e800, 0x1efff];
    const outside = [0x058f, 0x0900, 0xfb1c, 0xfe00, 0xfe6f, 0xfefd, 0x107ff, 0x11000, 0x1e7ff, 0x1f000, 0x41, 0x200f];
    for (const c of inside) assert.equal(isRightToLeftCharacter(c), true, c.toString(16));
    for (const c of outside) assert.equal(isRightToLeftCharacter(c), false, c.toString(16));
  });

  it('finds the first strong character, passing over isolates', () => {
    const rows: [string, 'ltr' | 'rtl' | null][] = [
      ['hello', 'ltr'],
      ['دانة', 'rtl'],
      ['123 د', 'rtl'],
      ['123', null],
      ['', null],
      ['\u2068دانة\u2069, welcome back', 'ltr'],
      ['\u200f555 123', 'rtl'],
      ['\u200eد', 'ltr'],
      ['\u061c12', 'rtl'],
      ['\u2068abc', null],
      ['\u2069د', 'rtl'],
      ['\u2067a\u2068b\u2069c\u2069 א', 'rtl'],
      ['١٢ abc', 'ltr'],
      ['\u2066x\u2069\u2067y\u2069', null],
      ['💡 a', 'ltr'],
    ];
    for (const [text, want] of rows) assert.equal(firstStrong(text), want, JSON.stringify(text));
  });

  it('gives a t result the direction of its own words', () => {
    const texts = provider({ welcome: { entry: 'Welcome back, {name}', language: 'en', locale: 'en-US', direction: 'ltr' } });
    const out = evaluate("t('welcome', {name: 'דנה'})", {}, { texts }) as string;
    assert.equal(firstStrong(out), 'ltr');
    const rtl = provider({ welcome: { entry: '{name} שלום', language: 'he', locale: 'he-IL', direction: 'rtl' } });
    const out2 = evaluate("t('welcome', {name: 'Ana'})", {}, { texts: rtl }) as string;
    assert.equal(firstStrong(out2), 'rtl');
  });
});
