/**
 * The texts of an app's `localization` table, as `t(key, values?)` reads
 * them: the syntax of a text with blanks, the forms of an entry, which form
 * a value chooses, filling the blanks, and the direction of a text.
 *
 * "Texts of the app" in expressions.md is the normative description.
 */

import { ExprEvalError } from './errors.ts';
import type { EvalSubcode } from './errors.ts';
import { formatNumberText, localeFor, pluralCategory } from './format.ts';
import { MAX_STRING_LENGTH, MAX_STRING_UNITS, codePointLength, describeKind, formatNumber } from './values.ts';

/** An entry of the table: a text, or forms chosen by the value of one blank. */
export type TextEntry = string | { by: string; forms: Record<string, string> };

/** One piece of a parsed text: literal characters, or a blank to fill. */
export type TextPiece = string | { blank: string };

/** A text read by `parseText`. */
export interface ParsedText {
  /** Literal pieces (with `{{` and `}}` already read as `{` and `}`) and blanks, in order. */
  readonly pieces: readonly TextPiece[];
  /** The names of the blanks, each once, in order of first appearance. */
  readonly blanks: ReadonlySet<string>;
}

/** Why a text or an entry is malformed. */
export interface TextProblem {
  /** A sentence that says what is wrong. */
  readonly problem: string;
  /** For a problem inside a text: the offset of the offending character (UTF-16 code units). */
  readonly at?: number;
  /** For a problem inside a form of an entry: the key of that form. */
  readonly form?: string;
}

/** What `t` is told about the text it fills: the locale that writes numbers and the direction of the text. */
export interface TextHow {
  locale: string;
  direction: 'ltr' | 'rtl';
}

/** The answer of a provider of texts for one key. */
export interface TextAnswer {
  /** The entry, whole, from the first table of the text chain that has the key. */
  entry: TextEntry;
  /** The language tag of that table. */
  language: string;
  /** The locale of the text: it writes numbers and gives plural categories. */
  locale: string;
  /** The direction of the text. */
  direction: 'ltr' | 'rtl';
}

/**
 * Answers `t()`: the host looks the key up in the app's table for the
 * language it shows. `null` for a key no table has.
 */
export interface Texts {
  entry(key: string): TextAnswer | null;
}

/** The pattern of a key of the table, and so of the first argument of `t`. */
export const TEXT_KEY: RegExp = /^[A-Za-z][A-Za-z0-9_.]{0,79}$/;

/** The pattern of a blank name, and so of the `by` of an entry with forms. */
export const BLANK_NAME: RegExp = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The plural category names a form key may be. */
const CATEGORY_KEYS: ReadonlySet<string> = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);

const FIRST_STRONG_ISOLATE = '\u2068';
const POP_DIRECTIONAL_ISOLATE = '\u2069';
const LETTER = /\p{L}/u;
const hasOwn = Object.prototype.hasOwnProperty;

function isNameStart(c: number): boolean {
  return (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a) || c === 0x5f;
}

function isNamePart(c: number): boolean {
  return isNameStart(c) || (c >= 0x30 && c <= 0x39);
}

/** True when a value is a `TextProblem` rather than a parsed text or the blanks of an entry. */
export function isTextProblem(v: unknown): v is TextProblem {
  return typeof v === 'object' && v !== null && typeof (v as { problem?: unknown }).problem === 'string';
}

/**
 * Reads a text: `{name}` is a blank (a name is an ASCII letter or `_`
 * followed by ASCII letters, digits or `_`), `{{` is one `{` and `}}` is one
 * `}`. Any other `{` or `}` makes the text malformed.
 */
export function parseText(text: string): ParsedText | TextProblem {
  const pieces: TextPiece[] = [];
  const blanks = new Set<string>();
  let literal = '';
  let i = 0;
  while (i < text.length) {
    const c = text.charCodeAt(i);
    if (c === 0x7b) {
      if (text.charCodeAt(i + 1) === 0x7b) {
        literal += '{';
        i += 2;
        continue;
      }
      let j = i + 1;
      if (!isNameStart(text.charCodeAt(j))) return { problem: "'{' starts a blank, which is a name and '}'; write '{{' for the character '{'", at: i };
      while (j < text.length && isNamePart(text.charCodeAt(j))) j++;
      if (text.charCodeAt(j) !== 0x7d) return { problem: "a blank is a name between '{' and '}'; write '{{' for the character '{'", at: i };
      const name = text.slice(i + 1, j);
      if (literal !== '') pieces.push(literal);
      literal = '';
      pieces.push({ blank: name });
      blanks.add(name);
      i = j + 1;
      continue;
    }
    if (c === 0x7d) {
      if (text.charCodeAt(i + 1) === 0x7d) {
        literal += '}';
        i += 2;
        continue;
      }
      return { problem: "'}' closes nothing; write '}}' for the character '}'", at: i };
    }
    let j = i + 1;
    while (j < text.length && text.charCodeAt(j) !== 0x7b && text.charCodeAt(j) !== 0x7d) j++;
    literal += text.slice(i, j);
    i = j;
  }
  if (literal !== '') pieces.push(literal);
  return { pieces, blanks };
}

