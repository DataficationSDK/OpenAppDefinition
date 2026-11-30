/**
 * The time zone and locale of the person in front of a page, read once from
 * their browser, for a host that runs an app in the page (`env.timezone`,
 * `env.locale`) and for the painter that draws it. Both take them from the
 * same reading, so that a date an expression computes (`env.today`) and a
 * date the screen formats agree.
 */

/** A page's time zone and locale. */
export interface PagePlace {
  /** An IANA time zone, such as `America/New_York`; `UTC` when the browser gives none. */
  timeZone: string;
  /** A BCP 47 language tag, such as `de-DE`; `en-US` when the browser gives none. */
  locale: string;
}

/**
 * The page's own time zone (from `Intl`) and locale (`navigator.language`),
 * read with care: where the browser gives none, or gives something that is
 * not a zone or a locale tag, the runtime's own default stands in, so that
 * the host and the painter still agree.
 */
export function pagePlace(): PagePlace {
  let timeZone = 'UTC';
  let locale = 'en-US';
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof zone === 'string' && zone !== '') {
      new Intl.DateTimeFormat('en', { timeZone: zone });
      timeZone = zone;
    }
  } catch {
    // No usable zone: UTC.
  }
  try {
    const language = (globalThis as { navigator?: { language?: unknown } }).navigator?.language;
    if (typeof language === 'string' && language !== '') locale = Intl.getCanonicalLocales(language)[0] ?? locale;
  } catch {
    // No usable locale: en-US.
  }
  return { timeZone, locale };
}
