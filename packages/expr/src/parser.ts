import type { BinaryOp, Expr, IndexExpr, MacroName, MapEntry, MemberExpr } from './ast.ts';
import { MACRO_NAMES } from './ast.ts';
import { ExprSyntaxError } from './errors.ts';
import { Lexer, decodeEscape } from './lexer.ts';
import type { Token } from './lexer.ts';

/** Longest accepted source, in Unicode code points. */
export const MAX_SOURCE_LENGTH = 10000;
/** Greatest accepted nesting depth (height of the syntax tree). */
export const MAX_DEPTH = 100;

export const RESERVED_WORDS: ReadonlySet<string> = new Set(['true', 'false', 'null', 'in']);

const RELATIONAL = new Set(['==', '!=', '<', '<=', '>', '>=']);

function codePointLength(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = s.charCodeAt(i + 1);
      if (d >= 0xdc00 && d <= 0xdfff) i++;
    }
    n++;
  }
  return n;
}

class Parser {
  private readonly lx: Lexer;
  private tok: Token;
  /** Current parser recursion depth; each level adds at least one to the tree height. */
  private depth = 0;
  private readonly heights = new WeakMap<object, number>();

  constructor(src: string) {
    this.lx = new Lexer(src);
    this.tok = this.lx.next();
  }

  parseAll(): Expr {
    const e = this.parseExpression();
    if (this.tok.type !== 'eof') this.unexpected();
    return e;
  }

  // Helpers

  private advance(): void {
    this.tok = this.lx.next();
  }

  private isPunct(p: string): boolean {
    return this.tok.type === 'punct' && this.tok.value === p;
  }

  private expectPunct(p: string): Token {
    if (!this.isPunct(p)) this.unexpected(`'${p}'`);
    const t = this.tok;
    this.advance();
    return t;
  }

  private describe(t: Token): string {
    switch (t.type) {
      case 'eof':
        return 'end of expression';
      case 'num':
        return 'number';
      case 'str':
        return 'string';
      case 'backtick':
        return 'template string';
      default:
        return `'${String(t.value)}'`;
    }
  }

  private unexpected(expected?: string): never {
    const what = this.describe(this.tok);
    throw new ExprSyntaxError(expected ? `expected ${expected} but found ${what}` : `unexpected ${what}`, this.tok.pos);
  }

  private tooDeep(pos: number): never {
    throw new ExprSyntaxError(`expression is nested more than ${MAX_DEPTH} levels deep`, pos);
  }

  private enter(): void {
    if (++this.depth > MAX_DEPTH) this.tooDeep(this.tok.pos);
  }

  private leave(): void {
    this.depth--;
  }

  private height(e: Expr): number {
    return this.heights.get(e) ?? 1;
  }

  /** Records a node's height (one more than its tallest child) and enforces the depth limit. */
  private make<T extends Expr>(node: T, children: readonly Expr[]): T {
    let h = 0;
    for (const c of children) h = Math.max(h, this.height(c));
    h += 1;
    if (h > MAX_DEPTH) this.tooDeep(node.pos);
    this.heights.set(node, h);
    return node;
  }

  // Grammar

  private parseExpression(): Expr {
    this.enter();
    const e = this.parseConditional();
    this.leave();
    return e;
  }

  private parseConditional(): Expr {
    const test = this.parseOr();
    if (!this.isPunct('?')) return test;
    const pos = this.tok.pos;
    this.advance();
    const consequent = this.parseExpression();
    this.expectPunct(':');
    this.enter();
    const alternate = this.parseConditional();
    this.leave();
    return this.make({ kind: 'conditional', pos, test, consequent, alternate }, [test, consequent, alternate]);
  }

  private parseOr(): Expr {
    let left = this.parseAnd();
    while (this.isPunct('||')) {
      const pos = this.tok.pos;
      this.advance();
      const right = this.parseAnd();
      left = this.make({ kind: 'binary', pos, op: '||', left, right }, [left, right]);
    }
    return left;
  }

  private parseAnd(): Expr {
    let left = this.parseRelation();
    while (this.isPunct('&&')) {
      const pos = this.tok.pos;
      this.advance();
      const right = this.parseRelation();
      left = this.make({ kind: 'binary', pos, op: '&&', left, right }, [left, right]);
    }
    return left;
  }

