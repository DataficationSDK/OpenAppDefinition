/**
 * Building blocks for generated prose: segment builders, cleaning of
 * untrusted strings, names in words, and durations and rates in words.
 * Everything here is deterministic and independent of locale.
 */
import { parseDuration } from '@openappdefinition/core';
import type { Line, Segment, Text } from './model.ts';

// Limits for untrusted text, in code points.
export const MAX_AUTHOR_TEXT = 1200;
export const MAX_LONG_AUTHOR_TEXT = 4000;
export const MAX_NAME_TEXT = 160;
export const MAX_LITERAL = 200;
export const MAX_FORMULA = 300;

const SHORTENED = ' [shortened]';

/**
 * Makes an untrusted string inert as prose: line breaks, tabs and other
 * control characters become spaces, invisible direction and zero-width
 * characters are removed, runs of spaces collapse, and the result is capped
 * at `max` code points (a cut is marked).
 */
export function clean(value: string, max: number): string {
  let out = '';
  let count = 0;
  let space = false;
  let cut = false;
  for (const ch of value) {
    const c = ch.codePointAt(0)!;
    if (c <= 0x20 || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029 || c === 0x85 || c === 0xa0) {
      space = out.length > 0;
      continue;
    }
    if ((c >= 0x200b && c <= 0x200f) || (c >= 0x202a && c <= 0x202e) || (c >= 0x2060 && c <= 0x2069) || c === 0xfeff || c === 0x061c || c === 0x180e) {
      continue;
    }
    if (space) {
      if (count >= max) { cut = true; break; }
      out += ' ';
      count++;
      space = false;
    }
    if (count >= max) { cut = true; break; }
    out += ch;
    count++;
  }
  return cut ? out.trimEnd() + SHORTENED : out;
}

// Segment builders

export function t(text: string): Segment {
  return { type: 'text', text };
}

export function author(text: string, pointer: string, max = MAX_AUTHOR_TEXT): Segment {
  return { type: 'author', text: clean(text, max), pointer };
}

/**
 * A literal value shown faithfully but inertly: spaces are kept exactly,
 * and line breaks, tabs, other control characters and invisible direction
 * or zero-width characters are shown as escapes such as `\n`.
 */
export function inert(value: string, max: number): string {
  let out = '';
  let count = 0;
  for (const ch of value) {
    if (count >= max) return `${out}${SHORTENED}`;
    const c = ch.codePointAt(0)!;
    if (ch === '\n') out += '\\n';
    else if (ch === '\t') out += '\\t';
    else if (ch === '\r') out += '\\r';
    else if (c < 0x20 || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029 || (c >= 0x200b && c <= 0x200f) || (c >= 0x202a && c <= 0x202e) || (c >= 0x2060 && c <= 0x2069) || c === 0xfeff || c === 0x061c || c === 0x180e) {
      out += `\\u${c.toString(16).padStart(4, '0')}`;
    } else out += ch;
    count++;
  }
  return out;
}

export function lit(text: string, quoted = true): Segment {
  if (quoted) return { type: 'literal', text: inert(text, MAX_LITERAL) };
  // Inside a template the spaces at either end are part of the sentence.
  const core = clean(text, MAX_LITERAL);
  const lead = /^\s/u.test(text) ? ' ' : '';
  const trail = /\s$/u.test(text) && core !== '' ? ' ' : '';
  return { type: 'literal', text: lead + core + trail, quoted: false };
}

export function formula(text: string): Segment {
  return { type: 'formula', text: clean(text, MAX_FORMULA) };
}

const NAME_RE = /^[A-Za-z][A-Za-z0-9]*$/;

/** True for a string shaped like a definition name or type name. */
export function isNameShaped(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 128 && NAME_RE.test(value);
}

/** Names longer than this are shown exactly as written, so a long name cannot read as a sentence of the explanation. */
export const MAX_WORDED_NAME = 32;

/**
 * A name from the definition in words. A name longer than
 * `MAX_WORDED_NAME`, and anything not shaped like a name, is shown as the
 * exact identifier in quotation marks.
 */
