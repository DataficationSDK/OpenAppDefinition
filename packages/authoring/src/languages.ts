/**
 * What the tools say of an app that carries its texts in several languages
 * (`localization`): how much of the default language each language gives,
 * the translations a change left behind, the tables a whole read leaves out,
 * and the line that says which language a screen is shown in. The tools
 * never translate: an agent writes the translations, and these words count
 * and point.
 *
 * An app with no `localization`, or with one language, gets none of these
 * words, so it reads as it always did.
 */
import { deepEqualJson, languageCoverage } from '@openappdefinition/core';
import type { LanguageCoverage } from '@openappdefinition/core';
import { modelText } from './look-clean-text.ts';

/** How many languages a line names before it counts the rest. */
const MAX_NAMED_LANGUAGES = 64;
/** How many keys a line names before it counts the rest. */
const FIRST_KEYS = 5;

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** A language tag of the app, as one word of a line. */
function tag(t: string): string {
  return modelText(t, 40);
}

/** A key of the app's tables, as one word of a line. */
function key(k: string): string {
  return modelText(k, 90);
}

function names(list: readonly string[], max: number, word: (s: string) => string): string {
  const shown = list.slice(0, max).map(word).join(', ');
  return list.length > max ? `${shown} and ${list.length - max} more` : shown;
}

/** The tables of `localization.strings`, the default language and its table, when there are more than one language and the default has its table. */
function tablesOf(definition: unknown): { dflt: string; strings: Record<string, unknown> } | undefined {
  const localization = isObj(definition) ? definition['localization'] : undefined;
  if (!isObj(localization)) return undefined;
  const dflt = localization['default'];
  const strings = localization['strings'];
  if (typeof dflt !== 'string' || !isObj(strings) || !isObj(strings[dflt]) || Object.keys(strings).length < 2) return undefined;
  return { dflt, strings };
}

/** The coverage of each language, for an app whose `strings` holds more than one language; undefined for any other. */
export function coverageOf(definition: unknown): LanguageCoverage[] | undefined {
  const list = languageCoverage(definition);
  return list.length > 1 ? list : undefined;
}

/**
 * The line that says, for each language, how many of the default language's
 * keys it gives a text for: `Languages: en (default, 124 texts); ar 118 of
 * 124; ja 124 of 124.` Empty for an app with one language or none.
 */
export function coverageLines(definition: unknown): string[] {
  const list = coverageOf(definition);
  if (list === undefined) return [];
  const parts = list.slice(0, MAX_NAMED_LANGUAGES).map((c) => (c.isDefault ? `${tag(c.language)} (default, ${c.of} ${c.of === 1 ? 'text' : 'texts'})` : `${tag(c.language)} ${c.texts} of ${c.of}`));
  const more = list.length > MAX_NAMED_LANGUAGES ? `; and ${list.length - MAX_NAMED_LANGUAGES} more` : '';
  return [`Languages: ${parts.join('; ')}${more}.`];
}

/** The translations a change left behind: keys whose default text changed while a text of another language for them did not. */
export interface LeftBehind {
  /** The keys, in the default table's order. */
  keys: string[];
  /** The languages that hold a text for one of them that did not change, in the order of `strings`. */
  languages: string[];
  /** The default language. */
  dflt: string;
}

/**
 * The keys whose default text `after` changed from `before`, where another
 * language holds a text for the key that is the same in both: a translation
 * that may no longer say what the default says. Undefined when there are
 * none, and for an app whose default language changed or that carries one
 * language.
 */
export function leftBehind(before: unknown, after: unknown): LeftBehind | undefined {
  const a = tablesOf(after);
  const b = tablesOf(before);
  if (a === undefined || b === undefined || a.dflt !== b.dflt) return undefined;
  const nowDefault = a.strings[a.dflt] as Record<string, unknown>;
  const wasDefault = b.strings[b.dflt] as Record<string, unknown>;
  const keys: string[] = [];
  const languages = new Set<string>();
  for (const k of Object.keys(nowDefault)) {
    if (!Object.hasOwn(wasDefault, k) || deepEqualJson(wasDefault[k], nowDefault[k])) continue;
    let behind = false;
    for (const [t, table] of Object.entries(a.strings)) {
      if (t === a.dflt || !isObj(table) || !Object.hasOwn(table, k)) continue;
      const was = b.strings[t];
      if (!isObj(was) || !Object.hasOwn(was, k) || !deepEqualJson(was[k], table[k])) continue;
      behind = true;
      languages.add(t);
    }
    if (behind) keys.push(k);
  }
  if (keys.length === 0) return undefined;
  const order = Object.keys(a.strings).filter((t) => languages.has(t));
  return { keys, languages: order, dflt: a.dflt };
}

