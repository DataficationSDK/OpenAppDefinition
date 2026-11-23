/**
 * Encodings the files provider reads and writes: strict base64 and CSV
 * (RFC 4180) with a first row of column headings.
 */
import { define, fail, isObject } from './util.ts';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const LOOKUP = new Map<string, number>([...ALPHABET].map((c, i) => [c, i]));

export function encodeBase64(bytes: Uint8Array): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]! + ALPHABET[(n >> 6) & 63]! + ALPHABET[n & 63]!;
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i]! << 16;
    out += `${ALPHABET[(n >> 18) & 63]!}${ALPHABET[(n >> 12) & 63]!}==`;
  } else if (rest === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out += `${ALPHABET[(n >> 18) & 63]!}${ALPHABET[(n >> 12) & 63]!}${ALPHABET[(n >> 6) & 63]!}=`;
  }
  return out;
}

/** Decodes standard base64 with padding; whitespace is ignored, anything else malformed is refused. */
export function decodeBase64(text: string): Uint8Array {
  const clean = text.replace(/[\t\n\r ]/g, '');
  if (clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) fail('the content is not valid base64');
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((clean.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c = [0, 1, 2, 3].map((k) => (clean[i + k] === '=' ? 0 : LOOKUP.get(clean[i + k]!)!));
    const n = (c[0]! << 18) | (c[1]! << 12) | (c[2]! << 6) | c[3]!;
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

const MAX_COLUMNS = 1000;
/** Most cells (rows times columns) read from or written as delimited text. */
export const MAX_CELLS = 1_000_000;
/** Most characters the list of objects read from delimited text may hold, keys counted once per row. */
export const MAX_RECORDS_TEXT = 16 * 1024 * 1024;

/** Parses delimited text into rows of cells. */
function parseRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let cellStarted = false;
  const endCell = (): void => {
    row.push(cell);
    if (row.length > MAX_COLUMNS) fail(`the file has more than ${MAX_COLUMNS} columns`);
    cell = '';
    cellStarted = false;
  };
  const endRow = (): void => {
    endCell();
    rows.push(row);
    row = [];
  };
  for (; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && !cellStarted && cell === '') {
      quoted = true;
      cellStarted = true;
    } else if (ch === delimiter) {
      endCell();
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRow();
    } else {
      cell += ch;
      cellStarted = true;
    }
  }
  if (quoted) fail('the file has a quoted value that is never closed');
  if (cell !== '' || cellStarted || row.length > 0) endRow();
  return rows;
}

/**
 * Reads CSV (or another delimiter) as a list of objects keyed by the first
 * row's headings. Every value is text; blank lines are skipped. Headings
 * must be present and unique.
 */
export function parseRecords(text: string, delimiter = ','): Record<string, string>[] {
  const rows = parseRows(text, delimiter).filter((r) => !(r.length === 1 && r[0] === ''));
  if (rows.length === 0) return [];
  const headings = rows[0]!.map((h) => h.trim());
  const seen = new Set<string>();
  for (const h of headings) {
    if (h === '') fail('the file has a column with no heading');
    if (seen.has(h)) fail(`the file has more than one column headed ${JSON.stringify(h.slice(0, 64))}`);
    seen.add(h);
  }
  // Every row becomes an object with every heading: refuse before building what a short file would make huge.
  const body = rows.length - 1;
  if (body * headings.length > MAX_CELLS) fail(`the file has more than ${MAX_CELLS} cells`);
  let size = 0;
  const perRow = headings.reduce((n, h) => n + h.length + 8, 0);
  for (let i = 1; i < rows.length; i++) {
    size += perRow;
    for (const cell of rows[i]!) size += cell.length;
    if (size > MAX_RECORDS_TEXT) fail('the file is too large to read as records');
  }
  return rows.slice(1).map((r) => {
    const out: Record<string, string> = {};
    headings.forEach((h, i) => define(out, h, r[i] ?? ''));
    return out;
  });
}

function cellText(value: unknown, guard: boolean, delimiter: string): string {
  let s: string;
  if (value === null || value === undefined) s = '';
  else if (typeof value === 'string') {
    // Spreadsheet programs run cells that start with these as formulas; a leading quote keeps them text.
    s = guard && /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  } else if (typeof value === 'number' || typeof value === 'boolean') s = String(value);
  else s = JSON.stringify(value);
  return /["\r\n]/.test(s) || s.includes(delimiter) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * Writes a list of objects as CSV, or with another delimiter such as a tab.
 * The headings are every field name in the order first seen; nested values
 * are written as JSON text. With `guard`, text that a spreadsheet would run
 * as a formula is prefixed with `'`.
 */
export function formatRecords(records: unknown, guard: boolean, delimiter = ','): string {
  if (!Array.isArray(records)) fail('with as records, content must be a list of objects');
  const headings: string[] = [];
  const seen = new Set<string>();
  for (const r of records) {
    if (!isObject(r)) fail('with as records, content must be a list of objects');
    for (const k of Object.keys(r)) {
      if (!seen.has(k)) {
        seen.add(k);
        headings.push(k);
        if (headings.length > MAX_COLUMNS) fail(`the records have more than ${MAX_COLUMNS} fields`);
      }
    }
  }
  if (records.length * headings.length > MAX_CELLS) fail(`the records have more than ${MAX_CELLS} cells`);
  const lines = [headings.map((h) => cellText(h, guard, delimiter)).join(delimiter)];
  for (const r of records as Record<string, unknown>[]) lines.push(headings.map((h) => cellText(Object.prototype.hasOwnProperty.call(r, h) ? r[h] : undefined, guard, delimiter)).join(delimiter));
  return `${lines.join('\r\n')}\r\n`;
}