/**
 * Why a form key could never be chosen, or `undefined` for a valid one: a
 * category name, `=` and a finite number as `string` writes it, or an exact
 * text (any other non-empty key that does not begin with `=`).
 */
function formKeyProblem(key: string): string | undefined {
  if (key === '') return 'the empty form key can never be chosen';
  if (key.charCodeAt(0) !== 0x3d) return undefined;
  const digits = key.slice(1);
  const n = Number(digits);
  if (digits === '' || !Number.isFinite(n) || formatNumber(n) !== digits) {
    return `the form key ${JSON.stringify(key)} begins with '=' but is not '=' and a number as string() writes it`;
  }
  return undefined;
}

interface ReadEntry {
  /** Each form's key and parsed text; for a plain text, one form with the key `null`. */
  forms: Map<string | null, ParsedText>;
  by: string | null;
}

function readEntry(entry: unknown): ReadEntry | TextProblem {
  if (typeof entry === 'string') {
    const parsed = parseText(entry);
    if (isTextProblem(parsed)) return parsed;
    return { forms: new Map([[null, parsed]]), by: null };
  }
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    return { problem: 'an entry is a text or an object with by and forms' };
  }
  const o = entry as Record<string, unknown>;
  for (const k of Object.keys(o)) {
    if (k !== 'by' && k !== 'forms') return { problem: `an entry with forms has only by and forms, not ${JSON.stringify(k)}` };
  }
  const by = o['by'];
  if (typeof by !== 'string' || !BLANK_NAME.test(by)) return { problem: 'by must name a blank (an ASCII letter or _ followed by ASCII letters, digits or _)' };
  const forms = o['forms'];
  if (typeof forms !== 'object' || forms === null || Array.isArray(forms)) return { problem: 'forms must be an object of form keys to texts' };
  const f = forms as Record<string, unknown>;
  if (!hasOwn.call(f, 'other')) return { problem: 'forms must have an other form' };
  const read = new Map<string | null, ParsedText>();
  for (const key of Object.keys(f)) {
    const keyProblem = formKeyProblem(key);
    if (keyProblem !== undefined) return { problem: keyProblem, form: key };
    const text = f[key];
    if (typeof text !== 'string') return { problem: `the form ${JSON.stringify(key)} must be a text`, form: key };
    const parsed = parseText(text);
    if (isTextProblem(parsed)) return { ...parsed, form: key };
    read.set(key, parsed);
  }
  return { forms: read, by };
}

/**
 * The blanks of an entry: the blank names its texts hold (all forms
 * together, each once, in order of first appearance), and the blank whose
 * value chooses the form (`null` for a plain text). A malformed entry gives a
 * `TextProblem`.
 */
export function entryBlanks(entry: unknown): { blanks: string[]; by: string | null } | TextProblem {
  const read = readEntry(entry);
  if (isTextProblem(read)) return read;
  const blanks = new Set<string>();
  for (const parsed of read.forms.values()) for (const name of parsed.blanks) blanks.add(name);
  return { blanks: [...blanks], by: read.by };
}

function fail(subcode: EvalSubcode, message: string, pos: number): never {
  throw new ExprEvalError(subcode, message, pos);
}

/** The form a value chooses, by its kind. */
function chooseForm(forms: Map<string | null, ParsedText>, by: string, v: unknown, locale: string, pos: number): ParsedText {
  const pick = (key: string): ParsedText | undefined => forms.get(key);
  const other = forms.get('other') as ParsedText;
  if (v === undefined) return fail('missing', `no value is given for the blank ${by}, which chooses the form`, pos);
  if (v === null) return other;
  if (typeof v === 'boolean') return pick(v ? 'true' : 'false') ?? other;
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return fail('type', `the value of ${by} is not a number of the data model`, pos);
    return pick(`=${formatNumber(v)}`) ?? pick(pluralCategory(localeFor(locale), v)) ?? other;
  }
  if (typeof v === 'string') {
    if (CATEGORY_KEYS.has(v) || v.charCodeAt(0) === 0x3d) return other;
    return pick(v) ?? other;
  }
  return fail('type', `the value of ${by}, which chooses the form, must be a number, a string, a boolean or null, got ${describeKind(v)}`, pos);
}

