/**
 * The place of a person's page: its time zone and its language. A page says
 * them in the address of its event stream, after what it can do:
 *
 *   GET /<token>/events/<can>/<locale>/<zone>
 *
 * with the zone's own slashes kept, as in
 * `events/notify/de-DE/America/Argentina/Buenos_Aires`. Said there, the
 * place is known from the first moment of every connection, also for what
 * the app does as it opens, and a stream the browser connects again says it
 * again.
 *
 * What a page says is only a claim, and each field is checked on its own:
 * a zone counts only when the runtime's expressions take it exactly as it
 * is spelled, and this process's `Intl` knows it, and a language
 * tag only when `Intl` takes it as well formed and it is already in its
 * canonical form, with nothing but letters, digits and hyphens, and at most
 * 35 characters. A field that does not pass is ignored, without an error,
 * and the host's own value stands for it. The place said reaches only the
 * session of that person on that device: never another session, never the
 * host's own environment, never anything written.
 */

import { isKnownZone } from '@openappdefinition/expr';

/** A time zone and a language, as a session's `env.timezone` and `env.locale`. */
export interface Place {
  /** An IANA time zone, such as `Europe/Berlin`. */
  timezone: string;
  /** A BCP 47 language tag, such as `de-DE`. */
  locale: string;
}

/** The longest language tag the host takes from a page. */
export const MAX_LOCALE_LENGTH = 35;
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
 * What a page said of its place in the segments of its stream's address
 * after what it can do: the language tag first, then the zone's parts. Each
 * field that passes is returned; one that does not is left out.
 */
export function placeSaid(segments: readonly string[]): Partial<Place> {
  const locale = localeSaid(segments[0]);
  const timezone = zoneSaid(segments.slice(1));
  return { ...(timezone === undefined ? {} : { timezone }), ...(locale === undefined ? {} : { locale }) };
}

/** The place a session runs in: what the page said, and the host's own for every field it did not say. */
export function placeOf(said: Partial<Place>, own: Place): Place {
  return { timezone: said.timezone ?? own.timezone, locale: said.locale ?? own.locale };
}

export function samePlace(a: Place, b: Place): boolean {
  return a.timezone === b.timezone && a.locale === b.locale;
}

/** The host's own place, from this process's `Intl`, with the runtime's defaults where it gives none. */
export function hostPlace(): Place {
  let timezone = 'UTC';
  let locale = 'en-US';
  try {
    const resolved = new Intl.DateTimeFormat().resolvedOptions();
    if (typeof resolved.timeZone === 'string' && resolved.timeZone !== '') timezone = resolved.timeZone;
    if (typeof resolved.locale === 'string' && resolved.locale !== '') locale = resolved.locale;
  } catch {
    // The runtime's defaults apply.
  }
  return { timezone, locale };
}
