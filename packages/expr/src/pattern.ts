/**
 * The restricted pattern dialect used by `matches` and by a type's `pattern`.
 *
 * A pattern is parsed into a small tree, checked against the limits of the
 * dialect, and compiled into a nondeterministic automaton without captures.
 * Matching simulates every thread of the automaton at once (one pass over the
 * input, each state visited at most once per input position), so the time is
 * bounded by the size of the automaton times the length of the input. The
 * automaton has a number of states proportional to the pattern's weight, and
 * there is no backtracking.
 */
import { ExprSyntaxError } from './errors.ts';

/** Longest accepted pattern, in code points. */
export const MAX_PATTERN_LENGTH = 1000;
/** Greatest accepted pattern weight. */
export const MAX_PATTERN_WEIGHT = 10000;
/** Greatest count in a quantifier such as `{m,n}`. */
export const MAX_QUANTIFIER_COUNT = 1000;

/** A compiled pattern: compile once, test many strings. */
export interface Pattern {
  /** The pattern text. */
  readonly source: string;
  /** The weight of the pattern, which bounds the work of matching it. */
  readonly weight: number;
  /** The number of states of the compiled automaton, at most a small constant times the weight. */
  readonly states: number;
  /** True when the pattern matches some part of `input`. */
  test(input: string): boolean;
  /**
   * Matches as `test` does, counting the work done, and stops once the work
   * passes `limit`. The unit is one automaton state visited at one input
   * position (a state tested against a code point, or visited while
   * following transitions without reading input), plus 1 per call and per
   * position; the closures from the start count their states on every call.
   * The count is the same on every call for the same pattern and input.
   * `matched` is `null` exactly when `work` is more than `limit`, and the
   * matcher stops after the first input position that takes it there, so
   * `work` is then at most `limit + 4 * states + 1`; otherwise `matched` is
   * what `test(input)` returns.
   * Throws `TypeError` when `limit` is not a finite number of at least 0.
   */
  testWithin(input: string, limit: number): { matched: boolean | null; work: number };
}

// Pattern tree. A code point set is a sorted list of disjoint, non-adjacent
// inclusive ranges `[lo0, hi0, lo1, hi1, ...]`.
// Every node records its weight `w`, and `n`: whether it matches the empty
// string at every position. An anchor matches the empty string only at the
// start or the end, so its `n` is false; a part that holds an anchor matches
// the empty string everywhere only if it can also do without the anchor.
type PNode =
  | { t: 'empty'; w: number; n: true }
  | { t: 'set'; ranges: number[]; w: number; n: false }
  | { t: 'bol'; w: number; n: false }
  | { t: 'eol'; w: number; n: false }
  | { t: 'cat'; items: PNode[]; w: number; n: boolean }
  | { t: 'alt'; items: PNode[]; w: number; n: boolean }
  | { t: 'rep'; item: PNode; min: number; max: number; w: number; n: boolean };

const MAX_CP = 0x10ffff;
/** Weights saturate just above the limit, so arithmetic on them stays exact and finite. */
const WEIGHT_CAP = MAX_PATTERN_WEIGHT + 1;

const EMPTY: PNode = { t: 'empty', w: 0, n: true };

function sat(n: number): number {
  return n > WEIGHT_CAP ? WEIGHT_CAP : n;
}

// Code point sets

function normalize(pairs: number[]): number[] {
  const items: [number, number][] = [];
  for (let i = 0; i < pairs.length; i += 2) items.push([pairs[i] as number, pairs[i + 1] as number]);
  items.sort((a, b) => a[0] - b[0]);
  const out: number[] = [];
  for (const [lo, hi] of items) {
    const n = out.length;
    if (n > 0 && lo <= (out[n - 1] as number) + 1) {
      if (hi > (out[n - 1] as number)) out[n - 1] = hi;
    } else {
      out.push(lo, hi);
    }
  }
  return out;
}

function complement(ranges: number[]): number[] {
  const out: number[] = [];
  let next = 0;
  for (let i = 0; i < ranges.length; i += 2) {
    const lo = ranges[i] as number;
    const hi = ranges[i + 1] as number;
    if (lo > next) out.push(next, lo - 1);
    next = hi + 1;
  }
  if (next <= MAX_CP) out.push(next, MAX_CP);
  return out;
}

function inSet(ranges: number[], cp: number): boolean {
  let lo = 0;
  let hi = ranges.length / 2 - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (cp < (ranges[2 * mid] as number)) hi = mid - 1;
    else if (cp > (ranges[2 * mid + 1] as number)) lo = mid + 1;
    else return true;
  }
  return false;
}

