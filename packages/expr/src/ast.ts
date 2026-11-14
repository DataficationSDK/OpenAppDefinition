/**
 * Expression syntax tree. Every node is a plain, JSON-serializable object with
 * a `kind` discriminant and a `pos`: the zero-based offset (in UTF-16 code
 * units) of the token that identifies the node, such as the operator of a
 * binary expression or the `.` of a member access.
 */

export type BinaryOp =
  | '||'
  | '&&'
  | '=='
  | '!='
  | '<'
  | '<='
  | '>'
  | '>='
  | 'in'
  | '+'
  | '-'
  | '*'
  | '/'
  | '%';

export type UnaryOp = '!' | '-';

export type MacroName =
  | 'map'
  | 'filter'
  | 'all'
  | 'exists'
  | 'find'
  | 'count'
  | 'sortBy'
  | 'groupBy'
  | 'indexBy'
  | 'sumBy'
  | 'minBy'
  | 'maxBy'
  | 'distinctBy';

export const MACRO_NAMES: ReadonlySet<string> = new Set<MacroName>([
  'map',
  'filter',
  'all',
  'exists',
  'find',
  'count',
  'sortBy',
  'groupBy',
  'indexBy',
  'sumBy',
  'minBy',
  'maxBy',
  'distinctBy',
]);

export interface LiteralExpr {
  kind: 'literal';
  pos: number;
  value: null | boolean | number | string;
}

export interface IdentExpr {
  kind: 'ident';
  pos: number;
  name: string;
}

export interface MemberExpr {
  kind: 'member';
  pos: number;
  target: Expr;
  name: string;
}

export interface IndexExpr {
  kind: 'index';
  pos: number;
  target: Expr;
  index: Expr;
}

/** A global function call: `f(a, b)`. */
export interface CallExpr {
  kind: 'call';
  pos: number;
  name: string;
  args: Expr[];
}

/** A method-style function call: `x.f(a)`, equivalent to `f(x, a)`. */
export interface MethodExpr {
  kind: 'method';
  pos: number;
  target: Expr;
  name: string;
  args: Expr[];
}

/** A list macro: `list.map(x, body)`. `variable` is bound only inside `body`. */
export interface MacroExpr {
  kind: 'macro';
  pos: number;
  name: MacroName;
  target: Expr;
  variable: string;
  body: Expr;
}

/** `has(a.b.c)`. */
export interface HasExpr {
  kind: 'has';
  pos: number;
  path: MemberExpr | IndexExpr;
}

/** `default(value, fallback)`. */
export interface DefaultExpr {
  kind: 'default';
  pos: number;
  value: Expr;
  fallback: Expr;
}

/** `let(name, value, body)`. `name` is bound to the value of `value` only inside `body`. */
export interface LetExpr {
  kind: 'let';
  pos: number;
  name: string;
  value: Expr;
  body: Expr;
}

export interface UnaryExpr {
  kind: 'unary';
  pos: number;
  op: UnaryOp;
  operand: Expr;
}

export interface BinaryExpr {
  kind: 'binary';
  pos: number;
  op: BinaryOp;
  left: Expr;
  right: Expr;
}

export interface ConditionalExpr {
  kind: 'conditional';
  pos: number;
  test: Expr;
  consequent: Expr;
  alternate: Expr;
}

export interface ListExpr {
  kind: 'list';
  pos: number;
  items: Expr[];
}

export interface MapEntry {
  key: string;
  value: Expr;
}

export interface MapExpr {
  kind: 'map';
  pos: number;
  entries: MapEntry[];
}

/** A template string. `strings.length` is always `values.length + 1`. */
export interface TemplateExpr {
  kind: 'template';
  pos: number;
  strings: string[];
  values: Expr[];
}

export type Expr =
  | LiteralExpr
  | IdentExpr
  | MemberExpr
  | IndexExpr
  | CallExpr
  | MethodExpr
  | MacroExpr
  | HasExpr
  | DefaultExpr
  | LetExpr
  | UnaryExpr
  | BinaryExpr
  | ConditionalExpr
  | ListExpr
  | MapExpr
  | TemplateExpr;
