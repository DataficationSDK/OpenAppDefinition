/**
 * Text that comes from a definition or a catalog, made safe to print on a
 * terminal. Escape sequences (CSI, OSC, DCS and the rest) are removed whole,
 * every other control character becomes a space, and characters that change
 * text direction or are invisible are removed, so an app cannot move the
 * cursor, recolour or clear the screen, rewrite an earlier line or forge a
 * prompt. Direction marks and isolates go too: a text an app puts together
 * holds isolates around the values it inserts, which a terminal does not
 * read. The zero width non-joiner and joiner (U+200C, U+200D) are kept: they
 * are part of how Persian and other languages are written, and of emoji
 * made of several.
 */

/** A character class from code point ranges, so the source holds no unusual characters. */
function charClass(ranges: readonly (readonly [number, number])[]): string {
  const hex = (n: number): string => `\\u{${n.toString(16)}}`;
  return `[${ranges.map(([a, b]) => (a === b ? hex(a) : `${hex(a)}-${hex(b)}`)).join('')}]`;
}

// ESC followed by a CSI, OSC, DCS, SOS, PM or APC sequence, or a two-character escape.
const ESCAPES = /\x1b(?:\[[0-?]*[ -/]*[@-~]?|[\]PX^_][^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c)?|[ -/]*[0-~]?)/g;
// The single-byte C1 forms of CSI, OSC, DCS, SOS, PM and APC with what follows them.
const C1_SEQUENCES = /\x9b[0-?]*[ -/]*[@-~]?|[\x90\x98\x9d\x9e\x9f][^\x07\x1b\x9c]*(?:\x07|\x9c)?/g;
const CONTROLS = new RegExp(
  charClass([
    [0x00, 0x1f],
    [0x7f, 0x9f],
    [0x2028, 0x2029],
  ]),
  'gu',
);
const INVISIBLE = new RegExp(
  charClass([
    [0xad, 0xad],
    [0x61c, 0x61c],
    [0x115f, 0x1160],
    [0x17b4, 0x17b5],
    [0x180e, 0x180e],
    [0x200b, 0x200b],
    [0x200e, 0x200f],
    [0x202a, 0x202e],
    [0x2060, 0x206f],
    [0x3164, 0x3164],
    [0xfe00, 0xfe0f],
    [0xfeff, 0xfeff],
    [0xffa0, 0xffa0],
    [0xfff9, 0xfffb],
  ]),
  'gu',
);

/** One line of text safe for a terminal, at most `max` characters. */
export function terminalText(value: unknown, max = 2000): string {
  let s = typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value);
  s = s.replace(ESCAPES, '').replace(C1_SEQUENCES, '').replace(CONTROLS, ' ').replace(INVISIBLE, '');
  s = s.replace(/ {2,}/g, ' ');
  const chars = [...s];
  return chars.length <= max ? s : `${chars.slice(0, Math.max(1, max - 1)).join('')}...`;
}

/** One decimal at most, without a trailing zero. */
function decimal(n: number): string {
  return String(Number(n.toFixed(1)));
}

/**
 * A number of bytes in a person's words, in KB or MB with one decimal at
 * most (a KB is 1024 bytes, an MB 1024 KB). A size is rounded up and a limit
 * (`limitWords`) rounded down, so that a size one byte over a limit never
 * reads as the limit itself.
 */
export function sizeWords(bytes: number, round: 'up' | 'down' = 'up'): string {
  const step = round === 'up' ? Math.ceil : Math.floor;
  if (bytes < 1024 * 1024) {
    const kb = step((bytes / 1024) * 10) / 10;
    return kb >= 1024 ? '1 MB' : `${decimal(kb)} KB`;
  }
  return `${decimal(step((bytes / (1024 * 1024)) * 10) / 10)} MB`;
}

/** A limit in a person's words, rounded down: see `sizeWords`. */
export function limitWords(bytes: number): string {
  return sizeWords(bytes, 'down');
}