const DIGITS = [0x30, 0x39];
const WORD = normalize([0x30, 0x39, 0x41, 0x5a, 0x5f, 0x5f, 0x61, 0x7a]);
const SPACE = normalize([
  0x09, 0x0d, 0x20, 0x20, 0xa0, 0xa0, 0x1680, 0x1680, 0x2000, 0x200a, 0x2028, 0x2029, 0x202f, 0x202f, 0x205f, 0x205f,
  0x3000, 0x3000, 0xfeff, 0xfeff,
]);
const DOT = complement(normalize([0x0a, 0x0a, 0x0d, 0x0d, 0x2028, 0x2029]));

function classEscapeSet(c: string): number[] | undefined {
  switch (c) {
    case 'd':
      return DIGITS;
    case 'D':
      return complement(DIGITS);
    case 'w':
      return WORD;
    case 'W':
      return complement(WORD);
    case 's':
      return SPACE;
    case 'S':
      return complement(SPACE);
    default:
      return undefined;
  }
}

const SYNTAX_CHARS = new Set(['^', '$', '\\', '.', '*', '+', '?', '(', ')', '[', ']', '{', '}', '|']);
const CONTROL_ESCAPES: Readonly<Record<string, number>> = { t: 0x09, n: 0x0a, v: 0x0b, f: 0x0c, r: 0x0d };

