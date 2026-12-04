/**
 * What the playground's editor knows of JSON: the tokens of one line for
 * its colours, where a text stops being JSON and why, where each value of
 * a document starts and ends (so a finding's JSON Pointer becomes a line),
 * and the outline of a definition's top-level parts.
 *
 * Nothing here evaluates the text: it is read character by character, with
 * no recursion, so a deeply nested or very long text cannot exhaust the
 * stack.
 */

/** The kinds of token the editor colours. */
export type TokenKind = 'name' | 'string' | 'number' | 'literal' | 'punct' | 'space' | 'other';

export interface Token {
  kind: TokenKind;
  text: string;
}

const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/;
const LITERAL = /^(?:true|false|null)\b/;

/**
 * The tokens of one line. JSON strings cannot hold a raw line break, so a
 * line can be read on its own; a string not closed on its line runs to the
 * end of it. A string followed by a colon is a name.
 */
export function lineTokens(line: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  const n = line.length;
  while (i < n) {
    const c = line.charCodeAt(i);
    if (c === 32 || c === 9 || c === 13) {
      let j = i + 1;
      while (j < n && (line.charCodeAt(j) === 32 || line.charCodeAt(j) === 9 || line.charCodeAt(j) === 13)) j++;
      out.push({ kind: 'space', text: line.slice(i, j) });
      i = j;
    } else if (c === 34) {
      let j = i + 1;
      while (j < n) {
        const d = line.charCodeAt(j);
        if (d === 92) j += 2;
        else if (d === 34) {
          j++;
          break;
        } else j++;
      }
      if (j > n) j = n;
      let k = j;
      while (k < n && (line.charCodeAt(k) === 32 || line.charCodeAt(k) === 9)) k++;
      out.push({ kind: line.charCodeAt(k) === 58 ? 'name' : 'string', text: line.slice(i, j) });
      i = j;
    } else if (c === 123 || c === 125 || c === 91 || c === 93 || c === 44 || c === 58) {
      out.push({ kind: 'punct', text: line[i] as string });
      i++;
    } else {
      const rest = line.slice(i, i + 400);
      const number = (c === 45 || (c >= 48 && c <= 57)) && NUMBER.exec(rest);
      const literal = !number && LITERAL.exec(rest);
      const m = number || literal;
      if (m) {
        out.push({ kind: number ? 'number' : 'literal', text: m[0] });
        i += m[0].length;
      } else {
        let j = i + 1;
        while (j < n && !' \t\r"{}[],:'.includes(line[j] as string)) j++;
        out.push({ kind: 'other', text: line.slice(i, j) });
        i = j;
      }
    }
  }
  return out;
}

/** Where a text stops being JSON. */
export interface NotJson {
  /** The offset of the first character that does not fit, or the length of the text when it ends too soon. */
  offset: number;
  /** What was expected there, in plain words. */
  message: string;
}

/** A value's place in the text: the offset of its first character and of the character after it. */
export interface Span {
  start: number;
  end: number;
  /** For a member of an object, the offset of its name. */
  name?: number;
}

/** What `readJson` found. */
export interface JsonReading {
  /** Where the text stops being JSON, or undefined when it is JSON. */
  error?: NotJson;
  /** Each value's span by its JSON Pointer, for the values read before any error. */
  spans: Map<string, Span>;
  /** When names were asked to be checked, the offset of the first name written a second time in the same object, or undefined when none is. */
  twice?: number;
}

