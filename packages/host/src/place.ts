/**
 * The place of a person's page: its time zone, its locale, the person's
 * languages and the language they chose for the app. A page says them in
 * the address of its event stream, after what it can do:
 *
 *   GET /<token>/events/<can>/<languages>/<zone>
 *
 * with the zone's own slashes kept, as in
 * `events/notify/de-DE/America/Argentina/Buenos_Aires`. `<languages>` is
 * the person's language tags in their order of preference, separated by
 * commas, at most `MAX_PAGE_LANGUAGES` (`ar-EG,ar,en-US`); the first is the
 * page's locale, so a page that says one tag says its locale alone, as a
 * page of an earlier build does. A language the person chose for this app
 * follows the list after a tilde (`ja-JP,en-US~ar`). Said there, the place
 * is known from the first moment of every connection, also for what the app
 * does as it opens, and a stream the browser connects again says it again.
 *
 * What a page says is only a claim, and each field is checked on its own:
 * a zone counts only when the runtime's expressions take it exactly as it
 * is spelled, and this process's `Intl` knows it, and a language
 * tag only when `Intl` takes it as well formed and it is already in its
 * canonical form, with nothing but letters, digits and hyphens, and at most
 * 35 characters. The locale is the first tag of the list when it passes; a
 * tag of the list that does not pass is left out of the person's languages;
 * a chosen language is checked the same way, and the runtime then takes it
 * only when it is one of the app's own. A field that does not pass is
 * ignored, without an error, and the host's own value stands for it. The
 * place said reaches only the session of that person on that device: never
 * another session, never the host's own environment, never anything
 * written.
 */

import { isKnownZone } from '@openappdefinition/expr';

/**
 * A time zone and a locale, as a session's `env.timezone` and `env.locale`,
 * and the person's languages and chosen language, as a session's
 * `languages` and `language` (from which the runtime works out
 * `env.language`, `env.direction` and, for an app with `localization`,
 * `env.locale`).
 */
export interface Place {
  /** An IANA time zone, such as `Europe/Berlin`. */
  timezone: string;
  /** A BCP 47 language tag, such as `de-DE`. */
  locale: string;
  /**
   * The person's languages in their order of preference, such as
   * `['ar-EG', 'ar', 'en-US']`. Absent when only the locale was said: the
   * person's languages are then the locale alone.
   */
  languages?: string[];
  /** The language the person chose for this app, such as `ar`. Absent when none was chosen. */
  language?: string;
}

/** The longest language tag the host takes from a page. */
export const MAX_LOCALE_LENGTH = 35;
/** The most languages the host takes from a page; the rest are not read. */
export const MAX_PAGE_LANGUAGES = 8;
/** The longest time zone the host takes from a page, and the most parts it has. */
export const MAX_ZONE_LENGTH = 64;
export const MAX_ZONE_PARTS = 3;

const LOCALE_TEXT = /^[A-Za-z0-9-]+$/;
const ZONE_PART = /^[A-Za-z0-9_+-]+$/;

/** A language tag a page said, when it passes; undefined otherwise. */
export function localeSaid(raw: string | undefined): string | undefined {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_LOCALE_LENGTH || !LOCALE_TEXT.test(raw)) return undefined;
  try {
    return Intl.getCanonicalLocales(raw)[0] === raw ? raw : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A time zone a page said, in its parts, when the runtime's expressions take
 * it as it is spelled (`isKnownZone`); undefined otherwise. That check
 * matches names exactly: `Intl` takes a zone in any letter case and answers
 * some with an older name, but a spelling the expressions do not take would
 * make `formatDate`, `dateIn` and `atTime` fail in the session, so it is
 * ignored as an unknown zone is.
 */
export function zoneSaid(parts: readonly string[]): string | undefined {
  if (parts.length === 0 || parts.length > MAX_ZONE_PARTS || !parts.every((p) => p.length > 0 && ZONE_PART.test(p))) return undefined;
  const zone = parts.join('/');
  if (zone.length > MAX_ZONE_LENGTH) return undefined;
  try {
    return isKnownZone(zone) ? zone : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The languages a page said in the segment of its stream's address that
 * holds them: the tags of the list that pass, in order, at most
 * `MAX_PAGE_LANGUAGES` read, and the chosen language when it passes.
 */
export function languagesSaid(raw: string | undefined): { locale?: string; languages?: string[]; language?: string } {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > (MAX_LOCALE_LENGTH + 1) * (MAX_PAGE_LANGUAGES + 1)) return {};
  const tilde = raw.indexOf('~');
  const list = (tilde === -1 ? raw : raw.slice(0, tilde)).split(',');
  const chosen = tilde === -1 ? undefined : localeSaid(raw.slice(tilde + 1));
  const locale = localeSaid(list[0]);
  const languages: string[] = [];
  for (const tag of list.slice(0, MAX_PAGE_LANGUAGES)) {
    const t = localeSaid(tag);
    if (t !== undefined && !languages.includes(t)) languages.push(t);
  }
  // One tag that is the locale says nothing more than the locale: the person's languages are then the locale alone.
  const more = list.length > 1 && languages.length > 0;
  return { ...(locale === undefined ? {} : { locale }), ...(more ? { languages } : {}), ...(chosen === undefined ? {} : { language: chosen }) };
}

/**
 * What a page said of its place in the segments of its stream's address
 * after what it can do: the languages first, then the zone's parts. Each
 * field that passes is returned; one that does not is left out.
 */
export function placeSaid(segments: readonly string[]): Partial<Place> {
  const said = languagesSaid(segments[0]);
  const timezone = zoneSaid(segments.slice(1));
  return { ...(timezone === undefined ? {} : { timezone }), ...said };
}

/**
 * The place a session runs in: what the page said, and the host's own for
 * every field it did not say. A page that said its locale or its languages
 * has its own languages; only a page that said neither has the host's.
 */
export function placeOf(said: Partial<Place>, own: Place): Place {
  const saidLanguages = said.locale !== undefined || said.languages !== undefined;
  const languages = saidLanguages ? said.languages : own.languages;
  return {
    timezone: said.timezone ?? own.timezone,
    locale: said.locale ?? own.locale,
    ...(languages === undefined ? {} : { languages: [...languages] }),
    ...(said.language === undefined ? {} : { language: said.language }),
  };
}

/** The person's languages of a place: its languages, else its locale alone. */
export function languagesOf(place: Place): string[] {
  return place.languages === undefined ? [place.locale] : [...place.languages];
}

function sameList(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

export function samePlace(a: Place, b: Place): boolean {
  return a.timezone === b.timezone && a.locale === b.locale && sameList(a.languages, b.languages) && a.language === b.language;
}

/**
 * The host's own place, from this process's `Intl`, with the runtime's
 * defaults where it gives none; `languages`, when the person who runs the
 * host gave them, are the languages of a session whose page says none.
 */
export function hostPlace(languages?: readonly string[]): Place {
  let timezone = 'UTC';
  let locale = 'en-US';
  try {
    const resolved = new Intl.DateTimeFormat().resolvedOptions();
    if (typeof resolved.timeZone === 'string' && resolved.timeZone !== '') timezone = resolved.timeZone;
    if (typeof resolved.locale === 'string' && resolved.locale !== '') locale = resolved.locale;
  } catch {
    // The runtime's defaults apply.
  }
  return { timezone, locale, ...(languages === undefined || languages.length === 0 ? {} : { languages: [...languages] }) };
}