function isHexDigit(c: string | undefined): boolean {
  return c !== undefined && ((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'));
}

// Parsing

// Normalizing constructors. The tree they build has the weight of the
// pattern as written, but its structure is the simplest equivalent one:
// nested sequences and alternations are flattened, parts that match only the
// empty string are dropped, an empty alternative becomes an optional, and
// stacked '*', '+' and '?' collapse into one. In the resulting tree every
// repetition either multiplies the number of copies of its item (a count of
// at least 2) or sits directly above a code point set, an anchor, or a
// sequence or alternation of at least two parts, so the automaton built from
// it has at most a small constant times the weight states.

function withWeight(node: PNode, w: number): PNode {
  return node.w === w ? node : ({ ...node, w } as PNode);
}

function emptyOf(w: number): PNode {
  return w === 0 ? EMPTY : { t: 'empty', w, n: true };
}

function mkCat(items: PNode[], w: number): PNode {
  const flat: PNode[] = [];
  for (const it of items) {
    if (it.t === 'empty') continue;
    if (it.t === 'cat') flat.push(...it.items);
    else flat.push(it);
  }
  if (flat.length === 0) return emptyOf(w);
  if (flat.length === 1) return withWeight(flat[0] as PNode, w);
  return { t: 'cat', items: flat, w, n: flat.every((x) => x.n) };
}

function mkAlt(alts: PNode[], w: number): PNode {
  const flat: PNode[] = [];
  let hasEmpty = false;
  for (const a of alts) {
    if (a.t === 'empty') hasEmpty = true;
    else if (a.t === 'alt') flat.push(...a.items);
    else flat.push(a);
  }
  if (flat.length === 0) return emptyOf(w);
  const core: PNode = flat.length === 1 ? (flat[0] as PNode) : { t: 'alt', items: flat, w, n: flat.some((x) => x.n) };
  // An empty alternative makes the rest optional, unless the rest already
  // matches the empty string at every position.
  if (hasEmpty && !core.n) return mkRep(core, 0, 1, w);
  return withWeight(core, w);
}

/** Whether a repetition is one of '?', '*' or '+'. */
function isSimple(min: number, max: number): boolean {
  return (min === 0 && max === 1) || (min <= 1 && max === Infinity);
}

function mkRep(item: PNode, min: number, max: number, w: number): PNode {
  if (max === 0 || item.t === 'empty') return emptyOf(w);
  if (min === 1 && max === 1) return withWeight(item, w);
  if (item.t === 'rep' && isSimple(min, max) && isSimple(item.min, item.max)) {
    // (x?)*, (x*)+, (x+)?, (x?)? and the like: one repetition of x says the same.
    const cmin = min === 0 || item.min === 0 ? 0 : 1;
    const cmax = max === Infinity || item.max === Infinity ? Infinity : 1;
    return mkRep(item.item, cmin, cmax, w);
  }
  return { t: 'rep', item, min, max, w, n: min === 0 || item.n };
}

class PatternParser {
  private readonly cps: string[];
  private readonly offsets: number[];
  private i = 0;

  constructor(source: string) {
    this.cps = [];
    this.offsets = [];
    let off = 0;
    for (const c of source) {
      this.cps.push(c);
      this.offsets.push(off);
      off += c.length;
    }
    this.offsets.push(off);
  }

  private fail(message: string, at = this.i): never {
    throw new ExprSyntaxError(`invalid pattern: ${message}`, this.offsets[Math.min(at, this.offsets.length - 1)] ?? 0);
  }

  private peek(k = 0): string | undefined {
    return this.cps[this.i + k];
  }

  parse(): PNode {
    const node = this.alternation();
    if (this.i < this.cps.length) this.fail("unmatched ')'");
    return node;
  }

  private alternation(): PNode {
    const alts: PNode[] = [this.sequence()];
    while (this.peek() === '|') {
      this.i++;
      alts.push(this.sequence());
    }
    if (alts.length === 1) return alts[0] as PNode;
    let w = 0;
    for (const a of alts) w = sat(w + a.w);
    return mkAlt(alts, w);
  }

  private sequence(): PNode {
    const items: PNode[] = [];
    let w = 0;
    for (;;) {
      const c = this.peek();
      if (c === undefined || c === '|' || c === ')') break;
      const term = this.term();
      w = sat(w + term.w);
      items.push(term);
    }
    return mkCat(items, w);
  }

  private isQuantifierStart(): boolean {
    const c = this.peek();
    return c === '*' || c === '+' || c === '?' || c === '{';
  }

  private term(): PNode {
    const c = this.peek();
    if (c === '^' || c === '$') {
      this.i++;
      if (this.isQuantifierStart()) this.fail(`a quantifier cannot follow '${c}'`);
      return c === '^' ? { t: 'bol', w: 1, n: false } : { t: 'eol', w: 1, n: false };
    }
    const atom = this.atom();
    if (!this.isQuantifierStart()) return atom;
    const { min, max, range } = this.quantifier();
    if (this.isQuantifierStart()) this.fail('a quantifier cannot follow another quantifier (lazy and repeated quantifiers are not supported)');
    // a*, a+, a? and a{m} and a{m,} weigh max(m, 1) times a; a{m,n} weighs n times a.
    const factor = range ? max : Math.max(min, 1);
    return mkRep(atom, min, max, sat(factor * atom.w));
  }

  /** Parses `*`, `+`, `?`, `{m}`, `{m,}` or `{m,n}` at the current position. */
  private quantifier(): { min: number; max: number; range?: boolean } {
    const c = this.peek();
    this.i++;
    if (c === '*') return { min: 0, max: Infinity };
    if (c === '+') return { min: 1, max: Infinity };
    if (c === '?') return { min: 0, max: 1 };
    const open = this.i - 1;
    const min = this.count(open);
    if (this.peek() === '}') {
      this.i++;
      return { min, max: min };
    }
    if (this.peek() !== ',') this.fail("a '{' must start a quantifier such as {2}, {2,} or {2,5}; write \\{ for the character", open);
    this.i++;
    if (this.peek() === '}') {
      this.i++;
      return { min, max: Infinity };
    }
    const max = this.count(open);
    if (this.peek() !== '}') this.fail("a '{' must start a quantifier such as {2}, {2,} or {2,5}; write \\{ for the character", open);
    this.i++;
    if (min > max) this.fail(`in {${min},${max}} the first count is greater than the second`, open);
    return { min, max, range: true };
  }

  private count(open: number): number {
    const start = this.i;
    while (this.peek() !== undefined && (this.peek() as string) >= '0' && (this.peek() as string) <= '9') this.i++;
    if (this.i === start) this.fail("a '{' must start a quantifier such as {2}, {2,} or {2,5}; write \\{ for the character", open);
    const digits = this.cps.slice(start, this.i).join('').replace(/^0+(?=.)/, '');
    if (digits.length > 4 || Number(digits) > MAX_QUANTIFIER_COUNT) {
      this.fail(`a quantifier count must be at most ${MAX_QUANTIFIER_COUNT}`, start);
    }
    return Number(digits);
  }

  private atom(): PNode {
    const c = this.peek() as string;
    switch (c) {
      case '(': {
        const open = this.i;
        this.i++;
        if (this.peek() === '?') {
          if (this.peek(1) !== ':') this.fail("only non-capturing groups '(?:' may start with '(?' (no lookaround, named groups or flags)", open);
          this.i += 2;
        }
        const inner = this.alternation();
        if (this.peek() !== ')') this.fail("unterminated group: missing ')'", open);
        this.i++;
        return inner;
      }
      case '[':
        return this.charClass();
      case '.':
        this.i++;
        return { t: 'set', ranges: DOT, w: 1, n: false };
      case '\\':
        return this.escape();
      case '*':
      case '+':
      case '?':
      case '{':
        return this.fail(`nothing to repeat before '${c}'`);
      default:
        if (SYNTAX_CHARS.has(c)) this.fail(`'${c}' must be escaped as \\${c}`);
        this.i++;
        return single(c.codePointAt(0) as number);
    }
  }

  /** `\u` escapes, at `this.i` pointing at the `u`. Returns the code point. */
  private unicodeEscape(backslash: number): number {
    this.i++;
    let hex = '';
    if (this.peek() === '{') {
      this.i++;
      while (isHexDigit(this.peek())) {
        hex += this.peek();
        this.i++;
        if (hex.length > 6) this.fail('\\u{...} takes one to six hexadecimal digits', backslash);
      }
      if (hex.length === 0 || this.peek() !== '}') this.fail('\\u{...} takes one to six hexadecimal digits', backslash);
      this.i++;
    } else {
      for (let k = 0; k < 4; k++) {
        if (!isHexDigit(this.peek())) this.fail('\\u takes exactly four hexadecimal digits, or one to six in braces', backslash);
        hex += this.peek();
        this.i++;
      }
    }
    const cp = parseInt(hex, 16);
    if (cp > MAX_CP) this.fail(`\\u{${hex}} is above U+10FFFF`, backslash);
    if (cp >= 0xd800 && cp <= 0xdfff) this.fail(`\\u escapes cannot name a surrogate (U+${hex.toUpperCase()})`, backslash);
    return cp;
  }

  /** A character escape shared by both contexts: control escapes, `\u`, and escaped syntax characters. */
  private charEscape(backslash: number, inClass: boolean): number | undefined {
    const c = this.peek();
    if (c === undefined) this.fail('the pattern ends with a lone backslash', backslash);
    const control = CONTROL_ESCAPES[c];
    if (control !== undefined && Object.prototype.hasOwnProperty.call(CONTROL_ESCAPES, c)) {
      this.i++;
      return control;
    }
    if (c === 'u') return this.unicodeEscape(backslash);
    if (SYNTAX_CHARS.has(c) || c === '/' || (inClass && c === '-')) {
      this.i++;
      return c.codePointAt(0) as number;
    }
    return undefined;
  }

  private escape(): PNode {
    const backslash = this.i;
    this.i++;
    const c = this.peek();
    const set = c === undefined ? undefined : classEscapeSet(c);
    if (set) {
      this.i++;
      return { t: 'set', ranges: set, w: 1, n: false };
    }
    const cp = this.charEscape(backslash, false);
    if (cp === undefined) this.fail(`\\${c ?? ''} is not supported (no backreferences, word boundaries, property classes or other escapes)`, backslash);
    return single(cp);
  }

  private charClass(): PNode {
    const open = this.i;
    this.i++;
    let negate = false;
    if (this.peek() === '^') {
      negate = true;
      this.i++;
    }
    const pairs: number[] = [];
    let first = true;
    for (;;) {
      const c = this.peek();
      if (c === undefined) this.fail("unterminated class: missing ']'", open);
      if (c === ']') {
        if (first) this.fail('a class must have at least one item', open);
        this.i++;
        break;
      }
      if (c === '-') {
        if (!first && this.peek(1) !== ']') this.fail("a '-' in a class must be first, last, or between the two ends of a range");
        this.i++;
        pairs.push(0x2d, 0x2d);
        first = false;
        continue;
      }
      if (c === '\\') {
        const escapeSet = classEscapeSet(this.peek(1) ?? '');
        if (escapeSet) {
          this.i += 2;
          for (const r of escapeSet) pairs.push(r);
          if (this.peek() === '-' && this.peek(1) !== ']') this.fail('a class escape such as \\d cannot be the end of a range');
          first = false;
          continue;
        }
      }
      const lo = this.classChar();
      if (this.peek() === '-' && this.peek(1) !== ']' && this.peek(1) !== undefined) {
        this.i++;
        if (this.peek() === '\\' && classEscapeSet(this.peek(1) ?? '')) this.fail('a class escape such as \\d cannot be the end of a range');
        if (this.peek() === '-') this.fail("a '-' in a class must be first, last, or between the two ends of a range");
        const hi = this.classChar();
        if (lo > hi) this.fail('a range in a class must not go from a greater code point to a smaller one');
        pairs.push(lo, hi);
      } else {
        pairs.push(lo, lo);
      }
      first = false;
    }
    const set = normalize(pairs);
    return { t: 'set', ranges: negate ? complement(set) : set, w: 1, n: false };
  }

  private classChar(): number {
    const c = this.peek();
    if (c === undefined) return this.fail("unterminated class: missing ']'");
    if (c === '[') this.fail("'[' inside a class must be escaped as \\[");
    if (c === ']') this.fail("a range in a class needs an end before ']'");
    if (c === '\\') {
      const backslash = this.i;
      this.i++;
      const cp = this.charEscape(backslash, true);
      if (cp === undefined) this.fail(`\\${this.peek() ?? ''} is not supported in a class`, backslash);
      return cp;
    }
    this.i++;
    return c.codePointAt(0) as number;
  }
}

function single(cp: number): PNode {
  return { t: 'set', ranges: [cp, cp], w: 1, n: false };
}

// Automaton

const S_SET = 0;
const S_SPLIT = 1;
const S_BOL = 2;
const S_EOL = 3;
const S_MATCH = 4;
/** The exit of a block of states that is compiled before its target is known. */
const EXIT = -2;

/** The number of states `node` compiles to. */
function stateCount(node: PNode): number {
  switch (node.t) {
    case 'empty':
      return 0;
    case 'set':
    case 'bol':
    case 'eol':
      return 1;
    case 'cat': {
      let n = 0;
      for (const it of node.items) n += stateCount(it);
      return n;
    }
    case 'alt': {
      let n = node.items.length - 1;
      for (const it of node.items) n += stateCount(it);
      return n;
    }
    case 'rep': {
      const item = stateCount(node.item);
      if (node.max === Infinity) return item * Math.max(node.min, 1) + 1;
      return item * node.max + (node.max - node.min);
    }
  }
}

/**
 * The automaton in two typed arrays sized before it is built: the kind of
 * each state in `type`, and three numbers per state in `data`. For every
 * state `data[3s]` is the next state. For a choice `data[3s + 1]` is the
 * other next state. For a code point set with one range, `data[3s + 1]` and
 * `data[3s + 2]` are its bounds; with several ranges, `data[3s + 1]` is
 * `-1 - k`, with `k` the index of its ranges in `sets`.
 */
class Automaton {
  readonly type: Uint8Array;
  readonly data: Int32Array;
  readonly sets: number[][] = [];
  /** For each set in `sets`, which code points below 128 it holds, for a quick test. */
  readonly ascii: Uint8Array[] = [];
  private readonly setIndex = new Map<number[], number>();
  n = 0;

  constructor(size: number) {
    this.type = new Uint8Array(size);
    this.data = new Int32Array(3 * size);
  }

  add(type: number, out: number, other = -1): number {
    const s = this.n++;
    this.type[s] = type;
    this.data[3 * s] = out;
    this.data[3 * s + 1] = other;
    return s;
  }

  private addSet(ranges: number[], next: number): number {
    const s = this.add(S_SET, next);
    if (ranges.length === 2) {
      this.data[3 * s + 1] = ranges[0] as number;
      this.data[3 * s + 2] = ranges[1] as number;
    } else {
      let k = this.setIndex.get(ranges);
      if (k === undefined) {
        k = this.sets.length;
        this.sets.push(ranges);
        const bits = new Uint8Array(128);
        for (let cp = 0; cp < 128; cp++) if (inSet(ranges, cp)) bits[cp] = 1;
        this.ascii.push(bits);
        this.setIndex.set(ranges, k);
      }
      this.data[3 * s + 1] = -1 - k;
    }
    return s;
  }

  /** Compiles `node` so that it continues to state `next`; returns the entry state. */
  compile(node: PNode, next: number): number {
    switch (node.t) {
      case 'empty':
        return next;
      case 'set':
        return this.addSet(node.ranges, next);
      case 'bol':
        return this.add(S_BOL, next);
      case 'eol':
        return this.add(S_EOL, next);
      case 'cat': {
        let cur = next;
        for (let k = node.items.length - 1; k >= 0; k--) cur = this.compile(node.items[k] as PNode, cur);
        return cur;
      }
      case 'alt': {
        let cur = this.compile(node.items[node.items.length - 1] as PNode, next);
        for (let k = node.items.length - 2; k >= 0; k--) cur = this.add(S_SPLIT, this.compile(node.items[k] as PNode, next), cur);
        return cur;
      }
      case 'rep': {
        // The item is compiled once, as a block of states whose exit is not
        // yet known; every further copy is that block copied and relocated.
        const from = this.n;
        const entry = this.compile(node.item, EXIT);
        const to = this.n;
        let used = false;
        const copy = (target: number): number => {
          if (used) return this.copyBlock(from, to, entry, target);
          used = true;
          this.retarget(from, to, target);
          return entry;
        };
        let cur: number;
        let plain: number;
        if (node.max === Infinity) {
          // One copy of the item inside the loop: it returns to a choice
          // between going round again and leaving.
          const loop = this.add(S_SPLIT, -1, next);
          const body = copy(loop);
          this.data[3 * loop] = body;
          // a* enters at the choice; a{m,} with m >= 1 enters at the copy.
          cur = node.min === 0 ? loop : body;
          plain = Math.max(0, node.min - 1);
        } else {
          cur = next;
          for (let k = 0; k < node.max - node.min; k++) cur = this.add(S_SPLIT, copy(cur), next);
          plain = node.min;
        }
        for (let k = 0; k < plain; k++) cur = copy(cur);
        return cur;
      }
    }
  }

  /** Points the exits of the block of states `from` to `to` at `target`. */
  private retarget(from: number, to: number, target: number): void {
    const { type, data } = this;
    for (let s = from; s < to; s++) {
      if (data[3 * s] === EXIT) data[3 * s] = target;
      if (type[s] === S_SPLIT && data[3 * s + 1] === EXIT) data[3 * s + 1] = target;
    }
  }

  /**
   * Appends a copy of the block of states `from` to `to`, whose transitions
   * stay inside the block or leave it by its one exit, with the exit pointed
   * at `target`. Returns the copy of the block's entry `entry`.
   */
  private copyBlock(from: number, to: number, entry: number, target: number): number {
    const at = this.n;
    const delta = at - from;
    const { type, data } = this;
    type.copyWithin(at, from, to);
    data.copyWithin(3 * at, 3 * from, 3 * to);
    for (let s = at; s < at + (to - from); s++) {
      const o = data[3 * s] as number;
      data[3 * s] = o >= from && o < to ? o + delta : target;
      if (type[s] === S_SPLIT) {
        const o2 = data[3 * s + 1] as number;
        data[3 * s + 1] = o2 >= from && o2 < to ? o2 + delta : target;
      }
    }
    this.n += to - from;
    return entry + delta;
  }
}

/** Whether `node` matches the empty string at a position that is (or is not) the start or the end. */
function matchesEmpty(node: PNode, atStart: boolean, atEnd: boolean): boolean {
  switch (node.t) {
    case 'empty':
      return true;
    case 'set':
      return false;
    case 'bol':
      return atStart;
    case 'eol':
      return atEnd;
    case 'cat':
      return node.items.every((it) => matchesEmpty(it, atStart, atEnd));
    case 'alt':
      return node.items.some((it) => matchesEmpty(it, atStart, atEnd));
    case 'rep':
      return node.min === 0 || matchesEmpty(node.item, atStart, atEnd);
  }
}

// Working buffers shared by every pattern. Matching is synchronous and never
// re-entered, so one set is enough; it grows to the largest automaton tested.
// `mark[s] === gen` means state s is already in the list being built, so
// starting a new list costs nothing.
let mark = new Int32Array(0);
let listA = new Int32Array(0);
let listB = new Int32Array(0);
let listC = new Int32Array(0);
let stack = new Int32Array(0);
let gen = 0;
/** States taken from the closure stack since it was last reset; counted as work. */
let visits = 0;
const GENERATION_LIMIT = 0x3fffffff;

function ensureBuffers(n: number): void {
  if (mark.length >= n) return;
  const size = Math.max(n, 2 * mark.length, 64);
  mark = new Int32Array(size);
  listA = new Int32Array(size);
  listB = new Int32Array(size);
  listC = new Int32Array(size);
  stack = new Int32Array(size);
  gen = 0;
}

function nextGen(): number {
  if (++gen > GENERATION_LIMIT) {
    mark.fill(0);
    gen = 1;
  }
  return gen;
}

class CompiledPattern implements Pattern {
  readonly source: string;
  readonly weight: number;
  private readonly a: Automaton;
  private readonly start: number;
  // Whether the empty string matches at the start of a non-empty input, in
  // its middle, at its end, and as the whole of an empty input.
  private readonly emptyAtStart: boolean;
  private readonly emptyInMiddle: boolean;
  private readonly emptyAtEnd: boolean;
  private readonly emptyInput: boolean;
  // The code point set states reached from the start without reading input,
  // at the start of the input and in its middle; computed when first needed.
  // With each, the states visited to build it, which every call is charged
  // whether or not it is built in that call, so that the work counted for a
  // given input is the same on every call.
  private startSets: { sets: Int32Array; visits: number } | undefined;
  private middleSets: { sets: Int32Array; visits: number } | undefined;
  /** The work counted by the last call of `run`. */
  private work = 0;

  constructor(source: string, tree: PNode, a: Automaton, start: number) {
    this.source = source;
    this.weight = tree.w;
    this.a = a;
    this.start = start;
    this.emptyAtStart = matchesEmpty(tree, true, false);
    this.emptyInMiddle = matchesEmpty(tree, false, false);
    this.emptyAtEnd = matchesEmpty(tree, false, true);
    this.emptyInput = matchesEmpty(tree, true, true);
  }

  get states(): number {
    return this.a.n;
  }

  /**
   * Adds the code point set states reached from `s` without reading input
   * to `list`, from index `len`, at a position that is not the start and may
   * be the end. Returns the new length.
   */
  private close(s: number, atStart: boolean, atEnd: boolean, g: number, list: Int32Array, len: number): number {
    const { type, data } = this.a;
    if (mark[s] === g) return len;
    mark[s] = g;
    let sp = 0;
    stack[sp++] = s;
    let count = len;
    while (sp > 0) {
      const x = stack[--sp] as number;
      visits++;
      let a = -1;
      let b = -1;
      switch (type[x]) {
        case S_SET:
          list[count++] = x;
          break;
        case S_SPLIT:
          a = data[3 * x] as number;
          b = data[3 * x + 1] as number;
          break;
        case S_BOL:
          if (atStart) a = data[3 * x] as number;
          break;
        case S_EOL:
          if (atEnd) a = data[3 * x] as number;
          break;
        case S_MATCH:
          return -1;
        default:
          break;
      }
      if (b >= 0 && mark[b] !== g) {
        mark[b] = g;
        stack[sp++] = b;
      }
      if (a >= 0 && mark[a] !== g) {
        mark[a] = g;
        stack[sp++] = a;
      }
    }
    return count;
  }

  /** The closure from the start, and the number of states visited to build it. */
  private closure(atStart: boolean): { sets: Int32Array; visits: number } {
    visits = 0;
    const n = this.close(this.start, atStart, false, nextGen(), listC, 0);
    return { sets: n < 0 ? new Int32Array(0) : listC.slice(0, n), visits };
  }

  test(input: string): boolean {
    return this.run(input, Infinity) === true;
  }

  testWithin(input: string, limit: number): { matched: boolean | null; work: number } {
    if (typeof limit !== 'number' || !Number.isFinite(limit) || limit < 0) {
      throw new TypeError('limit must be a finite number of at least 0');
    }
    const matched = this.run(input, limit);
    // The answer counts only when it was reached within the limit.
    return { matched: this.work > limit ? null : matched, work: this.work };
  }

  /**
   * Matches `input`, counting work in `this.work`: 1 for the call, the
   * states visited to build the closure from the start and the states it
   * holds (charged once per call), and for each input position 1, plus 1 for each running state
   * tested against the code point, plus each state visited while following
   * the transitions taken, plus the states visited to build the closure from
   * the middle (charged once per call, at the first position that needs it),
   * plus 1 for each state of that closure added to the running list.
   * Returns `null` as soon as the work counted after a position is more than
   * `limit`; since one position counts at most 1 + 4 x states, as does the
   * start, the work counted then is at most `limit + 4 * states + 1`.
   */
  private run(input: string, limit: number): boolean | null {
    let work = 1;
    this.work = work;
    const len = input.length;
    if (len === 0) return this.emptyInput;
    if (this.emptyAtStart) return true;
    ensureBuffers(this.a.n);
    const { data, sets, ascii } = this.a;
    if (!this.startSets) this.startSets = this.closure(true);
    const startSets = this.startSets.sets;
    work += this.startSets.visits + startSets.length;
    this.work = work;
    if (work > limit) return null;
    let cur = listA;
    let nxt = listB;
    let curLen = startSets.length;
    cur.set(startSets);
    let middleCharged = false;
    let pos = 0;
    while (pos < len) {
      const cp = input.codePointAt(pos) as number;
      const nextPos = pos + (cp > 0xffff ? 2 : 1);
      const atEnd = nextPos >= len;
      work += 1 + curLen;
      // A match may also start at the new position.
      if (atEnd ? this.emptyAtEnd : this.emptyInMiddle) {
        this.work = work;
        return true;
      }
      const g = nextGen();
      let nxtLen = 0;
      visits = 0;
      for (let k = 0; k < curLen; k++) {
        const s = cur[k] as number;
        const x = data[3 * s + 1] as number;
        const hit =
          x >= 0
            ? cp >= x && cp <= (data[3 * s + 2] as number)
            : cp < 128
              ? (ascii[-1 - x] as Uint8Array)[cp] === 1
              : inSet(sets[-1 - x] as number[], cp);
        if (hit) {
          const n = this.close(data[3 * s] as number, false, atEnd, g, nxt, nxtLen);
          if (n < 0) {
            this.work = work + visits;
            return true;
          }
          nxtLen = n;
        }
      }
      work += visits;
      if (atEnd) {
        this.work = work;
        return false;
      }
      if (!this.middleSets) {
        this.middleSets = this.closure(false);
        // The closure used the marks; mark the list built so far with a fresh generation.
        const fresh = nextGen();
        for (let k = 0; k < nxtLen; k++) mark[nxt[k] as number] = fresh;
      }
      if (!middleCharged) {
        work += this.middleSets.visits;
        middleCharged = true;
      }
      const add = this.middleSets.sets;
      work += add.length;
      const g2 = gen;
      for (let k = 0; k < add.length; k++) {
        const s = add[k] as number;
        if (mark[s] !== g2) {
          mark[s] = g2;
          nxt[nxtLen++] = s;
        }
      }
      if (work > limit) {
        this.work = work;
        return null;
      }
      const t = cur;
      cur = nxt;
      nxt = t;
      curLen = nxtLen;
      pos = nextPos;
      // Nothing is running and nothing can start before the end.
      if (curLen === 0 && add.length === 0) {
        this.work = work;
        return this.emptyAtEnd;
      }
    }
    this.work = work;
    return false;
  }
}

function codePointCount(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) i++;
    }
    n++;
  }
  return n;
}

