/**
 * The words an action says once it has been done (`done.message`, core.md
 * section 8), as a host gives them to whoever invoked it: plain text on one
 * line, cut at `DONE_MAX_CHARS` characters with an ellipsis.
 */

/** The most characters a done message keeps, the ellipsis that ends a longer one included. */
export const DONE_MAX_CHARS = 200;

/**
 * Characters that change the direction of text or are not seen: removed. The
 * joiners U+200C and U+200D are kept: Persian spelling and joined emoji need
 * them, and they cannot change the order of anything around them.
 */
const INVISIBLE = /[\u061c\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu;
/** Control characters and line or paragraph separators: read as a space. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/gu;

/**
 * A message as a host shows it: without invisible or direction-changing
 * characters (the joiners stay), every run of white space and control characters made one
 * space, trimmed. It is never markup: a reader shows it as text. Undefined
 * for a value that is not text, and for text that is empty once cleaned.
 */
export function oneLineMessage(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const line = value.replace(INVISIBLE, '').replace(CONTROL, ' ').replace(/\s+/gu, ' ').trim();
  return line === '' ? undefined : line;
}

/** `oneLineMessage`, cut at `DONE_MAX_CHARS` characters with an ellipsis. */
export function doneMessageText(value: unknown): string | undefined {
  const line = oneLineMessage(value);
  if (line === undefined) return undefined;
  const chars = [...line];
  return chars.length <= DONE_MAX_CHARS ? line : `${chars.slice(0, DONE_MAX_CHARS - 1).join('')}…`;
}