  private parseRelation(): Expr {
    let left = this.parseAdditive();
    for (;;) {
      const t = this.tok;
      let op: BinaryOp | undefined;
      if (t.type === 'punct' && RELATIONAL.has(t.value as string)) op = t.value as BinaryOp;
      else if (t.type === 'ident' && t.value === 'in') op = 'in';
      if (!op) return left;
      this.advance();
      const right = this.parseAdditive();
      left = this.make({ kind: 'binary', pos: t.pos, op, left, right }, [left, right]);
    }
  }

  private parseAdditive(): Expr {
    let left = this.parseMultiplicative();
    while (this.isPunct('+') || this.isPunct('-')) {
      const t = this.tok;
      this.advance();
      const right = this.parseMultiplicative();
      left = this.make({ kind: 'binary', pos: t.pos, op: t.value as BinaryOp, left, right }, [left, right]);
    }
    return left;
  }

  private parseMultiplicative(): Expr {
    let left = this.parseUnary();
    while (this.isPunct('*') || this.isPunct('/') || this.isPunct('%')) {
      const t = this.tok;
      this.advance();
      const right = this.parseUnary();
      left = this.make({ kind: 'binary', pos: t.pos, op: t.value as BinaryOp, left, right }, [left, right]);
    }
    return left;
  }

  private parseUnary(): Expr {
    if (this.isPunct('!') || this.isPunct('-')) {
      const t = this.tok;
      this.advance();
      this.enter();
      const operand = this.parseUnary();
      this.leave();
      return this.make({ kind: 'unary', pos: t.pos, op: t.value as '!' | '-', operand }, [operand]);
    }
    return this.parsePostfix();
  }

  private parsePostfix(): Expr {
    let e = this.parsePrimary();
    for (;;) {
      if (this.isPunct('.')) {
        const pos = this.tok.pos;
        this.advance();
        if (this.tok.type !== 'ident') this.unexpected('a member name');
        const name = this.tok.value as string;
        this.advance();
        if (this.isPunct('(')) {
          const args = this.parseArgs();
          if (MACRO_NAMES.has(name)) {
            e = this.makeMacro(pos, name as MacroName, e, args);
          } else {
            e = this.make({ kind: 'method', pos, target: e, name, args }, [e, ...args]);
          }
        } else {
          e = this.make({ kind: 'member', pos, target: e, name }, [e]);
        }
      } else if (this.isPunct('[')) {
        const pos = this.tok.pos;
        this.advance();
        const index = this.parseExpression();
        this.expectPunct(']');
        e = this.make({ kind: 'index', pos, target: e, index }, [e, index]);
      } else {
        return e;
      }
    }
  }

  private makeMacro(pos: number, name: MacroName, target: Expr, args: Expr[]): Expr {
    const v = args[0];
    const body = args[1];
    if (args.length !== 2 || v === undefined || body === undefined) {
      throw new ExprSyntaxError(`${name}() takes a variable name and an expression`, pos);
    }
    if (v.kind !== 'ident') {
      throw new ExprSyntaxError(`the first argument of ${name}() must be a variable name`, v.pos);
    }
    return this.make({ kind: 'macro', pos, name, target, variable: v.name, body }, [target, body]);
  }

  private parseArgs(): Expr[] {
    this.expectPunct('(');
    const args: Expr[] = [];
    if (this.isPunct(')')) {
      this.advance();
      return args;
    }
    for (;;) {
      args.push(this.parseExpression());
      if (this.isPunct(',')) {
        this.advance();
        continue;
      }
      this.expectPunct(')');
      return args;
    }
  }

  private parsePrimary(): Expr {
    const t = this.tok;
    switch (t.type) {
      case 'num':
      case 'str':
        this.advance();
        return this.make({ kind: 'literal', pos: t.pos, value: t.value }, []);
      case 'backtick':
        return this.parseTemplate();
      case 'ident':
        return this.parseIdentifier();
      case 'punct':
        if (t.value === '(') {
          this.advance();
          const inner = this.parseExpression();
          this.expectPunct(')');
          const h = this.height(inner) + 1;
          if (h > MAX_DEPTH) this.tooDeep(t.pos);
          this.heights.set(inner, h);
          return inner;
        }
        if (t.value === '[') return this.parseList();
        if (t.value === '{') return this.parseMap();
        return this.unexpected();
      default:
        return this.unexpected();
    }
  }