function escapeToken(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

const WS = new Set([32, 9, 10, 13]);

/**
 * How deep spans are kept. A value nested deeper is read but not given a
 * span of its own: a finding there points at the deepest value around it
 * that has one (`spanOf`). Each span is keyed by its whole pointer, so
 * keeping every one of a text nested a hundred thousand deep would cost the
 * square of that.
 */
export const SPAN_DEPTH = 256;

interface Frame {
  kind: 'object' | 'array';
  pointer: string;
  start: number;
  /** The next index of an array. */
  index: number;
  /** What the frame waits for. */
  state: 'first' | 'key' | 'colon' | 'value' | 'after';
  key: string;
  /** The offset of the name of the member this container is the value of, or -1. */
  keyAt: number;
  /** The offset of the name just read, for the member's value. */
  nameAt: number;
  /** The names of the object read so far, when names are checked. */
  names?: Set<string>;
}

/**
 * Reads a text as JSON without evaluating it: says where it stops being
 * JSON and why, and gives each value's span by its JSON Pointer (only when
 * `spans` is true, and down to `SPAN_DEPTH`). With `names` true it also says
 * where a name is first written twice in one object (`twice`), at any depth.
 * Deep nesting is read with a stack of its own.
 */
export function readJson(text: string, spans = true, names = false): JsonReading {
  const out = new Map<string, Span>();
  const stack: Frame[] = [];
  const n = text.length;
  let i = 0;
  let done = false;
  let twice: number | undefined;
  const skip = (): void => {
    while (i < n && WS.has(text.charCodeAt(i))) i++;
  };
  const fail = (message: string, at = i): JsonReading => ({ error: { offset: Math.min(at, n), message }, spans: out, ...(twice === undefined ? {} : { twice }) });
  const record = (pointer: string, start: number, end: number, name?: number): void => {
    if (spans && stack.length <= SPAN_DEPTH) out.set(pointer, name === undefined ? { start, end } : { start, end, name });
  };
  /** Reads a string at i; returns its decoded value, or a NotJson. */
  const string = (): string | NotJson => {
    i++;
    let value = '';
    let from = i;
    while (i < n) {
      const c = text.charCodeAt(i);
      if (c === 34) {
        value += text.slice(from, i);
        i++;
        return value;
      }
      if (c === 92) {
        value += text.slice(from, i);
        const e = text[i + 1];
        if (e === undefined) return { offset: n, message: 'the text ends inside a string' };
        if ('"\\/bfnrt'.includes(e)) {
          value += e === 'b' ? '\b' : e === 'f' ? '\f' : e === 'n' ? '\n' : e === 'r' ? '\r' : e === 't' ? '\t' : e;
          i += 2;
        } else if (e === 'u' && /^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) {
          value += String.fromCharCode(Number.parseInt(text.slice(i + 2, i + 6), 16));
          i += 6;
        } else return { offset: i, message: 'this escape is not one JSON knows (\\" \\\\ \\/ \\b \\f \\n \\r \\t or \\u and four hex digits)' };
        from = i;
        continue;
      }
      if (c < 32) return { offset: i, message: c === 10 ? 'a string is not closed before the end of its line' : 'a control character must be escaped inside a string' };
      i++;
    }
    return { offset: n, message: 'the text ends inside a string' };
  };
  /** Reads a scalar or opens a container at i, for the value at `pointer`. Returns an error message or null. */
  const value = (pointer: string, name?: number): JsonReading | null => {
    const start = i;
    const c = text.charCodeAt(i);
    if (c === 123 || c === 91) {
      stack.push({ kind: c === 123 ? 'object' : 'array', pointer, start, index: 0, state: 'first', key: '', keyAt: -1, nameAt: -1 });
      if (name !== undefined) (stack[stack.length - 1] as Frame).keyAt = name;
      i++;
      return null;
    }
    if (c === 34) {
      const s = string();
      if (typeof s !== 'string') return fail(s.message, s.offset);
      record(pointer, start, i, name);
      return null;
    }
    const rest = text.slice(i, i + 400);
    const m = NUMBER.exec(rest) ?? LITERAL.exec(rest);
    if (m !== null) {
      i += m[0].length;
      record(pointer, start, i, name);
      return null;
    }
    if (i >= n) return fail('the text ends where a value was expected');
    if (c === 39) return fail('strings are written in double quotes in JSON');
    if (c === 125 || c === 93) return fail('a value was expected before this bracket');
    if (c === 44) return fail('a value was expected before this comma');
    return fail('a value was expected here: an object, an array, a string in double quotes, a number, true, false or null');
  };
  skip();
  if (i >= n) return fail('the text is empty; a definition is one JSON object');
  const first = value('');
  if (first !== null) return first;
  if (stack.length === 0) done = true;
  while (!done) {
    skip();
    const top = stack[stack.length - 1] as Frame;
    const c = text.charCodeAt(i);
    if (i >= n) return fail(top.kind === 'object' ? 'the text ends before this object is closed with }' : 'the text ends before this list is closed with ]');
    const close = top.kind === 'object' ? 125 : 93;
    if ((top.state === 'first' || top.state === 'after') && c === close) {
      i++;
      stack.pop();
      record(top.pointer, top.start, i, top.keyAt >= 0 ? top.keyAt : undefined);
      if (stack.length === 0) {
        done = true;
        break;
      }
      (stack[stack.length - 1] as Frame).state = 'after';
      continue;
    }
    if (top.state === 'after') {
      if (c === 44) {
        i++;
        top.state = top.kind === 'object' ? 'key' : 'value';
        continue;
      }
      if (top.kind === 'object') return fail(c === 34 ? 'a comma is missing before this name' : 'a comma or a closing } was expected here');
      return fail(c === 34 || c === 123 || c === 91 ? 'a comma is missing before this value' : 'a comma or a closing ] was expected here');
    }
    if (top.kind === 'object' && (top.state === 'first' || top.state === 'key')) {
      if (c !== 34) {
        if (c === 125) return fail('a name was expected after this comma; JSON allows no comma before a closing }');
        return fail('a name in double quotes was expected here');
      }
      const at = i;
      const s = string();
      if (typeof s !== 'string') return fail(s.message, s.offset);
      if (names) {
        top.names ??= new Set();
        if (top.names.has(s)) twice ??= at;
        else top.names.add(s);
      }
      top.key = s;
      top.nameAt = at;
      top.state = 'colon';
      continue;
    }
    if (top.state === 'colon') {
      if (c !== 58) return fail('a colon was expected after this name');
      i++;
      top.state = 'value';
      continue;
    }
    // A value of an array or of an object member.
    if (top.kind === 'array' && top.state === 'value' && c === 93) return fail('a value was expected after this comma; JSON allows no comma before a closing ]');
    const pointer = top.kind === 'object' ? `${top.pointer}/${escapeToken(top.key)}` : `${top.pointer}/${top.index}`;
    const nameAt = top.kind === 'object' ? top.nameAt : undefined;
    if (top.kind === 'array') top.index++;
    top.state = 'after';
    const r = value(pointer, nameAt);
    if (r !== null) return r;
  }
  skip();
  if (i < n) return fail('the document ends before this: a definition is one JSON value, with nothing after it');
  return twice === undefined ? { spans: out } : { spans: out, twice };
}

/** The start offset of every line of a text. */
export function lineStarts(text: string): number[] {
  const out = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) out.push(i + 1);
  return out;
}