// Compiled patterns are kept, most recently used last, up to a total number
// of states. The limit is above the states of all the literal patterns one
// expression of 10000 code points can hold, so the patterns of one expression
// are compiled at most once per evaluation.
const cache = new Map<string, Pattern>();
const CACHE_STATE_LIMIT = 4_000_000;
let cachedStates = 0;

/**
 * Compiles a pattern of the restricted dialect. Throws `ExprSyntaxError`,
 * with `pos` the offset in the pattern (UTF-16 code units), when the pattern
 * is outside the dialect: unsupported syntax, longer than 1000 code points,
 * a quantifier count above 1000, or a weight above 10000.
 */
export function compilePattern(source: string): Pattern {
  if (typeof source !== 'string') throw new ExprSyntaxError('invalid pattern: a pattern must be a string', 0);
  const hit = cache.get(source);
  if (hit) {
    cache.delete(source);
    cache.set(source, hit);
    return hit;
  }
  if (source.length > MAX_PATTERN_LENGTH && codePointCount(source) > MAX_PATTERN_LENGTH) {
    throw new ExprSyntaxError(`invalid pattern: a pattern must not be longer than ${MAX_PATTERN_LENGTH} characters`, 0);
  }
  const tree = new PatternParser(source).parse();
  if (tree.w > MAX_PATTERN_WEIGHT) {
    throw new ExprSyntaxError(`invalid pattern: its weight is more than ${MAX_PATTERN_WEIGHT}; use smaller repetition counts`, 0);
  }
  const size = stateCount(tree) + 1;
  const a = new Automaton(size);
  const match = a.add(S_MATCH, -1);
  const start = a.compile(tree, match);
  if (a.n !== size) throw new Error(`internal error: a pattern compiled to ${a.n} states, not the ${size} counted`);
  const p = new CompiledPattern(source, tree, a, start);
  cachedStates += p.states;
  cache.set(source, p);
  while (cachedStates > CACHE_STATE_LIMIT && cache.size > 1) {
    const oldest = cache.keys().next();
    if (oldest.done) break;
    cachedStates -= (cache.get(oldest.value) as Pattern).states;
    cache.delete(oldest.value);
  }
  return p;
}

/** Returns the reason a pattern is outside the dialect, or `undefined` when it is valid. */
export function patternError(source: string): ExprSyntaxError | undefined {
  try {
    compilePattern(source);
    return undefined;
  } catch (e) {
    if (e instanceof ExprSyntaxError) return e;
    throw e;
  }
}
