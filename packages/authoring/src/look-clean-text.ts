/**
 * Text that came from a definition or a sample, cleaned for a terminal and
 * for a model as the host cleans text for a terminal (`terminalText`):
 * escape sequences removed whole, other control characters turned into
 * spaces, invisible and direction-changing characters removed, and the
 * joiners U+200C and U+200D kept, since Persian words and joined emoji need
 * them. Lines keep their indentation.
 *
 * This module reaches nothing of Node, so that a page can use it too. It
 * takes `terminalText` from the host package's own module for it, which
 * imports nothing, rather than from the package's index, which reaches Node.
 */
import { terminalText } from '@openappdefinition/host/text';

/**
 * A value as one line of text for a terminal or a model, at most `max`
 * characters (a longer one is cut and ends with `...`): direction marks and
 * isolates are removed with the other invisible characters (a text of an app
 * holds isolates around each value it inserts), and the joiners are kept.
 */
export function modelText(value: unknown, max = 2000): string {
  return terminalText(value, max);
}

/** The longest line kept; a longer one is cut with `...`. */
export const MAX_LINE = 4000;

/** One line, cleaned, keeping its leading spaces. */
export function cleanLine(line: string, max = MAX_LINE): string {
  const lead = /^ */.exec(line)?.[0] ?? '';
  return lead + modelText(line.slice(lead.length), max);
}

/** Several lines, each cleaned. */
export function cleanText(text: string, max = MAX_LINE): string {
  return text
    .split(/\r\n|\n|\r/)
    .map((l) => cleanLine(l, max))
    .join('\n');
}

/** The time zone a look's host gives every person, so that the same look gives the same text on every machine. */
export const LOOK_TIME_ZONE = 'UTC';

/** A short text for one line, cleaned. */
export function clean(value: unknown, max = 300): string {
  return modelText(value, max);
}