export function nm(name: string): Segment {
  return isNameShaped(name) && name.length <= MAX_WORDED_NAME ? { type: 'name', text: words(name) } : lit(name);
}

/** Concatenates texts and strings (strings become generated text). */
export function cat(...parts: (Text | Segment | string | undefined)[]): Text {
  const out: Text = [];
  for (const part of parts) {
    if (part === undefined) continue;
    if (typeof part === 'string') {
      if (part !== '') out.push(t(part));
    } else if (Array.isArray(part)) out.push(...part);
    else out.push(part);
  }
  return merge(out);
}

/**
 * Merges adjacent generated text segments, and drops a generated full stop
 * that directly follows quoted text already ending in `.`, `!` or `?`.
 */
export function merge(text: Text): Text {
  const out: Text = [];
  for (let seg of text) {
    const last = out[out.length - 1];
    if (seg.type === 'text' && last !== undefined && (last.type === 'author' || (last.type === 'literal' && last.quoted !== false)) && /[.!?]$/.test(last.text) && seg.text.startsWith('.')) {
      seg = { type: 'text', text: seg.text.slice(1) };
    }
    if (seg.type === 'text' && last !== undefined && last.type === 'text') out[out.length - 1] = { type: 'text', text: last.text + seg.text };
    else if (!(seg.type === 'text' && seg.text === '')) out.push(seg);
  }
  return out;
}

/** Joins items as `a, b and c` (or `or`). */
export function joinList(items: Text[], conj = 'and'): Text {
  if (items.length === 0) return [];
  if (items.length === 1) return items[0]!;
  const out: Text = [];
  items.forEach((item, i) => {
    if (i > 0) out.push(t(i === items.length - 1 ? ` ${conj} ` : ', '));
    out.push(...item);
  });
  return merge(out);
}

export function line(text: Text, pointer?: string, topic?: string, children?: Line[]): Line {
  const out: Line = { text: merge(text) };
  if (pointer !== undefined) out.pointer = pointer;
  if (topic !== undefined) out.topic = topic;
  if (children !== undefined && children.length > 0) out.children = children;
  return out;
}

/** Plain string of a text, for tests and for `describeExpression`. Same quoting as the text renderer. */
export function plain(text: Text): string {
  return plainRaw(text).replace(/([.!?])”\./g, '$1”');
}

function plainRaw(text: Text): string {
  let out = '';
  for (const seg of text) {
    switch (seg.type) {
      case 'text':
      case 'name':
        out += seg.text;
        break;
      case 'author':
        out += `“${unquote(seg.text)}”`;
        break;
      case 'literal':
        out += seg.quoted === false ? unquote(seg.text) : `“${unquote(seg.text)}”`;
        break;
      case 'formula':
        out += codeSpan(seg.text);
        break;
    }
  }
  return out;
}

/** Replaces curly double quotes so untrusted text cannot close the quotation marks around it. */
export function unquote(text: string): string {
  return text.replace(/[“”]/g, '"');
}

/** A backtick code span whose fence is longer than any run of backticks inside. */
export function codeSpan(text: string): string {
  let longest = 0;
  for (const m of text.matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
  const fence = '`'.repeat(longest + 1);
  const pad = longest > 0 || text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

// Names in words

/** A camelCase or PascalCase name as lower-case words, keeping acronyms: `cashDeposits` is `cash deposits`. */
export function words(name: string): string {
  const parts = name.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+/g);
  if (parts === null) return name;
  return parts.map((p) => (p.length > 1 && p === p.toUpperCase() && /[A-Z]/.test(p) ? p : p.toLowerCase())).join(' ');
}

/** `a` or `an` for a word. */
export function article(word: string): string {
  if (/^hour/i.test(word)) return 'an';
  return /^[aeiou]/i.test(word) && !/^(one|uni|use|usu|eu)/i.test(word) ? 'an' : 'a';
}

/** A naive plural of an English noun phrase (only the last word changes). */
export function plural(phrase: string): string {
  if (/[^aeiou]y$/.test(phrase)) return `${phrase.slice(0, -1)}ies`;
  if (/(s|x|z|ch|sh)$/.test(phrase)) return `${phrase}es`;
  return `${phrase}s`;
}

/**
 * A cautious singular of a plural noun phrase, or undefined when the phrase
 * does not look like a regular plural.
 */
export function singular(phrase: string): string | undefined {
  if (/[^aeiou]ies$/.test(phrase)) return `${phrase.slice(0, -3)}y`;
  if (/(sses|xes|ches|shes)$/.test(phrase)) return phrase.slice(0, -2);
  if (/[^su]s$/.test(phrase) && !/(ss|us|is)$/.test(phrase)) return phrase.slice(0, -1);
  return undefined;
}

const ORDINALS = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];