/** The line (from 0) and column (from 0) of an offset. */
export function placeOf(starts: readonly number[], offset: number): { line: number; column: number } {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((starts[mid] as number) <= offset) lo = mid;
    else hi = mid - 1;
  }
  return { line: lo, column: offset - (starts[lo] as number) };
}

/** A member added to an object of a text: the offset it goes at and the text that adds it, comma included. */
export interface AddedMember {
  at: number;
  insert: string;
  /** Whether it is on a line of its own. */
  ownLine: boolean;
}

/**
 * Where a member named `key` with the value written as `value` goes when it
 * is added after the last member of the object at `parent`, written the way
 * that object is written: an object whose last member is on a line of its
 * own gets it on a line of its own, indented as that member and after the
 * line ending the text uses there (CRLF stays CRLF); an object written on
 * one line gets it on that line, after a comma followed by what the object
 * writes after its own commas (a space, or nothing). Between the name and the value
 * is what the last member has between its own. `reading` and `starts` are
 * `readJson` and `lineStarts` of `text`. Undefined when nothing at `parent`
 * is an object, or the object has no member to follow.
 */
export function memberAfterLast(text: string, reading: JsonReading, starts: readonly number[], parent: string, key: string, value: string): AddedMember | undefined {
  const holder = reading.spans.get(parent);
  if (holder === undefined || text[holder.start] !== '{') return undefined;
  let names: string[];
  try {
    names = Object.keys(JSON.parse(text.slice(holder.start, holder.end)) as Record<string, unknown>);
  } catch {
    return undefined;
  }
  // The last member as written: the one whose name comes last in the text (an object's keys may be listed in another order).
  let last: Span | undefined;
  for (const name of names) {
    const span = reading.spans.get(`${parent}/${escapeToken(name)}`);
    if (span?.name !== undefined && (last?.name === undefined || span.name > last.name)) last = span;
  }
  if (last?.name === undefined) return undefined;
  const lineAt = placeOf(starts, last.name).line;
  const lineStart = starts[lineAt] as number;
  const before = text.slice(lineStart, last.name);
  // Between the name and the value, as the last member writes it: the name is a string, read up to its closing quote.
  let nameEnd = last.name + 1;
  while (nameEnd < last.start && text.charCodeAt(nameEnd) !== 34) nameEnd += text.charCodeAt(nameEnd) === 92 ? 2 : 1;
  const between = text.slice(nameEnd + 1, last.start);
  const member = `${JSON.stringify(key)}${between}${value}`;
  const ownLine = /^[ \t]*$/.test(before) && placeOf(starts, holder.start).line < lineAt;
  if (!ownLine) {
    // After the comma, what the object writes after its own: the space between the comma before its last member and that member; for an object of one member, a space where the member has one after its colon.
    let comma = last.name - 1;
    while (comma > holder.start && WS.has(text.charCodeAt(comma))) comma--;
    const gap = text[comma] === ',' ? text.slice(comma + 1, last.name) : /\s$/.test(between) ? ' ' : '';
    return { at: last.end, insert: `,${/[\r\n]/.test(gap) ? ' ' : gap}${member}`, ownLine };
  }
  const eol = text[lineStart - 2] === '\r' ? '\r\n' : '\n';
  return { at: last.end, insert: `,${eol}${before}${member}`, ownLine };
}

