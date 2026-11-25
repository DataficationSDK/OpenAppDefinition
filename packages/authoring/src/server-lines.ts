/**
 * The lines a server reads over standard input, held to a bound before the
 * protocol's transport sees them. Each message is one line. A line longer
 * than the bound is dropped as it streams, never held whole: only its first
 * few kilobytes are kept, to find the id of the request it would have been,
 * so that the client can be answered with an error while the server goes on.
 */
import { Transform } from 'node:stream';
import type { TransformCallback } from 'node:stream';

/** The bytes of a line too long to read that are kept to find its id. */
export const LINE_HEAD_BYTES = 4096;

/**
 * The id of the JSON-RPC request whose message starts with `head`: the
 * value of the member `id` of the top-level object, when it is a number, a
 * string of at most 200 characters or null, and lies within `head`;
 * otherwise null. The head is read as far as it goes, without parsing the
 * rest of the message. A head whose top-level object has a second member
 * named `id`, written plainly or with escapes, gives null: a parser of the
 * whole message would take the last one, so neither is the request's id.
 */
export function idInHead(head: string): string | number | null {
  const n = head.length;
  let i = 0;
  const skipSpace = (): void => {
    while (i < n && (head[i] === ' ' || head[i] === '\t' || head[i] === '\r' || head[i] === '\n')) i++;
  };
  /** Reads the JSON string that starts at `i`, escapes left as they are; undefined when the head ends inside it. */
  const readString = (): string | undefined => {
    const from = i + 1;
    for (i = from; i < n; i++) {
      if (head[i] === '\\') i++;
      else if (head[i] === '"') {
        i++;
        return head.slice(from, i - 1);
      }
    }
    return undefined;
  };
  /** A member name with its escapes read, or undefined when they cannot be. */
  const keyOf = (raw: string): string | undefined => {
    if (!raw.includes('\\')) return raw;
    try {
      return JSON.parse(`"${raw}"`) as string;
    } catch {
      return undefined;
    }
  };
  skipSpace();
  if (head[i] !== '{') return null;
  i++;
  let depth = 1;
  let found: string | number | undefined;
  // Whether the next string is a member name of the top-level object: right after its "{" or one of its ",".
  let expectKey = true;
  while (i < n) {
    const c = head[i]!;
    if (c === '"') {
      const atKey = depth === 1 && expectKey;
      const s = readString();
      // The head ends inside a string: the id is the one found before it, if any.
      if (s === undefined) return found ?? null;
      if (!atKey) continue;
      expectKey = false;
      skipSpace();
      if (i >= n) return found ?? null;
      if (head[i] !== ':') return null;
      i++;
      skipSpace();
      if (keyOf(s) !== 'id') continue;
      // A second id member: the request has no id the server can answer to.
      if (found !== undefined) return null;
      if (head[i] === '"') {
        const value = readString();
        if (value === undefined || value.length > 200 || value.includes('\\')) return null;
        found = value;
        continue;
      }
      const m = /^(-?(?:0|[1-9]\d{0,15})(?:\.\d+)?(?:[eE][+-]?\d+)?)\s*[,}]/.exec(head.slice(i, i + 64));
      const num = m === null ? NaN : Number(m[1]);
      // An integer too large to keep exactly as a number, however it is written, would be answered rounded, as another id: null instead.
      if (Number.isInteger(num) && !Number.isSafeInteger(num)) return null;
      if (!Number.isFinite(num)) return null;
      found = num;
      i += m![1]!.length;
      continue;
    }
    if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      depth--;
      if (depth === 0) return found ?? null;
    } else if (c === ',' && depth === 1) expectKey = true;
    i++;
  }
  // The head ended inside the message: the id is the one member named so in it.
  return found ?? null;
}

/** A line that was too long to read: its length in bytes and the id its head gave. */
export interface LongLine {
  bytes: number;
  id: string | number | null;
}

/**
 * A stream that passes on each line of at most `max` bytes (its newline not
 * counted, nor a carriage return right before it) as one chunk with its
 * newline, and calls `refuse` for each longer line instead, once the line has
 * ended, holding at most `max` bytes of a line and that carriage return at
 * any time.
 */
export class LineBound extends Transform {
  private readonly max: number;
  private readonly refuse: (line: LongLine) => void;
  private parts: Buffer[] = [];
  private length = 0;
  private over = false;
  private head: Buffer = Buffer.alloc(0);

  constructor(max: number, refuse: (line: LongLine) => void) {
    super();
    this.max = max;
    this.refuse = refuse;
  }

  private keep(segment: Buffer): void {
    if (segment.length === 0) return;
    // One byte more than the bound is held, for a carriage return that may end the line.
    if (!this.over && this.length + segment.length > this.max + 1) {
      this.over = true;
      this.head = Buffer.concat([...this.parts, segment.subarray(0, LINE_HEAD_BYTES)]).subarray(0, LINE_HEAD_BYTES);
      this.parts = [];
    } else if (!this.over) this.parts.push(segment);
    else if (this.head.length < LINE_HEAD_BYTES) this.head = Buffer.concat([this.head, segment.subarray(0, LINE_HEAD_BYTES - this.head.length)]);
    this.length += segment.length;
  }

  /** Counts the line held so far as too long, keeping its head. */
  private tooLong(): void {
    this.over = true;
    this.head = Buffer.concat(this.parts).subarray(0, LINE_HEAD_BYTES);
    this.parts = [];
  }

  private endLine(): void {
    // A line of one byte more than the bound is taken only when that byte is a carriage return.
    if (!this.over && this.length > this.max && this.parts[this.parts.length - 1]!.at(-1) !== 0x0d) this.tooLong();
    if (this.over) this.refuse({ bytes: this.length, id: idInHead(this.head.toString('utf8')) });
    else if (this.length > 0) this.push(Buffer.concat([...this.parts, Buffer.from('\n')]));
    this.parts = [];
    this.length = 0;
    this.over = false;
    this.head = Buffer.alloc(0);
  }

  override _transform(chunk: Buffer | string, _encoding: BufferEncoding, done: TransformCallback): void {
    const data = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    let start = 0;
    for (let at = data.indexOf(0x0a, start); at >= 0; at = data.indexOf(0x0a, start)) {
      this.keep(data.subarray(start, at));
      this.endLine();
      start = at + 1;
    }
    this.keep(data.subarray(start));
    done();
  }

  override _flush(done: TransformCallback): void {
    // A last line without its newline is never a whole message; a long one is still answered.
    if (!this.over && this.length > this.max) this.tooLong();
    if (this.over) this.endLine();
    done();
  }
}
