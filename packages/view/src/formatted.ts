/**
 * The reader of formatted text: the small subset of Markdown that a
 * `core:text` with `format: "markdown"` shows (contracts.md, section 8.3).
 * It turns a value into blocks and runs of text, as plain JSON that the node
 * carries for painters, so that no painter reads the markup itself.
 *
 * Read: paragraphs and line breaks; strong (`**`), emphasis (`*`, `_`) and
 * code (`` ` ``) in a line; headings of levels 1 to 3 (deeper ones as 3);
 * lists with `-` or `*` and numbered lists (`1.`), with one level inside an
 * item (deeper ones drawn at that level); fenced blocks of code; quotations
 * (`>`); rules (`---`); links (`[words](address)` and `<address>`); and pipe
 * tables with a header row. Everything else is shown as the characters it is.
 *
 * The reader is pure and never throws. It reads at most
 * `FORMATTED_TEXT_LIMITS.characters` characters, keeps at most `blocks`
 * blocks and list items, reads containers (quotations and list items) at most
 * `nesting` deep, and keeps at most `tableRows` rows and `tableColumns`
 * columns of a table; what is beyond is counted in `leftOut`. Its time is
 * linear in the length read: it uses no pattern that can backtrack, and
 * each character is looked at a bounded number of times.
 */
/** What a formatted text shows at most. */
export const FORMATTED_TEXT_LIMITS = Object.freeze({ characters: 20_000, blocks: 500, nesting: 5, tableRows: 100, tableColumns: 12 });

export type FormattedLimits = { readonly [K in keyof typeof FORMATTED_TEXT_LIMITS]: number };

/** A piece of a line with one look. `link` is a position in the text's `links`; a link whose address is refused has none. */
export interface FormattedRun {
  text: string;
  strong?: true;
  emphasis?: true;
  code?: true;
  link?: number;
}

export type FormattedBlock =
  | { kind: 'paragraph'; runs: FormattedRun[] }
  | { kind: 'heading'; level: 1 | 2 | 3; runs: FormattedRun[] }
  | { kind: 'list'; ordered: boolean; start: number; items: FormattedBlock[][] }
  | { kind: 'code'; text: string }
  | { kind: 'quote'; blocks: FormattedBlock[] }
  | { kind: 'rule' }
  | { kind: 'table'; align: ('start' | 'center' | 'end' | null)[]; header: FormattedRun[][]; rows: FormattedRun[][][] };

export interface FormattedText {
  blocks: FormattedBlock[];
  /** The addresses of the links, each one that the link rules accept. */
  links: string[];
  /** What the bounds left out: characters not read, blocks and list items not kept, table rows and columns not kept, and containers nested too deep to be read. */
  leftOut: { characters: number; blocks: number; rows: number; columns: number; nesting: number };
}

interface Reader {
  readonly limits: FormattedLimits;
  readonly accepts: (address: string) => boolean;
  kept: number;
  links: string[];
  leftOut: FormattedText['leftOut'];
}

/**
 * Reads a formatted text. `acceptsLink` is the rule a link's address must
 * pass to be a link, the same rule `core:link` applies to its `url`; a link
 * it refuses keeps its words, drawn as text.
 */
export function readFormattedText(value: string, acceptsLink: (address: string) => boolean, limits: FormattedLimits = FORMATTED_TEXT_LIMITS): FormattedText {
  const r: Reader = { limits, accepts: acceptsLink, kept: 0, links: [], leftOut: { characters: 0, blocks: 0, rows: 0, columns: 0, nesting: 0 } };
  let text = typeof value === 'string' ? value : '';
  if (text.length > limits.characters) {
    let end = limits.characters;
    // Never cut between the two halves of one character.
    if (isHigh(text.charCodeAt(end - 1))) end--;
    r.leftOut.characters = text.length - end;
    text = text.slice(0, end);
  }
  let blocks: FormattedBlock[];
  try {
    blocks = readBlocks(r, linesOf(text), 0, 1);
  } catch {
    // The reader has no path that throws; were one found, the text is shown as one paragraph of its characters.
    blocks = text.trim() === '' ? [] : [{ kind: 'paragraph', runs: [{ text }] }];
  }
  return { blocks, links: r.links, leftOut: r.leftOut };
}