/**
 * The span a finding's JSON Pointer names, or the nearest value around it
 * that exists: a finding about a member that is missing points at the
 * object that should hold it.
 */
export function spanOf(spans: ReadonlyMap<string, Span>, pointer: string): Span | undefined {
  let p = pointer;
  for (;;) {
    const s = spans.get(p);
    if (s !== undefined) return s;
    if (p === '') return undefined;
    p = p.slice(0, Math.max(0, p.lastIndexOf('/')));
  }
}

/** One entry of the outline: a top-level part of a definition, and the views of its visual surface. */
export interface OutlineEntry {
  label: string;
  pointer: string;
  /** How many entries it holds, for an object or an array. */
  count: number | null;
}

const OUTLINE_LEFT_OUT = new Set(['$schema', 'oad', 'id', 'version']);

/** The outline of a parsed definition: each top-level part in the document's order, with the visual surface's views before the surfaces. */
export function outlineOf(doc: unknown): OutlineEntry[] {
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) return [];
  const count = (v: unknown): number | null => (Array.isArray(v) ? v.length : v !== null && typeof v === 'object' ? Object.keys(v).length : null);
  const out: OutlineEntry[] = [];
  for (const [key, v] of Object.entries(doc as Record<string, unknown>)) {
    if (OUTLINE_LEFT_OUT.has(key)) continue;
    if (key === 'surfaces') {
      const views = ((v as { visual?: { views?: unknown } } | null)?.visual ?? {}).views;
      if (views !== null && typeof views === 'object') out.push({ label: 'views', pointer: '/surfaces/visual/views', count: count(views) });
    }
    out.push({ label: key, pointer: `/${escapeToken(key)}`, count: count(v) });
  }
  return out;
}