/** The advice of a change that left translations behind, as lines of its result; empty when it left none. */
export function leftBehindLines(before: unknown, after: unknown): string[] {
  const behind = leftBehind(before, after);
  if (behind === undefined) return [];
  const n = behind.keys.length;
  const these = n === 1 ? 'the text of 1 key' : `the texts of ${n} keys`;
  const langs = names(behind.languages, MAX_NAMED_LANGUAGES, tag);
  return [
    `This change gave new ${tag(behind.dflt)} words to ${these} whose ${langs} ${behind.languages.length === 1 ? 'text was' : 'texts were'} left as they were, so those translations may no longer say what the default says: ${names(behind.keys, FIRST_KEYS, key)}. Change each translation to match, or remove it to show the ${tag(behind.dflt)} text until it is translated.`,
  ];
}

/** A whole definition as `read_app` returns it, and the tables it leaves out. */
export interface ReadLanguages {
  value: unknown;
  /** The tables left out, by language, with their number of keys, in the order of `strings`. */
  left: { language: string; keys: number }[];
  /** The tags `languages` named that the app has no table for. */
  unknown: string[];
}

/**
 * The whole definition with only the default language's table in
 * `localization.strings` (and the tables of `languages`, or all of them with
 * `"all"`), for an app whose `strings` holds more than one language. Any
 * other definition comes back as it is.
 */
export function withLanguages(definition: unknown, languages: readonly string[] | 'all' | undefined): ReadLanguages {
  const tables = tablesOf(definition);
  if (tables === undefined || languages === 'all') return { value: definition, left: [], unknown: [] };
  const wanted = new Set(languages ?? []);
  const kept: Record<string, unknown> = {};
  const left: { language: string; keys: number }[] = [];
  for (const [t, table] of Object.entries(tables.strings)) {
    if (t === tables.dflt || wanted.has(t)) kept[t] = table;
    else left.push({ language: t, keys: isObj(table) ? Object.keys(table).length : 0 });
  }
  const unknown = [...wanted].filter((t) => !Object.hasOwn(tables.strings, t));
  if (left.length === 0) return { value: definition, left, unknown };
  const d = definition as Record<string, unknown>;
  const localization = d['localization'] as Record<string, unknown>;
  // The members keep their order: only the tables of strings are fewer.
  const value = Object.fromEntries(Object.entries(d).map(([k, v]) => [k, k === 'localization' ? Object.fromEntries(Object.entries(localization).map(([m, x]) => [m, m === 'strings' ? kept : x])) : v]));
  return { value, left, unknown };
}

/** The words after a whole read that say which tables it left out, and how to read or change them. Empty when it left none out. */
export function leftOutLines(read: ReadLanguages, all: readonly string[]): string[] {
  const out: string[] = [];
  if (read.left.length > 0) {
    const listed = read.left.slice(0, MAX_NAMED_LANGUAGES).map((l) => `/localization/strings/${tag(l.language)} (${l.keys} ${l.keys === 1 ? 'key' : 'keys'})`).join(', ');
    const more = read.left.length > MAX_NAMED_LANGUAGES ? ` and ${read.left.length - MAX_NAMED_LANGUAGES} more` : '';
    const first = tag(read.left[0]!.language);
    out.push(
      `Left out of this read: the texts of ${read.left.length === 1 ? '1 other language' : `${read.left.length} other languages`}, which are still in the app: ${listed}${more}.`,
      `Read one whole with pointer "/localization/strings/${first}", or include tables in a whole read with languages: ["${first}"] or languages: "all".`,
      `An "add" at /localization/strings/<tag> replaces that whole table; to add or change one text, write at /localization/strings/<tag>/<key>.`,
      `Never write /localization or /localization/strings whole from this read: that would remove the tables left out.`,
    );
  }
  if (read.unknown.length > 0) out.push(`The app has no table for ${names(read.unknown, 10, tag)}; its languages are ${names(all, MAX_NAMED_LANGUAGES, tag)}.`);
  return out;
}

/** What a screen of an app that declares its languages is shown in, for the line that says it. */
export interface ShownIn {
  /** The language shown: one of the app's own tags. */
  language: string;
  direction: 'ltr' | 'rtl';
  /** The locale numbers and dates are written for. */
  locale: string;
  /** The app's own languages, in the order of its table; the default first when it is known. */
  languages: string[];
  /** The default language, when it is known. */
  dflt?: string;
  /** The person's languages the look was given, in their order. */
  person?: string[];
}

/**
 * The line that says which language a screen is shown in: `language: ar,
 * right to left, numbers and dates written for ar-EG; the app carries en
 * (default), ar, ja`.
 */
export function shownInLine(s: ShownIn): string {
  const carries = s.languages.length === 0 ? '' : `; the app carries ${names(s.languages.map((l) => (l === s.dflt ? `${tag(l)} (default)` : tag(l))), MAX_NAMED_LANGUAGES, (x) => x)}`;
  const person = s.person === undefined || s.person.length === 0 ? '' : ` for a reader of ${names(s.person, 8, tag)}`;
  return `language: ${tag(s.language)}${person}, ${s.direction === 'rtl' ? 'right to left' : 'left to right'}, numbers and dates written for ${tag(s.locale)}${carries}`;
}
