/**
 * The pattern dialect is a subset of ECMAScript regular expressions with the
 * `u` flag, and for the constructs generated here both define the same set
 * of strings. This test compares the matcher with the host's `RegExp` on
 * many generated patterns and inputs, so that a change to how patterns are
 * simplified or compiled cannot change what they match unnoticed.
 *
 * Left out on purpose, because the dialect refuses them or gives them a
 * meaning of its own: backreferences, lookaround, word boundaries, named
 * groups, flags, property classes, `\x`, `\0` and `\c` escapes, lazy and
 * repeated quantifiers, an unescaped `{` or `}`, empty classes, and class
 * escapes at the end of a range. Counts are kept small so that the host's
 * backtracking engine stays fast on the generated inputs.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { compilePattern, patternError } from '../src/index.ts';

/** A small, well mixed generator of 32-bit numbers (mulberry32). */
function generator(seed: number): (n: number) => number {
  let a = seed >>> 0;
  return (n: number): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) % n) as number;
  };
}

// Code points the patterns and the inputs are drawn from: letters, digits,
// white space of several kinds, line terminators, syntax characters, and code
// points outside the basic plane.
const ALPHABET = ['a', 'b', 'c', 'x', '0', '7', '_', ' ', '\t', '\n', '\r', '\u000b', ' ', ' ', '　', '﻿', '\u0085', 'é', '-', '.', '/', '^', '$', '[', ']', '(', ')', '{', '}', '|', '*', '+', '?', '\\', '\u{1F600}', '\u{1F610}'];
const SYNTAX = new Set(['^', '$', '\\', '.', '*', '+', '?', '(', ')', '[', ']', '{', '}', '|']);

function hex(cp: number, braces: boolean): string {
  const h = cp.toString(16).toUpperCase();
  return braces ? `\\u{${h}}` : `\\u${h.padStart(4, '0')}`;
}

/** A pattern character for a code point: itself, escaped if it is a syntax character, or a \u escape. */
function literal(cp: string, rand: (n: number) => number): string {
  const code = cp.codePointAt(0) as number;
  const r = rand(6);
  if (r === 0 && code <= 0xffff) return hex(code, false);
  if (r === 1) return hex(code, true);
  if (cp === '\t' && r === 2) return '\\t';
  if (cp === '\n' && r === 2) return '\\n';
  if (cp === '\r' && r === 2) return '\\r';
  if (cp === '\u000b' && r === 2) return '\\v';
  if (SYNTAX.has(cp) || cp === '/') return `\\${cp}`;
  return cp;
}

/** A character for use inside a class. */
function classChar(cp: string, rand: (n: number) => number): string {
  const code = cp.codePointAt(0) as number;
  const r = rand(5);
  if (r === 0 && code <= 0xffff) return hex(code, false);
  if (r === 1) return hex(code, true);
  if (cp === '\\' || cp === ']' || cp === '[' || cp === '-' || cp === '^') return `\\${cp}`;
  return cp;
}

const CLASS_ESCAPES = ['\\d', '\\D', '\\w', '\\W', '\\s', '\\S'];

function charClass(rand: (n: number) => number): string {
  let items = '';
  const count = 1 + rand(3);
  for (let k = 0; k < count; k++) {
    const r = rand(4);
    if (r === 0) items += CLASS_ESCAPES[rand(CLASS_ESCAPES.length)] as string;
    else if (r === 1) {
      const a = ALPHABET[rand(ALPHABET.length)] as string;
      const b = ALPHABET[rand(ALPHABET.length)] as string;
      const [lo, hi] = (a.codePointAt(0) as number) <= (b.codePointAt(0) as number) ? [a, b] : [b, a];
      items += `${classChar(lo, rand)}-${classChar(hi, rand)}`;
    } else items += classChar(ALPHABET[rand(ALPHABET.length)] as string, rand);
  }
  const dash = rand(6);
  if (dash === 0) items = `-${items}`;
  else if (dash === 1) items = `${items}-`;
  return `[${rand(3) === 0 ? '^' : ''}${items}]`;
}

function atom(rand: (n: number) => number, depth: number): string {
  const r = rand(depth > 3 ? 6 : 10);
  switch (r) {
    case 0:
    case 1:
    case 2:
      return literal(ALPHABET[rand(ALPHABET.length)] as string, rand);
    case 3:
      return '.';
    case 4:
      return CLASS_ESCAPES[rand(CLASS_ESCAPES.length)] as string;
    case 5:
      return charClass(rand);
    case 6:
    case 7:
      return `(${alternation(rand, depth + 1)})`;
    default:
      return `(?:${alternation(rand, depth + 1)})`;
  }
}

