/**
 * Failures a running app can observe. Every code comes from the error list
 * of the core specification, except the codes an author passes to a `fail`
 * step, which are the author's own.
 */
import { ExprEvalError, ExprSyntaxError } from '@openappdefinition/expr';
import { messageOf } from './util.ts';

export const ERROR_CODES = [
  'action.invalidInput',
  'action.forbidden',
  'action.refused',
  'action.declined',
  'action.failed',
  'instance.forbidden',
  'grant.denied',
  'grant.expired',
  'grant.rateLimited',
  'capability.unavailable',
  'capability.failed',
  'capability.onceMismatch',
  'code.unsupported',
  'code.limit',
  'code.failed',
  'flow.forbidden',
  'flow.noTransition',
  'flow.fieldWrite',
  'rule.cascade',
  'state.conflict',
  'state.readonly',
  'state.invalidValue',
  'state.noElement',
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

/**
 * A construct of the definition this runtime does not carry out yet. It
 * fails the step, read or invocation that meets it with `action.failed`
 * and a message naming the construct, so a definition that uses it is never
 * run wrongly or with the construct silently skipped.
 */
export class NotImplementedError extends RuntimeError {
  readonly construct: string;

  constructor(construct: string) {
    super('action.failed', `${construct} is not supported by this host yet`);
    this.name = 'NotImplementedError';
    this.construct = construct;
  }
}

/** Fails where the runtime meets a construct it does not carry out yet (see `NotImplementedError`). */
export function notImplemented(construct: string): never {
  throw new NotImplementedError(construct);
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