// Lines

function isHigh(c: number): boolean {
  return c >= 0xd800 && c <= 0xdbff;
}

/** The lines of a text, with tabs at their start turned into spaces to the next multiple of four. */
function linesOf(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  const n = text.length;
  for (let i = 0; i <= n; i++) {
    const c = i < n ? text.charCodeAt(i) : 10;
    if (c !== 10 && c !== 13) continue;
    out.push(expandTabs(text.slice(start, i)));
    if (c === 13 && i + 1 < n && text.charCodeAt(i + 1) === 10) i++;
    start = i + 1;
  }
  return out;
}

function expandTabs(line: string): string {
  if (line.indexOf('\t') < 0) return line;
  let col = 0;
  let i = 0;
  let lead = '';
  for (; i < line.length; i++) {
    const c = line[i];
    if (c === ' ') {
      lead += ' ';
      col++;
    } else if (c === '\t') {
      const to = col + 4 - (col % 4);
      lead += ' '.repeat(to - col);
      col = to;
    } else break;
  }
  return lead + line.slice(i);
}

function indentOf(line: string): number {
  let i = 0;
  while (i < line.length && line.charCodeAt(i) === 32) i++;
  return i;
}

function isBlank(line: string): boolean {
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i);
    if (c !== 32 && c !== 9) return false;
  }
  return true;
}

/** The line without the spaces of its indent, when it is indented by at most three spaces; otherwise `undefined`. */
function body(line: string): string | undefined {
  const i = indentOf(line);
  return i > 3 ? undefined : line.slice(i);
}

function fenceOf(t: string): number {
  let n = 0;
  while (n < t.length && t.charCodeAt(n) === 96) n++;
  if (n < 3) return 0;
  // A language word may follow; a backtick after the fence makes it text.
  return t.indexOf('`', n) >= 0 ? 0 : n;
}

function headingOf(t: string): number {
  let n = 0;
  while (n < t.length && n < 7 && t.charCodeAt(n) === 35) n++;
  if (n === 0 || n > 6) return 0;
  return n === t.length || t[n] === ' ' ? n : 0;
}

function isRule(t: string): boolean {
  const c = t[0];
  if (c !== '-' && c !== '*' && c !== '_') return false;
  let count = 0;
  for (let i = 0; i < t.length; i++) {
    if (t[i] === c) count++;
    else if (t[i] !== ' ') return false;
  }
  return count >= 3;
}

interface Marker {
  ordered: boolean;
  /** The bullet character, or `.` for a numbered item. */
  bullet: string;
  start: number;
  /** Where the item's own text begins, from the start of the line. */
  content: number;
  /** The indent of the marker. */
  indent: number;
}

function markerOf(line: string): Marker | undefined {
  const indent = indentOf(line);
  if (indent > 3) return undefined;
  const t = line.slice(indent);
  let width = 0;
  let ordered = false;
  let bullet = '';
  let start = 1;
  if (t[0] === '-' || t[0] === '*') {
    width = 1;
    bullet = t[0];
  } else {
    let d = 0;
    while (d < t.length && d < 10 && t.charCodeAt(d) >= 48 && t.charCodeAt(d) <= 57) d++;
    if (d === 0 || d > 9 || t[d] !== '.') return undefined;
    ordered = true;
    bullet = '.';
    start = Number(t.slice(0, d));
    width = d + 1;
  }
  if (width < t.length && t[width] !== ' ') return undefined;
  let spaces = 0;
  while (width + spaces < t.length && t[width + spaces] === ' ') spaces++;
  // An item's text starts one space after the marker when more than four follow, or when there is no text.
  if (spaces === 0 || spaces > 4 || width + spaces === t.length) spaces = 1;
  return { ordered, bullet, start, content: indent + width + spaces, indent };
}