  private parseIdentifier(): Expr {
    const t = this.tok;
    const name = t.value as string;
    this.advance();
    if (name === 'true' || name === 'false') return this.make({ kind: 'literal', pos: t.pos, value: name === 'true' }, []);
    if (name === 'null') return this.make({ kind: 'literal', pos: t.pos, value: null }, []);
    if (name === 'in') throw new ExprSyntaxError("unexpected 'in'", t.pos);
    if (!this.isPunct('(')) return this.make({ kind: 'ident', pos: t.pos, name }, []);
    const args = this.parseArgs();
    if (name === 'has') {
      const p = args[0];
      if (args.length !== 1 || p === undefined || (p.kind !== 'member' && p.kind !== 'index')) {
        throw new ExprSyntaxError('has() takes a single member or index expression, such as has(a.b)', t.pos);
      }
      return this.make({ kind: 'has', pos: t.pos, path: p as MemberExpr | IndexExpr }, [p]);
    }
    if (name === 'default') {
      const value = args[0];
      const fallback = args[1];
      if (args.length !== 2 || value === undefined || fallback === undefined) {
        throw new ExprSyntaxError('default() takes an expression and a fallback', t.pos);
      }
      return this.make({ kind: 'default', pos: t.pos, value, fallback }, [value, fallback]);
    }
    return this.make({ kind: 'call', pos: t.pos, name, args }, args);
  }

  private parseList(): Expr {
    const pos = this.tok.pos;
    this.advance();
    const items: Expr[] = [];
    while (!this.isPunct(']')) {
      items.push(this.parseExpression());
      if (this.isPunct(',')) this.advance();
      else if (!this.isPunct(']')) this.unexpected("',' or ']'");
    }
    this.advance();
    return this.make({ kind: 'list', pos, items }, items);
  }

  private parseMap(): Expr {
    const pos = this.tok.pos;
    this.advance();
    const entries: MapEntry[] = [];
    const seen = new Set<string>();
    while (!this.isPunct('}')) {
      const k = this.tok;
      let key: string;
      if (k.type === 'str') key = k.value as string;
      else if (k.type === 'ident' && !RESERVED_WORDS.has(k.value as string)) key = k.value as string;
      else return this.unexpected('a map key (a string or a name)');
      if (seen.has(key)) throw new ExprSyntaxError(`duplicate map key ${JSON.stringify(key)}`, k.pos);
      seen.add(key);
      this.advance();
      this.expectPunct(':');
      entries.push({ key, value: this.parseExpression() });
      if (this.isPunct(',')) this.advance();
      else if (!this.isPunct('}')) this.unexpected("',' or '}'");
    }
    this.advance();
    return this.make(
      { kind: 'map', pos, entries },
      entries.map((e) => e.value),
    );
  }

  private parseTemplate(): Expr {
    const src = this.lx.src;
    const pos = this.tok.pos;
    let i = this.tok.end;
    const strings: string[] = [];
    const values: Expr[] = [];
    let cur = '';
    for (;;) {
      if (i >= src.length) throw new ExprSyntaxError('unterminated template string', pos);
      const c = src[i] as string;
      if (c === '`') {
        strings.push(cur);
        this.lx.pos = i + 1;
        this.advance();
        break;
      }
      if (c === '\\') {
        const r = decodeEscape(src, i, true);
        cur += r.text;
        i = r.next;
        continue;
      }
      if (c === '$' && src[i + 1] === '{') {
        strings.push(cur);
        cur = '';
        this.lx.pos = i + 2;
        this.advance();
        if (this.isPunct('}')) throw new ExprSyntaxError('empty interpolation in template string', i);
        values.push(this.parseExpression());
        if (!this.isPunct('}')) this.unexpected("'}'");
        i = this.tok.end;
        continue;
      }
      cur += c;
      i++;
    }
    return this.make({ kind: 'template', pos, strings, values }, values);
  }
}

/** Parses expression source text (without a leading `=`). */
export function parse(source: string): Expr {
  if (typeof source !== 'string') throw new ExprSyntaxError('expression source must be a string', 0);
  if (source.length > MAX_SOURCE_LENGTH && codePointLength(source) > MAX_SOURCE_LENGTH) {
    throw new ExprSyntaxError(`expression is longer than ${MAX_SOURCE_LENGTH} characters`, MAX_SOURCE_LENGTH);
  }
  return new Parser(source).parseAll();
}
