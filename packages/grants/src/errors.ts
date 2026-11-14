import type { DenialCode } from './model.ts';

/**
 * Why an operation on grants was refused.
 *
 * - `invalid`: an argument is malformed.
 * - `widen`: the result would exceed what it was derived from.
 * - `forbidden`: the principal may not do this.
 * - `unknown`: a referenced grant does not exist.
 * - `inactive`: a referenced grant is expired, revoked or not yet valid.
 * - `collision`: the id generator returned an id that is already in use, or no usable id.
 * - `tampered`: a snapshot fails an integrity check.
 * - `clock`: the injected clock returned something that is not a UTC datetime.
 * - `limit`: the instance already holds as many grants and remembered
 *   declines as the store allows.
 */
export type GrantErrorReason = 'invalid' | 'widen' | 'forbidden' | 'unknown' | 'inactive' | 'collision' | 'tampered' | 'clock' | 'limit';

/** Raised when issuing, delegating, revoking or restoring is refused. */
export class GrantError extends Error {
  readonly code: DenialCode;
  readonly reason: GrantErrorReason;

  constructor(reason: GrantErrorReason, message: string, code: DenialCode = 'grant.denied') {
    super(message);
    this.name = 'GrantError';
    this.reason = reason;
    this.code = code;
  }
}

export function fail(reason: GrantErrorReason, message: string, code?: DenialCode): never {
  throw new GrantError(reason, message, code);
}