function sameList(a: Marker, b: Marker): boolean {
  return a.ordered === b.ordered && a.bullet === b.bullet;
}

/** Whether a line starts a block that ends a paragraph. A numbered item does only when it is numbered 1; an empty item does not. */
function interrupts(lines: readonly string[], i: number, depth: number, r: Reader): boolean {
  const t = body(lines[i]!);
  if (t === undefined) return false;
  if (fenceOf(t) > 0 || headingOf(t) > 0 || isRule(t)) return true;
  if (depth < r.limits.nesting) {
    if (t[0] === '>') return true;
    const m = markerOf(lines[i]!);
    if (m !== undefined && !isBlank(lines[i]!.slice(m.content)) && (!m.ordered || m.start === 1)) return true;
  }
  return tableAt(lines, i) !== undefined;
}

/** Keeps one more block or list item when the bound allows it. */
function keep(r: Reader): boolean {
  if (r.kept < r.limits.blocks) {
    r.kept++;
    return true;
  }
  r.leftOut.blocks++;
  return false;
}

// Blocks

function readBlocks(r: Reader, lines: readonly string[], depth: number, listLevel: number): FormattedBlock[] {
  const out: FormattedBlock[] = [];
  const push = (b: FormattedBlock): void => {
    if (keep(r)) out.push(b);
  };
  let i = 0;
  const n = lines.length;
  while (i < n) {
    const line = lines[i]!;
    if (isBlank(line)) {
      i++;
      continue;
    }
    const t = body(line);
    if (t !== undefined) {
      const fence = fenceOf(t);
      if (fence > 0) {
        const indent = line.length - t.length;
        const code: string[] = [];
        i++;
        while (i < n) {
          const c = body(lines[i]!);
          if (c !== undefined && countTicks(c) >= fence && isBlank(c.slice(countTicks(c)))) {
            i++;
            break;
          }
          const l = lines[i]!;
          code.push(l.slice(Math.min(indent, indentOf(l))));
          i++;
        }
        push({ kind: 'code', text: code.join('\n') });
        continue;
      }
      const hashes = headingOf(t);
      if (hashes > 0) {
        push({ kind: 'heading', level: Math.min(3, hashes) as 1 | 2 | 3, runs: readInline(r, headingText(t.slice(hashes))) });
        i++;
        continue;
      }
      if (isRule(t)) {
        push({ kind: 'rule' });
        i++;
        continue;
      }
      if (t[0] === '>') {
        if (depth < r.limits.nesting) {
          const inner: string[] = [];
          while (i < n) {
            const q = body(lines[i]!);
            if (q === undefined || q[0] !== '>') break;
            inner.push(q.slice(q[1] === ' ' ? 2 : 1));
            i++;
          }
          const keepIt = keep(r);
          const blocks = readBlocks(r, inner, depth + 1, listLevel);
          if (keepIt) out.push({ kind: 'quote', blocks });
          continue;
        }
        r.leftOut.nesting++;
      }
      const m = markerOf(line);
      if (m !== undefined) {
        if (depth < r.limits.nesting) {
          i = readList(r, lines, i, m, depth, listLevel, out);
          continue;
        }
        r.leftOut.nesting++;
      }
      const table = tableAt(lines, i);
      if (table !== undefined) {
        i = readTable(r, lines, i, table, push);
        continue;
      }
    }
    // A paragraph: this line and the ones after it, up to a blank line or a line that starts another block.
    const para: string[] = [line.trim()];
    i++;
    while (i < n && !isBlank(lines[i]!) && !interrupts(lines, i, depth, r)) {
      para.push(lines[i]!.trim());
      i++;
    }
    push({ kind: 'paragraph', runs: readInline(r, para.join('\n')) });
  }
  return out;
}

function countTicks(t: string): number {
  let n = 0;
  while (n < t.length && t.charCodeAt(n) === 96) n++;
  return n;
}

