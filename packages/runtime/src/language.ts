/**
 * The language an app is shown in (core sections 12.6 and 12.7): `env.language`,
 * `env.direction` and `env.locale` of a session, the provider that answers
 * `t()`, and the text of a fixed-text place for whoever reads it.
 *
 * A session is given its person's languages, in order of preference, and
 * the choice of language the person made and the host kept. Every
 * environment the runtime makes for a tree in which some definition carries
 * `localization` carries both, under a symbol no expression can read, so
 * that a part (its own definition with its own table) works out its own
 * three fields from the same person, and a copy of an environment made for
 * a surface or an invocation keeps them. A tree without `localization`
 * carries nothing of this: its environments are what they always were, with
 * `language` null and `direction` `ltr`.
 */
import { directionOfLanguage, fixedText, formattingLocale, languageSetting, lookupText } from '@openappdefinition/core';
import type { Definition, TextEntry } from '@openappdefinition/core';
import type { TextAnswer, Texts } from '@openappdefinition/expr';
import type { EnvConfig } from './types.ts';

/** Who reads the app's texts: the person's languages, the kept choice and the locale the host gives. */
export interface PersonLanguages {
  /** The person's languages in order of preference (the host's `languages`, else its `locale` alone). */
  readonly languages: readonly string[];
  /** The kept choice, or null. A choice that is not one of a definition's own tags is ignored for it. */
  readonly choice: string | null;
  /** The locale the host gives: `env.locale` of a definition without `localization`. */
  readonly locale: string;
}

/** The key under which an environment carries its `PersonLanguages`. Object spread copies it; JSON and expressions never see it. */
const PERSON = Symbol('oad.person');

/** The three `env` fields of one definition for one person. */
export interface Setting {
  language: string | null;
  direction: 'ltr' | 'rtl';
  locale: string;
}

const DEFAULT_LOCALE = 'en-US';

/** The person a configuration describes: `languages` when given, else `[locale]`. */
export function personOfConfig(cfg: EnvConfig): PersonLanguages {
  const locale = typeof cfg.locale === 'string' ? cfg.locale : DEFAULT_LOCALE;
  const given = personLanguagesOf(cfg.languages);
  const languages = Object.freeze(given ?? [locale]);
  const choice = typeof cfg.language === 'string' ? cfg.language : null;
  return Object.freeze({ languages, choice, locale });
}

/** Most of a person's languages a host may give; the rest are not read. */
export const MAX_PERSON_LANGUAGES = 64;

/** A host's list of a person's languages, copied: its strings, at most `MAX_PERSON_LANGUAGES`; undefined when it is not a list. */
export function personLanguagesOf(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v.filter((x): x is string => typeof x === 'string').slice(0, MAX_PERSON_LANGUAGES);
}

/** Whether a definition carries `localization` the core functions read (its `default` is text). */
export function isLocalized(definition: Definition): boolean {
  return languageSetting(definition, []).language !== null;
}

const settings = new WeakMap<object, WeakMap<PersonLanguages, Setting>>();

/** `env.language`, `env.direction` and `env.locale` of a definition for a person. */
export function settingOf(definition: Definition, person: PersonLanguages): Setting {
  const key = typeof definition === 'object' && definition !== null ? definition : undefined;
  const byPerson = key === undefined ? undefined : settings.get(key);
  const hit = byPerson?.get(person);
  if (hit !== undefined) return hit;
  const s = languageSetting(definition, person.languages, person.choice);
  const out: Setting = Object.freeze({ language: s.language, direction: s.direction, locale: s.locale ?? person.locale });
  if (key !== undefined) {
    let m = byPerson;
    if (m === undefined) {
      m = new WeakMap();
      settings.set(key, m);
    }
    m.set(person, out);
  }
  return out;
}

/** The person an environment was made for, or undefined for one made for a tree without `localization`. */
export function personOfEnv(env: Readonly<Record<string, unknown>> | undefined): PersonLanguages | undefined {
  if (env === undefined || env === null || typeof env !== 'object') return undefined;
  const p = (env as Record<symbol, unknown>)[PERSON];
  return p === undefined ? undefined : (p as PersonLanguages);
}

/**
 * The fields an environment adds for its root definition: `language` and
 * `direction`, the `locale` it shows, and the person, when `localized` (some
 * definition of the tree carries `localization`).
 */
export function languageFields(cfg: EnvConfig, root: Definition | undefined, localized: boolean): { language: string | null; direction: 'ltr' | 'rtl'; locale: string; person?: PersonLanguages } {
  const person = personOfConfig(cfg);
  if (!localized || root === undefined) return { language: null, direction: 'ltr', locale: person.locale };
  const s = settingOf(root, person);
  return { language: s.language, direction: s.direction, locale: s.locale, person };
}

/** Puts the person on an environment that is about to be frozen. */
export function carryPerson(env: Record<string, unknown>, person: PersonLanguages | undefined): void {
  if (person !== undefined) Object.defineProperty(env, PERSON, { value: person, enumerable: true, writable: false, configurable: false });
}

const derived = new WeakMap<object, WeakMap<object, Readonly<Record<string, unknown>>>>();

/**
 * The environment a definition's expressions see: the session's, with that
 * definition's own `language`, `direction` and `locale` when they differ
 * from those of the definition the environment was made for (a part with a
 * table of its own, or without one inside an app that has one).
 */