/** `first` for 0, and so on; undefined past the tenth. */
export function ordinal(index: number): string | undefined {
  return Number.isInteger(index) && index >= 0 && index < ORDINALS.length ? ORDINALS[index] : undefined;
}

/** A finite number as text, the same way on every host. */
export function num(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  return Object.is(n, -0) ? '0' : String(n);
}

export function count(n: number, singularWord: string, pluralWord = plural(singularWord)): string {
  return `${num(n)} ${n === 1 ? singularWord : pluralWord}`;
}

// Durations and rates

const UNITS: [keyof DurationWords, string, string][] = [
  ['years', 'year', 'years'],
  ['months', 'month', 'months'],
  ['weeks', 'week', 'weeks'],
  ['days', 'day', 'days'],
  ['hours', 'hour', 'hours'],
  ['minutes', 'minute', 'minutes'],
  ['seconds', 'second', 'seconds'],
];

interface DurationWords {
  years: number;
  months: number;
  weeks: number;
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
}

function durationParts(iso: string): { negative: boolean; parts: [number, string, string][] } | undefined {
  if (typeof iso !== 'string') return undefined;
  const d = parseDuration(iso);
  if (d === undefined) return undefined;
  const parts: [number, string, string][] = [];
  for (const [key, one, many] of UNITS) {
    const n = d[key];
    if (n !== 0) parts.push([n, one, many]);
  }
  return { negative: d.negative, parts };
}

/** An ISO 8601 duration in words (`PT6H` is `6 hours`), or undefined when it is not one. */
export function durationWords(iso: string): string | undefined {
  const d = durationParts(iso);
  if (d === undefined) return undefined;
  if (d.parts.length === 0) return 'no time at all';
  const text = joinList(d.parts.map(([n, one, many]) => [t(`${num(n)} ${n === 1 ? one : many}`)])).map((s) => s.text).join('');
  return d.negative ? `minus ${text}` : text;
}

/** `every hour`, `every 6 hours`. */
export function everyWords(iso: string): string | undefined {
  const d = durationParts(iso);
  if (d === undefined) return undefined;
  if (d.parts.length === 1 && d.parts[0]![0] === 1 && !d.negative) return `every ${d.parts[0]![1]}`;
  const words = durationWords(iso);
  return words === undefined ? undefined : `every ${words}`;
}

/** `a day`, `an hour`, `every 7 days`: how a rate's period reads after a count. */
function perWords(iso: string): string | undefined {
  const d = durationParts(iso);
  if (d === undefined) return undefined;
  if (d.parts.length === 1 && d.parts[0]![0] === 1 && !d.negative) return `${article(d.parts[0]![1])} ${d.parts[0]![1]}`;
  const w = durationWords(iso);
  return w === undefined ? undefined : `every ${w}`;
}

export function timesWords(n: number): string {
  if (n === 1) return 'once';
  if (n === 2) return 'twice';
  return `${num(n)} times`;
}

/** A rate `{ count, per }` in words: `at most 24 times a day`. */
export function rateWords(rate: unknown): string | undefined {
  if (rate === null || typeof rate !== 'object') return undefined;
  const r = rate as { count?: unknown; per?: unknown };
  if (typeof r.count !== 'number' || typeof r.per !== 'string') return undefined;
  const per = perWords(r.per);
  if (per === undefined) return undefined;
  return `at most ${timesWords(r.count)} ${per}`;
}