/** A heading's words, without a closing run of `#` that follows a space. */
function headingText(rest: string): string {
  let s = rest.trim();
  let end = s.length;
  while (end > 0 && s[end - 1] === '#') end--;
  if (end === 0) return '';
  if (end < s.length && s[end - 1] === ' ') s = s.slice(0, end);
  return s.trim();
}

function readList(r: Reader, lines: readonly string[], at: number, first: Marker, depth: number, listLevel: number, out: FormattedBlock[]): number {
  const n = lines.length;
  const keepIt = keep(r);
  const items: FormattedBlock[][] = [];
  let i = at;
  let m: Marker | undefined = first;
  while (m !== undefined) {
    const need = Math.min(m.content, m.indent + 2);
    const own: string[] = [lines[i]!.slice(Math.min(m.content, lines[i]!.length))];
    i++;
    while (i < n) {
      const l = lines[i]!;
      if (isBlank(l)) {
        let k = i;
        while (k < n && isBlank(lines[k]!)) k++;
        if (k < n && indentOf(lines[k]!) >= need) {
          for (; i < k; i++) own.push('');
          continue;
        }
        break;
      }
      const ind = indentOf(l);
      if (ind < need) break;
      own.push(l.slice(Math.min(ind, m.content)));
      i++;
    }
    const keepItem = keep(r);
    let blocks = readBlocks(r, own, depth + 1, listLevel + 1);
    if (listLevel >= 2) {
      // Deeper lists are drawn at this level: their items follow the item they were in.
      const lifted: FormattedBlock[][] = [];
      blocks = blocks.filter((b) => {
        if (b.kind !== 'list') return true;
        lifted.push(...b.items);
        return false;
      });
      if (keepItem) items.push(blocks, ...lifted);
    } else if (keepItem) items.push(blocks);
    let k = i;
    while (k < n && isBlank(lines[k]!)) k++;
    const next = k < n ? markerOf(lines[k]!) : undefined;
    if (next !== undefined && sameList(first, next) && next.indent <= first.indent + 1 && next.indent + 1 >= first.indent) {
      i = k;
      m = next;
    } else m = undefined;
  }
  if (keepIt) out.push({ kind: 'list', ordered: first.ordered, start: first.start, items });
  return i;
}

// Tables

interface TableHead {
  header: string[];
  align: ('start' | 'center' | 'end' | null)[];
}

/** A table whose header row is line `i`: a row with a pipe, followed by a row of dashes with the same number of cells. */
function tableAt(lines: readonly string[], i: number): TableHead | undefined {
  if (i + 1 >= lines.length) return undefined;
  const head = lines[i]!;
  const rule = lines[i + 1]!;
  if (head.indexOf('|') < 0 || rule.indexOf('|') < 0 || body(head) === undefined || body(rule) === undefined) return undefined;
  const cells = splitRow(rule);
  const align: ('start' | 'center' | 'end' | null)[] = [];
  for (const c of cells) {
    const left = c.startsWith(':');
    const right = c.endsWith(':') && c.length > 1;
    const dashes = c.slice(left ? 1 : 0, right ? c.length - 1 : c.length);
    if (dashes.length === 0) return undefined;
    for (let k = 0; k < dashes.length; k++) if (dashes[k] !== '-') return undefined;
    align.push(left && right ? 'center' : right ? 'end' : left ? 'start' : null);
  }
  const header = splitRow(head);
  if (header.length !== cells.length || cells.length === 0) return undefined;
  return { header, align };
}

/**
 * The cells of a table row: split at each pipe that is neither escaped with
 * a backslash nor inside code, without a pipe at the start or the end. An
 * escaped pipe is a pipe in its cell.
 */
function splitRow(line: string): string[] {
  const s = line.trim();
  const ends = closingTicks(s);
  const cells: string[] = [];
  let cell = '';
  let i = s[0] === '|' ? 1 : 0;
  let last = s.length;
  if (last > i && s[last - 1] === '|' && s[last - 2] !== '\\') last--;
  while (i < last) {
    const c = s[i]!;
    if (c === '\\' && s[i + 1] === '|') {
      cell += '|';
      i += 2;
    } else if (c === '`') {
      const run = countTicksAt(s, i);
      const close = ends.get(i);
      const to = close !== undefined && close + run <= last ? close + run : i + run;
      cell += s.slice(i, to);
      i = to;
    } else if (c === '|') {
      cells.push(cell.trim());
      cell = '';
      i++;
    } else {
      cell += c;
      i++;
    }
  }
  cells.push(cell.trim());
  return cells;
}