const QUANTIFIERS = ['*', '+', '?', '{0}', '{1}', '{2}', '{3}', '{0,}', '{1,}', '{2,}', '{0,0}', '{0,1}', '{0,2}', '{1,2}', '{2,3}', '{02}'];

function term(rand: (n: number) => number, depth: number): string {
  const r = rand(12);
  if (r === 0) return '^';
  if (r === 1) return '$';
  const a = atom(rand, depth);
  return rand(3) === 0 ? a + (QUANTIFIERS[rand(QUANTIFIERS.length)] as string) : a;
}

function sequence(rand: (n: number) => number, depth: number): string {
  // An empty sequence is an empty alternative.
  const count = rand(depth > 2 ? 3 : 4);
  let s = '';
  for (let k = 0; k < count; k++) s += term(rand, depth);
  return s;
}

function alternation(rand: (n: number) => number, depth: number): string {
  const count = 1 + (rand(3) === 0 ? 1 + rand(2) : 0);
  const alts: string[] = [];
  for (let k = 0; k < count; k++) alts.push(sequence(rand, depth));
  return alts.join('|');
}

function input(rand: (n: number) => number, pattern: string): string {
  // Draw mostly from the code points the pattern names, so that inputs match often enough to be telling.
  const own = [...new Set([...pattern].filter((c) => !SYNTAX.has(c)))];
  const length = rand(7);
  let s = '';
  for (let k = 0; k < length; k++) {
    s += own.length > 0 && rand(2) === 0 ? (own[rand(own.length)] as string) : (ALPHABET[rand(ALPHABET.length)] as string);
  }
  return s;
}

describe('patterns against the host regular expression engine', () => {
  it('match the same strings as RegExp with the u flag', () => {
    const differences: string[] = [];
    const seen = new Set<string>();
    let comparisons = 0;
    for (let seed = 1; seed <= 6000; seed++) {
      const rand = generator(seed * 7919);
      const pattern = alternation(rand, 0);
      if (seen.has(pattern) || pattern.length > 200) continue;
      seen.add(pattern);
      let re: RegExp;
      try {
        re = new RegExp(pattern, 'u');
      } catch {
        // The host refuses it; the dialect must refuse it too.
        assert.ok(patternError(pattern), `accepted a pattern the host refuses: ${JSON.stringify(pattern)}`);
        continue;
      }
      const err = patternError(pattern);
      assert.equal(err, undefined, `refused ${JSON.stringify(pattern)}: ${err?.message}`);
      const p = compilePattern(pattern);
      for (let k = 0; k < 30; k++) {
        const s = input(rand, pattern);
        comparisons++;
        if (re.test(s) !== p.test(s) && differences.length < 20) differences.push(`${JSON.stringify(pattern)} on ${JSON.stringify(s)}: host ${re.test(s)}`);
      }
    }
    assert.deepEqual(differences, []);
    assert.ok(seen.size >= 4000, `only ${seen.size} distinct patterns`);
    assert.ok(comparisons >= 100_000, `only ${comparisons} comparisons`);
  });
});

describe('testWithin on the same patterns', () => {
  it('agrees with test when the limit is generous, and counts the same work on every call', () => {
    let comparisons = 0;
    const seen = new Set<string>();
    for (let seed = 1; seed <= 1500; seed++) {
      const rand = generator(seed * 104729);
      const pattern = alternation(rand, 0);
      if (seen.has(pattern) || pattern.length > 200 || patternError(pattern)) continue;
      seen.add(pattern);
      const p = compilePattern(pattern);
      for (let k = 0; k < 20; k++) {
        const s = input(rand, pattern);
        const first = p.testWithin(s, 1e9);
        const again = p.testWithin(s, 1e9);
        assert.equal(first.matched, p.test(s), `${JSON.stringify(pattern)} on ${JSON.stringify(s)}`);
        assert.equal(again.work, first.work, `${JSON.stringify(pattern)} on ${JSON.stringify(s)}: work differs between calls`);
        assert.ok(first.work >= 1);
        // With the limit just below the work done, the answer is withheld.
        const short = p.testWithin(s, first.work - 1);
        assert.equal(short.matched, null);
        assert.ok(short.work <= first.work);
        assert.deepEqual(p.testWithin(s, first.work), first);
        comparisons++;
      }
    }
    assert.ok(comparisons >= 20_000, `only ${comparisons} comparisons`);
  });
});
