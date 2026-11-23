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
  /**
   * Whose words the message is: `app` for the app's own (the message of a
   * `fail` step or of a `require` entry, as the app computed it), `host` for
   * everything else, an app's message the host replaced included. Present on
   * every error `App.invoke`, `App.dispatch` and `App.write` return.
   */
  by?: 'app' | 'host';
}

/** Thrown inside the runtime to end a step, action or transaction with an error. */
export class RuntimeError extends Error {
  readonly code: string;
  /** Whose words the message is (see `AppError.by`), set where the error is made. */
  readonly by: 'app' | 'host';

  constructor(code: string, message: string, by: 'app' | 'host' = 'host') {
    super(message);
    this.name = 'RuntimeError';
    this.code = code;
    this.by = by;
  }

  toJSON(): AppError {
    return { code: this.code, message: this.message, by: this.by };
  }
}

/**
 * The refusal of an invocation whose action does not exist, is internal, is
 * not exposed by the surface used, or is not covered by the caller's access
 * (core section 8, "Invoking an action", check 1): one code and one text
 * whatever the reason, so a refusal never tells whether a name exists.
 */
export const ACTION_REFUSAL: AppError = Object.freeze({ code: 'action.forbidden', message: 'this action is not available' });

/** The host's words for a `require` message that cannot be evaluated or may not be shown. */
export const REFUSED_WORDS = 'this cannot be done now';

/** The host's words for a confirmation message that cannot be evaluated. */
export const CONFIRM_WORDS = 'the app could not say more about this action';

/** A refusal for check 1 of an invocation. */
export class ActionRefusal extends RuntimeError {
  constructor() {
    super(ACTION_REFUSAL.code, ACTION_REFUSAL.message);
    this.name = 'ActionRefusal';
  }
}

/** A refusal for check 1 of an invocation, as a `RuntimeError`. */
export function actionRefusal(): RuntimeError {
  return new ActionRefusal();
}

export function fail(code: ErrorCode, message: string): never {
  throw new RuntimeError(code, message);
}

/**
 * A call to read a sourced entry that the grant's `rate` does not allow now.
 * The read is put off, not failed (see "Sources" in core.md): `at` is the
 * moment by which every use the rate counts now has stopped counting.
 */
export class RatePutOff extends RuntimeError {
  readonly at: string;

  constructor(at: string) {
    super('grant.rateLimited', 'the read waits until the rate of its permission allows it');
    this.name = 'RatePutOff';
    this.at = at;
  }
}

/**
 * What the message of an error was computed from that is sensitive (a
 * label, see `labels.ts`), kept beside the error rather than in it, so that
 * nothing of it is ever returned to a caller. Set where the error is made
 * or passes a step that knows what it was computed from.
 */
const ERROR_LABELS = new WeakMap<object, ReadonlySet<string>>();

/** Adds to what an error's message was computed from. Returns the error. */
export function labelError<T>(e: T, label: ReadonlySet<string>): T {
  if (label.size === 0 || e === null || typeof e !== 'object') return e;
  const had = ERROR_LABELS.get(e as object);
  ERROR_LABELS.set(e as object, had === undefined ? label : new Set([...had, ...label]));
  return e;
}

/** What an error's message was computed from that is sensitive; empty when nothing. */
export function errorLabel(e: unknown): ReadonlySet<string> {
  return (e !== null && typeof e === 'object' ? ERROR_LABELS.get(e) : undefined) ?? EMPTY;
}

const EMPTY: ReadonlySet<string> = Object.freeze(new Set<string>()) as ReadonlySet<string>;

/** Maps anything thrown to an app error. Unknown failures become `action.failed`. The error's label goes with it. */
export function toAppError(e: unknown, fallback: ErrorCode = 'action.failed'): AppError {
  let out: AppError;
  if (e instanceof RuntimeError) out = { code: e.code, message: e.message, by: e.by };
  else if (e instanceof ExprEvalError) out = { code: 'expression.error', message: `${e.subcode}: ${e.message}`, by: 'host' };
  else if (e instanceof ExprSyntaxError) out = { code: 'expression.syntax', message: e.message, by: 'host' };
  else out = { code: fallback, message: messageOf(e), by: 'host' };
  return labelError(out, errorLabel(e));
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