function countTicksAt(s: string, i: number): number {
  let n = 0;
  while (i + n < s.length && s.charCodeAt(i + n) === 96) n++;
  return n;
}

/** For each run of backticks, where the next run of the same length starts: the end of a code span that it opens. */
function closingTicks(s: string): Map<number, number> {
  const runs: [number, number][] = [];
  for (let i = 0; i < s.length; ) {
    if (s.charCodeAt(i) !== 96) {
      i++;
      continue;
    }
    const n = countTicksAt(s, i);
    runs.push([i, n]);
    i += n;
  }
  const out = new Map<number, number>();
  const nextOf = new Map<number, number>();
  for (let k = runs.length - 1; k >= 0; k--) {
    const [at, n] = runs[k]!;
    const next = nextOf.get(n);
    if (next !== undefined) out.set(at, next);
    nextOf.set(n, at);
  }
  return out;
}

function readTable(r: Reader, lines: readonly string[], at: number, head: TableHead, push: (b: FormattedBlock) => void): number {
  const max = r.limits.tableColumns;
  const width = Math.min(head.header.length, max);
  if (head.header.length > max) r.leftOut.columns += head.header.length - max;
  const fit = (cells: string[]): FormattedRun[][] => {
    const out: FormattedRun[][] = [];
    for (let c = 0; c < width; c++) out.push(c < cells.length ? readInline(r, cells[c]!) : []);
    return out;
  };
  const header = fit(head.header);
  const rows: FormattedRun[][][] = [];
  let i = at + 2;
  while (i < lines.length && !isBlank(lines[i]!) && lines[i]!.indexOf('|') >= 0) {
    if (rows.length < r.limits.tableRows) rows.push(fit(splitRow(lines[i]!)));
    else r.leftOut.rows++;
    i++;
  }
  push({ kind: 'table', align: head.align.slice(0, width), header, rows });
  return i;
}

// Runs

type Token =
  | { t: 'text'; s: string }
  | { t: 'code'; s: string }
  | { t: 'open'; s: string; image: boolean; at: number }
  | { t: 'delim'; s: string; kind: string; open: boolean; close: boolean; pair?: number; closes?: boolean }
  | { t: 'link'; words: Token[]; href: number | undefined; address: string };

const ASCII_PUNCT = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';
const PUNCT = /[\p{P}\p{S}]/u;
const SPACE = /\s/u;
const AUTOLINK = ['http://', 'https://', 'mailto:', 'tel:'];
const MAX_ADDRESS = 2048;

function charBefore(s: string, i: number): string | undefined {
  if (i <= 0) return undefined;
  const lo = s.charCodeAt(i - 1);
  if (lo >= 0xdc00 && lo <= 0xdfff && i >= 2 && isHigh(s.charCodeAt(i - 2))) return s.slice(i - 2, i);
  return s[i - 1];
}

function charAt(s: string, i: number): string | undefined {
  if (i >= s.length) return undefined;
  return isHigh(s.charCodeAt(i)) && i + 1 < s.length ? s.slice(i, i + 2) : s[i];
}

function space(c: string | undefined): boolean {
  return c === undefined || SPACE.test(c);
}

function punct(c: string | undefined): boolean {
  return c !== undefined && PUNCT.test(c);
}

function asciiWord(c: string | undefined): boolean {
  return c !== undefined && /^[A-Za-z0-9]$/.test(c);
}