export function envForDefinition(definition: Definition, env: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const person = personOfEnv(env);
  if (person === undefined || typeof definition !== 'object' || definition === null) return env;
  const s = settingOf(definition, person);
  if (env['language'] === s.language && env['direction'] === s.direction && env['locale'] === s.locale) return env;
  let byDef = derived.get(env);
  if (byDef === undefined) {
    byDef = new WeakMap();
    derived.set(env, byDef);
  }
  const hit = byDef.get(definition);
  if (hit !== undefined) return hit;
  const out: Record<string, unknown> = { ...env, language: s.language, direction: s.direction, locale: s.locale };
  Object.freeze(out);
  byDef.set(definition, out);
  return out;
}

/** What `t()` reads of one definition for one shown language: the entry of each key and the table it came from. */
const lookups = new WeakMap<object, Map<string, Map<string, { entry: TextEntry; language: string }>>>();

function lookup(definition: Definition, key: string, language: string): { entry: TextEntry; language: string } | null {
  let byLanguage = lookups.get(definition);
  if (byLanguage === undefined) {
    byLanguage = new Map();
    lookups.set(definition, byLanguage);
  }
  let byKey = byLanguage.get(language);
  if (byKey === undefined) {
    byKey = new Map();
    byLanguage.set(language, byKey);
  }
  const hit = byKey.get(key);
  if (hit !== undefined) return hit;
  const found = lookupText(definition, key, language);
  // A key no table has is not remembered: a key worked out from what a person types would grow the map without end.
  if (found !== null) byKey.set(key, found);
  return found;
}

/**
 * The answer to `t(key)` for a definition shown in `language` to `person`:
 * the entry from the first table of the text chain that has the key, the
 * language of that table, the locale that formats beside a text of that
 * language for this person, and that language's direction. Null for a key
 * no table has.
 */
export function textAnswer(definition: Definition, key: string, language: string, person: PersonLanguages, shownLocale: string): TextAnswer | null {
  const found = lookup(definition, key, language);
  if (found === null) return null;
  const locale = found.language === language ? shownLocale : formattingLocale(found.language, person.languages);
  return { entry: found.entry, language: found.language, locale, direction: directionOfLanguage(found.language) };
}

const providers = new WeakMap<object, WeakMap<object, Texts>>();

/**
 * The provider of texts for expressions of a definition evaluated with
 * `env` (the definition's own environment): undefined for a definition
 * without `localization`, where `t()` is not available.
 */
export function textsFor(definition: Definition, env: unknown): Texts | undefined {
  if (typeof definition !== 'object' || definition === null || typeof env !== 'object' || env === null) return undefined;
  const person = personOfEnv(env as Record<string, unknown>);
  if (person === undefined) return undefined;
  const language = (env as Record<string, unknown>)['language'];
  const locale = (env as Record<string, unknown>)['locale'];
  if (typeof language !== 'string' || typeof locale !== 'string') return undefined;
  let byEnv = providers.get(env);
  if (byEnv === undefined) {
    byEnv = new WeakMap();
    providers.set(env, byEnv);
  }
  const hit = byEnv.get(definition);
  if (hit !== undefined) return hit;
  const texts: Texts = Object.freeze({ entry: (key: string): TextAnswer | null => (typeof key === 'string' ? textAnswer(definition, key, language, person, locale) : null) });
  byEnv.set(definition, texts);
  return texts;
}

/**
 * The text of a fixed-text place (`meta.name`, a grant's `reason`, a
 * description, a type's `title`, an asset's `credit`, the agent surface's
 * words) for a reader: `language` is the shown language of a person who
 * reads it in a session, or null for the default language, where no person
 * in a session reads it. Any value that is not text comes back as it is.
 */
export function placeText<T>(definition: Definition, value: T, language: string | null): T | string {
  return typeof value === 'string' ? fixedText(definition, value, language) : value;
}

/**
 * The `env` fields that changed between two environments of a tree with
 * `localization` beyond those compared field by field: when the person's
 * languages or the kept choice changed, `language` and `locale` count as
 * changed even where their values stay the same, because a text taken from
 * another table of the chain follows the person's languages directly.
 */
export function personChanged(before: Readonly<Record<string, unknown>>, after: Readonly<Record<string, unknown>>): boolean {
  const a = personOfEnv(before);
  const b = personOfEnv(after);
  if (a === b) return false;
  if (a === undefined || b === undefined) return true;
  return a.choice !== b.choice || a.languages.length !== b.languages.length || a.languages.some((x, i) => x !== b.languages[i]);
}

/** The `env.*` keys a change of environment reports, in order: every field that differs, and `language` and `locale` when the person changed. */
export const ENV_FIELDS = ['now', 'today', 'online', 'timezone', 'locale', 'currency', 'language', 'direction'] as const;

export function envChangeKeys(before: Readonly<Record<string, unknown>>, after: Readonly<Record<string, unknown>>, fields: readonly string[] = ENV_FIELDS): string[] {
  const out: string[] = [];
  const forced = personChanged(before, after);
  for (const f of fields) if (before[f] !== after[f] || (forced && (f === 'language' || f === 'locale'))) out.push(`env.${f}`);
  return out;
}
