import { ExprSyntaxError } from './errors.ts';

export type TokenType = 'num' | 'str' | 'ident' | 'punct' | 'backtick' | 'eof';

export interface Token {
  type: TokenType;
  /** Decoded string for `str`, numeric value for `num`, text otherwise. */
  value: string | number;
  pos: number;
  end: number;
}

const PUNCT2 = ['==', '!=', '<=', '>=', '&&', '||'];
const PUNCT1 = '<>!?:+-*/%.,()[]{}';

export function isIdentStart(c: string | undefined): boolean {
  return c !== undefined && ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || c === '$');
}

export function isIdentPart(c: string | undefined): boolean {
  return c !== undefined && ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || (c >= '0' && c <= '9'));
}

function isDigit(c: string | undefined): boolean {
  return c !== undefined && c >= '0' && c <= '9';
}

function isHex(c: string | undefined): boolean {
  return c !== undefined && /^[0-9a-fA-F]$/.test(c);
}

/**
 * Decodes one escape sequence starting at `src[i] === '\\'`. Returns the
 * decoded text and the index just past the sequence.
 */
export function decodeEscape(src: string, i: number, inTemplate: boolean): { text: string; next: number } {
  const c = src[i + 1];
  switch (c) {
    case '\\':
      return { text: '\\', next: i + 2 };
    case "'":
      return { text: "'", next: i + 2 };
    case '"':
      return { text: '"', next: i + 2 };
    case '`':
      return { text: '`', next: i + 2 };
    case 'n':
      return { text: '\n', next: i + 2 };
    case 'r':
      return { text: '\r', next: i + 2 };
    case 't':
      return { text: '\t', next: i + 2 };
    case 'b':
      return { text: '\b', next: i + 2 };
    case 'f':
      return { text: '\f', next: i + 2 };
    case 'v':
      return { text: '\v', next: i + 2 };
    case '$':
      if (inTemplate) return { text: '$', next: i + 2 };
      break;
    case 'u':
    case 'U': {
      const len = c === 'u' ? 4 : 8;
      const hex = src.slice(i + 2, i + 2 + len);
      if (hex.length !== len || ![...hex].every(isHex)) {
        throw new ExprSyntaxError(`invalid \\${c} escape: expected ${len} hexadecimal digits`, i);
      }
      const cp = parseInt(hex, 16);
      if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
        throw new ExprSyntaxError(`invalid \\${c} escape: U+${hex.toUpperCase()} is not a Unicode scalar value`, i);
      }
      return { text: String.fromCodePoint(cp), next: i + 2 + len };
    }
    default:
      break;
  }
  if (c === undefined) throw new ExprSyntaxError('unterminated escape sequence', i);
  throw new ExprSyntaxError(`unknown escape sequence \\${c}`, i);
}

/**
 * On-demand lexer. The parser pulls one token at a time, which lets it scan
 * template strings directly from the source between interpolations.
 */
export class Lexer {
  readonly src: string;
  pos = 0;

  constructor(src: string) {
    this.src = src;
  }

  private skipWhitespace(): void {
    const s = this.src;
    while (this.pos < s.length) {
      const c = s[this.pos];
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') this.pos++;
      else break;
    }
  }

  next(): Token {
    this.skipWhitespace();
    const s = this.src;
    const start = this.pos;
    if (start >= s.length) return { type: 'eof', value: '', pos: start, end: start };
    const c = s[start];

    if (isDigit(c)) return this.number();
    if (c === '"' || c === "'") return this.string(c);
    if (c === '`') {
      this.pos++;
      return { type: 'backtick', value: '`', pos: start, end: this.pos };
    }
    if (isIdentStart(c)) {
      let i = start + 1;
      while (isIdentPart(s[i])) i++;
      this.pos = i;
      return { type: 'ident', value: s.slice(start, i), pos: start, end: i };
    }
    for (const p of PUNCT2) {
      if (s.startsWith(p, start)) {
        this.pos += 2;
        return { type: 'punct', value: p, pos: start, end: this.pos };
      }
    }
    if (c !== undefined && PUNCT1.includes(c)) {
      this.pos++;
      return { type: 'punct', value: c, pos: start, end: this.pos };
    }
    if (c === '=') throw new ExprSyntaxError("unexpected '='; use '==' to compare", start);
    if (c === '&') throw new ExprSyntaxError("unexpected '&'; use '&&'", start);
    if (c === '|') throw new ExprSyntaxError("unexpected '|'; use '||'", start);
    const cp = s.codePointAt(start) ?? 0;
    throw new ExprSyntaxError(`unexpected character U+${cp.toString(16).toUpperCase().padStart(4, '0')}`, start);
  }

  private number(): Token {
    const s = this.src;
    const start = this.pos;
    let i = start;
    if (s[i] === '0') {
      i++;
      if (isDigit(s[i])) throw new ExprSyntaxError('numbers must not have leading zeros', start);
    } else {
      while (isDigit(s[i])) i++;
    }
    if (s[i] === '.' && isDigit(s[i + 1])) {
      i++;
      while (isDigit(s[i])) i++;
    }
    if (s[i] === 'e' || s[i] === 'E') {
      let j = i + 1;
      if (s[j] === '+' || s[j] === '-') j++;
      if (!isDigit(s[j])) throw new ExprSyntaxError('invalid exponent in number', start);
      while (isDigit(s[j])) j++;
      i = j;
    }
    if (isIdentPart(s[i]) || s[i] === '$') {
      throw new ExprSyntaxError('invalid number literal', start);
    }
    const text = s.slice(start, i);
    const value = Number(text);
    if (!Number.isFinite(value)) throw new ExprSyntaxError('number literal is out of range', start);
    this.pos = i;
    return { type: 'num', value, pos: start, end: i };
  }

  private string(quote: string): Token {
    const s = this.src;
    const start = this.pos;
    let i = start + 1;
    let out = '';
    for (;;) {
      if (i >= s.length) throw new ExprSyntaxError('unterminated string', start);
      const c = s[i];
      if (c === quote) {
        i++;
        break;
      }
      if (c === '\n' || c === '\r') throw new ExprSyntaxError('line break in string; use \\n', i);
      if (c === '\\') {
        const r = decodeEscape(s, i, false);
        out += r.text;
        i = r.next;
        continue;
      }
      out += c;
      i++;
    }
    this.pos = i;
    return { type: 'str', value: out, pos: start, end: i };
  }
}