/** Where a link's address ends in `s` from `i`, just after `(`: the position of the closing `)`, with the address; or `undefined`. */
function addressAt(s: string, i: number): { end: number; address: string } | undefined {
  let k = i;
  while (k < s.length && (s[k] === ' ' || s[k] === '\t')) k++;
  const from = k;
  let depth = 0;
  for (; k < s.length && k - from <= MAX_ADDRESS; k++) {
    const c = s[k]!;
    if (c === '(') {
      if (depth === 1) return undefined;
      depth++;
    } else if (c === ')') {
      if (depth === 0) break;
      depth--;
    } else if (SPACE.test(c) || c === '<' || c === '>' || c === '[' || c === ']' || c === '`') break;
  }
  const address = s.slice(from, k);
  while (k < s.length && (s[k] === ' ' || s[k] === '\t')) k++;
  if (s[k] !== ')' || address === '' || depth !== 0) return undefined;
  return { end: k, address };
}

function readInline(r: Reader, s: string): FormattedRun[] {
  const ends = closingTicks(s);
  const tokens: Token[] = [];
  const openers: number[] = [];
  let text = '';
  const flush = (): void => {
    if (text !== '') tokens.push({ t: 'text', s: text });
    text = '';
  };
  let i = 0;
  const n = s.length;
  while (i < n) {
    const c = s[i]!;
    if (c === '\\' && i + 1 < n && ASCII_PUNCT.includes(s[i + 1]!)) {
      text += s[i + 1];
      i += 2;
      continue;
    }
    if (c === '`') {
      const run = countTicksAt(s, i);
      const close = ends.get(i);
      if (close === undefined) {
        text += s.slice(i, i + run);
        i += run;
        continue;
      }
      flush();
      let code = s.slice(i + run, close).replace(/\n/g, ' ');
      if (code.length >= 2 && code[0] === ' ' && code[code.length - 1] === ' ' && code.trim() !== '') code = code.slice(1, -1);
      tokens.push({ t: 'code', s: code });
      i = close + run;
      continue;
    }
    if (c === '<') {
      const lower = s.slice(i + 1, i + 9).toLowerCase();
      if (AUTOLINK.some((p) => lower.startsWith(p))) {
        let k = i + 1;
        while (k < n && k - i <= MAX_ADDRESS + 1 && s[k] !== '>' && s[k] !== '<' && !SPACE.test(s[k]!)) k++;
        if (s[k] === '>') {
          flush();
          const address = s.slice(i + 1, k);
          tokens.push({ t: 'link', words: [{ t: 'text', s: address }], href: linkIndex(r, address), address });
          i = k + 1;
          continue;
        }
      }
      text += c;
      i++;
      continue;
    }
    if (c === '[') {
      flush();
      // An image (`![...](...)`) is not read: it is shown as its characters.
      const image = i > 0 && s[i - 1] === '!' && !(i > 1 && s[i - 2] === '\\');
      openers.push(tokens.length);
      tokens.push({ t: 'open', s: '[', image, at: i });
      i++;
      continue;
    }
    if (c === ']' && openers.length > 0) {
      const dest = s[i + 1] === '(' ? addressAt(s, i + 2) : undefined;
      const from = openers.pop()!;
      if (dest === undefined) {
        text += c;
        i++;
        continue;
      }
      flush();
      const opener = tokens[from] as Extract<Token, { t: 'open' }>;
      const words = tokens.splice(from);
      words.shift();
      // No link holds another, so every earlier opening bracket is shown as it is.
      openers.length = 0;
      if (opener.image) tokens.push({ t: 'text', s: s.slice(opener.at, dest.end + 1) });
      else tokens.push({ t: 'link', words: words.length > 0 ? words : [{ t: 'text', s: dest.address }], href: linkIndex(r, dest.address), address: dest.address });
      i = dest.end + 1;
      continue;
    }
    if (c === '*' || c === '_') {
      let k = i;
      while (k < n && s[k] === c) k++;
      const len = k - i;
      const run = s.slice(i, k);
      if ((c === '*' && len <= 3) || (c === '_' && len === 1)) {
        const before = charBefore(s, i);
        const after = charAt(s, k);
        const left = !space(after) && (!punct(after) || space(before) || punct(before));
        const right = !space(before) && (!punct(before) || space(after) || punct(after));
        let open: boolean;
        let close: boolean;
        if (len === 1) {
          // Single emphasis never starts or ends inside a word, so 2*3*4 and snake_case stay as they are.
          open = left && (!right || punct(before));
          close = right && (!left || punct(after));
        } else {
          // Strong may sit inside a word (as in text without spaces between words), but not between two ASCII letters or digits, so 2**10 stays.
          const inWord = asciiWord(before) && asciiWord(after);
          open = left && !inWord;
          close = right && !inWord;
        }
        if (open || close) {
          flush();
          tokens.push({ t: 'delim', s: run, kind: `${c}${len}`, open, close });
          i = k;
          continue;
        }
      }
      text += run;
      i = k;
      continue;
    }
    text += c;
    i++;
  }
  flush();
  const out: FormattedRun[] = [];
  emit(tokens, { strong: 0, emphasis: 0, link: undefined }, out);
  return merge(out);
}

