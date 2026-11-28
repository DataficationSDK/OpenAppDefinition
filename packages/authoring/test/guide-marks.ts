/**
 * Reading the marks of the guide's topics, for the tests that hold the guide
 * to the files it quotes and to the names the implementation knows.
 *
 * A fenced block says what it is in its info string:
 *
 *   ```json example=reading                  the whole example file
 *   ```json example=reading#/actions/addBook the value at that JSON Pointer
 *   ```json sample=weather                   the whole sample document (or a pointer into it)
 *   ```json records=helpdesk                 a sample document that gives the records of a
 *                                            core:records capability of that alias, which
 *                                            validateSample accepts
 *   ```json wrong=water#/state/today expect=expression.syntax
 *                                            put at that pointer of a copy of the example,
 *                                            the check reports that code
 *   ```json quiet=plants#/surfaces/visual/views/home/body/children/1
 *                                            put there the same way, the check
 *                                            reports nothing: a mistake no
 *                                            diagnostic warns of
 *   ```expr                                  one expression per line, each must parse
 *   ```expr true                             each also evaluates to true, reading nothing
 *   ```expr example=water                    each also checked as a derived value of the example
 *   ```expr example=reading#/actions/addBook/steps
 *                                            each also checked as a step of that list
 *   ```sh, ```text                           commands and plain text
 *
 * A table whose inline code in one column are expressions is preceded by a
 * comment line `<!-- expr column=N -->`, optionally with `true` and
 * `example=...` as for an `expr` block.
 */

export interface Fence {
  lang: string;
  attrs: Record<string, string>;
  body: string;
  /** Line number of the opening fence, from 1. */
  line: number;
}

export interface MarkedTable {
  column: number;
  attrs: Record<string, string>;
  /** The inline code spans of the marked column, one list per row. */
  cells: { line: number; spans: string[] }[];
}

export interface InlineSpan {
  text: string;
  line: number;
}

export interface ParsedTopic {
  fences: Fence[];
  tables: MarkedTable[];
  spans: InlineSpan[];
}

function attributes(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of text.trim().split(/\s+/)) {
    if (part === '') continue;
    const eq = part.indexOf('=');
    if (eq < 0) out[part] = '';
    else out[part.slice(0, eq)] = part.slice(eq + 1);
  }
  return out;
}

/** The inline code spans of one line of Markdown: `x`, and ``x`` for code that holds a backtick. */
export function inlineSpans(line: string): string[] {
  const out: string[] = [];
  const re = /``\s?(.+?)\s?``|`([^`]+)`/g;
  for (let m = re.exec(line); m !== null; m = re.exec(line)) out.push(m[1] ?? m[2]!);
  return out;
}

/** Splits a table row into its cells, ignoring pipes inside inline code and escaped pipes. */
function cellsOf(row: string): string[] {
  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < row.length; i++) {
    const ch = row[i]!;
    if (ch === '\\' && row[i + 1] === '|') {
      cur += '|';
      i++;
      continue;
    }
    if (ch === '`') inCode = !inCode;
    if (ch === '|' && !inCode) {
      cells.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur);
  return cells.slice(1, -1).map((c) => c.trim());
}

export function parseTopic(text: string): ParsedTopic {
  const lines = text.split('\n');
  const fences: Fence[] = [];
  const tables: MarkedTable[] = [];
  const spans: InlineSpan[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const open = /^```(\S*)(.*)$/.exec(line);
    if (open !== null) {
      const start = i;
      const body: string[] = [];
      for (i++; i < lines.length && lines[i] !== '```'; i++) body.push(lines[i]!);
      if (i >= lines.length) throw new Error(`the fence opened at line ${start + 1} is not closed`);
      fences.push({ lang: open[1]!, attrs: attributes(open[2]!), body: body.join('\n'), line: start + 1 });
      continue;
    }
    const mark = /^<!-- expr (.*)-->$/.exec(line);
    if (mark !== null) {
      const attrs = attributes(mark[1]!);
      const column = Number(attrs['column']);
      if (!Number.isInteger(column) || column < 1) throw new Error(`line ${i + 1}: an expression table mark needs column=N`);
      const table: MarkedTable = { column, attrs, cells: [] };
      let j = i + 1;
      for (; j < lines.length && lines[j]!.startsWith('|'); j++) {
        if (j <= i + 2) continue; // the header and the separator row
        const cell = cellsOf(lines[j]!)[column - 1];
        if (cell === undefined) throw new Error(`line ${j + 1}: the row has no column ${column}`);
        table.cells.push({ line: j + 1, spans: inlineSpans(cell) });
      }
      if (table.cells.length === 0) throw new Error(`line ${i + 1}: an expression table mark is not followed by a table`);
      tables.push(table);
      continue;
    }
    for (const s of inlineSpans(line)) spans.push({ text: s, line: i + 1 });
  }
  return { fences, tables, spans };
}

/** Splits `name#/pointer` into the name and the pointer (`''` for the whole document). */
export function target(spec: string): { name: string; pointer: string } {
  const hash = spec.indexOf('#');
  return hash < 0 ? { name: spec, pointer: '' } : { name: spec.slice(0, hash), pointer: spec.slice(hash + 1) };
}

function unescape(token: string): string {
  return token.replace(/~1/g, '/').replace(/~0/g, '~');
}

/** The value at a JSON Pointer, or undefined when there is none. */
export function at(doc: unknown, pointer: string): unknown {
  if (pointer === '') return doc;
  let cur: unknown = doc;
  for (const raw of pointer.split('/').slice(1)) {
    const key = unescape(raw);
    if (Array.isArray(cur)) cur = cur[Number(key)];
    else if (cur !== null && typeof cur === 'object') cur = (cur as Record<string, unknown>)[key];
    else return undefined;
  }
  return cur;
}

/** A copy of `doc` with `value` at `pointer`, creating the last member when it is absent. */
export function withValue(doc: unknown, pointer: string, value: unknown): unknown {
  const copy = structuredClone(doc);
  const tokens = pointer.split('/').slice(1).map(unescape);
  const last = tokens.pop();
  if (last === undefined) return structuredClone(value);
  const parent = at(copy, tokens.map((t) => `/${t.replace(/~/g, '~0').replace(/\//g, '~1')}`).join(''));
  if (Array.isArray(parent)) parent[Number(last)] = value;
  else if (parent !== null && typeof parent === 'object') (parent as Record<string, unknown>)[last] = value;
  else throw new Error(`there is nothing at ${pointer} to put a value in`);
  return copy;
}
