/**
 * The person's languages for an app shown in the chat: what an app that
 * carries its texts in several languages chooses the language it shows
 * from. The page reaches nothing else to know them.
 */

/** The page's own languages, in order of preference, read defensively. */
export function pageLanguages(view: unknown = globalThis): string[] {
  try {
    const nav = (view as { navigator?: { languages?: unknown; language?: unknown } } | null)?.navigator;
    const list = Array.isArray(nav?.languages) ? nav.languages : typeof nav?.language === 'string' ? [nav.language] : [];
    return list.filter((l): l is string => typeof l === 'string' && l !== '' && l.length <= 64).slice(0, 64);
  } catch {
    return [];
  }
}

/** The page's own time zone, or undefined where it cannot be read. */
export function pageZone(): string | undefined {
  try {
    const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === 'string' && zone !== '' ? zone : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The person's languages for an app of the page, in order: the locale the
 * chat's host says (`locale`), then the page's own languages, each once
 * (compared without regard to case).
 */
export function personLanguages(locale?: string, page: readonly string[] = pageLanguages()): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const tag of [...(typeof locale === 'string' && locale !== '' ? [locale] : []), ...page]) {
    const k = tag.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(tag);
  }
  return out.slice(0, 64);
}
