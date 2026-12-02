/** Which way a text reads, for the controls that place and order text. */

const FIRST_STRONG_ISOLATE = '\u2068';
const POP_DIRECTIONAL_ISOLATE = '\u2069';
const LETTER = /\p{L}/u;

/** True for a code point of a script that is written right to left. */
export function isRightToLeftCharacter(codePoint: number): boolean {
  return (
    (codePoint >= 0x0590 && codePoint <= 0x08ff) ||
    (codePoint >= 0xfb1d && codePoint <= 0xfdff) ||
    (codePoint >= 0xfe70 && codePoint <= 0xfefc) ||
    (codePoint >= 0x10800 && codePoint <= 0x10fff) ||
    (codePoint >= 0x1e800 && codePoint <= 0x1efff)
  );
}

/** True when any character of the text belongs to a right-to-left script. */
export function holdsRightToLeft(text: string): boolean {
  for (const ch of text) if (isRightToLeftCharacter(ch.codePointAt(0) as number)) return true;
  return false;
}

/**
 * The direction of the first strong character of a text, or `null` when it
 * has none. A letter is strong, and so are the direction marks (U+200E left
 * to right; U+200F and U+061C right to left). What stands between an isolate
 * opener (U+2066 to U+2068) and the U+2069 that closes it, or the end of the
 * text when none does, is passed over, as a browser passes over it.
 */
export function firstStrong(text: string): 'ltr' | 'rtl' | null {
  let open = 0;
  for (const ch of text) {
    const codePoint = ch.codePointAt(0) as number;
    if (codePoint >= 0x2066 && codePoint <= 0x2068) {
      open += 1;
      continue;
    }
    if (codePoint === 0x2069) {
      if (open > 0) open -= 1;
      continue;
    }
    if (open > 0) continue;
    if (codePoint === 0x200e) return 'ltr';
    if (codePoint === 0x200f || codePoint === 0x061c) return 'rtl';
    if (LETTER.test(ch)) return isRightToLeftCharacter(codePoint) ? 'rtl' : 'ltr';
  }
  return null;
}

/**
 * The direction a text is ordered by: the direction of its language when
 * that is known, else that of its first strong character, else left to right.
 */
export function textDirection(text: string, known?: 'ltr' | 'rtl' | null): 'ltr' | 'rtl' {
  return known ?? firstStrong(text) ?? 'ltr';
}

/**
 * The text wrapped in a first strong isolate, so that it keeps its own order
 * inside text of another direction and cannot reorder what surrounds it. A
 * text with no right-to-left character comes back unchanged. For a string
 * that no element can wrap (text drawn in a plot, the string of a tooltip):
 * in HTML an element isolates instead.
 */
export function isolated(text: string): string {
  return holdsRightToLeft(text) ? `${FIRST_STRONG_ISOLATE}${text}${POP_DIRECTIONAL_ISOLATE}` : text;
}

/**
 * A number, an amount or a date as the host wrote it, wrapped in a first
 * strong isolate whatever it holds, so that a sign or a symbol stays with its
 * digits inside a string read from right to left. Only for a string that no
 * element can wrap, and only where the string is read right to left: in HTML
 * an element isolates instead.
 */
export function inOnePiece(text: string): string {
  return text === '' ? text : `${FIRST_STRONG_ISOLATE}${text}${POP_DIRECTIONAL_ISOLATE}`;
}
