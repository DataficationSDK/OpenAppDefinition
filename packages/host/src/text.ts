/**
 * Text that comes from a definition or a catalog, made safe to print on a
 * terminal. Escape sequences (CSI, OSC, DCS and the rest) are removed whole,
 * every other control character becomes a space, and characters that change
 * text direction or are invisible are removed, so an app cannot move the
 * cursor, recolour or clear the screen, rewrite an earlier line or forge a
 * prompt.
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
    [0x200b, 0x200f],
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