function linkIndex(r: Reader, address: string): number | undefined {
  if (!r.accepts(address)) return undefined;
  r.links.push(address);
  return r.links.length - 1;
}

interface Marks {
  strong: number;
  emphasis: number;
  link: number | undefined;
}

/**
 * Pairs the delimiters of one list of tokens: a closer takes the nearest
 * opener of its own kind, and openers between them are shown as they are.
 * Each opener has a stack of its kind, so pairing is linear.
 */
function pair(tokens: Token[]): void {
  interface Entry {
    at: number;
    alive: boolean;
  }
  const stack: Entry[] = [];
  const byKind = new Map<string, Entry[]>();
  tokens.forEach((tok, at) => {
    if (tok.t !== 'delim') return;
    if (tok.close) {
      const mine = byKind.get(tok.kind);
      while (mine !== undefined && mine.length > 0 && !mine[mine.length - 1]!.alive) mine.pop();
      const opener = mine !== undefined && mine.length > 0 ? mine.pop()! : undefined;
      if (opener !== undefined) {
        while (stack.length > 0) {
          const top = stack.pop()!;
          top.alive = false;
          if (top === opener) break;
        }
        (tokens[opener.at] as Extract<Token, { t: 'delim' }>).pair = at;
        tok.pair = opener.at;
        tok.closes = true;
        return;
      }
    }
    if (tok.open) {
      const e: Entry = { at, alive: true };
      stack.push(e);
      let mine = byKind.get(tok.kind);
      if (mine === undefined) byKind.set(tok.kind, (mine = []));
      mine.push(e);
    }
  });
}

function emit(tokens: Token[], marks: Marks, out: FormattedRun[]): void {
  pair(tokens);
  const m: Marks = { ...marks };
  const run = (text: string, code = false): void => {
    if (text === '') return;
    const x: FormattedRun = { text };
    if (m.strong > 0) x.strong = true;
    if (m.emphasis > 0) x.emphasis = true;
    if (code) x.code = true;
    if (m.link !== undefined) x.link = m.link;
    out.push(x);
  };
  for (const tok of tokens) {
    switch (tok.t) {
      case 'text':
      case 'open':
        run(tok.s);
        break;
      case 'code':
        run(tok.s, true);
        break;
      case 'link':
        emit(tok.words, { ...m, link: tok.href }, out);
        break;
      case 'delim': {
        if (tok.pair === undefined) {
          run(tok.s);
          break;
        }
        const d = tok.closes === true ? -1 : 1;
        if (tok.kind === '*2' || tok.kind === '*3') m.strong += d;
        if (tok.kind === '*1' || tok.kind === '_1' || tok.kind === '*3') m.emphasis += d;
        break;
      }
    }
  }
}

function merge(runs: FormattedRun[]): FormattedRun[] {
  const out: FormattedRun[] = [];
  for (const x of runs) {
    const last = out[out.length - 1];
    if (last !== undefined && last.strong === x.strong && last.emphasis === x.emphasis && last.code === x.code && last.link === x.link) last.text += x.text;
    else out.push(x);
  }
  return out;
}
