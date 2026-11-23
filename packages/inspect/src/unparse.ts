/**
 * Prints an expression syntax tree back as source text, with only the
 * parentheses precedence needs. Used to show a formula where no faithful
 * phrase exists; printing from the tree also normalizes spacing and quoting.
 */
import type { Expr } from '@openappdefinition/expr';
import { num } from './text.ts';

const BINARY_PREC: Record<string, number> = {
  '||': 2,
  '&&': 3,
  '==': 4,
  '!=': 4,
  '<': 4,
  '<=': 4,
  '>': 4,
  '>=': 4,
  in: 4,
  '+': 5,
  '-': 5,
  '*': 6,
  '/': 6,
  '%': 6,
};

function escapeChar(ch: string, quote: string): string {
  switch (ch) {
    case '\\': return '\\\\';
    case '\n': return '\\n';
    case '\r': return '\\r';
    case '\t': return '\\t';
    case '\b': return '\\b';
    case '\f': return '\\f';
    case '\v': return '\\v';
    default: {
      if (ch === quote) return `\\${ch}`;
      const c = ch.codePointAt(0)!;
      if (c < 0x20 || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029) return `\\u${c.toString(16).padStart(4, '0')}`;
      return ch;
    }
  }
}

export function quoteString(value: string): string {
  let out = "'";
  for (const ch of value) out += escapeChar(ch, "'");
  return `${out}'`;
}

function templatePart(value: string): string {
  let out = '';
  const chars = [...value];
  chars.forEach((ch, i) => {
    if (ch === '$' && chars[i + 1] === '{') out += '\\$';
    else if (ch === '\n') out += '\\n';
    else out += escapeChar(ch, '`');
  });
  return out;
}

function key(name: string): string {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !['true', 'false', 'null', 'in'].includes(name) ? name : quoteString(name);
}

/** Source text for an expression. */
export function unparse(e: Expr, parent = 0): string {
  const wrap = (s: string, prec: number): string => (prec < parent ? `(${s})` : s);
  switch (e.kind) {
    case 'literal':
      if (e.value === null) return 'null';
      if (typeof e.value === 'string') return quoteString(e.value);
      if (typeof e.value === 'number') return num(e.value);
      return String(e.value);
    case 'ident':
      return e.name;
    case 'member':
      return `${unparse(e.target, 8)}.${e.name}`;
    case 'index':
      return `${unparse(e.target, 8)}[${unparse(e.index)}]`;
    case 'call':
      return `${e.name}(${e.args.map((a) => unparse(a)).join(', ')})`;
    case 'method':
      return `${unparse(e.target, 8)}.${e.name}(${e.args.map((a) => unparse(a)).join(', ')})`;
    case 'macro':
      return `${unparse(e.target, 8)}.${e.name}(${e.variable}, ${unparse(e.body)})`;
    case 'has':
      return `has(${unparse(e.path)})`;
    case 'default':
      return `default(${unparse(e.value)}, ${unparse(e.fallback)})`;
    case 'let':
      return `let(${e.name}, ${unparse(e.value)}, ${unparse(e.body)})`;
    case 'unary':
      return wrap(`${e.op}${unparse(e.operand, 7)}`, 7);
    case 'binary': {
      const p = BINARY_PREC[e.op] ?? 4;
      return wrap(`${unparse(e.left, p)} ${e.op} ${unparse(e.right, p + 1)}`, p);
    }
    case 'conditional':
      return wrap(`${unparse(e.test, 2)} ? ${unparse(e.consequent)} : ${unparse(e.alternate, 1)}`, 1);
    case 'list':
      return `[${e.items.map((i) => unparse(i)).join(', ')}]`;
    case 'map':
      return `{${e.entries.map((en) => `${key(en.key)}: ${unparse(en.value)}`).join(', ')}}`;
    case 'template': {
      let out = '`';
      e.strings.forEach((s, i) => {
        out += templatePart(s);
        const v = e.values[i];
        if (v !== undefined) out += `\${${unparse(v)}}`;
      });
      return `${out}\``;
    }
  }
}
