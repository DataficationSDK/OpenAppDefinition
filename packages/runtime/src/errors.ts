/**
 * Failures a running app can observe. Every code comes from the error list
 * of the core specification, except the codes an author passes to a `fail`
 * step, which are the author's own.
 */
import { ExprEvalError, ExprSyntaxError } from '@openappdefinition/expr';
import { messageOf } from './util.ts';

export const ERROR_CODES = [
  'action.forbidden',
  'action.invalidInput',
  'action.failed',
  'grant.denied',
  'grant.expired',
  'grant.rateLimited',
  'capability.unavailable',
  'capability.failed',
  'code.unsupported',
  'code.limit',
  'code.failed',
  'flow.forbidden',
  'flow.noTransition',
  'rule.cascade',
  'state.conflict',
  'state.readonly',
  'state.invalidValue',
  'egress.denied',
  'expression.syntax',
  'expression.error',
  'resolution.failed',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface AppError {
  code: string;
  message: string;
}

/** Thrown inside the runtime to end a step, action or transaction with an error. */
export class RuntimeError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'RuntimeError';
    this.code = code;
  }

  toJSON(): AppError {
    return { code: this.code, message: this.message };
  }
}

export function fail(code: ErrorCode, message: string): never {
  throw new RuntimeError(code, message);
}

/** Maps anything thrown to an app error. Unknown failures become `action.failed`. */
export function toAppError(e: unknown, fallback: ErrorCode = 'action.failed'): AppError {
  if (e instanceof RuntimeError) return { code: e.code, message: e.message };
  if (e instanceof ExprEvalError) return { code: 'expression.error', message: `${e.subcode}: ${e.message}` };
  if (e instanceof ExprSyntaxError) return { code: 'expression.syntax', message: e.message };
  return { code: fallback, message: messageOf(e) };
}

/** A diagnostic raised while running: a contained expression error, a refused value, a provider that misbehaved. */
export interface RuntimeDiagnostic {
  code: string;
  message: string;
  /** JSON Pointer into the definition, when the problem has a position. */
  pointer?: string;
  /** Part path of the definition the pointer is in. */
  part?: string[];
  at: string;
}
