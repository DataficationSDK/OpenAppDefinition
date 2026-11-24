/**
 * The one error this package throws for problems a person can act on: a
 * definition that cannot be read or does not pass its checks, a registry
 * directory that cannot be read, a data directory that cannot be trusted, a
 * load that fails. `code` says which kind; `message` says what to do.
 */
import type { Diagnostic } from '@openappdefinition/core';

export type HostErrorCode =
  | 'host.options'
  | 'host.definition'
  | 'host.registry'
  | 'host.sample'
  | 'host.data'
  | 'host.load'
  | 'host.approval'
  | 'host.agent'
  | 'host.build'
  | 'host.listen'
  | 'host.replaced';

export class HostError extends Error {
  readonly code: string;
  /** The checks that failed, for a definition that does not pass them. */
  readonly diagnostics?: Diagnostic[];

  constructor(code: HostErrorCode | string, message: string, options: { cause?: unknown; diagnostics?: Diagnostic[] } = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'HostError';
    this.code = code;
    if (options.diagnostics !== undefined) this.diagnostics = options.diagnostics;
  }
}

/** The message of anything thrown, without a stack. */
export function messageOf(e: unknown): string {
  if (e instanceof Error) return e.message;
  return typeof e === 'string' ? e : 'an unexpected error';
}
