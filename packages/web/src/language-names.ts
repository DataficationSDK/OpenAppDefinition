/**
 * The names a person chooses an app's language by. Each language is named
 * in that language itself (`English`, `العربية`, `日本語`), so a person who
 * cannot read the language an app is shown in still finds their own in the
 * list. The names are the browser's (`Intl.DisplayNames`); this package
 * carries no list of its own.
 */
import { directionOfLanguage } from '@openappdefinition/core';

/** One language a person may choose, as a list shows it. */
export interface LanguageChoice {
  /** The language's tag, as the app spells it. */
  tag: string;
  /**
   * The language's name in that language. Where the browser has no names in
   * that language, its name in the language of the device; where the browser
   * has no name for it at all, the tag.
   */
  name: string;
  /** The direction the language reads in. */
  direction: 'ltr' | 'rtl';
}

/** The first letter of a name as a capital, by the rules of the language the name is in. */
function capitalized(name: string, tag: string): string {
  const point = name.codePointAt(0);
  if (point === undefined) return name;
  const first = String.fromCodePoint(point);
  let upper: string;
  try {
    upper = first.toLocaleUpperCase(tag);
  } catch {
    upper = first.toUpperCase();
  }
  return upper + name.slice(first.length);
}

/** The browser's name for a language, or `null` where it has none. */
function nameOf(tag: string): string | null {
  try {
    // With `standard`, a regional form reads as the language and its region (`English (United Kingdom)`), so the
    // forms of one language stand together in a list and are told apart by what differs.
    const names = new Intl.DisplayNames([tag], { type: 'language', languageDisplay: 'standard', fallback: 'none' });
    const name = names.of(tag);
    return typeof name === 'string' && name.trim() !== '' ? capitalized(name.trim(), tag) : null;
  } catch {
    return null;
  }
}

/**
 * The given language tags, in their order, each with the name a list shows
 * for it and the direction it reads in. A name that two of the tags would
 * share is followed by its tag, so no two rows of a list read alike.
 */
export function languageChoices(tags: readonly string[]): LanguageChoice[] {
  const choices = tags.map((tag) => ({ tag, name: nameOf(tag) ?? tag, direction: directionOfLanguage(tag) }));
  const seen = new Map<string, number>();
  for (const c of choices) seen.set(c.name, (seen.get(c.name) ?? 0) + 1);
  return choices.map((c) => ((seen.get(c.name) ?? 0) > 1 && c.name !== c.tag ? { ...c, name: `${c.name} (${c.tag})` } : c));
}
