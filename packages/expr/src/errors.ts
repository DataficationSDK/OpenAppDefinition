/**
 * Errors raised by the expression language.
 *
 * `ExprSyntaxError` is raised when source text cannot be parsed. `ExprEvalError`
 * is raised when a parsed expression fails during evaluation; its `subcode`
 * says why.
 */

/** Stable evaluation failure subcodes. */
export type EvalSubcode =
  | 'missing'
  | 'type'
  | 'divideByZero'
  | 'budget'
  | 'unknownFunction'
  | 'unknownIdentifier'
  | 'arity'
  | 'effect'
  | 'range';

export const EVAL_SUBCODES: readonly EvalSubcode[] = [
  'missing',
  'type',
  'divideByZero',
  'budget',
  'unknownFunction',
  'unknownIdentifier',
  'arity',
  'effect',
  'range',
];

export class ExprSyntaxError extends Error {
  readonly code = 'expression.syntax' as const;
  /** Zero-based offset into the expression source (UTF-16 code units). */
  pos: number;
  /** JSON Pointer to the offending string when raised by `compileValue`. */
  pointer?: string;

  constructor(message: string, pos: number, pointer?: string) {
    super(message);
    this.name = 'ExprSyntaxError';
    this.pos = pos;
    if (pointer !== undefined) this.pointer = pointer;
  }
}

export class ExprEvalError extends Error {
  readonly code = 'expression.error' as const;
  subcode: EvalSubcode;
  /** Zero-based offset into the expression source of the failing construct. */
  pos: number;
  /** JSON Pointer to the expression when raised by `evaluateValue`. */
  pointer?: string;

  constructor(subcode: EvalSubcode, message: string, pos: number) {
    super(message);
    this.name = 'ExprEvalError';
    this.subcode = subcode;
    this.pos = pos;
  }
}
