/**
 * Making untrusted text safe to print, colour, and JSON output.
 *
 * Names, descriptions, reasons, diagnostic messages, file paths and error
 * messages can all carry text from a file that anyone may have written. A
 * terminal acts on escape sequences and control characters, so such text
 * could repaint the screen, hide a line, or forge a prompt. Every string
 * printed for people passes through `inline` (one line) or `block` (several
 * lines), which replace those characters with visible escapes such as
 * `\u001b`. Showing them, rather than dropping them, lets a reader see that
 * the file holds something unusual. Two kinds are treated otherwise. Direction
 * marks and isolates are dropped from printed text: a text an app puts
 * together holds isolates around the values it inserts, and they say nothing
 * to a reader of a terminal (JSON output still escapes them, so its values
 * are unchanged). The zero width non-joiner and joiner (U+200C, U+200D) are
 * kept as they are: they are part of how Persian and other languages are
 * written, and of emoji made of several.
 */
import type { Io } from './types.ts';

/**
 * Characters of the Unicode categories for format characters (`Cf`: the
 * soft hyphen, invisible operators, tag characters and the like), private
 * use (`Co`) and unassigned code points (`Cn`), and the Hangul fillers, which
 * show as nothing or as whatever a font chooses.
 */
const INVISIBLE = /^[\p{Cf}\p{Co}\p{Cn}\u115f\u1160\u3164\uffa0]$/u;

/** True for characters that must not reach a terminal as they are. */
function unsafe(c: number): boolean {
  return (
    c < 0x20 ||
    (c >= 0x7f && c <= 0x9f) ||
    c === 0x2028 ||
    c === 0x2029 ||
    // Direction marks, embeddings, overrides and isolates, which reorder what is shown.
    c === 0x061c ||
    c === 0x200e ||
    c === 0x200f ||
    (c >= 0x202a && c <= 0x202e) ||
    (c >= 0x2066 && c <= 0x2069) ||
    // Zero-width and invisible characters, which hide text. The joiners U+200C and U+200D are written text, and kept.
    c === 0x200b ||
    c === 0x2060 ||
    c === 0x180e ||
    c === 0xfeff ||
    // Lone surrogates cannot be encoded and would be replaced unpredictably.
    (c >= 0xd800 && c <= 0xdfff) ||
    (c >= 0xa0 && c !== 0x200c && c !== 0x200d && INVISIBLE.test(String.fromCodePoint(c)))
  );
}

/** Direction marks and isolates: dropped from printed text rather than shown as escapes. */
function directionMark(c: number): boolean {
  return c === 0x061c || c === 0x200e || c === 0x200f || (c >= 0x2066 && c <= 0x2069);
}

function escapeChar(c: number): string {
  if (c === 0x0a) return '\\n';
  if (c === 0x0d) return '\\r';
  if (c === 0x09) return '\\t';
  return c > 0xffff ? `\\u{${c.toString(16)}}` : `\\u${c.toString(16).padStart(4, '0')}`;
}

/** A character as JSON escapes it: one `\u` escape per UTF-16 code unit. */
function jsonEscape(ch: string): string {
  let out = '';
  for (let i = 0; i < ch.length; i++) out += `\\u${ch.charCodeAt(i).toString(16).padStart(4, '0')}`;
  return out;
}

const SHORTENED = ' [shortened]';

function sanitize(text: string, keepNewlines: boolean, max: number): string {
  let out = '';
  let count = 0;
  for (const ch of text) {
    if (count >= max) return out + SHORTENED;
    const c = ch.codePointAt(0)!;
    if (keepNewlines && c === 0x0a) out += '\n';
    else if (directionMark(c)) continue;
    else if (unsafe(c)) out += escapeChar(c);
    else out += ch;
    count++;
  }
  return out;
}

/** Untrusted text for one line of terminal output: every control character becomes a visible escape. */
export function inline(text: unknown, max = 4000): string {
  return sanitize(String(text), false, max);
}

/** Untrusted text spanning several lines: line feeds are kept, every other control character becomes a visible escape. */
export function block(text: string, max = Number.POSITIVE_INFINITY): string {
  return sanitize(text, true, max);
}

/**
 * A refusal of the host for the terminal, with its code in brackets. A
 * message of one line is one line, the code at its end. A message of
 * several lines (the definition that does not pass its checks, with a line
 * for each finding) keeps its line breaks, and the code goes at the end of
 * its first line, before the colon that ends it, so that it is not read as
 * part of the last finding. Each line is untrusted text, as `inline` and
 * `block` print it.
 */
export function refusal(message: string, code: string, max = 2000): string {
  const named = (line: string): string => {
    const first = inline(line, max);
    return first.endsWith(':') ? `${first.slice(0, -1)} (${inline(code, 200)}):` : `${first} (${inline(code, 200)})`;
  };
  const at = message.indexOf('\n');
  if (at < 0) return `${inline(message, max)} (${inline(code, 200)})`;
  return `${named(message.slice(0, at))}\n${block(message.slice(at + 1), max)}`;
}

/**
 * Serializes a value as JSON for standard output. JSON escapes the C0
 * control characters itself; this also escapes DEL, the C1 controls, line
 * and paragraph separators, direction overrides and invisible characters,
 * which JSON permits raw but some terminals act on or show as nothing. Those
 * characters can occur only inside strings, so the result parses to the
 * same value.
 */
export function json(value: unknown): string {
  const text = JSON.stringify(value, null, 2) ?? 'null';
  let out = '';
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    out += c >= 0x20 && unsafe(c) ? jsonEscape(ch) : ch;
  }
  return `${out}\n`;
}

// Colour

export type Style = 'red' | 'yellow' | 'green' | 'bold' | 'dim' | 'cyan';

const CODES: Record<Style, [number, number]> = {
  red: [31, 39],
  yellow: [33, 39],
  green: [32, 39],
  cyan: [36, 39],
  bold: [1, 22],
  dim: [2, 22],
};

export type Paint = (style: Style, text: string) => string;

/** Colour for one stream: only on a terminal, and never when `NO_COLOR` is set or the terminal is `dumb`. */
export function painter(io: Io, stream: 'stdout' | 'stderr'): Paint {
  const on = io.isTTY[stream] === true && io.env['NO_COLOR'] === undefined && io.env['TERM'] !== 'dumb';
  if (!on) return (_style, text) => text;
  return (style, text) => {
    const [open, close] = CODES[style];
    return `\u001b[${open}m${text}\u001b[${close}m`;
  };
}
