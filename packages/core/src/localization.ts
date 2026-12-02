/**
 * An app's texts in several languages (`localization`, core.md section 12.6)
 * and the language a host shows, with its direction and formatting locale
 * (core.md section 12.7). Everything here follows from the five language
 * tables of core.md, Appendix A, carried as data in `language-tables.json`:
 * no `Intl`, so every host that applies the same tables gives the same answers.
 */
import type { TextEntry } from '@openappdefinition/expr';
import type { Definition } from './model.ts';
import tables from './language-tables.json' with { type: 'json' };

/** The script of a language and the regions where another script is usual. */
export type ScriptRow = readonly [usual: string, elsewhere: Readonly<Record<string, readonly string[]>>];

/** The five tables of core.md, Appendix A. */
export interface LanguageTables {
  /** Old language codes a person's device may still send, to the tag that replaces them. */
  readonly aliases: Readonly<Record<string, string>>;
  /** Languages that are one language when tags are compared. */
  readonly sameLanguage: Readonly<Record<string, string>>;
  /** For each language listed, its usual script and the regions where another script is usual. */
  readonly scripts: Readonly<Record<string, ScriptRow>>;
  /** Regional parents: a tag to the tag whose texts it falls back to before the plain language. */
  readonly parents: Readonly<Record<string, string>>;
  /** The scripts written right to left, in use and historic. */
  readonly rtlScripts: { readonly inUse: readonly string[]; readonly historic: readonly string[] };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    for (const inner of Object.values(value)) deepFreeze(inner);
    Object.freeze(value);
  }
  return value;
}

/** The five language tables. Read-only. */
export const LANGUAGE_TABLES: LanguageTables = deepFreeze(tables as unknown as LanguageTables);

/** An entry of a language's table: a text, or forms chosen by the value of one blank. */
export type { TextEntry };

/** An app's own language tag, read into its parts. */
export interface LanguageTag {
  language: string;
  script: string | null;
  region: string | null;
}

/** The pattern of an app's own language tag. An old code and `und` match it and are still not valid tags. */
export const LANGUAGE_TAG_PATTERN = /^[a-z]{2,3}(-[A-Z][a-z]{3})?(-([A-Z]{2}|[0-9]{3}))?$/;
/** The pattern of a key of a language's table. */
export const LOCALIZATION_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_.]{0,79}$/;
/** A fixed-text reference: exactly `=t('key')`. The first group is the key. */
export const FIXED_TEXT_REFERENCE = /^=t\('([A-Za-z][A-Za-z0-9_.]{0,79})'\)$/;

/** The most characters a note of `localization.notes` holds. */
export const LOCALIZATION_NOTE_MAX_CHARS = 300;
/** Sizes every host accepts (core.md section 18.1). */
export const FLOOR_LOCALIZATION_LANGUAGES = 64;
export const FLOOR_LOCALIZATION_KEYS = 2000;
export const FLOOR_LOCALIZATION_TEXT_CHARS = 2000;
export const FLOOR_LOCALIZATION_FORMS = 24;

const LANGUAGE = /^[a-z]{2,3}$/;
const SCRIPT = /^[A-Z][a-z]{3}$/;
const REGION = /^(?:[A-Z]{2}|[0-9]{3})$/;
const RTL = new Set([...LANGUAGE_TABLES.rtlScripts.inUse, ...LANGUAGE_TABLES.rtlScripts.historic]);

