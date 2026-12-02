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
  LetExpr,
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
export { parse, GLOBAL_MACRO_NAMES, MAX_DEPTH, MAX_SOURCE_LENGTH, RESERVED_WORDS } from './parser.ts';
export { evaluate, DEFAULT_BUDGET, PATTERN_COMPILE_COST } from './evaluate.ts';
export type { EvalOptions } from './evaluate.ts';
export type { CanRequest, CanSendRequest, Effects, QuestionContext, Questions } from './functions.ts';
export {
  BLANK_NAME,
  TEXT_KEY,
  entryBlanks,
  fillText,
  firstStrong,
  isRightToLeftCharacter,
  isTextProblem,
  parseText,
} from './texts.ts';
export type { ParsedText, TextAnswer, TextEntry, TextHow, TextPiece, TextProblem, Texts } from './texts.ts';
export { envFieldsRead, references, functionsUsed, freeIdentifiers, pathReferences } from './analysis.ts';
export { compileValue, evaluateValue, valueReferences, valueExpressions } from './dynamic.ts';
export type { CompiledValue } from './dynamic.ts';
export {
  MAX_PATH_LENGTH,
  PathNoElementError,
  evaluateSelectors,
  formatPath,
  getPath,
  hasSelectors,
  locatePath,
  parsePath,
  selectIndex,
  setPath,
  updatePath,
} from './paths.ts';
export type { ParsePathOptions, PathSegment, PathSelector, ResolvedSegment, ResolvedSelector } from './paths.ts';
export { MAX_PATTERN_LENGTH, MAX_PATTERN_WEIGHT, MAX_QUANTIFIER_COUNT, compilePattern, patternError } from './pattern.ts';
export type { Pattern } from './pattern.ts';
export {
  ANY,
  BOOLEAN,
  NULL,
  NUMBER,
  STRING,
  TYPED_FUNCTION_NAMES,
  checkExpression,
  checkPath,
  checkValue,
  createTypeContext,
  describeType,
  functionSignature,
  isCompatible,
  isKnown,
  jsonType,
  listOf,
  mapOf,
  mapOfRest,
  sameType,
  typeFromRef,
  union,
  unionAll,
} from './types.ts';
export type {
  KnownKind,
  ListType,
  MapType,
  SimpleType,
  StaticType,
  TypeCheckOptions,
  TypeContext,
  TypedCall,
  TypeProblem,
  TypeProblemCode,
  TypeResolver,
  TypeResult,
  TypeScope,
} from './types.ts';
export { isKnownZone } from './zones.ts';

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
  'sources',
  'grants',
  'view',
  'item',
  'index',
  'error',
  'output',
];

/** Names of the builtin functions (callable as `f(x)` or `x.f()`; `can`, `canSend` and `t` only as `f(x)`). */
export const FUNCTION_NAMES: readonly string[] = [...BUILTINS.keys()];

/** Names of the list macros (callable as `list.name(var, expr)`). */
export const LIST_MACRO_NAMES: readonly string[] = [...MACRO_NAMES];
