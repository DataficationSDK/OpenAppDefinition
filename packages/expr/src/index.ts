import { MACRO_NAMES } from './ast.ts';
import { BUILTINS } from './functions.ts';

export type {
  BinaryExpr,
  BinaryOp,
  CallExpr,
  ConditionalExpr,
  DefaultExpr,
  Expr,
  HasExpr,
  IdentExpr,
  IndexExpr,
  ListExpr,
  LiteralExpr,
  MacroExpr,
  MacroName,
  MapEntry,
  MapExpr,
  MemberExpr,
  MethodExpr,
  TemplateExpr,
  UnaryExpr,
  UnaryOp,
} from './ast.ts';
export { ExprEvalError, ExprSyntaxError, EVAL_SUBCODES } from './errors.ts';
export { MAX_STRING_LENGTH } from './values.ts';
export type { EvalSubcode } from './errors.ts';
export { parse, MAX_DEPTH, MAX_SOURCE_LENGTH, RESERVED_WORDS } from './parser.ts';
export { evaluate, DEFAULT_BUDGET } from './evaluate.ts';
export type { EvalOptions } from './evaluate.ts';
export type { Effects } from './functions.ts';
export { references, functionsUsed, freeIdentifiers } from './analysis.ts';
export { compileValue, evaluateValue, valueReferences, valueExpressions } from './dynamic.ts';
export type { CompiledValue } from './dynamic.ts';
export { parsePath, getPath, setPath } from './paths.ts';

/** Root identifiers reserved for hosts. */
export const RESERVED_ROOTS: readonly string[] = [
  'state',
  'input',
  'env',
  'user',
  'event',
  'flows',
  'parts',
  'capabilities',
  'view',
  'item',
  'index',
  'error',
  'sources',
];

/** Names of the builtin functions (callable as `f(x)` or `x.f()`). */
export const FUNCTION_NAMES: readonly string[] = [...BUILTINS.keys()];

/** Names of the list macros (callable as `list.name(var, expr)`). */
export const LIST_MACRO_NAMES: readonly string[] = [...MACRO_NAMES];
