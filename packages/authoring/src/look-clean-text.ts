/**
 * Text that came from a definition or a sample, cleaned for a terminal and
 * for a model (`modelText`): escape sequences removed whole, other control
 * characters turned into spaces, invisible and direction-changing
 * characters removed, and the joiners U+200C and U+200D kept, since Persian
 * words and joined emoji need them. Lines keep their indentation.
 *
 * This module reaches nothing of Node, so that a page can use it too.
 */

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
// Invisible and direction-changing characters: marks, embeddings, overrides and isolates among them. Not the joiners U+200C and U+200D.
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

/**
 * A value as one line of text for a terminal or a model, at most `max`
 * characters (a longer one is cut and ends with `...`): escape sequences
 * removed whole, other control characters and line breaks turned into
 * spaces, invisible and direction-changing characters removed (a text of an
 * app holds isolates around each value it inserts), the joiners U+200C and
 * U+200D kept, and runs of spaces made one.
 */
export function modelText(value: unknown, max = 2000): string {
  let s = typeof value === 'string' ? value : value === undefined || value === null ? '' : String(value);
  s = s.replace(ESCAPES, '').replace(C1_SEQUENCES, '').replace(CONTROLS, ' ').replace(INVISIBLE, '');
  s = s.replace(/ {2,}/g, ' ');
  const chars = [...s];
  return chars.length <= max ? s : `${chars.slice(0, Math.max(1, max - 1)).join('')}...`;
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