/** The text a value of a blank inserts. */
function inserted(name: string, v: unknown, locale: string, pos: number): string {
  if (v === undefined) return fail('missing', `no value is given for the blank ${name}`, pos);
  if (v === null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' && Number.isFinite(v)) {
    return formatNumberText(v, { locale: localeFor(locale), style: 'decimal', digits: undefined, currency: null });
  }
  return fail('type', `the blank ${name} takes a string, a number or null, got ${describeKind(v)}`, pos);
}

/**
 * Fills an entry, as `t` does: chooses the form (for an entry with forms),
 * then replaces each blank by its value and keeps each inserted value in one
 * piece by the direction of the text. `pos` is given to the errors raised.
 * A result longer than the length limit of a string fails with `budget`.
 */
export function fillTextAt(entry: unknown, values: Readonly<Record<string, unknown>>, how: TextHow, pos: number): string {
  const read = readEntry(entry);
  if (isTextProblem(read)) return fail('range', `the entry is malformed: ${read.problem}`, pos);
  const value = (name: string): unknown => (hasOwn.call(values, name) ? values[name] : undefined);
  let text: ParsedText;
  if (read.by === null) text = read.forms.get(null) as ParsedText;
  else text = chooseForm(read.forms, read.by, value(read.by), how.locale, pos);
  const rtl = how.direction === 'rtl';
  const parts: string[] = [];
  let units = 0;
  for (const piece of text.pieces) {
    let s: string;
    if (typeof piece === 'string') s = piece;
    else {
      s = inserted(piece.blank, value(piece.blank), how.locale, pos);
      if (s !== '' && (rtl || holdsRightToLeft(s))) s = FIRST_STRONG_ISOLATE + s + POP_DIRECTIONAL_ISOLATE;
    }
    units += s.length;
    if (units > MAX_STRING_UNITS) fail('budget', `string would be longer than ${MAX_STRING_LENGTH} characters`, pos);
    parts.push(s);
  }
  const out = parts.join('');
  if (out.length > MAX_STRING_LENGTH && codePointLength(out) > MAX_STRING_LENGTH) {
    fail('budget', `string would be longer than ${MAX_STRING_LENGTH} characters`, pos);
  }
  return out;
}

/**
 * Fills an entry with values, as `t` does: for an entry with forms, the form
 * the value of its `by` blank chooses; then each blank replaced by its value
 * (a string as it is, a number as `formatNumber` writes it in `how.locale`,
 * `null` as nothing), each inserted value isolated by the direction of the
 * text. Fails with an `ExprEvalError`: `missing` for a blank without a value,
 * `type` for a value of the wrong kind, `range` for a malformed entry.
 */
export function fillText(entry: TextEntry, values: Readonly<Record<string, unknown>>, how: TextHow): string {
  return fillTextAt(entry, values, how, 0);
}

/** True for a code point of a script that is written right to left. */
export function isRightToLeftCharacter(codePoint: number): boolean {
  return (
    (codePoint >= 0x0590 && codePoint <= 0x08ff) ||
    (codePoint >= 0xfb1d && codePoint <= 0xfdff) ||
    (codePoint >= 0xfe70 && codePoint <= 0xfefc) ||
    (codePoint >= 0x10800 && codePoint <= 0x10fff) ||
    (codePoint >= 0x1e800 && codePoint <= 0x1efff)
  );
}

/** True when any character of the text belongs to a right-to-left script. */
function holdsRightToLeft(text: string): boolean {
  for (const ch of text) if (isRightToLeftCharacter(ch.codePointAt(0) as number)) return true;
  return false;
}

/**
 * The direction of the first strong character of a text, or `null` when it
 * has none. A letter is strong, and so are the direction marks (U+200E left
 * to right; U+200F and U+061C right to left). What stands between an isolate
 * opener (U+2066 to U+2068) and the U+2069 that closes it, or the end of the
 * text when none does, is passed over.
 */
export function firstStrong(text: string): 'ltr' | 'rtl' | null {
  let open = 0;
  for (const ch of text) {
    const codePoint = ch.codePointAt(0) as number;
    if (codePoint >= 0x2066 && codePoint <= 0x2068) {
      open += 1;
      continue;
    }
    if (codePoint === 0x2069) {
      if (open > 0) open -= 1;
      continue;
    }
    if (open > 0) continue;
    if (codePoint === 0x200e) return 'ltr';
    if (codePoint === 0x200f || codePoint === 0x061c) return 'rtl';
    if (LETTER.test(ch)) return isRightToLeftCharacter(codePoint) ? 'rtl' : 'ltr';
  }
  return null;
}