function own<V>(map: Readonly<Record<string, V>>, key: string): V | undefined {
  return Object.hasOwn(map, key) ? map[key] : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * An app's own tag, `language[-Script][-REGION]` in its one valid spelling,
 * read into its parts. Null for anything else: another spelling, a variant or
 * extension, `und`, or an old code of table `aliases`.
 */
export function parseLanguageTag(tag: unknown): LanguageTag | null {
  if (typeof tag !== 'string') return null;
  const s = tag.split('-');
  let i = 0;
  const language = s[i++] ?? '';
  if (!LANGUAGE.test(language) || language === 'und' || own(LANGUAGE_TABLES.aliases, language) !== undefined) return null;
  let script: string | null = null;
  let region: string | null = null;
  if (i < s.length && SCRIPT.test(s[i]!)) script = s[i++]!;
  if (i < s.length && REGION.test(s[i]!)) region = s[i++]!;
  return i === s.length ? { language, script, region } : null;
}

/** A tag a person's device gave, read without regard to case; `keywords` are its Unicode keywords. */
interface PersonTag extends LanguageTag {
  keywords: string;
}

/**
 * Reads a person's tag: subtags of 1 to 8 letters or digits, at most 64
 * characters, case ignored; language, then an optional script, then an
 * optional region; an old code replaced; the Unicode keywords kept. Null
 * when the tag cannot be read so.
 */
function parsePersonTag(tag: unknown): PersonTag | null {
  if (typeof tag !== 'string' || tag.length > 64) return null;
  const s = tag.split('-');
  if (!s.every((x) => /^[A-Za-z0-9]{1,8}$/.test(x))) return null;
  let language = s[0]!.toLowerCase();
  let script: string | null = null;
  let region: string | null = null;
  let i = 1;
  if (!LANGUAGE.test(language) || language === 'und') return null;
  if (i < s.length && /^[A-Za-z]{4}$/.test(s[i]!)) {
    script = s[i]![0]!.toUpperCase() + s[i]!.slice(1).toLowerCase();
    i++;
  }
  if (i < s.length && /^(?:[A-Za-z]{2}|[0-9]{3})$/.test(s[i]!)) region = s[i++]!.toUpperCase();
  const alias = own(LANGUAGE_TABLES.aliases, language);
  if (alias !== undefined) {
    const [aliasLanguage, aliasScript] = alias.split('-');
    language = aliasLanguage!;
    if (aliasScript !== undefined && script === null) script = aliasScript;
  }
  // The Unicode keywords: from the subtag `u` to the next one-character subtag or the end.
  let keywords = '';
  const u = s.findIndex((x, n) => n >= i && x.toLowerCase() === 'u');
  if (u !== -1) {
    let e = u + 1;
    while (e < s.length && s[e]!.length > 1) e++;
    if (e > u + 1) keywords = s.slice(u, e).join('-').toLowerCase();
  }
  return { language, script, region, keywords };
}

/**
 * The valid spelling of a tag that is wrong only in the case of its letters,
 * in an underscore written for a hyphen, or in being an old code of table
 * `aliases` (`en-us` to `en-US`, `en_US` to `en-US`, `iw` to `he`, `sh` to
 * `sr-Latn`). Null for a tag that is already valid, and for one whose valid
 * spelling cannot be said.
 */
export function suggestLanguageTag(tag: unknown): string | null {
  if (typeof tag !== 'string' || parseLanguageTag(tag) !== null) return null;
  const s = tag.replaceAll('_', '-').split('-');
  let language = (s[0] ?? '').toLowerCase();
  if (!LANGUAGE.test(language) || language === 'und') return null;
  let script: string | null = null;
  let region: string | null = null;
  let i = 1;
  if (i < s.length && /^[A-Za-z]{4}$/.test(s[i]!)) {
    script = s[i]![0]!.toUpperCase() + s[i]!.slice(1).toLowerCase();
    i++;
  }
  if (i < s.length && /^(?:[A-Za-z]{2}|[0-9]{3})$/.test(s[i]!)) region = s[i++]!.toUpperCase();
  if (i !== s.length) return null;
  const alias = own(LANGUAGE_TABLES.aliases, language);
  if (alias !== undefined) {
    const [aliasLanguage, aliasScript] = alias.split('-');
    language = aliasLanguage!;
    if (aliasScript !== undefined && script === null) script = aliasScript;
  }
  const suggestion = [language, script, region].filter((x) => x !== null).join('-');
  return parseLanguageTag(suggestion) !== null && suggestion !== tag ? suggestion : null;
}

const matchLanguage = (language: string): string => own(LANGUAGE_TABLES.sameLanguage, language) ?? language;

/** The script of a tag for comparing: the one written, else the table's for its region, else its usual one. Null for a language the table does not list. */
function scriptOf(t: LanguageTag): string | null {
  const row = own(LANGUAGE_TABLES.scripts, matchLanguage(t.language)) ?? own(LANGUAGE_TABLES.scripts, t.language);
  if (row === undefined) return null;
  if (t.script !== null) return t.script;
  if (t.region !== null) {
    for (const [script, regions] of Object.entries(row[1])) if (regions.includes(t.region)) return script;
  }
  return row[0];
}

/** The same language, and the same script as far as it can be told. */
function sameLanguageAndScript(a: LanguageTag, b: LanguageTag): boolean {
  if (matchLanguage(a.language) !== matchLanguage(b.language)) return false;
  const sa = scriptOf(a);
  const sb = scriptOf(b);
  if (sa !== null || sb !== null) return sa === sb;
  return a.script === null || b.script === null || a.script === b.script;
}

/** The longest chain of parents followed. */
const MAX_PARENT_STEPS = 8;

/** The regions to try for a tag, in order, ending with null (no region). */
function regionChain(t: LanguageTag): (string | null)[] {
  const out: (string | null)[] = [];
  let region = t.region;
  const script = scriptOf(t);
  let steps = 0;
  while (region !== null && steps++ < MAX_PARENT_STEPS) {
    out.push(region);
    const parent = own(LANGUAGE_TABLES.parents, script !== null ? `${t.language}-${script}-${region}` : `${t.language}-${region}`);
    if (parent === undefined) break;
    region = parent.split('-').pop()!;
  }
  out.push(null);
  return out;
}

interface Tagged {
  tag: string;
  t: LanguageTag;
}

/** Shortest first, then ascending code point order. */
function byLengthThenCodePoint(x: Tagged, y: Tagged): number {
  return x.tag.length - y.tag.length || (x.tag < y.tag ? -1 : x.tag > y.tag ? 1 : 0);
}

function appTags(languages: readonly string[]): Tagged[] {
  const out: Tagged[] = [];
  for (const tag of languages) {
    const t = parseLanguageTag(tag);
    if (t !== null) out.push({ tag, t });
  }
  return out;
}

/**
 * The shown language: a kept choice that is one of the app's tags; else, for
 * the first of the person's tags that has candidates of the same language and
 * script, the candidate found along its regions; else the default.
 * `matched` is false when the default was taken because nothing matched.
 */
export function chooseLanguage(
  person: readonly string[],
  languages: readonly string[],
  dflt: string,
  choice?: string | null,
): { language: string; matched: boolean } {
  if (choice !== undefined && choice !== null && languages.includes(choice)) return { language: choice, matched: true };
  const app = appTags(languages);
  for (const tag of person) {
    const p = parsePersonTag(tag);
    if (p === null) continue;
    const same = app.filter((a) => sameLanguageAndScript(a.t, p));
    if (same.length === 0) continue;
    for (const region of regionChain(p)) {
      const hits = same.filter((a) => a.t.region === region).sort(byLengthThenCodePoint);
      if (hits.length > 0) return { language: hits[0]!.tag, matched: true };
    }
    same.sort(byLengthThenCodePoint);
    return { language: same[0]!.tag, matched: true };
  }
  return { language: dflt, matched: false };
}

/** `rtl` when the script of an app's tag is written right to left, `ltr` otherwise and for `null`. */
export function directionOfLanguage(tag: string | null): 'ltr' | 'rtl' {
  if (tag === null) return 'ltr';
  const t = parseLanguageTag(tag);
  if (t === null) return 'ltr';
  const script = t.script ?? scriptOf(t);
  return script !== null && RTL.has(script) ? 'rtl' : 'ltr';
}

/**
 * The tables a text of a key is looked for in, in order: the shown language;
 * the app's other tags of the same language and script along its regions;
 * then the default.
 */
export function textChain(language: string, languages: readonly string[], dflt: string): string[] {
  const k = parseLanguageTag(language);
  const out = [language];
  if (k !== null) {
    const same = appTags(languages.filter((x) => x !== language)).filter((a) => sameLanguageAndScript(a.t, k));
    for (const region of regionChain(k)) {
      for (const hit of same.filter((a) => a.t.region === region).sort(byLengthThenCodePoint)) {
        if (!out.includes(hit.tag)) out.push(hit.tag);
      }
    }
  }
  if (!out.includes(dflt)) out.push(dflt);
  return out;
}

/**
 * The locale that formats numbers, dates, relative times and plural forms
 * beside a text in `language`: the language and its script, the region of
 * the person's tag that belongs to it, and that tag's Unicode keywords.
 */
export function formattingLocale(language: string, person: readonly string[]): string {
  const k = parseLanguageTag(language);
  if (k === null) return language;
  const usable = person.map(parsePersonTag).filter((p): p is PersonTag => p !== null);
  const p = usable.find((x) => sameLanguageAndScript(x, k)) ?? usable[0] ?? null;
  const region = p?.region ?? k.region;
  let script = k.script;
  if (script === null && region !== null) {
    const mine = scriptOf(k);
    const there = scriptOf({ language: k.language, script: null, region });
    if (mine !== null && there !== mine) script = mine;
  }
  const keywords = p !== null && p.keywords !== '' ? `-${p.keywords}` : '';
  return [k.language, script, region].filter((x) => x !== null).join('-') + keywords;
}

/** The `localization` member of a definition, when it is an object. */
function localizationOf(definition: Definition): Record<string, unknown> | null {
  if (!isRecord(definition) || !Object.hasOwn(definition, 'localization')) return null;
  const localization = definition['localization'];
  return isRecord(localization) ? localization : null;
}

function defaultOf(localization: Record<string, unknown>): string | null {
  const dflt = localization['default'];
  return typeof dflt === 'string' ? dflt : null;
}

function stringsOf(localization: Record<string, unknown>): Record<string, unknown> | null {
  const strings = Object.hasOwn(localization, 'strings') ? localization['strings'] : undefined;
  return isRecord(strings) ? strings : null;
}

/** An app's own tags: the keys of `strings`, or only `default` without them, or none without `localization`. */
export function appLanguages(definition: Definition): string[] {
  const localization = localizationOf(definition);
  if (localization === null) return [];
  const strings = stringsOf(localization);
  if (strings !== null) return Object.keys(strings);
  const dflt = defaultOf(localization);
  return dflt === null ? [] : [dflt];
}

/** The three values of `env.language`, `env.direction` and `env.locale`. */
export interface LanguageSetting {
  language: string | null;
  direction: 'ltr' | 'rtl';
  /** Null: the host keeps the locale it works out for an app without `localization`. */
  locale: string | null;
}

/**
 * The shown language of a definition for a person, its direction and its
 * formatting locale. A definition without `localization` (or whose `default`
 * is not text) answers `{ language: null, direction: 'ltr', locale: null }`.
 */
export function languageSetting(definition: Definition, person: readonly string[], choice?: string | null): LanguageSetting {
  const localization = localizationOf(definition);
  const dflt = localization === null ? null : defaultOf(localization);
  if (dflt === null) return { language: null, direction: 'ltr', locale: null };
  const { language } = chooseLanguage(person, appLanguages(definition), dflt, choice);
  return { language, direction: directionOfLanguage(language), locale: formattingLocale(language, person) };
}

function isEntry(value: unknown): value is TextEntry {
  if (typeof value === 'string') return true;
  return isRecord(value) && typeof value['by'] === 'string' && isRecord(value['forms']);
}

/**
 * The entry of a key for a text shown in `language`: from the first table of
 * the text chain that has the key, with that table's tag. Null when no table
 * has it.
 */
export function lookupText(definition: Definition, key: string, language: string): { entry: TextEntry; language: string } | null {
  const localization = localizationOf(definition);
  if (localization === null) return null;
  const dflt = defaultOf(localization);
  const strings = stringsOf(localization);
  if (dflt === null || strings === null) return null;
  for (const tag of textChain(language, Object.keys(strings), dflt)) {
    const table = Object.hasOwn(strings, tag) ? strings[tag] : undefined;
    if (!isRecord(table) || !Object.hasOwn(table, key)) continue;
    const entry = table[key];
    if (isEntry(entry)) return { entry, language: tag };
  }
  return null;
}

/** A text without blanks as it is shown, `{{` read as `{` and `}}` as `}`. Null for a text that holds a blank or a lone brace. */
function plainText(text: string): string | null {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '{' || c === '}') {
      if (text[i + 1] !== c) return null;
      i++;
    }
    out += c;
  }
  return out;
}

/**
 * The text a fixed-text place shows. A value that is exactly `=t('key')` is
 * read from the key's entry in `language` (null: the default language) along
 * the text chain, `{{` read as `{` and `}}` as `}`. Any other value comes
 * back as it is, and so does a reference whose key no table has, or whose
 * entry is forms, is empty, or holds a blank or a lone brace. Never throws.
 */
export function fixedText(definition: Definition, value: string, language: string | null): string {
  const match = FIXED_TEXT_REFERENCE.exec(value);
  if (match === null) return value;
  const localization = localizationOf(definition);
  const dflt = localization === null ? null : defaultOf(localization);
  if (dflt === null) return value;
  const found = lookupText(definition, match[1]!, language ?? dflt);
  if (found === null || typeof found.entry !== 'string') return value;
  const text = plainText(found.entry);
  return text === null || text === '' ? value : text;
}
